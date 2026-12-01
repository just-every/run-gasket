const cacheName = 'gasket-offline-shell-v3';
const shell = ['/offline-work.html', '/offline-work.js', '/rer-theme.css', '/gasket.css'];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(shell);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('gasket-offline-shell-') && key !== cacheName) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  // Only the public shell is cached. Auth, API and work pages always go to the network.
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || !shell.includes(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    let response;
    try {
      const fresh = await fetch(url.pathname, { credentials: 'omit', cache: 'no-cache', signal: AbortSignal.timeout(3000) });
      if (fresh.ok) {
        response = fresh;
        await cache.put(url.pathname, fresh.clone());
      }
    } catch { /* The installed public shell can open without a connection. */ }
    response ??= await cache.match(url.pathname);
    if (!response) return Response.error();
    // Cloudflare may resolve .html through its pretty URL. A navigation cannot
    // use that redirected fetch response directly from the service worker.
    return new Response(response.body, { status: response.status, headers: response.headers });
  })());
});
