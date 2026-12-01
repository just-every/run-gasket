// Only the generic shell and its public assets go in Cache Storage. Work and
// identity data stay in the page's scoped IndexedDB store.
const CACHE = 'gasket-offline-work-v1';
const SHELL = '/app/work/offline';
const ASSETS = [
  '/offline-work.js', '/workspace-forms.js', '/gasket.css', '/rer-theme.css', '/fonts/fonts.css',
  '/fonts/inter/inter-variable-latin.woff2',
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const shell = await fetch(SHELL, { cache: 'reload', redirect: 'error' });
    if (!shell.ok || shell.headers.get('x-gasket-offline-shell') !== '1') {
      throw new Error('Offline checklist shell unavailable');
    }
    const cache = await caches.open(CACHE);
    await cache.addAll(ASSETS.map(path => new Request(path, { cache: 'reload' })));
    await cache.put(SHELL, shell);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('gasket-offline-work-') && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate' && /^\/app\/work\/[\w-]+$/.test(url.pathname)) {
    event.respondWith(fetch(request, { signal: AbortSignal.timeout(15_000) }).catch(async () => {
      const shell = await (await caches.open(CACHE)).match(SHELL);
      if (!shell) return Response.error();
      // Return a fresh response so the document keeps the requested job URL.
      return new Response(shell.body, { headers: shell.headers });
    }));
  } else if (ASSETS.includes(url.pathname)) {
    event.respondWith(fetch(request).catch(async () =>
      (await (await caches.open(CACHE)).match(url.pathname)) ?? Response.error()));
  }
});
