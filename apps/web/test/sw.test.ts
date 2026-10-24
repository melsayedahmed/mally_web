/**
 * The service worker, run in a simulated worker scope: it must never store or
 * answer API requests, cache only public build files, fall back to the shell
 * offline, wipe everything private on request, and show only a generic count
 * for pushes.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ORIGIN = 'https://app.example';
const PRECACHE = ['/index.html', '/manifest.webmanifest', '/theme-init.js', '/assets/index-abc.js'];
const SOURCE = readFileSync(fileURLToPath(new URL('../sw/sw.js', import.meta.url)), 'utf8')
  .replace('const VERSION = __VERSION__;', "const VERSION = 'v2';")
  .replace('const PRECACHE = __PRECACHE__;', `const PRECACHE = ${JSON.stringify(PRECACHE)};`);

type Handler = (event: Record<string, unknown>) => void;
const pathOf = (r: unknown) => new URL(typeof r === 'string' ? r : (r as { url: string }).url, ORIGIN).pathname;

function worker(fetchImpl: (input: unknown, init?: unknown) => Promise<Response>) {
  const listeners: Record<string, Handler> = {};
  const store = new Map<string, Map<string, Response>>();
  const bucket = (name: string) => store.get(name) ?? store.set(name, new Map()).get(name)!;
  const shown: { title: string; body: string; closed: boolean; close: () => void }[] = [];
  const opened: string[] = [];
  const windows: { url: string; focused: boolean; navigatedTo?: string; focus: () => Promise<void>; navigate: (u: string) => Promise<void> }[] = [];
  const caches = {
    open: async (name: string) => ({
      addAll: async (reqs: unknown[]) => reqs.forEach((r) => bucket(name).set(pathOf(r), new Response(`cached ${pathOf(r)}`))),
      put: async (req: unknown, res: Response) => void bucket(name).set(pathOf(req), res),
      match: async (req: unknown) => bucket(name).get(pathOf(req)),
    }),
    match: async (req: unknown, opts?: { cacheName?: string }) => (opts?.cacheName ? store.get(opts.cacheName)?.get(pathOf(req)) : undefined),
    keys: async () => [...store.keys()],
    delete: async (name: string) => store.delete(name),
  };
  class FakeRequest {
    url: string;
    constructor(url: string, init: object = {}) {
      this.url = new URL(url, ORIGIN).href;
      Object.assign(this, init);
    }
  }
  const self = {
    addEventListener: (type: string, fn: Handler) => (listeners[type] = fn),
    location: new URL(ORIGIN),
    skipWaiting: async () => undefined,
    registration: {
      navigationPreload: null,
      getNotifications: async () => shown.filter((n) => !n.closed),
      showNotification: async (title: string, opts: { body: string }) => {
        const n = { title, body: opts.body, closed: false, close: () => (n.closed = true) };
        shown.push(n);
      },
    },
    clients: {
      claim: async () => undefined,
      matchAll: async () => windows,
      openWindow: async (url: string) => void opened.push(url),
    },
  };
  new Function('self', 'caches', 'fetch', 'Request', SOURCE)(self, caches, fetchImpl, FakeRequest);

  /** Dispatch an event; resolve with what the worker answered (or undefined if it let the browser handle it). */
  async function dispatch(type: string, init: Record<string, unknown>) {
    let responded: Promise<Response> | undefined;
    const waits: Promise<unknown>[] = [];
    listeners[type]!({ ...init, respondWith: (p: Promise<Response>) => (responded = p), waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
    return responded ? await responded : undefined;
  }
  const request = (path: string, extra: object = {}) => ({ request: { method: 'GET', url: ORIGIN + path, mode: 'cors', ...extra }, preloadResponse: Promise.resolve(undefined) });
  return { dispatch, request, store, shown, opened, windows };
}

const networkDown = async () => {
  throw new TypeError('Failed to fetch');
};

describe('service worker', () => {
  it('never answers or caches API requests (data and sign-in always go to the network)', async () => {
    const w = worker(async () => new Response('{}'));
    for (const path of ['/api/wallets', '/api/auth/session', '/api', '/api/ai/ask']) {
      expect(await w.dispatch('fetch', w.request(path))).toBeUndefined();
      expect(await w.dispatch('fetch', w.request(path, { mode: 'navigate' }))).toBeUndefined();
    }
    expect(await w.dispatch('fetch', w.request('/expenses', { method: 'POST' }))).toBeUndefined();
    expect(w.store.size).toBe(0);
  });

  it('install precaches only the public app shell; activate removes old versions but keeps fonts', async () => {
    const w = worker(async () => new Response(''));
    w.store.set('pfm-shell-v1', new Map());
    w.store.set('pfm-fonts', new Map());
    await w.dispatch('install', {});
    expect([...w.store.get('pfm-shell-v2')!.keys()].sort()).toEqual([...PRECACHE].sort());
    await w.dispatch('activate', {});
    expect([...w.store.keys()].sort()).toEqual(['pfm-fonts', 'pfm-shell-v2']);
  });

  it('pages: network first, never stored; the cached shell only when offline', async () => {
    const online = worker(async () => new Response('fresh page'));
    await online.dispatch('install', {});
    const page = await online.dispatch('fetch', online.request('/wallets', { mode: 'navigate' }));
    expect(await page!.text()).toBe('fresh page');
    expect(online.store.get('pfm-shell-v2')!.has('/wallets')).toBe(false);

    const offline = worker(networkDown);
    await offline.dispatch('install', {}).catch(() => undefined);
    offline.store.set('pfm-shell-v2', new Map([['/index.html', new Response('shell')]]));
    const fallback = await offline.dispatch('fetch', offline.request('/wallets', { mode: 'navigate' }));
    expect(await fallback!.text()).toBe('shell');
  });

  it('build files are cached only when the response is public and successful', async () => {
    const responses: Record<string, () => Response> = {
      '/assets/ok.js': () => new Response('ok', { status: 200 }),
      '/assets/nostore.js': () => new Response('x', { status: 200, headers: { 'Cache-Control': 'no-store' } }),
      '/assets/private.js': () => new Response('x', { status: 200, headers: { 'Cache-Control': 'private, max-age=60' } }),
      '/assets/missing.js': () => new Response('x', { status: 404 }),
    };
    // Response.type is "default" for constructed responses; a same-origin fetch gives "basic".
    const basic = (r: Response) => Object.defineProperty(r, 'type', { value: 'basic' });
    const w = worker(async (req) => basic(responses[pathOf(req)]!()));
    for (const path of Object.keys(responses)) await w.dispatch('fetch', w.request(path));
    expect([...(w.store.get('pfm-shell-v2')?.keys() ?? [])]).toEqual(['/assets/ok.js']);
  });

  it('“clear-private” deletes every cache except the public shell and fonts and closes notifications', async () => {
    const w = worker(async () => new Response(''));
    for (const name of ['pfm-shell-v2', 'pfm-fonts', 'pfm-shell-v1', 'leftover-data']) w.store.set(name, new Map());
    await w.dispatch('push', { data: null }).catch(() => undefined);
    w.shown.push({ title: 'مالي', body: 'old', closed: false, close() { this.closed = true; } });
    let replied: unknown;
    await w.dispatch('message', { data: { type: 'clear-private' }, ports: [{ postMessage: (m: unknown) => (replied = m) }] });
    expect([...w.store.keys()].sort()).toEqual(['pfm-fonts', 'pfm-shell-v2']);
    expect(w.shown.every((n) => n.closed)).toBe(true);
    expect(replied).toEqual({ cleared: true });
    // Other messages are ignored.
    await w.dispatch('message', { data: { type: 'something-else' } });
  });

  it('push shows only a count fetched with the device’s session — never notification text', async () => {
    const summary = { data: { unreadCount: 3, latest: [{ title: 'تم تسجيل الإيجار', message: 'إيجار 7,500.00 ج.م' }] } };
    const w = worker(async (input) => {
      expect(pathOf(input)).toBe('/api/notifications/summary');
      return new Response(JSON.stringify(summary), { status: 200 });
    });
    await w.dispatch('push', {});
    expect(w.shown).toHaveLength(1);
    expect(w.shown[0]!.body).toContain('3');
    expect(JSON.stringify(w.shown)).not.toMatch(/7,500|إيجار/);

    const nothing = worker(async () => new Response(JSON.stringify({ data: { unreadCount: 0, latest: [] } })));
    await nothing.dispatch('push', {});
    expect(nothing.shown).toHaveLength(0);

    const signedOut = worker(async () => new Response('{}', { status: 401 }));
    await signedOut.dispatch('push', {});
    expect(signedOut.shown[0]!.body).toContain('لديك إشعارات جديدة');
  });

  it('tapping a notification opens the notifications page (focusing an open window if any)', async () => {
    const w = worker(async () => new Response(''));
    const note = { data: { url: '/notifications' }, close: () => undefined };
    await w.dispatch('notificationclick', { notification: note });
    expect(w.opened).toEqual(['/notifications']);

    const open = worker(async () => new Response(''));
    const win = { url: `${ORIGIN}/wallets`, focused: false, navigatedTo: undefined as string | undefined, focus: async () => void (win.focused = true), navigate: async (u: string) => void (win.navigatedTo = u) };
    open.windows.push(win);
    await open.dispatch('notificationclick', { notification: { data: { url: 'https://evil.example' }, close: () => undefined } });
    expect(win.focused).toBe(true);
    expect(win.navigatedTo).toBe('/app');
  });
});
