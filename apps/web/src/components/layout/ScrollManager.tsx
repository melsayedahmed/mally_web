/**
 * Scroll position on every in-app navigation, for every route (the rules are
 * in lib/scroll-restoration). Rendered once, beside the routes.
 */
import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router';
import { type ScrollLocation, type ScrollPlan, ScrollPositions, applyScroll, browserScrollEnv, entryOf, planScroll } from '../../lib/scroll-restoration';
import { readSession, writeSession } from '../../lib/storage';

const SESSION_KEY = 'pfm.scrollPositions';

export function ScrollManager() {
  const location = useLocation();
  const kind = useNavigationType();
  const positions = useRef<ScrollPositions | null>(null);
  const store = () => (positions.current ??= new ScrollPositions(readSession<unknown>(SESSION_KEY, null), (p) => writeSession(SESSION_KEY, p)));
  const current = useRef<string | null>(null);
  const prev = useRef<ScrollLocation | null>(null);
  const last = useRef<{ entry: string; plan: ScrollPlan } | null>(null);

  // Positions are recorded as the user scrolls (by the time a navigation is seen the new page may already have
  // clamped the window); the browser's own restoration is off, as it runs before a lazily loaded page exists.
  useLayoutEffect(() => {
    const p = store();
    const browser = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';
    const record = () => {
      if (current.current) p.set(current.current, window.scrollY);
    };
    const leave = () => {
      record();
      p.persist();
    };
    window.addEventListener('scroll', record, { passive: true });
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('scroll', record);
      window.removeEventListener('pagehide', leave);
      window.history.scrollRestoration = browser;
    };
  }, []);

  useLayoutEffect(() => {
    const p = store();
    const next: ScrollLocation = { key: location.key, pathname: location.pathname, search: location.search, hash: location.hash };
    const entry = entryOf(next);
    // The same entry again (React's development double run): carry on with its plan.
    const plan = last.current?.entry === entry ? last.current.plan : planScroll(prev.current, next, kind, p.get(entry));
    last.current = { entry, plan };
    prev.current = next;
    current.current = entry;
    p.persist();
    return applyScroll(plan, browserScrollEnv());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one run per history entry
  }, [location.key, location.pathname, location.search, location.hash]);

  return null;
}
