/**
 * The API's own request metrics (admin status page, phase 3), kept in memory and handed to the sampler every few
 * minutes (monitoring_samples, kind 'application').
 *
 * Cheap by design: one map update per response, no I/O on the request path, bounded memory (routes are
 * templates, so their number is fixed by the code; the error list is capped). What is kept per response: the
 * method, the route TEMPLATE (/api/wallets/:id — never the address, its ids or its query), the status and the
 * time it took. For a server error also a code: an UPPER_CASE error code or the error's class name, nothing
 * else — never a message, a body, a header, a cookie, a token, a user, an IP or an amount.
 */
import { type ApplicationSample, type RecentError, type RouteWindowStats, type StatusClass, emptyHistogram, latencyBucket, roundTo, statusClass } from '@pfm/shared';

/** Routes kept per sample (the busiest); the rest are summed as one "other" line. */
const MAX_ROUTES = 40;
/** Server errors kept per window (newest). */
const MAX_ERRORS = 20;
/** The health check the container runtime and the monitors call: counted apart, never in the traffic figures. */
const HEALTH_ROUTE = '/api/health';

/** A safe code for an error: an UPPER_CASE code as the API's errors carry, else the class name, else "Error". */
export function safeErrorCode(err: unknown): string {
  const e = err as { code?: unknown; name?: unknown } | null;
  if (e && typeof e.code === 'string' && /^[A-Z][A-Z0-9_]{1,47}$/.test(e.code)) return e.code;
  if (e && typeof e.name === 'string' && /^[A-Za-z][A-Za-z0-9]{1,47}$/.test(e.name)) return e.name;
  return 'Error';
}

/** The route as a template; a request no route matched is "unmatched" (its address is never kept). */
export function routeTemplate(url: string | undefined): string {
  if (!url || typeof url !== 'string') return 'unmatched';
  // Templates only ever contain these characters; anything else is not a template.
  return /^\/[A-Za-z0-9/_:.*-]{0,200}$/.test(url) ? url : 'unmatched';
}

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

export class RequestMetrics {
  private from = new Date();
  private total = 0;
  private health = 0;
  private byClass: Record<StatusClass, number> = { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 };
  private codes = new Map<number, number>();
  private hist = emptyHistogram();
  private sumMs = 0;
  private maxMs = 0;
  private aborted = 0;
  private timeouts = 0;
  private exceptions = 0;
  private routes = new Map<string, RouteWindowStats>();
  private errors: RecentError[] = [];

  constructor(private readonly clock: () => Date = () => new Date()) {
    this.from = clock();
  }

  /** One response. `errorCode` is set when the error handler answered (a thrown error). */
  record(method: string, url: string | undefined, status: number, ms: number, errorCode?: string | null): void {
    const route = routeTemplate(url);
    if (route === HEALTH_ROUTE) {
      this.health++;
      return;
    }
    const m = METHODS.has(method) ? method : 'OTHER';
    const t = Number.isFinite(ms) && ms >= 0 ? ms : 0;
    const cls = statusClass(status);
    this.total++;
    this.byClass[cls]++;
    this.codes.set(status, (this.codes.get(status) ?? 0) + 1);
    this.hist[latencyBucket(t)]!++;
    this.sumMs += t;
    if (t > this.maxMs) this.maxMs = t;
    if (status === 408 || status === 503 || status === 504) this.timeouts++;
    const key = `${m} ${route}`;
    let r = this.routes.get(key);
    if (!r) {
      r = { m, r: route, n: 0, e4: 0, e5: 0, sumMs: 0, maxMs: 0, hist: emptyHistogram() };
      this.routes.set(key, r);
    }
    r.n++;
    if (cls === '4xx') r.e4++;
    if (cls === '5xx') r.e5++;
    r.sumMs += t;
    if (t > r.maxMs) r.maxMs = t;
    r.hist[latencyBucket(t)]!++;
    if (status >= 500) {
      if (errorCode) this.exceptions++;
      this.errors.push({ at: this.clock().toISOString(), method: m, route, status, code: errorCode ?? `HTTP_${status}` });
      if (this.errors.length > MAX_ERRORS) this.errors.shift();
    }
  }

  /** A request the client abandoned before the answer. */
  abort(url: string | undefined): void {
    if (routeTemplate(url) === HEALTH_ROUTE) return;
    this.aborted++;
  }

  /** The current window so far, without ending it (the status page's live figures). */
  peek(): ApplicationSample {
    return this.build(this.clock());
  }

  /** End the window: its figures, and a new empty window from now. */
  take(): ApplicationSample {
    const now = this.clock();
    const sample = this.build(now);
    this.from = now;
    this.total = this.health = this.sumMs = this.maxMs = this.aborted = this.timeouts = this.exceptions = 0;
    this.byClass = { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 };
    this.codes = new Map();
    this.hist = emptyHistogram();
    this.routes = new Map();
    this.errors = [];
    return sample;
  }

  private build(now: Date): ApplicationSample {
    const sorted = [...this.routes.values()].sort((a, b) => b.n - a.n);
    const kept = sorted.slice(0, MAX_ROUTES).map((r) => ({ ...r, sumMs: round(r.sumMs), maxMs: round(r.maxMs), hist: [...r.hist] }));
    const rest = sorted.slice(MAX_ROUTES);
    if (rest.length) {
      const other: RouteWindowStats = { m: 'ALL', r: 'other', n: 0, e4: 0, e5: 0, sumMs: 0, maxMs: 0, hist: emptyHistogram() };
      for (const r of rest) {
        other.n += r.n;
        other.e4 += r.e4;
        other.e5 += r.e5;
        other.sumMs += r.sumMs;
        other.maxMs = Math.max(other.maxMs, r.maxMs);
        r.hist.forEach((v, i) => (other.hist[i]! += v));
      }
      kept.push({ ...other, sumMs: round(other.sumMs), maxMs: round(other.maxMs) });
    }
    return {
      v: 1,
      from: this.from.toISOString(),
      to: now.toISOString(),
      total: this.total,
      health: this.health,
      byClass: { ...this.byClass },
      codes: Object.fromEntries([...this.codes.entries()].map(([k, v]) => [String(k), v])),
      hist: [...this.hist],
      sumMs: round(this.sumMs),
      maxMs: round(this.maxMs),
      aborted: this.aborted,
      timeouts: this.timeouts,
      exceptions: this.exceptions,
      routes: kept,
      errors: [...this.errors],
    };
  }
}

const round = (n: number) => roundTo(n, 1);
