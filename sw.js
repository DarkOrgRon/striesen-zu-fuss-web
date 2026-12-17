const cacheName = 'striesen-shell-v10';
const photoCacheName = 'striesen-photos-v1';
const photoLimit = 20;
const shell = [
  './', './index.html', './vendor/leaflet.js', './vendor/leaflet.css', './web/style.css',
  './web/app.mjs', './web/steps.mjs', './web/domain.mjs', './web/config.mjs', './data/places.v1.json',
  './web/app.webmanifest', './web/icon-192.png', './web/icon-512.png',
  './data/striesen.v1.geojson', './data/tour.v1.json',
];
const shellUrls = new Set(shell.map(file => new URL(file, self.registration.scope).href));
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell)));
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('striesen-shell-') && name !== cacheName) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const scope = new URL(self.registration.scope);
  const url = new URL(event.request.url);
  const home = new URL('./index.html', scope).href;
  const isHomepage = event.request.mode === 'navigate' && url.origin === scope.origin &&
    (url.pathname === scope.pathname || url.pathname === new URL(home).pathname);
  const cachedUrl = isHomepage ? home : url.href;
  const photos = new URL('./data/photos/', scope).href;
  const isPhoto = event.request.url.startsWith(photos) && /^\d+\.jpg$/.test(event.request.url.slice(photos.length));
  if (event.request.method !== 'GET' || (!isHomepage && !shellUrls.has(cachedUrl) && !isPhoto)) return;
  event.respondWith((async () => {
    if (isPhoto) {
      const photos = await caches.open(photoCacheName);
      const saved = await photos.match(cachedUrl);
      if (saved) return saved;
      const response = await fetch(event.request);
      if (response.ok && response.headers.get('content-type')?.startsWith('image/jpeg')) {
        try {
          await photos.put(cachedUrl, response.clone());
          const keys = await photos.keys();
          await Promise.all(keys.slice(0, Math.max(0, keys.length - photoLimit)).map(key => photos.delete(key)));
        } catch { /* A full cache must not prevent the photo from being displayed. */ }
      }
      return response;
    }
    const cache = await caches.open(cacheName);
    try {
      const response = await fetch(event.request);
      if (response.ok) {
        await cache.put(cachedUrl, response.clone());
        return response;
      }
    } catch {
      // The bundled app remains usable after a successful first load.
    }
    return await cache.match(cachedUrl) ?? Response.error();
  })());
});
