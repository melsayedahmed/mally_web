/**
 * The connected news sources' own schedule (long-running server only):
 * a first refresh shortly after start, then one every 20 minutes counted from
 * the END of the previous run — so two runs never overlap (refreshSourceNews
 * also refuses a second concurrent run). Independent of the price provider and
 * of the daily job, whose behaviour is unchanged. Timers don't keep the
 * process alive; stop() cancels the next run.
 */
import type { Database } from '../db/client';
import type { NewsSource } from './news-sources';
import { type SourceRefreshOutcome, refreshSourceNews } from './news-refresh';
import { type PoliteHttp, createPoliteHttp } from './polite-http';

export const NEWS_REFRESH_INTERVAL_MS = 20 * 60_000;

export function startNewsSchedule(
  db: Database,
  sources: readonly NewsSource[],
  opts: { intervalMs?: number; firstDelayMs?: number; http?: PoliteHttp; onRun?: (o: SourceRefreshOutcome) => void; onError?: (err: unknown) => void } = {},
): { stop: () => void } {
  if (!sources.length) return { stop: () => undefined };
  const http = opts.http ?? createPoliteHttp();
  const interval = opts.intervalMs ?? NEWS_REFRESH_INTERVAL_MS;
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  const run = async () => {
    timer = null;
    try {
      const outcome = await refreshSourceNews(db, sources, http);
      opts.onRun?.(outcome);
    } catch (err) {
      opts.onError?.(err);
    }
    if (!stopped) schedule(interval);
  };
  const schedule = (ms: number) => {
    timer = setTimeout(() => void run(), ms);
    timer.unref?.();
  };
  schedule(opts.firstDelayMs ?? 30_000);
  return {
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}
