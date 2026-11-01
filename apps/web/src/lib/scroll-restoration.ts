/**
 * Scroll position across in-app navigation. The app uses a declarative
 * <BrowserRouter>, where React Router's <ScrollRestoration> is not available,
 * and the browser leaves the window where it was on a pushState — so a new
 * page opened at the previous page's position whenever it was tall enough to
 * keep it. The rules, in one place for every route:
 * - a new page (another pathname) opens at the top, or at its #hash element;
 * - the same page with another query (a tab, a filter, a period) keeps its
 *   position; another #hash on it scrolls to that element;
 * - Back / Forward (and a reload) return to where that entry was left, once
 *   the page is tall enough again (pages load lazily).
 * The window is the page's only scroller: the shell remounts <main> per
 * pathname, so scrollers inside a page start at the top anyway; the sidebar
 * and the guide's contents are navigation and keep their own position.
 */

export type NavigationKind = 'PUSH' | 'REPLACE' | 'POP';

export interface ScrollLocation {
  key: string;
  pathname: string;
  search: string;
  hash: string;
}

export type ScrollPlan = { kind: 'none' } | { kind: 'top' } | { kind: 'restore'; y: number } | { kind: 'hash'; id: string };

const hashId = (hash: string) => {
  if (hash.length < 2) return null;
  try {
    return decodeURIComponent(hash.slice(1));
  } catch {
    return hash.slice(1);
  }
};

/**
 * One history entry. The key alone is not enough: a plain <a href="#x"> (the
 * public pages' header) and every fresh load leave entries keyed "default".
 */
export const entryOf = (l: ScrollLocation) => `${l.key}|${l.pathname}${l.search}${l.hash}`;
const sameEntry = (a: ScrollLocation, b: ScrollLocation) => entryOf(a) === entryOf(b);

/**
 * What to do on arriving at `next`. `saved` is the position `next`'s history
 * entry was left at (only used for Back / Forward and a reload).
 */
export function planScroll(prev: ScrollLocation | null, next: ScrollLocation, kind: NavigationKind, saved: number | undefined): ScrollPlan {
  const id = hashId(next.hash);
  // First render (a fresh load or a reload): the saved position of a reloaded entry, else the #hash.
  if (!prev) return saved !== undefined ? { kind: 'restore', y: saved } : id ? { kind: 'hash', id } : { kind: 'none' };
  if (sameEntry(prev, next)) return { kind: 'none' };
  if (kind === 'POP') return saved !== undefined ? { kind: 'restore', y: saved } : id ? { kind: 'hash', id } : { kind: 'top' };
  const samePage = prev.pathname === next.pathname;
  if (id && (!samePage || prev.hash !== next.hash)) return { kind: 'hash', id };
  return samePage ? { kind: 'none' } : { kind: 'top' };
}

// ---------------------------------------------------------------- saved positions

/** History entries remembered (the oldest are dropped). */
export const MAX_POSITIONS = 100;

/** Positions per history entry; `saved` / `save` keep them for the tab's session (so a reload returns to the same place). */
export class ScrollPositions {
  private readonly map = new Map<string, number>();

  constructor(
    saved: unknown,
    private readonly save: (positions: Record<string, number>) => void,
  ) {
    if (saved && typeof saved === 'object') {
      for (const [k, v] of Object.entries(saved)) if (typeof v === 'number' && Number.isFinite(v) && v >= 0) this.map.set(k, v);
    }
  }

  get(key: string): number | undefined {
    return this.map.get(key);
  }

  set(key: string, y: number): void {
    this.map.delete(key);
    this.map.set(key, Math.max(0, Math.round(y)));
    while (this.map.size > MAX_POSITIONS) this.map.delete(this.map.keys().next().value!);
  }

  persist(): void {
    this.save(Object.fromEntries(this.map));
  }
}

// ---------------------------------------------------------------- applying a plan

export interface ScrollEnv {
  scrollTo(y: number): void;
  /** The furthest the window can scroll right now. */
  maxScroll(): number;
  /** The element's top in the document, or null while it does not exist. */
  elementTop(id: string): number | null;
  scrollToElement(id: string): void;
  now(): number;
  frame(fn: () => void): number;
  cancelFrame(handle: number): void;
  /** Calls `fn` on the user's own scrolling (wheel, touch, keys, pointer); returns the unsubscribe. */
  onUserScroll(fn: () => void): () => void;
}

/** How long a restore or a #hash waits for a lazily loaded page to grow or settle. */
export const SETTLE_MS = 2500;
/** A #hash target that has not moved for this long is in place. */
const STABLE_MS = 300;

/**
 * Apply a plan. Restoring waits until the page is tall enough for the saved
 * position; a #hash waits for its element and follows it while the content
 * above it loads. Both stop at the user's own scrolling, after SETTLE_MS, or
 * when the returned cancel is called (the next navigation).
 */
export function applyScroll(plan: ScrollPlan, env: ScrollEnv): () => void {
  if (plan.kind === 'none') return () => {};
  if (plan.kind === 'top') {
    env.scrollTo(0);
    return () => {};
  }
  const start = env.now();
  let handle: number | null = null;
  let lastTop: number | null = null;
  let stableSince = start;
  let done = false;
  const stop = () => {
    done = true;
    if (handle !== null) env.cancelFrame(handle);
    handle = null;
    unsubscribe();
  };
  const unsubscribe = env.onUserScroll(stop);
  const step = () => {
    handle = null;
    if (done) return;
    const t = env.now();
    if (plan.kind === 'restore') {
      env.scrollTo(Math.min(plan.y, env.maxScroll()));
      if (env.maxScroll() >= plan.y || t - start >= SETTLE_MS) return stop();
    } else {
      const top = env.elementTop(plan.id);
      if (top !== null && top !== lastTop) {
        env.scrollToElement(plan.id);
        lastTop = top;
        stableSince = t;
      }
      if ((top !== null && t - stableSince >= STABLE_MS) || t - start >= SETTLE_MS) return stop();
    }
    handle = env.frame(step);
  };
  step();
  return stop;
}

/** The browser's window and document as a ScrollEnv. */
export function browserScrollEnv(): ScrollEnv {
  const root = () => document.scrollingElement ?? document.documentElement;
  return {
    scrollTo: (y) => window.scrollTo({ top: y, left: 0, behavior: 'instant' }),
    maxScroll: () => Math.max(0, root().scrollHeight - window.innerHeight),
    elementTop: (id) => {
      const el = document.getElementById(id);
      return el ? Math.round(el.getBoundingClientRect().top + window.scrollY) : null;
    },
    scrollToElement: (id) => document.getElementById(id)?.scrollIntoView({ block: 'start' }),
    now: () => performance.now(),
    frame: (fn) => requestAnimationFrame(fn),
    cancelFrame: (h) => cancelAnimationFrame(h),
    onUserScroll: (fn) => {
      const events = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;
      events.forEach((e) => window.addEventListener(e, fn, { passive: true }));
      return () => events.forEach((e) => window.removeEventListener(e, fn));
    },
  };
}
