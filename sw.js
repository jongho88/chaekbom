/* 책봄 서비스 워커 — 오프라인에서도 열리도록 앱 파일을 보관합니다 */
const VERSION = 'chaekbom-2.7';
const ASSETS = 'chaekbom-assets-1'; // 글꼴·라이브러리: 버전이 바뀌어도 다시 받지 않음
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/qr.svg'];
const RUNTIME_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com', 'unpkg.com', 'cdn.jsdelivr.net'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== ASSETS).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname === 'dapi.kakao.com') return; // 검색은 항상 인터넷으로

  if (url.origin === location.origin && /\/(fonts|vendor)\//.test(url.pathname)) {
    e.respondWith(caches.open(ASSETS).then(async (cache) => {
      const cached = await cache.match(req, { ignoreSearch: true });
      if (cached) return cached;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    }));
    return;
  }
  if (url.origin === location.origin) {
    // 저장해 둔 것을 먼저 보여 주고, 뒤에서 새 버전으로 갱신
    e.respondWith(caches.open(VERSION).then(async (cache) => {
      const cached = await cache.match(req, { ignoreSearch: true }) ||
        (req.mode === 'navigate' ? await cache.match('index.html') : undefined);
      const fresh = fetch(req).then((res) => { if (res.ok) cache.put(req, res.clone()); return res; }).catch(() => cached);
      return cached || fresh;
    }));
    return;
  }
  if (RUNTIME_HOSTS.includes(url.hostname) || url.hostname.endsWith('kakaocdn.net') || url.hostname.endsWith('daumcdn.net')) {
    e.respondWith(caches.open(VERSION + '-rt').then(async (cache) => {
      const cached = await cache.match(req);
      if (cached) return cached;
      const res = await fetch(req);
      if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
      return res;
    }));
  }
});
