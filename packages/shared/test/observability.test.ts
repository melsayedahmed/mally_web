/**
 * Application observability (status page, phase 3) and the phase 2 checks: percentiles from summed buckets, the
 * last hour's figures, the slowest endpoints, and the states each new check takes — a missing or old reading is
 * unknown, never healthy; thresholds decide warning / critical.
 */
import { describe, expect, it } from 'vitest';
import {
  type ApplicationReadings,
  type ApplicationSample,
  type HostFiles,
  type HostRootReadings,
  type HttpReadings,
  type MonitoringReadings,
  type ServerReadings,
  HISTOGRAM_SIZE,
  LATENCY_BUCKETS_MS,
  NO_HOST_FILES,
  combineEndpoints,
  combineWindows,
  defaultThresholds,
  emptyHistogram,
  evaluateMonitoring,
  emptySlowHistogram,
  latencyBucket,
  percentile,
  percentileOf,
  slowBucket,
  sumHistograms,
} from '../src';

const NOW = new Date('2026-11-21T12:00:00Z');
const at = (secondsAgo: number) => new Date(NOW.getTime() - secondsAgo * 1000).toISOString();
const th = defaultThresholds();

const hist = (entries: [ms: number, n: number][]) => {
  const h = emptyHistogram();
  for (const [ms, n] of entries) h[latencyBucket(ms)]! += n;
  return h;
};

describe('latency buckets and percentiles', () => {
  it('buckets by upper bound; one overflow bucket', () => {
    expect(HISTOGRAM_SIZE).toBe(LATENCY_BUCKETS_MS.length + 1);
    expect(latencyBucket(0)).toBe(0);
    expect(latencyBucket(5)).toBe(0);
    expect(latencyBucket(6)).toBe(1);
    expect(latencyBucket(10_000)).toBe(LATENCY_BUCKETS_MS.length - 1);
    expect(latencyBucket(60_000)).toBe(LATENCY_BUCKETS_MS.length);
  });

  it('percentiles interpolate inside the bucket, never beyond the observed maximum; none without data', () => {
    expect(percentile(emptyHistogram(), 95)).toBeNull();
    const h = hist([[20, 90], [400, 10]]); // 90 fast (10–25 ms), 10 slow (250–500 ms)
    const p50 = percentile(h, 50)!;
    expect(p50).toBeGreaterThan(10);
    expect(p50).toBeLessThanOrEqual(25);
    const p95 = percentile(h, 95)!;
    expect(p95).toBeGreaterThan(250);
    expect(p95).toBeLessThanOrEqual(500);
    expect(percentile(h, 99, 320)).toBeLessThanOrEqual(320);
    // The slowest bucket has no upper bound: "more than" its lower bound — never the maximum (one response, not a percentile).
    expect(percentileOf(hist([[30_000, 1]]), 99, 31_250)).toEqual({ value: 10_000, above: true });
    expect(percentile(hist([[30_000, 1]]), 99)).toBe(10_000);
  });

  it('with the slow split the buckets go on to 20 / 30 / 60 s; past 60 s it is "more than 60 s"', async () => {
    expect([10_001, 20_000, 20_001, 30_000, 60_000, 60_001].map(slowBucket)).toEqual([0, 0, 1, 1, 2, 3]);
    const h = hist([[100, 90], [15_000, 6], [25_000, 3], [90_000, 1]]);
    const slow = [6, 3, 0, 1];
    // 95th of 100 lies among the 6 between 10 and 20 s: interpolated there, not reported as the 90 s maximum.
    expect(percentileOf(h, 95, 90_000, slow)).toEqual({ value: 18_333, above: false });
    expect(percentileOf(h, 99.5, 90_000, slow)).toEqual({ value: 60_000, above: true });
    // Without the split (older samples) the same responses are only known to be over 10 s.
    expect(percentileOf(h, 95, 90_000)).toEqual({ value: 10_000, above: true });
    // A split that does not add up is not used.
    expect(percentileOf(h, 95, 90_000, [1, 1, 1, 1])).toEqual({ value: 10_000, above: true });
  });

  it('windows sum their slow split only while every slow response has one (older samples make it unknown)', async () => {
    const withSplit = (ms: number) => [hist([[ms, 1]]), (() => { const s = emptySlowHistogram(); s[slowBucket(ms)]! += 1; return s; })()] as const;
    expect(sumHistograms([withSplit(15_000), withSplit(45_000), [hist([[50, 3]]), undefined]]).slow).toEqual([1, 0, 1, 0]);
    expect(sumHistograms([withSplit(15_000), [hist([[45_000, 1]]), undefined]]).slow).toBeNull();
    const r = combineWindows([{ total: 2, hist: withSplit(15_000)[0].map((v, i) => v + withSplit(70_000)[0][i]!), slow: [1, 0, 0, 1], maxMs: 70_000 }], 60, NOW.toISOString());
    expect(r).toMatchObject({ p99Ms: 60_000, p99Above: true, lowSample: true, maxMs: 70_000 });
  });

  it('combines the event loop and the connection pool of the windows; none measured is null', async () => {
    const r = combineWindows(
      [
        { total: 60, hist: hist([[50, 60]]), loop: { meanMs: 10, p99Ms: 40, maxMs: 300 }, pool: { size: 10, peakInUse: 4, peakWaiting: 0, meanWaiting: 0 } },
        { total: 60, hist: hist([[50, 60]]), loop: { meanMs: 20, p99Ms: 900, maxMs: 1200 }, pool: { size: 10, peakInUse: 10, peakWaiting: 6, meanWaiting: 0.5 } },
      ],
      10,
      NOW.toISOString(),
    );
    expect(r.eventLoop).toEqual({ meanMs: 15, p99Ms: 900, maxMs: 1200 });
    expect(r.pool).toEqual({ size: 10, peakInUse: 10, peakWaiting: 6, meanWaiting: 0.25 });
    expect(r.lowSample).toBe(false);
    expect(combineWindows([{ total: 1, hist: hist([[50, 1]]) }], 10, NOW.toISOString())).toMatchObject({ eventLoop: null, pool: null, lowSample: true });
  });
});

const sample = (over: Partial<ApplicationSample> = {}): Partial<ApplicationSample> => ({
  from: at(600),
  to: at(300),
  total: 100,
  byClass: { '2xx': 90, '3xx': 0, '4xx': 8, '5xx': 2 },
  codes: { '200': 90, '401': 8, '500': 2 },
  hist: hist([[20, 98], [3000, 2]]),
  sumMs: 2000 + 6000,
  maxMs: 3200,
  aborted: 1,
  timeouts: 0,
  exceptions: 2,
  errors: [{ at: at(400), method: 'POST', route: '/api/expenses', status: 500, code: 'TypeError' }],
  ...over,
});

describe('combining windows', () => {
  it('sums counts, rates and histograms; recent errors newest first', () => {
    const later = sample({ from: at(300), to: at(0), total: 50, byClass: { '2xx': 50, '3xx': 0, '4xx': 0, '5xx': 0 }, codes: { '200': 50 }, hist: hist([[20, 50]]), sumMs: 1000, maxMs: 40, aborted: 0, exceptions: 0, errors: [{ at: at(10), method: 'GET', route: '/api/wallets/:id', status: 503, code: 'HTTP_503' }] });
    const r = combineWindows([sample(), later], 10, NOW.toISOString());
    expect(r).toMatchObject({ requests: 150, perMinute: 15, rate5xxPct: 1.3, rate4xxPct: 5.3, aborted: 1, exceptions: 2, maxMs: 3200, windowMinutes: 10 });
    expect(r.codes).toEqual({ '200': 140, '401': 8, '500': 2 });
    expect(r.avgMs).toBe(60);
    expect(r.recentErrors.map((e) => e.status)).toEqual([503, 500]);
    expect(r.p95Ms).not.toBeNull();
  });

  it('no request: zero counts, unknown latency and rates (never a made-up 0 ms)', () => {
    const r = combineWindows([{ total: 0, hist: emptyHistogram() }], 60, NOW.toISOString());
    expect(r).toMatchObject({ requests: 0, perMinute: 0, avgMs: null, p50Ms: null, p95Ms: null, rate5xxPct: null });
  });

  it('malformed windows count as empty', () => {
    const r = combineWindows([{ total: Number.NaN, hist: ['x'] as unknown as number[], byClass: undefined, codes: { abc: 3 } as Record<string, number> }], 5, NOW.toISOString());
    expect(r.requests).toBe(0);
    expect(r.codes).toEqual({});
  });
});

describe('endpoints', () => {
  it('summed per method + template across windows; slowest p95 first', () => {
    const w1 = [
      { m: 'GET', r: '/api/wallets', n: 50, e4: 0, e5: 0, sumMs: 500, maxMs: 30, hist: hist([[10, 50]]) },
      { m: 'POST', r: '/api/reports/:id', n: 5, e4: 1, e5: 1, sumMs: 9000, maxMs: 2600, hist: hist([[2000, 5]]) },
    ];
    const w2 = [{ m: 'GET', r: '/api/wallets', n: 50, e4: 2, e5: 0, sumMs: 700, maxMs: 40, hist: hist([[20, 50]]) }, { bad: true }];
    const e = combineEndpoints([w1, w2, null]);
    expect(e.map((x) => `${x.method} ${x.route}`)).toEqual(['POST /api/reports/:id', 'GET /api/wallets']);
    expect(e[1]).toMatchObject({ requests: 100, errors4xx: 2, avgMs: 12, maxMs: 40 });
    expect(e[0]!.p95Ms).toBeGreaterThan(1000);
  });
});

// ---------------------------------------------------------------- the checks

const http = (over: Partial<HttpReadings> = {}): HttpReadings => ({
  checkedAt: at(0),
  windowMinutes: 60,
  requests: 600,
  perMinute: 10,
  byClass: { '2xx': 590, '3xx': 0, '4xx': 10, '5xx': 0 },
  codes: { '200': 590, '401': 10 },
  avgMs: 30,
  p50Ms: 20,
  p95Ms: 120,
  p99Ms: 300,
  p50Above: false,
  p95Above: false,
  p99Above: false,
  lowSample: false,
  maxMs: 900,
  eventLoop: { meanMs: 5, p99Ms: 20, maxMs: 40 },
  pool: { size: 10, peakInUse: 2, peakWaiting: 0, meanWaiting: 0 },
  rate4xxPct: 1.7,
  rate5xxPct: 0,
  aborted: 0,
  timeouts: 0,
  exceptions: 0,
  recentErrors: [],
  ...over,
});
const application = (over: Partial<ApplicationReadings> = {}): ApplicationReadings => ({
  checkedAt: at(0),
  uptimeSeconds: 7200,
  startedAt: at(7200),
  daily: { scheduled: true, lastRunAt: at(3 * 3600), lastStatus: 'ok', stalled: false, lastSuccessAt: at(3 * 3600) },
  market: { failed24h: 0, runs24h: 70, lastRunAt: at(600) },
  email: { configured: true, dailyLimit: 0, failed7d: 0, pending: 0, production: true },
  sessions: { active: 25, online15m: 2, usersActive24h: 5, usersActive7d: 12 },
  http: http(),
  jobs: { checkedAt: at(0), news: { lastRunAt: at(600), lastOkAt: at(600), lastStatus: 'ok', runs24h: 72, failed24h: 0 }, samples: { database: at(120), application: at(120) }, providers: [] },
  ...over,
});
const GB = 1024 ** 3;
const server = (over: Partial<ServerReadings> = {}): ServerReadings => ({
  checkedAt: at(60),
  os: { name: 'Ubuntu 24.04.3 LTS', kernel: '6.8.0', arch: 'x86_64' },
  cpuPct: 5,
  cores: 12,
  load: { one: 0.5, five: 0.4, fifteen: 0.3 },
  memory: { totalBytes: 48 * GB, availableBytes: 40 * GB, swapTotalBytes: 0, swapUsedBytes: 0 },
  disk: { totalBytes: 484 * GB, usedBytes: 19 * GB },
  inodes: { total: 1000, used: 100 },
  network: [{ name: 'eth0', rxBytes: 1, txBytes: 1, rxBps: 1000, txBps: 2000, errors: 0, drops: 0, newProblems: 0 }],
  diskIo: [{ name: 'sda', readBps: 0, writeBps: 1000, utilPct: 1 }],
  uptimeSeconds: 86_400,
  cert: { notAfter: '2027-02-13T19:03:59Z', daysLeft: 84, error: null },
  ...over,
});
const container = (name: string, over = {}) => ({ name, status: 'running', health: 'healthy', restarts: 0, image: null, startedAt: at(3600), cpuPct: 1, memUsedBytes: 100e6, memLimitBytes: 1e9, failingStreak: 0, oomKilled: false, exitCode: 0, ...over });
const root = (over: Partial<HostRootReadings> = {}): HostRootReadings => ({
  checkedAt: at(120),
  containers: [container('mally-app-1'), container('mally-postgres-1')],
  unexpectedExits24h: 0,
  docker: { checkedAt: at(1800), imagesCount: 10, imagesBytes: 4 * GB, imagesReclaimableBytes: 1 * GB, containersBytes: 0, volumesCount: 2, volumesBytes: 1e6, buildCacheBytes: 0 },
  postgres: { total: 5, active: 1, idle: 4, idleInTransaction: 0, waiting: 0, max: 100, waitingLocks: 0, oldestXactSeconds: null, tempBytes: 0 },
  firewallActive: true,
  fail2ban: { jails: 1, banned: 0 },
  services: { fail2ban: true, ssh: true, docker: true },
  updates: { total: 0, security: 0 },
  rebootRequired: false,
  timers: [{ unit: 'mally-monitor', active: true, lastRunAt: at(120), result: 'success' }],
  deployedCommit: 'a'.repeat(40),
  mainCommit: 'a'.repeat(40),
  backup: { status: 'ok', at: at(6 * 3600), name: 'mally-x.dump', sizeBytes: 3e6, mirrorVerified: true },
  backupsKept: { count: 14, totalBytes: 40e6 },
  encrypted: { status: 'ok', at: at(5 * 3600), name: 'mally-x' },
  ...over,
});
const files = (over: Partial<HostFiles> = {}): HostFiles => ({ available: true, readAt: NOW.toISOString(), server: server(), root: root(), restoreTest: null, ...over });
const readings = (over: Partial<MonitoringReadings> = {}): MonitoringReadings => ({
  database: { checkedAt: at(0), reachable: true, latencyMs: 3, sizeBytes: 50e6, sizeBytesBefore: null, sizeBeforeAt: null, connections: { total: 4, active: 1, idle: 3, idleInTransaction: 0, max: 100 }, longQueries: 0, cacheHitPct: 99.9, deadlocks24h: 0, deadlocksSince: at(86_400), pool: { total: 2, idle: 2, waiting: 0, max: 10 }, migrationsPending: [] },
  application: application(),
  security: { checkedAt: at(0), failedLogins24h: 0, rateLimited24h: 0, mcpAuthFailed24h: 0 },
  host: files(),
  deployments: { available: true, records: [{ at: at(3600), kind: 'auto', commit: 'a'.repeat(40), previous: 'b'.repeat(40), exitCode: 0, result: 'deployed', message: null, durationSeconds: 120, source: 'recorded' }] },
  ...over,
});
const check = (r: MonitoringReadings, part: keyof ReturnType<typeof evaluateMonitoring>['parts'], key: string) => evaluateMonitoring(r, th, NOW).parts[part].checks.find((c) => c.key === key)!;

describe('the eight parts', () => {
  it('everything fresh and within limits: every part healthy except the restore test never run (a warning)', () => {
    const h = evaluateMonitoring(readings(), th, NOW);
    for (const [k, p] of Object.entries(h.parts)) {
      if (k === 'backup') continue;
      expect(p.checks.filter((c) => c.state !== 'healthy').map((c) => `${c.key}:${c.state}:${c.reason}`), k).toEqual([]);
    }
    expect(h.parts.backup.checks.find((c) => c.key === 'backup.restoreTested')).toMatchObject({ state: 'warning', value: 'never' });
  });

  it('no host folder: the infrastructure, security, backup and deployment checks are unknown with the reason', () => {
    const h = evaluateMonitoring(readings({ host: NO_HOST_FILES(NOW) }), th, NOW);
    for (const k of ['server', 'backup'] as const) for (const c of h.parts[k].checks) expect(c).toMatchObject({ state: 'unknown', reason: 'collector_unavailable' });
    expect(h.parts.deployments.checks.find((c) => c.key === 'deploy.version')).toMatchObject({ state: 'unknown' });
    expect(h.overall).not.toBe('healthy');
  });
});

describe('application performance and errors', () => {
  it('p95 against its threshold; 5xx rate, unexpected errors and timeouts against theirs', () => {
    expect(check(readings({ application: application({ http: http({ p95Ms: 1500 }) }) }), 'application', 'perf.p95').state).toBe('warning');
    expect(check(readings({ application: application({ http: http({ p95Ms: 4000 }) }) }), 'application', 'perf.p95').state).toBe('critical');
    expect(check(readings({ application: application({ http: http({ rate5xxPct: 2 }) }) }), 'errors', 'err.rate5xx').state).toBe('warning');
    expect(check(readings({ application: application({ http: http({ rate5xxPct: 6 }) }) }), 'errors', 'err.rate5xx').state).toBe('critical');
    expect(check(readings({ application: application({ http: http({ exceptions: 12 }) }) }), 'errors', 'err.exceptions').state).toBe('critical');
    expect(check(readings({ application: application({ http: http({ timeouts: 3, aborted: 3 }) }) }), 'errors', 'err.timeouts')).toMatchObject({ state: 'warning', value: 6 });
    // Client errors are shown, never alerted on.
    expect(check(readings({ application: application({ http: http({ rate4xxPct: 60 }) }) }), 'errors', 'err.rate4xx').state).toBe('healthy');
  });

  it('a quiet hour: latency unknown (said why), no failed request known (0), never invented', () => {
    const quiet = readings({ application: application({ http: http({ requests: 0, perMinute: 0, p95Ms: null, avgMs: null, rate5xxPct: null, rate4xxPct: null, byClass: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 } }) }) });
    expect(check(quiet, 'application', 'perf.p95')).toMatchObject({ state: 'unknown', reason: 'no_requests' });
    expect(check(quiet, 'errors', 'err.rate5xx')).toMatchObject({ state: 'healthy', reason: 'no_requests', value: null });
  });

  it('not measured (serverless): every request check unknown', () => {
    const r = evaluateMonitoring(readings({ application: application({ http: null }) }), th, NOW);
    for (const c of r.parts.errors.checks) expect(c).toMatchObject({ state: 'unknown', reason: 'not_measured' });
    expect(r.parts.application.checks.find((c) => c.key === 'perf.p95')).toMatchObject({ state: 'unknown', reason: 'not_measured' });
  });
});

describe('infrastructure', () => {
  it('a stopped or unhealthy container is critical and named; memory near its limit against the threshold', () => {
    const down = readings({ host: files({ root: root({ containers: [container('mally-app-1', { health: 'unhealthy' }), container('mally-web-1', { status: 'exited', health: null })] }) }) });
    const c = check(down, 'server', 'server.containers');
    expect(c).toMatchObject({ state: 'critical', reason: 'containers_down', value: 0 });
    expect(String(c.detail?.down)).toContain('mally-web-1: exited');
    const full = readings({ host: files({ root: root({ containers: [container('mally-app-1', { memUsedBytes: 0.96e9, memLimitBytes: 1e9 })] }) }) });
    expect(check(full, 'server', 'server.containerMemory')).toMatchObject({ state: 'critical', value: 96, detail: { container: 'mally-app-1' } });
  });

  it('disk I/O, inodes and new network errors decide their states; a first reading has no rate yet', () => {
    expect(check(readings({ host: files({ server: server({ diskIo: [{ name: 'sda', readBps: 0, writeBps: 0, utilPct: 97 }] }) }) }), 'server', 'server.diskio').state).toBe('critical');
    expect(check(readings({ host: files({ server: server({ inodes: { total: 100, used: 85 } }) }) }), 'server', 'server.inodes').state).toBe('warning');
    expect(check(readings({ host: files({ server: server({ network: [{ name: 'eth0', rxBytes: 1, txBytes: 1, rxBps: 1, txBps: 1, errors: 9, drops: 0, newProblems: 3 }] }) }) }), 'server', 'server.network')).toMatchObject({ state: 'warning', reason: 'net_errors' });
    expect(check(readings({ host: files({ server: server({ network: [{ name: 'eth0', rxBytes: 1, txBytes: 1, rxBps: null, txBps: null, errors: 0, drops: 0, newProblems: null }] }) }) }), 'server', 'server.network')).toMatchObject({ state: 'unknown', reason: 'first_reading' });
  });

  it('old readings are unknown, never healthy (Docker\'s hourly disk usage has its own, longer limit)', () => {
    expect(check(readings({ host: files({ server: server({ checkedAt: at(3600) }) }) }), 'server', 'server.cpu')).toMatchObject({ state: 'unknown', freshness: 'stale' });
    expect(check(readings({ host: files({ root: root({ docker: { ...root().docker!, checkedAt: at(90 * 60) } }) }) }), 'server', 'server.dockerDisk').state).toBe('healthy');
    expect(check(readings({ host: files({ root: root({ docker: { ...root().docker!, checkedAt: at(3 * 3600) } }) }) }), 'server', 'server.dockerDisk')).toMatchObject({ state: 'unknown', freshness: 'stale' });
  });
});

describe('database (the superuser view from the host monitor)', () => {
  it('waiting locks and the oldest open transaction against their thresholds; no open transaction is fine', () => {
    const pg = (over: Partial<NonNullable<HostRootReadings['postgres']>>) => readings({ host: files({ root: root({ postgres: { ...root().postgres!, ...over } }) }) });
    expect(check(pg({ waitingLocks: 6 }), 'database', 'db.waitingLocks').state).toBe('critical');
    expect(check(pg({ oldestXactSeconds: 15 * 60 }), 'database', 'db.oldestXact')).toMatchObject({ state: 'warning', value: 15 });
    expect(check(pg({}), 'database', 'db.oldestXact')).toMatchObject({ state: 'healthy', reason: 'none_open' });
    expect(check(readings({ host: files({ root: root({ postgres: null }) }) }), 'database', 'db.sessions')).toMatchObject({ state: 'unknown', reason: 'not_available' });
  });
});

describe('security from the host', () => {
  it('fail2ban stopped is a warning; pending security updates or a waiting reboot are warnings; unknown when not read', () => {
    expect(check(readings({ host: files({ root: root({ services: { fail2ban: false, ssh: true, docker: true } }) }) }), 'security', 'sec.fail2ban')).toMatchObject({ state: 'warning', reason: 'service_inactive' });
    expect(check(readings({ host: files({ root: root({ updates: { total: 5, security: 2 } }) }) }), 'security', 'sec.updates')).toMatchObject({ state: 'warning', reason: 'security_updates', value: 2 });
    expect(check(readings({ host: files({ root: root({ rebootRequired: true }) }) }), 'security', 'sec.updates')).toMatchObject({ state: 'warning', reason: 'reboot_required' });
    expect(check(readings({ host: files({ root: root({ updates: null, rebootRequired: null }) }) }), 'security', 'sec.updates')).toMatchObject({ state: 'unknown' });
    expect(check(readings({ host: files({ root: root({ services: null }) }) }), 'security', 'sec.fail2ban').state).toBe('unknown');
  });
});

describe('deployments', () => {
  it('the newest outcome decides: deployed healthy, rolled back a warning, failed critical; no history unknown', () => {
    const rec = (result: MonitoringReadings['deployments']['records'][number]['result']) => readings({ deployments: { available: true, records: [{ ...readings().deployments.records[0]!, result }] } });
    expect(check(rec('deployed'), 'deployments', 'deploy.last').state).toBe('healthy');
    expect(check(rec('rolled_back'), 'deployments', 'deploy.last').state).toBe('warning');
    expect(check(rec('failed'), 'deployments', 'deploy.last').state).toBe('critical');
    expect(check(readings({ deployments: { available: true, records: [] } }), 'deployments', 'deploy.last')).toMatchObject({ state: 'unknown', reason: 'no_history_yet' });
    expect(check(readings({ deployments: { available: false, records: [] } }), 'deployments', 'deploy.last').state).toBe('unknown');
    expect(check(readings({ host: files({ root: root({ mainCommit: 'b'.repeat(40) }) }) }), 'deployments', 'deploy.version')).toMatchObject({ state: 'warning', reason: 'main_ahead' });
  });
});

describe('background jobs', () => {
  it('news against its age; samples late is a warning (but not just after a start); a failed timer is a warning', () => {
    const jobs = application().jobs!;
    expect(check(readings({ application: application({ jobs: { ...jobs, news: { ...jobs.news!, lastOkAt: at(3 * 3600) } } }) }), 'jobs', 'jobs.news')).toMatchObject({ state: 'warning', reason: 'overdue' });
    expect(check(readings({ application: application({ jobs: { ...jobs, news: { ...jobs.news!, lastOkAt: null } } }) }), 'jobs', 'jobs.news')).toMatchObject({ state: 'warning', reason: 'never_ran' });
    const late = { ...jobs, samples: { database: at(3600), application: at(120) } };
    expect(check(readings({ application: application({ jobs: late }) }), 'jobs', 'jobs.sampler')).toMatchObject({ state: 'warning', reason: 'sampler_late' });
    expect(check(readings({ application: application({ jobs: late, uptimeSeconds: 30 }) }), 'jobs', 'jobs.sampler')).toMatchObject({ state: 'unknown', reason: 'just_started' });
    expect(check(readings({ application: application({ jobs: null }) }), 'jobs', 'jobs.news').state).toBe('unknown');
    const failed = readings({ host: files({ root: root({ timers: [{ unit: 'mally-backup-encrypt', active: true, lastRunAt: at(3600), result: 'exit-code' }] }) }) });
    expect(check(failed, 'jobs', 'jobs.timers')).toMatchObject({ state: 'warning', reason: 'timer_failed' });
  });
});
