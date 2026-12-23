/**
 * Phones and tablets: where Back goes. One hierarchy for the header's back
 * button, Android's back and the browser's, because all three walk the same
 * history:
 *
 *   الرئيسية (level 0)
 *   └ a bottom tab — العمليات, المحافظ — or «المزيد» (level 1, always right above الرئيسية)
 *     └ a page opened from it (level 2) └ a page opened from that (level 3)…
 *
 * «المزيد» is a history entry of its own (الرئيسية's address with a flag in its
 * state), so Back from any page opened there shows «المزيد» again, and Back from
 * «المزيد» or a tab shows الرئيسية. Pages opened inside the app keep their real
 * origin: Back is the browser's own step back. Each entry's level is written into
 * the browser's own history state (replaceState: no navigation; the route state,
 * address and key stay as they were).
 *
 * A page opened directly (a link, a notification, a bookmark, a refresh) has no
 * history under it. The header's back then builds the way up it would have had —
 * الرئيسية, its tab or «المزيد», then the sections above it in its address
 * (/investments/intelligence/stocks/5 → /investments → /investments/intelligence) —
 * and shows its nearest section; Back keeps going up from there, the same with
 * Android's back. Nothing is decided per page: the sections are the app's routes.
 */
import { useCallback, useLayoutEffect, useRef } from 'react';
import { type Location, useLocation, useNavigate, useNavigationType } from 'react-router';
import { APP_HOME } from '../navigation';

/** The app's own pages (the signed-in routes of App.tsx without an id); test/mobile-history.test.ts keeps the two in step. */
export const APP_SECTIONS: readonly string[] = [
  '/app', '/current-month', '/income', '/expenses', '/settings', '/help', '/notifications', '/activity', '/updates', '/subscription',
  '/referrals', '/import-export', '/progress', '/progress/streak', '/ai-assistant', '/associations', '/budget', '/income-planning', '/payday', '/calendar',
  '/life-events', '/goals', '/gold', '/gold/report', '/certificates', '/assets', '/zakat', '/investments', '/investments/goals', '/investments/market', '/investments/prices', '/investments/watchlist', '/investments/reports', '/investments/calendar',
  '/investments/intelligence', '/investments/intelligence/settings', '/investments/intelligence/scanner', '/investments/intelligence/risk', '/investments/intelligence/performance', '/investments/intelligence/trading',
  '/investments/intelligence/strategy-lab', '/investments/intelligence/news', '/investments/rewards', '/investments/realized',
  '/investments/actions', '/investments/subscriptions', '/investments/clouds', '/reports/monthly', '/reports/annual', '/reports/financial', '/reports/liquidity',
  '/wallets', '/transfers', '/recurring-transactions', '/loans', '/debts', '/credit-cards', '/credit-cards/installments', '/freelance',
  '/freelance/clients', '/freelance/projects', '/freelance/payments', '/freelance/tags', '/admin', '/admin/analytics', '/admin/gamification',
  '/admin/security', '/admin/market', '/admin/sms-templates', '/admin/app-banners', '/admin/system', '/admin/announcements', '/admin/updates', '/admin/billing', '/admin/users',
];
const SECTIONS = new Set(APP_SECTIONS);

/** The sections above a page in its address, outermost first: /investments/intelligence/stocks/5 → [/investments, /investments/intelligence]. */
export function ancestorsOf(pathname: string): string[] {
  const parts = pathname.split('/').filter(Boolean);
  const out: string[] = [];
  for (let i = 1; i < parts.length; i++) {
    const p = `/${parts.slice(0, i).join('/')}`;
    if (SECTIONS.has(p)) out.push(p);
  }
  return out;
}

/** The route-state flag of the «المزيد» entry. */
const MORE = 'mobileMore';
export const MORE_STATE = { [MORE]: true } as const;
export const isMoreState = (state: unknown) => !!state && typeof state === 'object' && (state as Record<string, unknown>)[MORE] === true;

type RawState = { idx?: number; mlvl?: number | null } & Record<string, unknown>;
const raw = (): RawState => (typeof window === 'undefined' ? {} : ((window.history.state ?? {}) as RawState));
const indexHere = () => raw().idx ?? 0;
/** Levels above الرئيسية of the entry on screen; null when unknown (opened directly). */
export const levelHere = (): number | null => {
  const l = raw().mlvl;
  return typeof l === 'number' ? l : null;
};

interface Step {
  to: string;
  state?: unknown;
  replace: boolean;
  level: number;
}
/** The rest of a move made of several steps, each taken once the router is at history position `idx`. */
let queue: { idx: number; steps: Step[]; at: number } | null = null;
/** The level of the next entry, when the move that makes it knows it. */
let forced: number | null | undefined;

/** Keeps every entry's level and takes a move's next step (render once, in the app frame). */
export function useHistoryLevels() {
  const location = useLocation();
  const type = useNavigationType();
  const navigate = useNavigate();
  const prev = useRef<number | null>(null);
  useLayoutEffect(() => {
    const st = raw();
    let level: number | null;
    if (forced !== undefined) {
      level = forced;
      forced = undefined;
    } else if ('mlvl' in st) level = typeof st.mlvl === 'number' ? st.mlvl : null; // Back / Forward to an entry already known
    else if (location.pathname === APP_HOME && !isMoreState(location.state)) level = 0;
    else if (type === 'PUSH') level = prev.current === null ? null : prev.current + 1;
    else if (type === 'REPLACE') level = prev.current;
    else level = null; // the first page of the visit
    if (st.mlvl !== level) window.history.replaceState({ ...st, mlvl: level }, '');
    prev.current = level;

    const q = queue;
    queue = null;
    // Only where the move expected to be, and soon (a move held by "unsaved changes" and then kept is dropped).
    if (!q || Date.now() - q.at > 3000 || st.idx !== q.idx) return;
    const [step, ...rest] = q.steps;
    if (!step) return;
    if (rest.length) queue = { idx: step.replace ? q.idx : q.idx + 1, steps: rest, at: Date.now() };
    forced = step.level;
    navigate(step.to, { replace: step.replace, state: step.state });
  }, [location.key, location.pathname, location.state, type, navigate]);
}

const pathOf = (l: Pick<Location, 'pathname' | 'search' | 'hash'>) => l.pathname + l.search + l.hash;

/** The moves of the bottom navigation and the header's back button. */
export function useMobileNav() {
  const navigate = useNavigate();
  const location = useLocation();

  /** Replace this entry with الرئيسية, then add `steps` above it (a page that had no history under it). */
  const rebuild = useCallback(
    (steps: Step[]) => {
      if (steps.length) queue = { idx: indexHere(), steps, at: Date.now() };
      forced = 0;
      navigate(APP_HOME, { replace: true });
    },
    [navigate],
  );

  /** To a tab or «المزيد», with exactly الرئيسية under it. */
  const toTop = useCallback(
    (to: string, state?: unknown) => {
      const level = levelHere();
      const idx = indexHere();
      if (level === 0) {
        forced = 1;
        navigate(to, { state });
      } else if (level === 1) {
        forced = 1;
        navigate(to, { replace: true, state });
      } else if (level !== null && idx >= level - 1) {
        // Back to this branch's top entry, then the new place in its stead.
        queue = { idx: idx - (level - 1), steps: [{ to, state, replace: true, level: 1 }], at: Date.now() };
        navigate(-(level - 1));
      } else rebuild([{ to, state, replace: false, level: 1 }]);
    },
    [navigate, rebuild],
  );

  /** To الرئيسية: back down to it when it is under this entry, otherwise in place of this entry. */
  const toHome = useCallback(() => {
    const level = levelHere();
    if (level !== null && level > 0 && indexHere() >= level) navigate(-level);
    else if (level !== 0) {
      forced = 0;
      navigate(APP_HOME, { replace: true });
    }
  }, [navigate]);

  const openMore = useCallback(() => toTop(APP_HOME, MORE_STATE), [toTop]);

  /** «المزيد» closes back to الرئيسية (the entry under it). */
  const closeMore = useCallback(() => {
    if (!isMoreState(location.state)) return;
    if (levelHere() === 1 && indexHere() >= 1) navigate(-1);
    else navigate(pathOf(location), { replace: true, state: null });
  }, [location, navigate]);

  return { toTop, toHome, openMore, closeMore, rebuild };
}

/**
 * The header's back button. Opened directly (no history under it): `top` — a tab's own page or «المزيد» —
 * goes to الرئيسية; any other page gets the way up built (`tab`: the bottom tab it belongs to): الرئيسية, its tab
 * (or «المزيد»), the sections above it — `parent` (a screen's own way out, e.g. a wallet's → /wallets) or
 * the sections in its address — and the nearest of them is shown.
 */
export function useMobileBack() {
  const navigate = useNavigate();
  const { toHome, rebuild } = useMobileNav();
  return useCallback(
    ({ top, pathname, tab, parent }: { top: boolean; pathname: string; tab?: string; parent?: string }) => {
      // The same step as Android's / the browser's back whenever there is history under the page (a tab or
      // «المزيد» always has الرئيسية there; a page, where it was really opened from).
      if (indexHere() > 0) return navigate(-1);
      if (top) return toHome();
      const steps: Step[] = [tab ? { to: tab, replace: false, level: 1 } : { to: APP_HOME, state: MORE_STATE, replace: false, level: 1 }];
      const up = parent ? [...ancestorsOf(parent.split('?')[0]!), parent] : ancestorsOf(pathname);
      for (const p of up) if (p !== tab && p !== APP_HOME) steps.push({ to: p, replace: false, level: steps.length + 1 });
      rebuild(steps);
    },
    [navigate, toHome, rebuild],
  );
}
