/* 銀安APP service worker
 * 目的：讓已開啟過的 App 在沒有網路時仍能開啟（SOS 離線暫存與補發仍由頁面本身處理）。
 * 策略：同網域的頁面與靜態檔「網路優先、失敗才用快取」，所以有網路時一律取得最新版，不會卡在舊版；
 *       跨網域請求（後端 API、LINE、字型等）與非 GET 請求完全不攔截、不快取。 */
const CACHE = 'yinan-v1';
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
