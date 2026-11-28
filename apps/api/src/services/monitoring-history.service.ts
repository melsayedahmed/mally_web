/**
 * The status page's history (24 hours, 7 days, 30 days): the host's readings (its collector's file), the database
 * counters and the request metrics (monitoring_samples), each summed into about 90 points, the slowest endpoints
 * and the latest server errors.
 *
 * Cheap: the sums are done by the database over the indexed (kind, taken_at) range, in one short read-only
 * transaction with a statement timeout; the per-route detail is summed over at most ENDPOINT_HISTORY_MAX_DAYS; the
 * result is kept a minute. Anything that cannot be read is empty or null — never invented.
 */
import {
  type ApplicationHistoryPoint,
  type DatabaseHistoryPoint,
  ENDPOINT_HISTORY_MAX_DAYS,
  HISTORY_SPEC,
  type HistoryRange,
  type MonitoringHistory,
  type RecentError,
  combineEndpoints,
  percentile,
  percentileOf,
  roundTo,
  sumHistograms,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import type { RequestMetrics } from '../lib/request-metrics';
import { readHostHistory } from './host-monitor.service';

const READ_TIMEOUT = "SET LOCAL statement_timeout = '5s'";
const CACHE_MS = 60_000;
const cache = new Map<HistoryRange, { at: number; value: MonitoringHistory }>();
export const clearHistoryCache = () => cache.clear();

async function readOnly<T>(db: Database, fallback: T, fn: (q: Queryable) => Promise<T>): Promise<T> {
  try {
    return await db.transaction(async (q) => {
      await q.query(READ_TIMEOUT);
      return fn(q);
    });
  } catch {
    return fallback;
  }
}

const n = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};
const round1 = (v: number) => roundTo(v, 1);

interface DbCounters {
  sizeBytes?: number | null;
  deadlocks?: number | null;
  xactCommit?: number | null;
  xactRollback?: number | null;
  blksHit?: number | null;
  blksRead?: number | null;
  connections?: { total?: number } | null;
}

/** [hist, slow] pairs from the database (older rows: a plain list of histograms). */
function pairsOf(v: unknown): (readonly [unknown, unknown])[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => (Array.isArray(x) && x.length === 2 && (Array.isArray(x[0]) || x[0] === null) ? ([x[0], x[1]] as const) : ([x, undefined] as const)));
}

/** Database samples: connections and size as read; transactions and deadlocks as differences between samples (a counter reset gives no point). */
function databasePoints(rows: { taken_at: Date; data: DbCounters }[], from: Date, bucketMinutes: number): DatabaseHistoryPoint[] {
  const span = bucketMinutes * 60_000;
  type Acc = { conn: number[]; hit: number[]; size: number | null; xact: number; xactMin: number; dl: number; dlSeen: boolean };
  const acc = new Map<number, Acc>();
  let prev: { t: number; d: DbCounters } | null = null;
  for (const r of rows) {
    const t = new Date(r.taken_at).getTime();
    const d = r.data ?? {};
    const key = from.getTime() + Math.floor((t - from.getTime()) / span) * span;
    const a = acc.get(key) ?? { conn: [], hit: [], size: null, xact: 0, xactMin: 0, dl: 0, dlSeen: false };
    if (typeof d.connections?.total === 'number') a.conn.push(d.connections.total);
    if (typeof d.blksHit === 'number' && typeof d.blksRead === 'number' && d.blksHit + d.blksRead > 0) a.hit.push((d.blksHit / (d.blksHit + d.blksRead)) * 100);
    if (typeof d.sizeBytes === 'number') a.size = d.sizeBytes;
    if (prev) {
      const minutes = (t - prev.t) / 60_000;
      const x0 = n(prev.d.xactCommit) + n(prev.d.xactRollback);
      const x1 = n(d.xactCommit) + n(d.xactRollback);
      if (minutes > 0 && minutes < 60 && x1 >= x0) {
        a.xact += x1 - x0;
        a.xactMin += minutes;
      }
      if (typeof d.deadlocks === 'number' && typeof prev.d.deadlocks === 'number' && d.deadlocks >= prev.d.deadlocks) {
        a.dl += d.deadlocks - prev.d.deadlocks;
        a.dlSeen = true;
      }
    }
    prev = { t, d };
    acc.set(key, a);
  }
  return [...acc.entries()]
    .sort(([a], [b]) => a - b)
    .map(([t, a]) => ({
      t: new Date(t).toISOString(),
      connections: a.conn.length ? round1(a.conn.reduce((x, y) => x + y, 0) / a.conn.length) : null,
      cacheHitPct: a.hit.length ? roundTo(a.hit.reduce((x, y) => x + y, 0) / a.hit.length, 2) : null,
      sizeBytes: a.size,
      transactionsPerMin: a.xactMin > 0 ? round1(a.xact / a.xactMin) : null,
      deadlocks: a.dlSeen ? a.dl : null,
    }));
}

export async function monitoringHistory(db: Database, range: HistoryRange, opts: { monitorDir?: string; requestMetrics?: RequestMetrics; production?: boolean }, now = new Date()): Promise<MonitoringHistory> {
  const hit = cache.get(range);
  if (opts.production && hit && now.getTime() - hit.at < CACHE_MS) return hit.value;
  const spec = HISTORY_SPEC[range];
  const from = new Date(now.getTime() - spec.hours * 3_600_000);
  const endpointsFrom = new Date(Math.max(from.getTime(), now.getTime() - ENDPOINT_HISTORY_MAX_DAYS * 86_400_000));
  const bucket = spec.bucketMinutes;

  const [host, dbRows, appRows, routeRows, errorRows] = await Promise.all([
    readHostHistory(opts.monitorDir, from, now, bucket),
    readOnly(db, [] as { taken_at: Date; data: DbCounters }[], async (q) =>
      (await q.query<{ taken_at: Date; data: DbCounters }>(`SELECT taken_at, data FROM monitoring_samples WHERE kind = 'database' AND taken_at >= $1 ORDER BY taken_at`, [from.toISOString()])).rows,
    ),
    readOnly(db, [] as Record<string, unknown>[], async (q) =>
      (
        await q.query<Record<string, unknown>>(
          `SELECT date_bin(make_interval(mins => $2::int), taken_at, $1::timestamptz) AS b,
                  sum((data->>'total')::bigint) AS total,
                  sum((data->'byClass'->>'4xx')::bigint) AS e4,
                  sum((data->'byClass'->>'5xx')::bigint) AS e5,
                  sum((data->>'timeouts')::bigint + (data->>'aborted')::bigint) AS timeouts,
                  sum((data->>'exceptions')::bigint) AS exceptions,
                  sum((data->>'sumMs')::float8) AS sum_ms,
                  max((data->>'maxMs')::float8) AS max_ms,
                  sum(extract(epoch FROM ((data->>'to')::timestamptz - (data->>'from')::timestamptz))) AS secs,
                  max((data->'loop'->>'p99Ms')::float8) AS loop_p99,
                  max((data->'pool'->>'peakWaiting')::float8) AS pool_waiting,
                  -- Each window's histogram with its slow split (absent in older samples), kept together.
                  jsonb_agg(jsonb_build_array(data->'hist', data->'slow')) AS hists
             FROM monitoring_samples
            WHERE kind = 'application' AND taken_at >= $1
            GROUP BY 1 ORDER BY 1`,
          [from.toISOString(), bucket],
        )
      ).rows,
    ),
    readOnly(db, [] as unknown[], async (q) =>
      (
        await q.query<{ routes: unknown }>(
          `SELECT jsonb_agg(r) AS routes FROM (
             SELECT jsonb_build_object('m', e->>'m', 'r', e->>'r', 'n', sum((e->>'n')::bigint), 'e4', sum((e->>'e4')::bigint), 'e5', sum((e->>'e5')::bigint),
                                       'sumMs', sum((e->>'sumMs')::float8), 'maxMs', max((e->>'maxMs')::float8), 'hists', jsonb_agg(jsonb_build_array(e->'hist', e->'slow'))) AS r
               FROM monitoring_samples s, jsonb_array_elements(s.data->'routes') e
              WHERE s.kind = 'application' AND s.taken_at >= $1
              GROUP BY e->>'m', e->>'r') x`,
          [endpointsFrom.toISOString()],
        )
      ).rows.map((r) => r.routes),
    ),
    readOnly(db, [] as RecentError[], async (q) =>
      (
        await q.query<{ e: RecentError }>(
          `SELECT e FROM monitoring_samples s, jsonb_array_elements(s.data->'errors') e
            WHERE s.kind = 'application' AND s.taken_at >= $1 ORDER BY s.taken_at DESC LIMIT 50`,
          [from.toISOString()],
        )
      ).rows.map((r) => r.e),
    ),
  ]);

  const application: ApplicationHistoryPoint[] = appRows.map((r) => {
    const { hist, slow } = sumHistograms(pairsOf(r.hists));
    const total = n(r.total);
    const minutes = n(r.secs) > 0 ? n(r.secs) / 60 : bucket;
    const max = n(r.max_ms);
    const p95 = percentileOf(hist, 95, max, slow);
    const p99 = percentileOf(hist, 99, max, slow);
    return {
      t: new Date(r.b as string).toISOString(),
      requests: total,
      perMinute: round1(total / minutes),
      errors4xx: n(r.e4),
      errors5xx: n(r.e5),
      timeouts: n(r.timeouts),
      exceptions: n(r.exceptions),
      p50Ms: percentile(hist, 50, max, slow),
      p95Ms: p95.value,
      p99Ms: p99.value,
      p95Above: p95.above,
      p99Above: p99.above,
      avgMs: total > 0 ? round1(n(r.sum_ms) / total) : null,
      eventLoopP99Ms: r.loop_p99 === null || r.loop_p99 === undefined ? null : round1(n(r.loop_p99)),
      poolPeakWaiting: r.pool_waiting === null || r.pool_waiting === undefined ? null : n(r.pool_waiting),
    };
  });
  // Per-route sums arrive with each route's list of histograms: sum them, then the shared code ranks them.
  // Each route: its sums once (no histogram), then each window's [hist, slow] (no counts) — the shared code adds them up.
  const routes = ((routeRows[0] as ({ hists?: unknown } & Record<string, unknown>)[] | null) ?? []).flatMap(({ hists, ...sums }) => [
    { ...sums, hist: [] },
    ...pairsOf(hists).map(([hist, slow]) => ({ m: sums.m, r: sums.r, n: 0, e4: 0, e5: 0, sumMs: 0, maxMs: 0, hist, slow })),
  ]);
  const live = opts.requestMetrics?.peek().errors ?? [];
  const value: MonitoringHistory = {
    range,
    from: from.toISOString(),
    to: now.toISOString(),
    bucketMinutes: bucket,
    hostAvailable: host !== null,
    host: host ?? [],
    database: databasePoints(dbRows, from, bucket),
    application,
    endpoints: combineEndpoints([routes]),
    endpointsDays: roundTo((now.getTime() - endpointsFrom.getTime()) / 86_400_000),
    recentErrors: [...live, ...errorRows].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 50),
  };
  if (opts.production) cache.set(range, { at: now.getTime(), value });
  return value;
}
