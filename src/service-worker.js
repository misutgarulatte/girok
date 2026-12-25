// Keeps the app itself on the device, so notes open without a connection. The build fills in the two names below.
const cacheName = 'girok-__VERSION__'
const files = __FILES__

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName)
    .then(cache => cache.addAll(files.map(file => new Request(file, { cache: 'reload' }))))
    .then(() => self.skipWaiting()))
})

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(names => Promise.all(names.filter(name => name.startsWith('girok-') && name !== cacheName).map(name => caches.delete(name))))
    .then(() => self.clients.claim()))
})

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return
  // The query can vary, but the address is always the app's own.
  const isApp = event.request.mode === 'navigate' && url.pathname === new URL('./', location).pathname
  const cached = caches.match(isApp ? './' : event.request)
  event.respondWith(cached.then(response => response ?? fetch(event.request)))
})
