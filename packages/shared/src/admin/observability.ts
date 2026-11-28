/**
 * Application observability (status page, phase 3): what the API measures about its own requests, in a form
 * that is cheap to keep and to combine.
 *
 * The API counts every response in memory by route TEMPLATE (/api/wallets/:id, never the address with its ids),
 * method and status, with response times in fixed buckets, and stores one sample every few minutes. Buckets add
 * up across samples, so a percentile over any period is read from the summed buckets (accurate to the bucket it
 * falls in, interpolated inside it). Errors are kept as the route, the status and a code (an error class or an
 * UPPER_CASE code) — never a message, a body, a header, a user or an address.
 */

/** A display figure rounded to `digits` decimals (not for money: amounts are decimal strings). */
export const roundTo = (n: number, digits = 0) => Number(n.toFixed(digits));

/** Upper bounds (ms) of the response-time buckets; one more bucket counts everything slower. */
export const LATENCY_BUCKETS_MS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000] as const;
export const HISTOGRAM_SIZE = LATENCY_BUCKETS_MS.length + 1;

export const emptyHistogram = (): number[] => new Array<number>(HISTOGRAM_SIZE).fill(0);

/** The bucket a response time falls in. */
export function latencyBucket(ms: number): number {
  for (let i = 0; i < LATENCY_BUCKETS_MS.length; i++) if (ms <= LATENCY_BUCKETS_MS[i]!) return i;
  return LATENCY_BUCKETS_MS.length;
}

/** Element-wise sum (a missing or malformed histogram counts as empty). */
export function addHistograms(into: number[], h: unknown, size = HISTOGRAM_SIZE): number[] {
  if (!Array.isArray(h)) return into;
  for (let i = 0; i < size; i++) {
    const v = Number(h[i]);
    if (Number.isFinite(v) && v > 0) into[i] = (into[i] ?? 0) + v;
  }
  return into;
}

/**
 * The slowest bucket (over 10 s) split further: ≤ 20 s, ≤ 30 s, ≤ 60 s, over 60 s. Kept in a field of its own
 * (`slow`) so samples stored before it existed stay valid; its counts add up to the main histogram's last one.
 */
export const SLOW_BUCKETS_MS = [20_000, 30_000, 60_000] as const;
export const SLOW_HISTOGRAM_SIZE = SLOW_BUCKETS_MS.length + 1;
export const emptySlowHistogram = (): number[] => new Array<number>(SLOW_HISTOGRAM_SIZE).fill(0);

/** The slow bucket of a response over 10 s. */
export function slowBucket(ms: number): number {
  for (let i = 0; i < SLOW_BUCKETS_MS.length; i++) if (ms <= SLOW_BUCKETS_MS[i]!) return i;
  return SLOW_BUCKETS_MS.length;
}

/** Fewer responses than this in a window: its percentiles rest on a handful of requests (flagged as a small sample). */
export const LOW_SAMPLE_REQUESTS = 50;

/** A histogram summed over windows, with the slow split only when every slow response in them has one. */
export interface LatencyHistogram {
  hist: number[];
  slow: number[] | null;
}

/** Sum [hist, slow] pairs; `slow` stays null as soon as one window has slow responses without the split (older samples). */
export function sumHistograms(pairs: readonly (readonly [unknown, unknown])[]): LatencyHistogram {
  const hist = emptyHistogram();
  let slow: number[] | null = emptySlowHistogram();
  for (const [h, s] of pairs) {
    const before = hist[HISTOGRAM_SIZE - 1]!;
    addHistograms(hist, h);
    const slowHere = hist[HISTOGRAM_SIZE - 1]! - before;
    if (slowHere <= 0 || !slow) continue;
    const split = addHistograms(emptySlowHistogram(), s, SLOW_HISTOGRAM_SIZE);
    if (split.reduce((a, b) => a + b, 0) !== slowHere) slow = null;
    else {
      const into = slow;
      split.forEach((v, i) => (into[i] = (into[i] ?? 0) + v));
    }
  }
  return { hist, slow };
}

/** A percentile; `above`: it lies in the open-ended slowest bucket, so `value` is that bucket's lower bound ("more than"). */
export interface PercentileValue {
  value: number | null;
  above: boolean;
}

/**
 * The p-th percentile (0–100) of a histogram, interpolated inside its bucket (never above the observed maximum);
 * null with no observations. With the slow split the buckets go on to 20 / 30 / 60 s. The slowest bucket has no
 * upper bound: a percentile in it is reported as "more than" its lower bound — never as the maximum, which is
 * one response, not a percentile.
 */
export function percentileOf(hist: readonly number[], p: number, maxMs?: number | null, slow?: readonly number[] | null): PercentileValue {
  const last = HISTOGRAM_SIZE - 1;
  const detailed = Array.isArray(slow) && slow.length === SLOW_HISTOGRAM_SIZE && slow.reduce((a, b) => a + b, 0) === (hist[last] ?? 0);
  const counts = detailed ? [...hist.slice(0, last), ...slow!] : [...hist];
  const bounds: readonly number[] = detailed ? [...LATENCY_BUCKETS_MS, ...SLOW_BUCKETS_MS] : LATENCY_BUCKETS_MS;
  const total = counts.reduce((a, b) => a + b, 0);
  if (total <= 0) return { value: null, above: false };
  const rank = (p / 100) * total;
  let seen = 0;
  for (let i = 0; i < counts.length; i++) {
    const n = counts[i] ?? 0;
    if (n > 0 && seen + n >= rank) {
      const lo = i === 0 ? 0 : bounds[i - 1]!;
      if (i >= bounds.length) return { value: lo, above: true };
      const hi = bounds[i]!;
      const v = lo + ((rank - seen) / n) * (hi - lo);
      return { value: roundTo(maxMs !== null && maxMs !== undefined ? Math.min(v, maxMs) : v), above: false };
    }
    seen += n;
  }
  return { value: null, above: false };
}

/** The value of `percentileOf` (in the open-ended bucket: its lower bound). */
export function percentile(hist: readonly number[], p: number, maxMs?: number | null, slow?: readonly number[] | null): number | null {
  return percentileOf(hist, p, maxMs, slow).value;
}

/** The event loop's delay over a window (how long callbacks waited for the single JavaScript thread). */
export interface EventLoopWindow {
  meanMs: number;
  p99Ms: number;
  maxMs: number;
}

/** The database connection pool over a window, sampled every second. */
export interface PoolWindow {
  /** The pool's size (its maximum connections). */
  size: number;
  /** Most connections in use at once, and most requests waiting for one. */
  peakInUse: number;
  peakWaiting: number;
  /** Requests waiting for a connection, on average over the samples. */
  meanWaiting: number;
}

/** Status classes counted for every response. */
export type StatusClass = '2xx' | '3xx' | '4xx' | '5xx';
export const statusClass = (code: number): StatusClass => (code >= 500 ? '5xx' : code >= 400 ? '4xx' : code >= 300 ? '3xx' : '2xx');

/** One route in one window. */
export interface RouteWindowStats {
  /** Method and route template. */
  m: string;
  r: string;
  n: number;
  e4: number;
  e5: number;
  sumMs: number;
  maxMs: number;
  hist: number[];
  /** The responses over 10 s split by 20 / 30 / 60 s (absent in older samples). */
  slow?: number[];
}

/** One error response (5xx) — route, status and a code only. */
export interface RecentError {
  at: string;
  method: string;
  route: string;
  status: number;
  code: string;
}

/** What the API stores every MONITORING_SAMPLE_MINUTES (kind 'application'). */
export interface ApplicationSample {
  v: 1;
  from: string;
  to: string;
  /** Responses, the API's own health check excluded (it is counted apart in `health`). */
  total: number;
  health: number;
  byClass: Record<StatusClass, number>;
  codes: Record<string, number>;
  hist: number[];
  /** The responses over 10 s split by 20 / 30 / 60 s (absent in older samples). */
  slow?: number[];
  sumMs: number;
  maxMs: number;
  /** The event loop's delay and the connection pool over the window (absent in older samples, or not measured). */
  loop?: EventLoopWindow;
  pool?: PoolWindow;
  /** Requests the client abandoned before the answer, and 408 / 503 / 504 answers. */
  aborted: number;
  timeouts: number;
  /** Responses that ended in an unexpected server error (the error handler's 5xx). */
  exceptions: number;
  routes: RouteWindowStats[];
  errors: RecentError[];
}

/** The application's request metrics over a period (the status page's live figures: the last hour). */
export interface HttpReadings {
  checkedAt: string;
  /** How many minutes the figures cover (shorter than an hour just after the API started). */
  windowMinutes: number;
  requests: number;
  perMinute: number;
  byClass: Record<StatusClass, number>;
  codes: Record<string, number>;
  avgMs: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  p99Ms: number | null;
  /** True: the percentile is in the open-ended slowest bucket — "more than" its value, not the value itself. */
  p50Above: boolean;
  p95Above: boolean;
  p99Above: boolean;
  /** Fewer than LOW_SAMPLE_REQUESTS responses: the percentiles rest on a handful of requests. */
  lowSample: boolean;
  maxMs: number | null;
  /** The event loop's delay (mean of the windows, worst p99 and maximum); null when not measured. */
  eventLoop: EventLoopWindow | null;
  /** The connection pool's busiest moments in the period; null without a pool (PGlite) or when not measured. */
  pool: PoolWindow | null;
  rate4xxPct: number | null;
  rate5xxPct: number | null;
  aborted: number;
  timeouts: number;
  exceptions: number;
  recentErrors: RecentError[];
}

/** One endpoint over a period (history table). */
export interface EndpointStats {
  method: string;
  route: string;
  requests: number;
  errors4xx: number;
  errors5xx: number;
  avgMs: number | null;
  p95Ms: number | null;
  /** True: "more than" p95Ms (the open-ended slowest bucket). */
  p95Above: boolean;
  maxMs: number | null;
}

const round1 = (n: number) => roundTo(n, 1);

/** The windows' event-loop figures together: mean of the means, worst p99 and maximum. */
function combineLoop(windows: readonly Partial<ApplicationSample>[]): EventLoopWindow | null {
  const list = windows.map((w) => w.loop).filter((l): l is EventLoopWindow => !!l && Number.isFinite(Number(l.meanMs)));
  if (!list.length) return null;
  return {
    meanMs: round1(list.reduce((a, l) => a + num(l.meanMs), 0) / list.length),
    p99Ms: round1(Math.max(...list.map((l) => num(l.p99Ms)))),
    maxMs: round1(Math.max(...list.map((l) => num(l.maxMs)))),
  };
}

/** The windows' pool figures together: the busiest moments, the mean wait weighted equally per window. */
function combinePool(windows: readonly Partial<ApplicationSample>[]): PoolWindow | null {
  const list = windows.map((w) => w.pool).filter((p): p is PoolWindow => !!p && Number.isFinite(Number(p.size)));
  if (!list.length) return null;
  return {
    size: Math.max(...list.map((p) => num(p.size))),
    peakInUse: Math.max(...list.map((p) => num(p.peakInUse))),
    peakWaiting: Math.max(...list.map((p) => num(p.peakWaiting))),
    meanWaiting: roundTo(list.reduce((a, p) => a + num(p.meanWaiting), 0) / list.length, 2),
  };
}

/** Sum windows (samples and the current one) into the period's figures. */
export function combineWindows(windows: readonly Partial<ApplicationSample>[], minutes: number, checkedAt: string): HttpReadings {
  const byClass: Record<StatusClass, number> = { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 };
  const codes: Record<string, number> = {};
  const { hist, slow } = sumHistograms(windows.map((w) => [w.hist, w.slow] as const));
  let total = 0, sumMs = 0, maxMs = 0, aborted = 0, timeouts = 0, exceptions = 0;
  const errors: RecentError[] = [];
  for (const w of windows) {
    total += num(w.total);
    sumMs += num(w.sumMs);
    maxMs = Math.max(maxMs, num(w.maxMs));
    aborted += num(w.aborted);
    timeouts += num(w.timeouts);
    exceptions += num(w.exceptions);
    for (const k of Object.keys(byClass) as StatusClass[]) byClass[k] += num(w.byClass?.[k]);
    for (const [k, v] of Object.entries(w.codes ?? {})) if (/^\d{3}$/.test(k)) codes[k] = (codes[k] ?? 0) + num(v);
    if (Array.isArray(w.errors)) errors.push(...w.errors);
  }
  const pct = (n: number) => (total > 0 ? round1((n / total) * 100) : null);
  const [p50, p95, p99] = [50, 95, 99].map((p) => percentileOf(hist, p, maxMs, slow)) as [PercentileValue, PercentileValue, PercentileValue];
  return {
    checkedAt,
    windowMinutes: Math.max(0, roundTo(minutes)),
    requests: total,
    perMinute: minutes > 0 ? round1(total / minutes) : 0,
    byClass,
    codes,
    avgMs: total > 0 ? round1(sumMs / total) : null,
    p50Ms: p50.value,
    p95Ms: p95.value,
    p99Ms: p99.value,
    p50Above: p50.above,
    p95Above: p95.above,
    p99Above: p99.above,
    lowSample: total > 0 && total < LOW_SAMPLE_REQUESTS,
    maxMs: total > 0 ? roundTo(maxMs) : null,
    eventLoop: combineLoop(windows),
    pool: combinePool(windows),
    rate4xxPct: pct(byClass['4xx']),
    rate5xxPct: pct(byClass['5xx']),
    aborted,
    timeouts,
    exceptions,
    recentErrors: errors.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 20),
  };
}

/** Per-endpoint figures summed across windows; the slowest (by p95) first. */
export function combineEndpoints(routeLists: readonly unknown[], limit = 25): EndpointStats[] {
  const acc = new Map<string, { m: string; r: string; n: number; e4: number; e5: number; sum: number; max: number; pairs: (readonly [unknown, unknown])[] }>();
  for (const list of routeLists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list as Partial<RouteWindowStats>[]) {
      if (typeof raw?.m !== 'string' || typeof raw.r !== 'string') continue;
      const key = `${raw.m} ${raw.r}`;
      const a = acc.get(key) ?? { m: raw.m, r: raw.r, n: 0, e4: 0, e5: 0, sum: 0, max: 0, pairs: [] };
      a.n += num(raw.n);
      a.e4 += num(raw.e4);
      a.e5 += num(raw.e5);
      a.sum += num(raw.sumMs);
      a.max = Math.max(a.max, num(raw.maxMs));
      a.pairs.push([raw.hist, raw.slow]);
      acc.set(key, a);
    }
  }
  return [...acc.values()]
    .filter((a) => a.n > 0)
    .map((a) => {
      const { hist, slow } = sumHistograms(a.pairs);
      const p95 = percentileOf(hist, 95, a.max, slow);
      return { method: a.m, route: a.r, requests: a.n, errors4xx: a.e4, errors5xx: a.e5, avgMs: round1(a.sum / a.n), p95Ms: p95.value, p95Above: p95.above, maxMs: roundTo(a.max) };
    })
    // Slowest first: a "more than" p95 ranks above a value of the same size.
    .sort((x, y) => (y.p95Ms ?? 0) - (x.p95Ms ?? 0) || Number(y.p95Above) - Number(x.p95Above) || y.requests - x.requests)
    .slice(0, limit);
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// ---------------------------------------------------------------- history

export type HistoryRange = '24h' | '7d' | '30d';
export const HISTORY_RANGES: readonly HistoryRange[] = ['24h', '7d', '30d'];
/** Length and point spacing of each range (about 90 points: readable on a phone, cheap to send). */
export const HISTORY_SPEC: Record<HistoryRange, { hours: number; bucketMinutes: number }> = {
  '24h': { hours: 24, bucketMinutes: 15 },
  '7d': { hours: 24 * 7, bucketMinutes: 120 },
  '30d': { hours: 24 * 30, bucketMinutes: 480 },
};
/** Endpoint figures are summed over at most this many days (the per-route detail is the heaviest part). */
export const ENDPOINT_HISTORY_MAX_DAYS = 7;

/** One point of the host's history (averages over the point's span; null where nothing was read). */
export interface HostHistoryPoint {
  t: string;
  cpuPct: number | null;
  memoryPct: number | null;
  diskPct: number | null;
  load1: number | null;
  netRxBps: number | null;
  netTxBps: number | null;
  diskReadBps: number | null;
  diskWriteBps: number | null;
  diskUtilPct: number | null;
}
export interface DatabaseHistoryPoint {
  t: string;
  connections: number | null;
  cacheHitPct: number | null;
  sizeBytes: number | null;
  transactionsPerMin: number | null;
  deadlocks: number | null;
}
export interface ApplicationHistoryPoint {
  t: string;
  requests: number;
  perMinute: number;
  errors4xx: number;
  errors5xx: number;
  timeouts: number;
  exceptions: number;
  p50Ms: number | null;
  p95Ms: number | null;
  p99Ms: number | null;
  /** True: "more than" p95Ms / p99Ms (the open-ended slowest bucket). */
  p95Above: boolean;
  p99Above: boolean;
  avgMs: number | null;
  /** The worst event-loop delay p99 and the most requests waiting for a database connection (null: not measured then). */
  eventLoopP99Ms: number | null;
  poolPeakWaiting: number | null;
}

export interface MonitoringHistory {
  range: HistoryRange;
  from: string;
  to: string;
  bucketMinutes: number;
  /** false: the host's history could not be read (no collector, or local development). */
  hostAvailable: boolean;
  host: HostHistoryPoint[];
  database: DatabaseHistoryPoint[];
  application: ApplicationHistoryPoint[];
  /** Over the range, at most ENDPOINT_HISTORY_MAX_DAYS. */
  endpoints: EndpointStats[];
  endpointsDays: number;
  recentErrors: RecentError[];
}
