/* PlayMatrix servis çalışanı: çevrimdışı kabuk + görsel, krupiye yayını ve yazı tipi önbelleği. API ve soket asla önbelleğe alınmaz. */
const VERSION = 'pm-v5.3.0';
const STATIC = `${VERSION}-static`;
const PAGES = `${VERSION}-pages`;
const PRECACHE = ['/', '/index.html', '/404.html', '/offline.html', '/assets/js/offline.js?v=10', '/assets/css/legal.css?v=10', '/assets/css/core.css?v=10', '/assets/css/panels.css?v=10', '/assets/css/home.css?v=10', '/assets/img/crest-96.webp', '/assets/img/crest-192.webp', '/assets/icons/sprite.svg?v=10'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(PAGES).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io/') || url.pathname.startsWith('/admin')) return;
  const isImmutable = /^\/assets\/(fonts|img|icons|media|vendor)\//.test(url.pathname);
  if (isImmutable) {
    event.respondWith(caches.match(req).then(async (hit) => {
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) { const copy = res.clone(); caches.open(STATIC).then((c) => c.put(req, copy)); }
      return res;
    }));
    return;
  }
  // HTML/JS/CSS: önce ağ, çevrimdışıysa önbellek
  event.respondWith(fetch(req).then((res) => {
    if (res.ok && (req.mode === 'navigate' || /\.(js|css|html)$/.test(url.pathname))) { const copy = res.clone(); caches.open(PAGES).then((c) => c.put(req, copy)); }
    return res;
  }).catch(async () => (await caches.match(req)) || (req.mode === 'navigate' ? (await caches.match('/offline.html')) || caches.match('/') : Response.error())));
});
