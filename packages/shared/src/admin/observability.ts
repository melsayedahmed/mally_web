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
export function addHistograms(into: number[], h: unknown): number[] {
  if (!Array.isArray(h)) return into;
  for (let i = 0; i < HISTOGRAM_SIZE; i++) {
    const v = Number(h[i]);
    if (Number.isFinite(v) && v > 0) into[i] = (into[i] ?? 0) + v;
  }
  return into;
}

/**
 * The p-th percentile (0–100) of a histogram, interpolated inside its bucket; null with no observations.
 * The slowest bucket has no upper bound: its percentile is reported as the observed maximum when given, else
 * its lower bound (never an invented number).
 */
export function percentile(hist: readonly number[], p: number, maxMs?: number | null): number | null {
  const total = hist.reduce((a, b) => a + b, 0);
  if (total <= 0) return null;
  const rank = (p / 100) * total;
  let seen = 0;
  for (let i = 0; i < hist.length; i++) {
    const n = hist[i] ?? 0;
    if (n > 0 && seen + n >= rank) {
      const lo = i === 0 ? 0 : LATENCY_BUCKETS_MS[i - 1]!;
      if (i >= LATENCY_BUCKETS_MS.length) return maxMs !== null && maxMs !== undefined && maxMs > lo ? roundTo(maxMs) : lo;
      const hi = LATENCY_BUCKETS_MS[i]!;
      const v = lo + ((rank - seen) / n) * (hi - lo);
      return roundTo(maxMs !== null && maxMs !== undefined ? Math.min(v, maxMs) : v);
    }
    seen += n;
  }
  return null;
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
  sumMs: number;
  maxMs: number;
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
  maxMs: number | null;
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
  maxMs: number | null;
}

const round1 = (n: number) => roundTo(n, 1);

/** Sum windows (samples and the current one) into the period's figures. */
export function combineWindows(windows: readonly Partial<ApplicationSample>[], minutes: number, checkedAt: string): HttpReadings {
  const byClass: Record<StatusClass, number> = { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 };
  const codes: Record<string, number> = {};
  const hist = emptyHistogram();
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
    addHistograms(hist, w.hist);
    if (Array.isArray(w.errors)) errors.push(...w.errors);
  }
  const pct = (n: number) => (total > 0 ? round1((n / total) * 100) : null);
  return {
    checkedAt,
    windowMinutes: Math.max(0, roundTo(minutes)),
    requests: total,
    perMinute: minutes > 0 ? round1(total / minutes) : 0,
    byClass,
    codes,
    avgMs: total > 0 ? round1(sumMs / total) : null,
    p50Ms: percentile(hist, 50, maxMs),
    p95Ms: percentile(hist, 95, maxMs),
    p99Ms: percentile(hist, 99, maxMs),
    maxMs: total > 0 ? roundTo(maxMs) : null,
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
  const acc = new Map<string, { m: string; r: string; n: number; e4: number; e5: number; sum: number; max: number; hist: number[] }>();
  for (const list of routeLists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list as Partial<RouteWindowStats>[]) {
      if (typeof raw?.m !== 'string' || typeof raw.r !== 'string') continue;
      const key = `${raw.m} ${raw.r}`;
      const a = acc.get(key) ?? { m: raw.m, r: raw.r, n: 0, e4: 0, e5: 0, sum: 0, max: 0, hist: emptyHistogram() };
      a.n += num(raw.n);
      a.e4 += num(raw.e4);
      a.e5 += num(raw.e5);
      a.sum += num(raw.sumMs);
      a.max = Math.max(a.max, num(raw.maxMs));
      addHistograms(a.hist, raw.hist);
      acc.set(key, a);
    }
  }
  return [...acc.values()]
    .filter((a) => a.n > 0)
    .map((a) => ({ method: a.m, route: a.r, requests: a.n, errors4xx: a.e4, errors5xx: a.e5, avgMs: round1(a.sum / a.n), p95Ms: percentile(a.hist, 95, a.max), maxMs: roundTo(a.max) }))
    .sort((x, y) => (y.p95Ms ?? 0) - (x.p95Ms ?? 0) || y.requests - x.requests)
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
  avgMs: number | null;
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
