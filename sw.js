const cacheName = 'striesen-shell-v7';
const shell = [
  './', './index.html', './vendor/leaflet.js', './vendor/leaflet.css', './web/style.css',
  './web/app.mjs', './web/steps.mjs', './web/domain.mjs', './web/config.mjs', './data/places.v1.json',
  './web/app.webmanifest', './web/icon-192.png', './web/icon-512.png',
  './data/striesen.v1.geojson', './data/tour.v1.json',
];
const shellUrls = new Set(shell.map(file => new URL(file, self.registration.scope).href));
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(shell);
    const manifest = await cache.match(new URL('./data/places.v1.json', self.registration.scope));
    const { places } = await manifest.json();
    await cache.addAll(places.filter(place => place.photo).map(place => './data/' + place.photo.file));
  })());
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
