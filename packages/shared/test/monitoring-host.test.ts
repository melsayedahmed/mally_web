/**
 * Server and backup health from the host's monitoring files: the unprivileged
 * collector (CPU, memory, disk, load, certificate), the root monitor (containers,
 * backups, firewall, deployed commit) and the restore test. Each step of a backup
 * is its own check; a missing or late collector is never read as healthy.
 */
import { describe, expect, it } from 'vitest';
import {
  type HostFiles,
  type HostRootReadings,
  type MonitoringReadings,
  type ServerReadings,
  NO_HOST_FILES,
  defaultThresholds,
  evaluateMonitoring,
} from '../src';

const NOW = new Date('2026-11-21T12:00:00Z');
const at = (secondsAgo: number) => new Date(NOW.getTime() - secondsAgo * 1000).toISOString();
const th = defaultThresholds();
const GB = 1024 ** 3;

const server = (over: Partial<ServerReadings> = {}): ServerReadings => ({
  checkedAt: at(60),
  os: { name: 'Ubuntu 24.04.3 LTS', kernel: '6.8.0-90-generic', arch: 'x86_64' },
  inodes: { total: 32_000_000, used: 640_000 },
  network: [{ name: 'eth0', rxBytes: 9e9, txBytes: 4e9, rxBps: 12_000, txBps: 30_000, errors: 0, drops: 0, newProblems: 0 }],
  diskIo: [{ name: 'sda', readBps: 1000, writeBps: 250_000, utilPct: 2.5 }],
  cpuPct: 7.5,
  cores: 12,
  load: { one: 0.6, five: 0.4, fifteen: 0.3 },
  memory: { totalBytes: 48 * GB, availableBytes: 40 * GB, swapTotalBytes: 0, swapUsedBytes: 0 },
  disk: { totalBytes: 484 * GB, usedBytes: 17 * GB },
  uptimeSeconds: 10 * 86_400,
  cert: { notAfter: '2027-02-13T19:03:59Z', daysLeft: 84, error: null },
  ...over,
});
const root = (over: Partial<HostRootReadings> = {}): HostRootReadings => ({
  checkedAt: at(120),
  containers: ['app', 'web', 'postgres', 'cron', 'backup'].map((n) => ({ name: `mally-${n}-1`, status: 'running', health: n === 'app' || n === 'postgres' ? 'healthy' : null, restarts: 0, image: `mally-${n}:latest`, startedAt: at(3600), cpuPct: 0.5, memUsedBytes: 100 * 1024 ** 2, memLimitBytes: 512 * 1024 ** 2, failingStreak: 0, oomKilled: false, exitCode: 0 })),
  unexpectedExits24h: 0,
  docker: { checkedAt: at(1800), imagesCount: 12, imagesBytes: 4 * GB, imagesReclaimableBytes: 2 * GB, containersBytes: 1e6, volumesCount: 3, volumesBytes: 60e6, buildCacheBytes: 1 * GB },
  postgres: { total: 6, active: 1, idle: 5, idleInTransaction: 0, waiting: 0, max: 100, waitingLocks: 0, oldestXactSeconds: null, tempBytes: 0 },
  services: { fail2ban: true, ssh: true, docker: true },
  updates: { total: 0, security: 0 },
  rebootRequired: false,
  timers: [{ unit: 'mally-monitor', active: true, lastRunAt: at(120), result: 'success' }],
  backupsKept: { count: 14, totalBytes: 44e6 },
  firewallActive: true,
  fail2ban: { jails: 1, banned: 2 },
  deployedCommit: 'a'.repeat(40),
  mainCommit: 'a'.repeat(40),
  backup: { status: 'ok', at: at(10 * 3600), name: 'mally-20261121-013000.dump', sizeBytes: 3_200_000, mirrorVerified: true },
  encrypted: { status: 'ok', at: at(9 * 3600), name: 'mally-20261121-013000' },
  ...over,
});
const host = (over: Partial<HostFiles> = {}): HostFiles => ({
  available: true,
  readAt: NOW.toISOString(),
  server: server(),
  root: root(),
  restoreTest: { status: 'ok', testedAt: at(2 * 86_400), dump: 'mally-20261119-013000.dump', durationSeconds: 14, tables: 120, migrations: 106, lastMigration: '0106_monitoring', error: null },
  ...over,
});
const evaluate = (h: HostFiles) => {
  const r: Pick<MonitoringReadings, 'host'> & Partial<MonitoringReadings> = { host: h };
  // Database / application / security readings do not matter here; the parts under test only read `host`.
  return evaluateMonitoring(
    {
      database: { checkedAt: NOW.toISOString(), reachable: true, latencyMs: 3, sizeBytes: 1, sizeBytesBefore: null, sizeBeforeAt: null, connections: null, longQueries: 0, cacheHitPct: 99, deadlocks24h: 0, deadlocksSince: null, pool: null, migrationsPending: [] },
      application: {
        checkedAt: NOW.toISOString(),
        uptimeSeconds: 1,
        startedAt: NOW.toISOString(),
        daily: { scheduled: true, lastRunAt: at(3600), lastStatus: 'ok', stalled: false, lastSuccessAt: at(3600) },
        market: { failed24h: 0, runs24h: 1, lastRunAt: null },
        email: { configured: true, dailyLimit: 0, failed7d: 0, pending: 0, production: true },
        sessions: null,
        http: null,
        jobs: null,
      },
      deployments: { available: true, records: [] },
      security: { checkedAt: NOW.toISOString(), failedLogins24h: 0, rateLimited24h: 0, mcpAuthFailed24h: 0 },
      ...r,
    },
    th,
    NOW,
  );
};
const check = (h: HostFiles, part: 'server' | 'security' | 'backup' | 'deployments', key: string) => evaluate(h).parts[part].checks.find((c) => c.key === key)!;

describe('server', () => {
  it('all readings fresh and within limits: healthy, with the values from the collector', () => {
    const r = evaluate(host());
    expect(r.parts.server.state).toBe('healthy');
    expect(r.parts.backup.state).toBe('healthy');
    expect(check(host(), 'server', 'server.memory')).toMatchObject({ state: 'healthy', value: 16.7, source: 'host', freshness: 'fresh' });
    expect(check(host(), 'server', 'server.disk')).toMatchObject({ value: 3.5 });
    expect(check(host(), 'server', 'server.load')).toMatchObject({ value: 0.05, detail: { cores: 12 } });
    expect(check(host(), 'server', 'server.containers')).toMatchObject({ state: 'healthy', value: 5, detail: { total: 5, down: null } });
    expect(check(host(), 'server', 'server.collector')).toMatchObject({ state: 'healthy', value: 1, unit: 'minutes' });
  });

  it('thresholds decide CPU, memory, disk and load', () => {
    const h = host({ server: server({ cpuPct: 97, disk: { totalBytes: 100 * GB, usedBytes: 85 * GB }, load: { one: 24, five: 20, fifteen: 10 } }) });
    expect(check(h, 'server', 'server.cpu').state).toBe('critical');
    expect(check(h, 'server', 'server.disk').state).toBe('warning');
    expect(check(h, 'server', 'server.load')).toMatchObject({ state: 'warning', value: 2 });
  });

  it('a late collector is a warning, then critical; its old readings are unknown, not healthy', () => {
    const late = host({ server: server({ checkedAt: at(20 * 60) }) });
    expect(check(late, 'server', 'server.collector')).toMatchObject({ state: 'warning', reason: 'collector_late', value: 20 });
    expect(check(late, 'server', 'server.cpu')).toMatchObject({ state: 'unknown', reason: 'stale', freshness: 'stale' });
    expect(check(host({ server: server({ checkedAt: at(90 * 60) }) }), 'server', 'server.collector').state).toBe('critical');
  });

  it('folder mounted but a collector file missing: that collector is critical (not running), its readings unknown', () => {
    const h = host({ server: null });
    expect(check(h, 'server', 'server.collector')).toMatchObject({ state: 'critical', reason: 'not_running', value: null });
    expect(check(h, 'server', 'server.cpu').state).toBe('unknown');
    expect(check(host({ root: null }), 'server', 'server.monitor')).toMatchObject({ state: 'critical', reason: 'not_running' });
  });

  it('a stopped or unhealthy container is critical and named; unexpected exits against the threshold', () => {
    const cs = root().containers!.map((c) => (c.name === 'mally-cron-1' ? { ...c, status: 'exited' } : c));
    const h = host({ root: root({ containers: cs, unexpectedExits24h: 2 }) });
    expect(check(h, 'server', 'server.containers')).toMatchObject({ state: 'critical', value: 4, reason: 'containers_down', detail: { down: 'mally-cron-1: exited' } });
    expect(check(h, 'server', 'server.restarts')).toMatchObject({ state: 'warning', value: 2 });
  });

  it('deployed commit behind main is a warning; main unknown is unknown', () => {
    expect(check(host({ root: root({ mainCommit: 'b'.repeat(40) }) }), 'deployments', 'deploy.version')).toMatchObject({ state: 'warning', reason: 'main_ahead', value: 'a'.repeat(12) });
    expect(check(host({ root: root({ mainCommit: null }) }), 'deployments', 'deploy.version')).toMatchObject({ state: 'unknown', reason: 'main_unknown' });
  });

  it('no host folder at all: every server and backup check unknown with the reason', () => {
    const r = evaluate(NO_HOST_FILES(NOW));
    for (const part of ['server', 'backup'] as const) for (const c of r.parts[part].checks) expect(c).toMatchObject({ state: 'unknown', reason: 'collector_unavailable' });
  });
});

describe('security from the host', () => {
  it('certificate days left against the threshold; expired is critical; unreadable is unknown', () => {
    expect(check(host(), 'security', 'sec.cert')).toMatchObject({ state: 'healthy', value: 84 });
    expect(check(host({ server: server({ cert: { notAfter: null, daysLeft: 10, error: null } }) }), 'security', 'sec.cert').state).toBe('warning');
    expect(check(host({ server: server({ cert: { notAfter: null, daysLeft: -1, error: null } }) }), 'security', 'sec.cert')).toMatchObject({ state: 'critical', reason: 'expired' });
    expect(check(host({ server: server({ cert: { notAfter: null, daysLeft: null, error: 'timeout' } }) }), 'security', 'sec.cert')).toMatchObject({ state: 'unknown', reason: 'cert_unreadable' });
  });

  it('firewall inactive is critical; fail2ban counts only (no addresses)', () => {
    expect(check(host(), 'security', 'sec.firewall')).toMatchObject({ state: 'healthy', value: 'active' });
    expect(check(host(), 'security', 'sec.fail2ban')).toMatchObject({ state: 'healthy', value: 'active', detail: { jails: 1, banned: 2, ssh: 'active' } });
    expect(check(host({ root: root({ firewallActive: false }) }), 'security', 'sec.firewall')).toMatchObject({ state: 'critical', reason: 'firewall_inactive' });
  });
});

describe('backups: created, verified, encrypted copy and restore tested are separate', () => {
  it('each step has its own state', () => {
    const ids = evaluate(host()).parts.backup.checks.map((c) => c.key);
    expect(ids).toEqual(['backup.created', 'backup.verified', 'backup.offsite', 'backup.restoreTested', 'backup.kept']);
    expect(check(host(), 'backup', 'backup.created')).toMatchObject({ state: 'healthy', value: 10, detail: { name: 'mally-20261121-013000.dump', size: 3_200_000 } });
    expect(check(host(), 'backup', 'backup.verified')).toMatchObject({ state: 'healthy', value: 'yes' });
    expect(check(host(), 'backup', 'backup.restoreTested')).toMatchObject({ state: 'healthy', value: 2, detail: { tables: 120, migrations: 106 } });
  });

  it('a failed dump: created and verified critical; an old dump: too old', () => {
    const failed = host({ root: root({ backup: { status: 'failed', at: at(3600), name: null, sizeBytes: null, mirrorVerified: null } }) });
    expect(check(failed, 'backup', 'backup.created')).toMatchObject({ state: 'critical', reason: 'failed' });
    expect(check(failed, 'backup', 'backup.verified')).toMatchObject({ state: 'critical', reason: 'not_verified' });
    const old = host({ root: root({ backup: { ...root().backup, at: at(30 * 3600) } }) });
    expect(check(old, 'backup', 'backup.created')).toMatchObject({ state: 'warning', reason: 'too_old', value: 30 });
  });

  it('the mirror copy missing is a warning on "verified"', () => {
    expect(check(host({ root: root({ backup: { ...root().backup, mirrorVerified: false } }) }), 'backup', 'backup.verified')).toMatchObject({ state: 'warning', reason: 'mirror_missing' });
  });

  it('a restore never tested says "never" (a warning, not unknown); a failed restore is critical; an old one too old', () => {
    expect(check(host({ restoreTest: null }), 'backup', 'backup.restoreTested')).toMatchObject({ state: 'warning', value: 'never', reason: 'never_tested' });
    expect(check(host({ restoreTest: { ...host().restoreTest!, status: 'failed', error: 'pg_restore' } }), 'backup', 'backup.restoreTested')).toMatchObject({ state: 'critical', reason: 'restore_failed' });
    expect(check(host({ restoreTest: { ...host().restoreTest!, testedAt: at(10 * 86_400) } }), 'backup', 'backup.restoreTested')).toMatchObject({ state: 'warning', reason: 'too_old' });
  });

  it('the encrypted copy is its own check', () => {
    expect(check(host({ root: root({ encrypted: { status: 'missing', at: null, name: null } }) }), 'backup', 'backup.offsite')).toMatchObject({ state: 'critical', reason: 'never_created' });
  });
});
