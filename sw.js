const cacheName = 'striesen-shell-v4';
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
  if (event.request.method !== 'GET' || !shellUrls.has(event.request.url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    try {
      const response = await fetch(event.request);
      if (response.ok) {
        await cache.put(event.request, response.clone());
        return response;
      }
    } catch {
      // The bundled app remains usable after a successful first load.
    }
    return await cache.match(event.request) ?? Response.error();
  })());
});
