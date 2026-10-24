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
 * Signing out / switching accounts: the page sends {type: "clear-private"};
 * every cache except the public shell and fonts is deleted (there should be
 * none — this is a safety net) and notifications still on screen are closed.
 *
 * Push: pushes carry no payload. The worker asks the API (with the current
 * session) how many notifications are unread and shows a generic notice —
 * never amounts or other financial text on a lock screen.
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

/** Only plain successful same-origin responses that allow storing may be cached. */
function cacheable(response) {
  return response.ok && response.type === 'basic' && !/no-store|private/i.test(response.headers.get('Cache-Control') || '') && !response.headers.has('Set-Cookie');
}

/** Hashed build files never change: serve from cache, fill it on a miss. */
async function cacheFirst(request, cacheName) {
  const cached = await caches.match(request, { cacheName });
  if (cached) return cached;
  const response = await fetch(request);
  if (cacheable(response)) {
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

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'clear-private') return;
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== SHELL_CACHE && k !== FONT_CACHE).map((k) => caches.delete(k)));
      const shown = await self.registration.getNotifications();
      shown.forEach((n) => n.close());
      event.ports?.[0]?.postMessage({ cleared: true });
    })(),
  );
});

const GENERIC = { title: 'مالي', body: 'لديك إشعارات جديدة. افتح التطبيق للاطلاع عليها.', lang: 'ar' };

/** The device notification in the account's language (from the summary; Arabic when unknown). */
function noticeText(count, lang) {
  if (lang === 'en') {
    return { title: 'Mali', body: count === 1 ? 'You have a new notification. Open the app to see it.' : `You have ${count} new notifications. Open the app to see them.`, lang: 'en' };
  }
  return { title: 'مالي', body: count === 1 ? 'لديك إشعار جديد. افتح التطبيق للاطلاع عليه.' : `لديك ${count} إشعارات جديدة. افتح التطبيق للاطلاع عليها.`, lang: 'ar' };
}

/** What to show for a push: only a count, fetched with the device's own session. */
async function pushNotice() {
  try {
    const res = await fetch('/api/notifications/summary', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return GENERIC;
    const data = (await res.json())?.data;
    const count = data?.unreadCount;
    if (!Number.isInteger(count) || count <= 0) return null;
    return noticeText(count, data?.language);
  } catch {
    return GENERIC;
  }
}

self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      const notice = await pushNotice();
      if (!notice) return;
      await self.registration.showNotification(notice.title, {
        body: notice.body,
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
        lang: notice.lang,
        dir: notice.lang === 'en' ? 'ltr' : 'rtl',
        tag: 'pfm-notifications',
        data: { url: '/notifications' },
      });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url === '/notifications' ? '/notifications' : '/app';
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const existing = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (existing) {
        await existing.focus();
        if ('navigate' in existing) await existing.navigate(url).catch(() => undefined);
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});
