/**
 * System monitoring: the four states, the alert thresholds administrators can
 * change, how fresh each reading is, and the health of each part of the
 * system (infrastructure, database, application performance, errors, security,
 * backups, deployments, background jobs) computed from recorded readings only. The API computes; the web words it.
 *
 *   healthy  every check of the part passed and its readings are fresh
 *   warning  a warning threshold was crossed
 *   critical a critical threshold was crossed, or the part is down
 *   unknown  the check could not run, or its reading is missing or too old —
 *            never shown as healthy
 *
 * A part combines its checks: critical > warning > unknown > healthy, so a
 * part with one unchecked reading is never reported healthy.
 */
import { z } from 'zod';

export type HealthState = 'healthy' | 'warning' | 'critical' | 'unknown';
export const HEALTH_STATES: readonly HealthState[] = ['healthy', 'warning', 'critical', 'unknown'];

/** How current a reading is: fresh (newer than its source's limit), stale (older), missing (never read). */
export type Freshness = 'fresh' | 'stale' | 'missing';

/** Where a reading comes from (the web says so next to it). */
export type MonitoringSource = 'database' | 'api' | 'records' | 'host' | 'deploy' | 'backup' | 'samples' | 'requests';

/** The unit a value is shown in. */
export type MonitoringUnit = 'ms' | 'pct' | 'bytes' | 'count' | 'seconds' | 'minutes' | 'hours' | 'days' | 'ratio' | 'text' | 'bps' | 'perMin';

// ---------------------------------------------------------------- thresholds

/** above: a higher value is worse (latency); below: a lower value is worse (cache hit rate, days left). */
export type ThresholdDirection = 'above' | 'below';

interface ThresholdSpec {
  warning: number;
  critical: number;
  direction: ThresholdDirection;
  unit: MonitoringUnit;
  /** Bounds an administrator may set (inclusive). */
  min: number;
  max: number;
  /** Which part of the system it belongs to (the settings page groups them). */
  group: 'server' | 'database' | 'application' | 'security' | 'backup';
}

/** Defaults: conservative, for a single VPS. Administrators change them on the status page. */
export const MONITORING_THRESHOLDS = {
  // database
  dbLatencyMs: { warning: 200, critical: 1000, direction: 'above', unit: 'ms', min: 1, max: 60_000, group: 'database' },
  dbConnectionsPct: { warning: 70, critical: 90, direction: 'above', unit: 'pct', min: 1, max: 100, group: 'database' },
  dbLongQueries: { warning: 1, critical: 3, direction: 'above', unit: 'count', min: 1, max: 1000, group: 'database' },
  dbCacheHitPct: { warning: 95, critical: 90, direction: 'below', unit: 'pct', min: 1, max: 100, group: 'database' },
  dbDeadlocks24h: { warning: 1, critical: 10, direction: 'above', unit: 'count', min: 1, max: 100_000, group: 'database' },
  dbWaitingLocks: { warning: 1, critical: 5, direction: 'above', unit: 'count', min: 1, max: 10_000, group: 'database' },
  dbOldestXactMinutes: { warning: 10, critical: 60, direction: 'above', unit: 'minutes', min: 1, max: 10_080, group: 'database' },
  // application
  dailyJobOverdueHours: { warning: 26, critical: 50, direction: 'above', unit: 'hours', min: 1, max: 720, group: 'application' },
  marketFailed24h: { warning: 1, critical: 5, direction: 'above', unit: 'count', min: 1, max: 10_000, group: 'application' },
  http5xxPct: { warning: 1, critical: 5, direction: 'above', unit: 'pct', min: 0.01, max: 100, group: 'application' },
  p95Ms: { warning: 1000, critical: 3000, direction: 'above', unit: 'ms', min: 1, max: 120_000, group: 'application' },
  eventLoopP99Ms: { warning: 200, critical: 1000, direction: 'above', unit: 'ms', min: 1, max: 60_000, group: 'application' },
  dbPoolWaiting: { warning: 1, critical: 5, direction: 'above', unit: 'count', min: 1, max: 10_000, group: 'application' },
  appExceptions1h: { warning: 1, critical: 10, direction: 'above', unit: 'count', min: 1, max: 100_000, group: 'application' },
  requestTimeouts1h: { warning: 5, critical: 50, direction: 'above', unit: 'count', min: 1, max: 100_000, group: 'application' },
  newsAgeHours: { warning: 2, critical: 12, direction: 'above', unit: 'hours', min: 1, max: 720, group: 'application' },
  // security
  failedLogins24h: { warning: 50, critical: 200, direction: 'above', unit: 'count', min: 1, max: 1_000_000, group: 'security' },
  certDays: { warning: 21, critical: 7, direction: 'below', unit: 'days', min: 1, max: 365, group: 'security' },
  // server
  cpuPct: { warning: 80, critical: 95, direction: 'above', unit: 'pct', min: 1, max: 100, group: 'server' },
  memoryPct: { warning: 85, critical: 95, direction: 'above', unit: 'pct', min: 1, max: 100, group: 'server' },
  diskPct: { warning: 80, critical: 90, direction: 'above', unit: 'pct', min: 1, max: 100, group: 'server' },
  loadPerCore: { warning: 1.5, critical: 3, direction: 'above', unit: 'ratio', min: 0.1, max: 100, group: 'server' },
  containerRestarts24h: { warning: 1, critical: 5, direction: 'above', unit: 'count', min: 1, max: 10_000, group: 'server' },
  containerMemoryPct: { warning: 85, critical: 95, direction: 'above', unit: 'pct', min: 1, max: 100, group: 'server' },
  inodePct: { warning: 80, critical: 90, direction: 'above', unit: 'pct', min: 1, max: 100, group: 'server' },
  diskIoUtilPct: { warning: 80, critical: 95, direction: 'above', unit: 'pct', min: 1, max: 100, group: 'server' },
  collectorStaleMinutes: { warning: 15, critical: 60, direction: 'above', unit: 'minutes', min: 6, max: 1440, group: 'server' },
  // backups
  backupAgeHours: { warning: 26, critical: 50, direction: 'above', unit: 'hours', min: 1, max: 720, group: 'backup' },
  restoreTestAgeDays: { warning: 8, critical: 35, direction: 'above', unit: 'days', min: 1, max: 365, group: 'backup' },
} as const satisfies Record<string, ThresholdSpec>;

export type ThresholdKey = keyof typeof MONITORING_THRESHOLDS;
export const THRESHOLD_KEYS = Object.keys(MONITORING_THRESHOLDS) as ThresholdKey[];
export interface ThresholdPair {
  warning: number;
  critical: number;
}
export type MonitoringThresholds = Record<ThresholdKey, ThresholdPair>;

/** The defaults as plain pairs. */
export function defaultThresholds(): MonitoringThresholds {
  return Object.fromEntries(THRESHOLD_KEYS.map((k) => [k, { warning: MONITORING_THRESHOLDS[k].warning, critical: MONITORING_THRESHOLDS[k].critical }])) as MonitoringThresholds;
}

/** What is wrong with a pair (null when fine): within the bounds, and critical beyond warning in the bad direction. */
export function thresholdProblem(key: ThresholdKey, pair: ThresholdPair): string | null {
  const s = MONITORING_THRESHOLDS[key];
  for (const v of [pair.warning, pair.critical]) {
    if (!Number.isFinite(v) || v < s.min || v > s.max) return `out_of_range:${s.min}:${s.max}`;
  }
  if (s.direction === 'above' ? pair.critical < pair.warning : pair.critical > pair.warning) return s.direction === 'above' ? 'critical_below_warning' : 'critical_above_warning';
  return null;
}

/** Stored settings over the defaults: unknown keys dropped, invalid pairs ignored (the default stays). */
export function mergeThresholds(stored: unknown): MonitoringThresholds {
  const out = defaultThresholds();
  if (!stored || typeof stored !== 'object') return out;
  for (const k of THRESHOLD_KEYS) {
    const v = (stored as Record<string, unknown>)[k];
    if (!v || typeof v !== 'object') continue;
    const pair = { warning: Number((v as ThresholdPair).warning), critical: Number((v as ThresholdPair).critical) };
    if (thresholdProblem(k, pair) === null) out[k] = pair;
  }
  return out;
}

const pairSchema = z.object({ warning: z.number(), critical: z.number() });
/** An update: any subset of the thresholds; each pair checked against its bounds and direction. */
export const monitoringThresholdsUpdateSchema = z
  .object(Object.fromEntries(THRESHOLD_KEYS.map((k) => [k, pairSchema.optional()])) as Record<ThresholdKey, z.ZodOptional<typeof pairSchema>>)
  .strict()
  .superRefine((v, ctx) => {
    for (const k of THRESHOLD_KEYS) {
      const pair = v[k];
      if (!pair) continue;
      const problem = thresholdProblem(k, pair);
      if (problem) ctx.addIssue({ code: 'custom', message: problem, path: [k] });
    }
  });
export type MonitoringThresholdsUpdate = z.infer<typeof monitoringThresholdsUpdateSchema>;

/** A value against its threshold pair. */
export function stateFor(key: ThresholdKey, value: number | null | undefined, thresholds: MonitoringThresholds): HealthState {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'unknown';
  const { direction } = MONITORING_THRESHOLDS[key];
  const { warning, critical } = thresholds[key];
  const worse = (limit: number) => (direction === 'above' ? value >= limit : value <= limit);
  return worse(critical) ? 'critical' : worse(warning) ? 'warning' : 'healthy';
}

// ---------------------------------------------------------------- freshness and combining

const RANK: Record<HealthState, number> = { critical: 3, warning: 2, unknown: 1, healthy: 0 };

/** The worst state: critical > warning > unknown > healthy (an unchecked part is never healthy). */
export function combineStates(states: readonly HealthState[]): HealthState {
  return states.reduce<HealthState>((worst, s) => (RANK[s] > RANK[worst] ? s : worst), states.length ? 'healthy' : 'unknown');
}

/** fresh when read within maxAgeSeconds of now, stale when older, missing when never read. */
export function freshnessOf(checkedAt: string | null | undefined, maxAgeSeconds: number, now: Date): Freshness {
  if (!checkedAt) return 'missing';
  const t = new Date(checkedAt).getTime();
  if (!Number.isFinite(t)) return 'missing';
  return now.getTime() - t <= maxAgeSeconds * 1000 ? 'fresh' : 'stale';
}

// ---------------------------------------------------------------- checks and parts

/** One reading with its state. `reason` is a code the web words; `detail` adds numbers for that wording. */
export interface MonitoringCheck {
  key: string;
  state: HealthState;
  value: number | string | null;
  unit: MonitoringUnit;
  /** Threshold that decides the state, when one does. */
  threshold: ThresholdKey | null;
  reason: string | null;
  detail?: Record<string, number | string | null>;
  source: MonitoringSource;
  /** When the source took the reading (not when the page asked). */
  checkedAt: string | null;
  freshness: Freshness;
}

/** The status page's sections: application = its performance (requests, latency); jobs = background jobs and integrations. */
export type MonitoringPartKey = 'server' | 'database' | 'application' | 'errors' | 'security' | 'backup' | 'deployments' | 'jobs';
export const MONITORING_PARTS: readonly MonitoringPartKey[] = ['server', 'database', 'application', 'errors', 'security', 'backup', 'deployments', 'jobs'];

export interface MonitoringPart {
  state: HealthState;
  /** The oldest reading among the part's checks (how current the whole part is). */
  checkedAt: string | null;
  checks: MonitoringCheck[];
}

export function monitoringPart(checks: MonitoringCheck[]): MonitoringPart {
  const times = checks.map((c) => c.checkedAt).filter((t): t is string => !!t).sort();
  return { state: combineStates(checks.map((c) => c.state)), checkedAt: times[0] ?? null, checks };
}

/**
 * Build a check. A reading that is stale or missing is unknown whatever its
 * value (it says nothing about now), with reason "stale" or "missing" unless
 * a more specific reason is given.
 */
export function monitoringCheck(c: Omit<MonitoringCheck, 'freshness' | 'state'> & { state: HealthState; maxAgeSeconds: number; now: Date }): MonitoringCheck {
  const { maxAgeSeconds, now, ...rest } = c;
  const freshness = freshnessOf(rest.checkedAt, maxAgeSeconds, now);
  if (freshness === 'fresh') return { ...rest, freshness };
  return { ...rest, state: 'unknown', reason: rest.reason && rest.state === 'unknown' ? rest.reason : freshness, freshness };
}
