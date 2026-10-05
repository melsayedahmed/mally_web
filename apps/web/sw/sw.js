/**
 * Service worker for «مالي». Built by vite.config.ts on every production build:
 * __VERSION__ and __PRECACHE__ are replaced, so each deploy is a new worker.
 *
 * What it caches — only the app's code, never anyone's data:
 * - The app shell (index.html, JS, CSS, icons) so the installed app starts fast
 *   and still opens offline. These files contain no financial information.
 * - Google Fonts (public files).
 *
 * What it never touches:
 * - /api/* (transactions, balances, reports, sign-in). Requests go straight to
 *   the network; nothing is stored, so balances can never be stale.
 *
 * Updates: pages are fetched network-first, so every launch gets the latest
 * deployed HTML (and with it the latest hashed JS/CSS). A new worker activates
 * immediately and deletes the previous version's cache.
 */
const VERSION = __VERSION__;
const PRECACHE = __PRECACHE__;
const SHELL_CACHE = `pfm-shell-${VERSION}`;
const FONT_CACHE = 'pfm-fonts';
const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith('pfm-') && k !== SHELL_CACHE && k !== FONT_CACHE).map((k) => caches.delete(k)));
      if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
      await self.clients.claim();
    })(),
  );
});

/** Network first; the cached shell only when offline. Pages are never written to the cache here. */
async function handleNavigation(event) {
  try {
    const preloaded = await event.preloadResponse;
    return preloaded || (await fetch(event.request));
  } catch {
    const shell = await caches.match('/index.html', { cacheName: SHELL_CACHE });
    return shell || Response.error();
  }
}

/** Hashed build files never change: serve from cache, fill it on a miss. */
async function cacheFirst(request, cacheName) {
  const cached = await caches.match(request, { cacheName });
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) {
    const cache = await caches.open(cacheName);
    await cache.put(request, response.clone());
  }
  return response;
}

/** Fonts: answer from cache at once, refresh in the background. */
async function staleWhileRevalidate(event) {
  const cache = await caches.open(FONT_CACHE);
  const cached = await cache.match(event.request);
  const refresh = fetch(event.request)
    .then((response) => {
      if (response.ok || response.type === 'opaque') return cache.put(event.request, response.clone()).then(() => response);
      return response;
    })
    .catch(() => cached);
  if (cached) {
    event.waitUntil(refresh);
    return cached;
  }
  return refresh;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  if (url.origin === self.location.origin) {
    // Financial data and sign-in: always the network, never cached.
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return;
    if (request.mode === 'navigate') {
      event.respondWith(handleNavigation(event));
      return;
    }
    if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/') || PRECACHE.includes(url.pathname)) {
      event.respondWith(cacheFirst(request, SHELL_CACHE));
    }
    return;
  }

  if (FONT_HOSTS.includes(url.hostname)) event.respondWith(staleWhileRevalidate(event));
});
