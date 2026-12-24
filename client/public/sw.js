const SHELL_CACHE = 'krikbuzz-shell-v1';
const SCORECARD_CACHE = 'krikbuzz-scorecard-v1';
const SHELL_ASSETS = ['/', '/index.html', '/manifest.webmanifest', '/icon-192.svg', '/icon-512.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== SHELL_CACHE && key !== SCORECARD_CACHE)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

function isPublicScorecardRequest(url, request) {
  if (request.method !== 'GET') return false;
  if (request.headers.get('Authorization')) return false;
  // Strictly cache ONLY public match list and public match scorecard metadata.
  if (url.pathname === '/api/matches') return true;
  if (/^\/api\/matches\/[^/]+$/.test(url.pathname)) return true;
  return false;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (url.origin !== self.location.origin) return;
  // Never intercept WebSockets or authenticated / mutating / private API routes.
  if (url.pathname.startsWith('/ws')) return;

  if (url.pathname.startsWith('/api/')) {
    if (!isPublicScorecardRequest(url, request)) return;

    // Network-first for public scorecard so online users see fresh data, offline users get last snapshot.
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(SCORECARD_CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => caches.match(request))
    );
    return;
  }

  // App shell & static assets: cache-first with network update for hashed bundles.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put('/index.html', copy));
          }
          return response;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(
      (cached) =>
        cached ||
        fetch(request).then((response) => {
          if (response.ok && request.method === 'GET') {
            const copy = response.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
    )
  );
});
