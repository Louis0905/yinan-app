/* 銀安APP service worker
 * 目的：讓已開啟過的 App 在沒有網路時仍能開啟（SOS 離線暫存與補發仍由頁面本身處理）。
 * 策略：同網域的頁面與靜態檔「網路優先、失敗才用快取」，所以有網路時一律取得最新版，不會卡在舊版；
 *       跨網域請求（後端 API、LINE、字型等）與非 GET 請求完全不攔截、不快取。 */
const CACHE = 'yinan-v2';
const CORE = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;                       // POST 等一律不處理
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;        // 後端 API、外部服務一律不處理
  e.respondWith(
    fetch(req)
      .then(res => {
        if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
        return res;
      })
      .catch(() => caches.match(req).then(hit => hit || (req.mode === 'navigate' ? caches.match('./index.html') : Response.error())))
  );
});

/* ── 背景補發（Background Sync）──
 * 頁面把「待補發的通知」與憑證鏡像到 IndexedDB（yinan-bg）。網路恢復時，瀏覽器喚醒 service worker 觸發 sync，
 * 由這裡代為重送（APP 在背景或已關閉也可以）。伺服器以 cid 去重，重複送不會重複通知。
 * 只有 Android Chrome 等支援 Background Sync 的瀏覽器會用到；iPhone Safari 不支援，仍由再次開啟 APP 時補發。 */
const BG_MAX_AGE = 24 * 3600 * 1000;
function bgOpen() { return new Promise((res, rej) => { const q = indexedDB.open('yinan-bg', 1); q.onupgradeneeded = () => q.result.createObjectStore('kv'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); }
function bgGet(db, k) { return new Promise((res, rej) => { const r = db.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
function bgPut(db, k, v) { return new Promise((res, rej) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); }); }
async function bgFlush() {
  const db = await bgOpen();
  const st = await bgGet(db, 'state');
  if (!st || !st.pending || !st.pending.length || (!st.ses && !st.tok)) return;
  const headers = { 'Content-Type': 'application/json' };
  if (st.tok) headers['X-App-Token'] = st.tok;
  if (st.ses) headers['Authorization'] = 'Bearer ' + st.ses;
  const sent = (await bgGet(db, 'sent')) || [], left = []; let failed = false;
  for (const it of st.pending) {
    if (!it || !it.data || Date.now() - Date.parse(it.data.at) >= BG_MAX_AGE) continue;   // 超過 24 小時不再補發
    try {
      const r = await fetch(st.url + it.endpoint, { method: 'POST', headers, body: JSON.stringify(Object.assign({}, it.data, { retried: true })) });
      if (r.ok) { if (it.data.cid) sent.push(it.data.cid); } else { left.push(it); if (r.status >= 500 || r.status === 429) failed = true; }
    } catch (e) { left.push(it); failed = true; }
  }
  st.pending = left;
  await bgPut(db, 'state', st); await bgPut(db, 'sent', sent.slice(-100));
  db.close();
  if (failed) throw new Error('retry');   // 丟出錯誤，瀏覽器會稍後再觸發一次 sync
}
self.addEventListener('sync', e => { if (e.tag === 'yinan-flush') e.waitUntil(bgFlush()); });
