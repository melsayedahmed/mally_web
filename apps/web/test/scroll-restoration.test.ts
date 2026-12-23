/**
 * Scroll position on in-app navigation (lib/scroll-restoration): a new page
 * opens at the top or at its #hash, the same page with another query keeps
 * its place, Back / Forward and a reload return to where the entry was left
 * (once a lazily loaded page is tall enough), and the user's own scrolling
 * always wins. Behaviour in a real browser (every route, phone and desktop,
 * RTL and LTR) is checked against the running app.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAX_POSITIONS, SETTLE_MS, type ScrollEnv, type ScrollLocation, ScrollPositions, applyScroll, planScroll } from '../src/lib/scroll-restoration';

const at = (pathname: string, key: string, search = '', hash = ''): ScrollLocation => ({ key, pathname, search, hash });

describe('what a navigation does to the scroll position', () => {
  it('a new page opens at the top — every route, nested pages and settings sections alike', () => {
    expect(planScroll(at('/income', 'a'), at('/expenses', 'b'), 'PUSH', undefined)).toEqual({ kind: 'top' });
    expect(planScroll(at('/settings/wallets', 'a'), at('/settings/preferences', 'b'), 'PUSH', undefined)).toEqual({ kind: 'top' });
    expect(planScroll(at('/investments', 'a'), at('/investments/12', 'b'), 'PUSH', undefined)).toEqual({ kind: 'top' });
    expect(planScroll(at('/guide/income', 'a'), at('/guide/expenses', 'b'), 'PUSH', undefined)).toEqual({ kind: 'top' });
    // A redirect (replace) to another page too, and a position saved for the new entry is ignored on a push.
    expect(planScroll(at('/app/wallets', 'a'), at('/wallets', 'b'), 'REPLACE', 900)).toEqual({ kind: 'top' });
  });

  it('a link with a #hash lands on its element, decoded', () => {
    expect(planScroll(at('/app', 'a'), at('/settings/preferences', 'b', '', '#exchange-rates'), 'PUSH', undefined)).toEqual({ kind: 'hash', id: 'exchange-rates' });
    expect(planScroll(at('/', 'a'), at('/', 'b', '', '#features'), 'PUSH', undefined)).toEqual({ kind: 'hash', id: 'features' });
    expect(planScroll(at('/guide', 'a'), at('/guide', 'b', '', '#cat-%D8%A7'), 'PUSH', undefined)).toEqual({ kind: 'hash', id: 'cat-ا' });
    expect(planScroll(at('/guide', 'a'), at('/guide', 'b', '', '#%E0%A4%A'), 'PUSH', undefined)).toEqual({ kind: 'hash', id: '%E0%A4%A' });
  });

  it('the same page keeps its position: tabs, filters and periods in the query, or the same #hash', () => {
    expect(planScroll(at('/investments', 'a', '?tab=holdings'), at('/investments', 'b', '?tab=journal'), 'PUSH', undefined)).toEqual({ kind: 'none' });
    expect(planScroll(at('/income', 'a', '?month=9'), at('/income', 'b', '?month=10'), 'REPLACE', undefined)).toEqual({ kind: 'none' });
    expect(planScroll(at('/guide', 'a', '', '#x'), at('/guide', 'b', '?q=1', '#x'), 'PUSH', undefined)).toEqual({ kind: 'none' });
    expect(planScroll(at('/guide', 'a', '', '#x'), at('/guide', 'b'), 'PUSH', undefined)).toEqual({ kind: 'none' });
    // The same entry rendered again: nothing.
    expect(planScroll(at('/income', 'a'), at('/income', 'a'), 'POP', 500)).toEqual({ kind: 'none' });
  });

  it('a plain #hash link (no router key of its own) is still a new entry: its element, and Back returns', () => {
    expect(planScroll(at('/', 'default'), at('/', 'default', '', '#features'), 'POP', undefined)).toEqual({ kind: 'hash', id: 'features' });
    expect(planScroll(at('/', 'default', '', '#features'), at('/', 'default'), 'POP', 2300)).toEqual({ kind: 'restore', y: 2300 });
  });

  it('Back and Forward return to where the entry was left; never seen: its #hash, else the top', () => {
    expect(planScroll(at('/expenses', 'b'), at('/income', 'a'), 'POP', 1240)).toEqual({ kind: 'restore', y: 1240 });
    expect(planScroll(at('/expenses', 'b'), at('/income', 'a'), 'POP', 0)).toEqual({ kind: 'restore', y: 0 });
    expect(planScroll(at('/expenses', 'b'), at('/guide', 'a', '', '#faq'), 'POP', undefined)).toEqual({ kind: 'hash', id: 'faq' });
    expect(planScroll(at('/expenses', 'b'), at('/income', 'a'), 'POP', undefined)).toEqual({ kind: 'top' });
  });

  it('a fresh load: a reloaded entry returns to its position, a #hash to its element, otherwise the browser start', () => {
    expect(planScroll(null, at('/income', 'default'), 'POP', 640)).toEqual({ kind: 'restore', y: 640 });
    expect(planScroll(null, at('/settings/preferences', 'default', '', '#exchange-rates'), 'POP', undefined)).toEqual({ kind: 'hash', id: 'exchange-rates' });
    expect(planScroll(null, at('/income', 'default'), 'POP', undefined)).toEqual({ kind: 'none' });
  });
});

describe('saved positions', () => {
  it('keeps one rounded, non-negative position per entry and drops the oldest past the limit', () => {
    const written: Record<string, number>[] = [];
    const p = new ScrollPositions(null, (v) => written.push(v));
    p.set('a', 120.6);
    p.set('b', -5);
    expect([p.get('a'), p.get('b'), p.get('c')]).toEqual([121, 0, undefined]);
    for (let i = 0; i < MAX_POSITIONS + 5; i++) p.set(`k${i}`, i);
    expect(p.get('a')).toBeUndefined();
    expect(p.get(`k${MAX_POSITIONS + 4}`)).toBe(MAX_POSITIONS + 4);
    p.persist();
    expect(Object.keys(written[0]!)).toHaveLength(MAX_POSITIONS);
  });

  it('reads back what was saved (a reload) and ignores anything malformed', () => {
    const p = new ScrollPositions({ a: 300, b: 'x', c: -1, d: Number.NaN }, () => {});
    expect([p.get('a'), p.get('b'), p.get('c'), p.get('d')]).toEqual([300, undefined, undefined, undefined]);
    expect(new ScrollPositions('garbage', () => {}).get('a')).toBeUndefined();
  });
});

/** A window whose page grows over time (a lazily loaded page) and an element that moves while content above it loads. */
function fakeWindow(opts: { height: (t: number) => number; viewport?: number; elementTop?: (t: number) => number | null }) {
  let t = 0;
  let y = 0;
  const frames: (() => void)[] = [];
  const userListeners = new Set<() => void>();
  const log: string[] = [];
  const env: ScrollEnv = {
    scrollTo: (v) => {
      y = v;
      log.push(`to ${v}`);
    },
    maxScroll: () => Math.max(0, opts.height(t) - (opts.viewport ?? 800)),
    elementTop: () => opts.elementTop?.(t) ?? null,
    scrollToElement: (id) => {
      y = opts.elementTop!(t)!;
      log.push(`to #${id} ${y}`);
    },
    now: () => t,
    frame: (fn) => frames.push(fn),
    cancelFrame: () => {
      frames.length = 0;
    },
    onUserScroll: (fn) => {
      userListeners.add(fn);
      return () => userListeners.delete(fn);
    },
  };
  return {
    env,
    log,
    y: () => y,
    pending: () => frames.length,
    listening: () => userListeners.size,
    /** Run animation frames, `ms` apart, until none is requested or `max` ran. */
    run(ms = 16, max = 1000) {
      for (let i = 0; i < max && frames.length; i++) {
        t += ms;
        frames.shift()!();
      }
    },
    userScrolls: () => [...userListeners].forEach((l) => l()),
  };
}

describe('applying the plan in the page', () => {
  it('top: straight to the top, nothing left running', () => {
    const w = fakeWindow({ height: () => 3000 });
    applyScroll({ kind: 'top' }, w.env);
    expect(w.log).toEqual(['to 0']);
    expect(w.pending()).toBe(0);
    expect(w.listening()).toBe(0);
  });

  it('restore: waits until a lazily loaded page is tall enough, then stays there', () => {
    // Skeleton (900px) until 200ms, then the full page (4000px).
    const w = fakeWindow({ height: (t) => (t < 200 ? 900 : 4000) });
    applyScroll({ kind: 'restore', y: 2500 }, w.env);
    expect(w.y()).toBe(100);
    w.run();
    expect(w.y()).toBe(2500);
    expect(w.pending()).toBe(0);
    expect(w.listening()).toBe(0);
  });

  it('restore: gives up after the settle time on a page that never grows (it ends as far down as it can)', () => {
    const w = fakeWindow({ height: () => 1000 });
    applyScroll({ kind: 'restore', y: 2500 }, w.env);
    w.run();
    expect(w.y()).toBe(200);
    expect(w.pending()).toBe(0);
    expect(w.log.length).toBeLessThanOrEqual(SETTLE_MS / 16 + 2);
  });

  it('the user scrolling first wins: restoring stops at once', () => {
    const w = fakeWindow({ height: (t) => (t < 500 ? 900 : 4000) });
    applyScroll({ kind: 'restore', y: 2500 }, w.env);
    w.run(16, 3);
    w.userScrolls();
    w.run();
    expect(w.y()).toBe(100);
    expect(w.pending()).toBe(0);
    expect(w.listening()).toBe(0);
  });

  it('the next navigation cancels a restore still waiting', () => {
    const w = fakeWindow({ height: () => 900 });
    const cancel = applyScroll({ kind: 'restore', y: 2500 }, w.env);
    cancel();
    expect(w.pending()).toBe(0);
    expect(w.listening()).toBe(0);
  });

  it('#hash: waits for the element, follows it while the content above loads, then stops', () => {
    // The element appears at 100ms, moves when the content above it loads at 300ms, then stays.
    const w = fakeWindow({ height: () => 5000, elementTop: (t) => (t < 100 ? null : t < 300 ? 600 : 1400) });
    applyScroll({ kind: 'hash', id: 'exchange-rates' }, w.env);
    w.run();
    expect(w.log).toEqual(['to #exchange-rates 600', 'to #exchange-rates 1400']);
    expect(w.y()).toBe(1400);
    expect(w.pending()).toBe(0);
    expect(w.listening()).toBe(0);
  });

  it('#hash: an element that never appears leaves the position alone', () => {
    const w = fakeWindow({ height: () => 5000, elementTop: () => null });
    applyScroll({ kind: 'hash', id: 'missing' }, w.env);
    w.run();
    expect(w.log).toEqual([]);
    expect(w.pending()).toBe(0);
  });

  it('none: does nothing', () => {
    const w = fakeWindow({ height: () => 5000 });
    applyScroll({ kind: 'none' }, w.env);
    expect(w.log).toEqual([]);
    expect(w.listening()).toBe(0);
  });
});

describe('one place for every route', () => {
  const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');

  it('is mounted once beside the routes, and the browser’s own restoration is turned off', () => {
    // Outside the pages' Suspense: a page loading for the first time never unmounts it.
    expect(src('App.tsx')).toMatch(/<ScrollManager \/>\s*<Suspense fallback=\{<Spinner \/>\}>\s*<Routes>/);
    expect(src('components/layout/ScrollManager.tsx')).toContain("scrollRestoration = 'manual'");
  });

  it('no page scrolls on navigation by itself', () => {
    for (const p of ['pages/LandingPage.tsx', 'pages/GuidePage.tsx', 'features/landing/chrome.tsx', 'features/settings/PreferencesSection.tsx']) {
      expect(src(p), p).not.toMatch(/window\.scrollTo|useHashScroll|getElementById\('exchange-rates'\)/);
    }
  });
});
