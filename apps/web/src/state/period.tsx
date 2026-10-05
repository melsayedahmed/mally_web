/**
 * Selected month/year, shared by the dashboard, reports, budget and the
 * current-month view. Pages read it from here instead of keeping their own.
 *
 * Every visit opens on the actual current month (app timezone). A month the
 * user picks is remembered for the browser session only, so moving between
 * pages or reloading keeps it, but it never sticks across visits.
 */
import {
  type Period,
  currentPeriod,
  followCurrentPeriod,
  initialSelectedPeriod,
  isValidPeriod,
  nextPeriod,
  previousPeriod,
} from '@pfm/shared';
import { type ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { readSession, removeStored, writeSession } from '../lib/storage';

interface PeriodContextValue {
  period: Period;
  setPeriod: (p: Period) => void;
  goNext: () => void;
  goPrevious: () => void;
  goToCurrent: () => void;
  isCurrent: boolean;
}

const PeriodContext = createContext<PeriodContextValue | null>(null);
const SESSION_KEY = 'pfm.selectedPeriod';
/** Older builds saved the selection permanently; it is discarded on load. */
const LEGACY_KEY = 'pfm.selectedPeriod';
const CLOCK_CHECK_MS = 60_000;

const samePeriod = (a: Period, b: Period) => a.year === b.year && a.month === b.month;

export function PeriodProvider({ children }: { children: ReactNode }) {
  const [period, setPeriodState] = useState<Period>(() => {
    removeStored(LEGACY_KEY);
    return initialSelectedPeriod(readSession<unknown>(SESSION_KEY, null));
  });
  // The actual current month, re-read from the clock so a tab left open across
  // a month change (e.g. 30 Sep → 1 Oct at midnight Cairo time) stays right.
  const [current, setCurrent] = useState<Period>(() => currentPeriod());

  const setPeriod = useCallback((p: Period) => {
    if (!isValidPeriod(p)) return;
    setPeriodState(p);
    writeSession(SESSION_KEY, p);
  }, []);

  const currentRef = useRef(current);
  useEffect(() => {
    const tick = () => {
      const prev = currentRef.current;
      const next = currentPeriod();
      if (samePeriod(prev, next)) return;
      currentRef.current = next;
      setCurrent(next);
      setPeriodState((selected) => followCurrentPeriod(selected, prev, next));
    };
    const timer = window.setInterval(tick, CLOCK_CHECK_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);

  const value = useMemo<PeriodContextValue>(
    () => ({
      period,
      setPeriod,
      goNext: () => setPeriod(nextPeriod(period)),
      goPrevious: () => setPeriod(previousPeriod(period)),
      goToCurrent: () => setPeriod(currentPeriod()),
      isCurrent: samePeriod(current, period),
    }),
    [period, current, setPeriod],
  );

  return <PeriodContext.Provider value={value}>{children}</PeriodContext.Provider>;
}

export function usePeriod(): PeriodContextValue {
  const ctx = useContext(PeriodContext);
  if (!ctx) throw new Error('usePeriod must be used inside <PeriodProvider>');
  return ctx;
}
