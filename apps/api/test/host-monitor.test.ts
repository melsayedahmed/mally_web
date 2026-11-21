/**
 * The status page reads the host's monitoring folder (mounted read-only in
 * production): the unprivileged collector's readings, the root monitor's
 * container / backup / firewall status, the restore test and the deployment
 * history. Missing or malformed files are unknown — never zero, never healthy —
 * and the API only reads (it has no Docker socket and writes nothing there).
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseDeploys, parseRoot, parseServer, readHostMonitor } from '../src/services/host-monitor.service';
import { type TestContext, createTestContext } from './helpers';

const dir = mkdtempSync(join(tmpdir(), 'mally-monitor-'));
const now = new Date();
const ago = (s: number) => new Date(now.getTime() - s * 1000).toISOString();
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

const host = {
  v: 2,
  checked_at: ago(60),
  os: { name: 'Ubuntu 24.04.3 LTS', kernel: '6.8.0-90-generic', arch: 'x86_64' },
  inodes_total: 32_000_000,
  inodes_used: 640_000,
  net: [{ name: 'eth0', rx_bytes: 9e9, tx_bytes: 4e9, rx_bps: 12000, tx_bps: 30000, errors: 0, drops: 0, new_problems: 0 }],
  disk_io: [{ name: 'sda', read_bps: 1000, write_bps: 250000, util_pct: 2.5 }],
  cpu_pct: 4.2,
  cores: 12,
  load: [0.5, 0.4, 0.3],
  mem_total_kb: 48 * 1024 * 1024,
  mem_available_kb: 40 * 1024 * 1024,
  swap_total_kb: 0,
  swap_free_kb: 0,
  disk_total_kb: 500 * 1024 * 1024,
  disk_used_kb: 20 * 1024 * 1024,
  uptime_s: 864_000,
  cert: { not_after: '2027-02-13T19:03:59Z', days_left: 84, error: null },
};
const status = {
  // The fields the Windows task already reads stay as they were.
  state: 'ok',
  checked_at: ago(90),
  disk_pct: 4,
  mem_available_mb: 40960,
  backup: 'ok mally-x.dump',
  encrypted: 'ok mally-x',
  daily_jobs: 'ok',
  problems: [],
  v: 2,
  containers: [
    { name: 'mally-app-1', status: 'running', health: 'healthy', restarts: 0, image: 'mally-app:latest', started_at: ago(3600), cpu_pct: 0.8, mem_used_bytes: 200e6, mem_limit_bytes: 1610612736, failing_streak: 0, oom_killed: false, exit_code: 0 },
    { name: 'mally-postgres-1', status: 'running', health: 'healthy', restarts: 0, image: 'postgres:18', started_at: ago(7200), cpu_pct: 0.3, mem_used_bytes: 90e6, mem_limit_bytes: 4294967296 },
    { name: 'mally-web-1', status: 'running', health: null, restarts: 0, image: 'mally-web:latest', cpu_pct: null, mem_used_bytes: null, mem_limit_bytes: null },
  ],
  docker_df: { checked_at: ago(1200), rows: [{ type: 'Images', count: 12, bytes: 4e9, reclaimable: 2e9 }, { type: 'Local Volumes', count: 3, bytes: 60e6, reclaimable: 0 }, { type: 'Build Cache', count: 40, bytes: 1e9, reclaimable: 1e9 }] },
  postgres: { total: 6, active: 1, idle: 5, idle_tx: 0, waiting: 0, max: 100, waiting_locks: 0, oldest_xact_s: null, temp_bytes: 0 },
  services: { fail2ban: true, ssh: true, docker: true },
  updates: { total: 3, security: 0 },
  reboot_required: false,
  timers: [{ unit: 'mally-monitor', active: true, last_run_at: ago(100), result: 'success' }],
  backups_kept: { count: 14, total_bytes: 44e6 },
  unexpected_exits_24h: 0,
  firewall: 'active',
  fail2ban: { jails: 1, banned: 3 },
  deployed_commit: A,
  main_commit: A,
  backup_detail: { status: 'ok', at: ago(5 * 3600), name: 'mally-20261121-013000.dump', size_bytes: 3_200_000, mirror: true },
  encrypted_detail: { status: 'ok', at: ago(4 * 3600), name: 'mally-20261121-013000' },
};
const deploys = [
  { at: ago(7200), kind: 'auto', commit: B, previous: A, exit: 0, result: 'deployed', message: 'deployed, healthy', duration_s: 95, source: 'recorded' },
  'not json',
  { at: ago(3600), kind: 'manual', commit: A, previous: B, exit: 0, result: 'deployed', message: 'migration 0106 applied after a verified backup', duration_s: 140, source: 'recorded' },
  { at: ago(1800), kind: 'auto', commit: 'short', exit: 0, result: 'deployed' },
];

let ctx: TestContext;
beforeAll(async () => {
  mkdirSync(join(dir, 'host'));
  writeFileSync(join(dir, 'host', 'host.json'), JSON.stringify(host));
  writeFileSync(join(dir, 'status.json'), JSON.stringify(status));
  writeFileSync(join(dir, 'deploys.jsonl'), deploys.map((d) => (typeof d === 'string' ? d : JSON.stringify(d))).join('\n') + '\n');
  ctx = await createTestContext({ monitorDir: dir });
  await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
});
afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

type Check = { key: string; state: string; value: unknown; reason: string | null; freshness: string; source: string };
const system = async () => (await ctx.request('GET', '/api/admin/system', undefined, ctx.user.cookie)).body.data;
const find = (s: { health: { parts: Record<string, { checks: Check[] }> } }, part: string, key: string) => s.health.parts[part]!.checks.find((c) => c.key === key)!;

describe('the host folder on the status page', () => {
  it('server, backups and the host security checks come from the files, each with its source and freshness', async () => {
    const s = await system();
    expect(s.health.parts.server.state).toBe('healthy');
    expect(find(s, 'server', 'server.cpu')).toMatchObject({ state: 'healthy', value: 4.2, source: 'host', freshness: 'fresh' });
    expect(find(s, 'server', 'server.memory')).toMatchObject({ value: 16.7 });
    expect(find(s, 'server', 'server.containers')).toMatchObject({ state: 'healthy', value: 3 });
    expect(find(s, 'deployments', 'deploy.version')).toMatchObject({ state: 'healthy', value: A.slice(0, 12) });
    expect(find(s, 'server', 'server.os')).toMatchObject({ state: 'healthy', value: 'Ubuntu 24.04.3 LTS' });
    expect(find(s, 'server', 'server.network')).toMatchObject({ state: 'healthy', value: 42000 });
    expect(find(s, 'server', 'server.containerMemory')).toMatchObject({ state: 'healthy' });
    expect(find(s, 'database', 'db.sessions')).toMatchObject({ state: 'healthy', value: 6 });
    expect(find(s, 'security', 'sec.fail2ban')).toMatchObject({ state: 'healthy', value: 'active' });
    expect(find(s, 'jobs', 'jobs.timers')).toMatchObject({ state: 'healthy', value: 1 });
    // The drill-down: what the checks were computed from, without environment, logs or addresses.
    expect(s.details.containers).toHaveLength(3);
    expect(s.details.network[0]).toMatchObject({ name: 'eth0', rxBps: 12000 });
    expect(find(s, 'security', 'sec.cert')).toMatchObject({ state: 'healthy', value: 84 });
    expect(find(s, 'security', 'sec.firewall')).toMatchObject({ state: 'healthy', value: 'active' });
    expect(find(s, 'backup', 'backup.created')).toMatchObject({ state: 'healthy', value: 5 });
    expect(find(s, 'backup', 'backup.verified')).toMatchObject({ state: 'healthy', value: 'yes' });
    // No restore test has run yet: "never" (a warning), not unknown and not healthy.
    expect(find(s, 'backup', 'backup.restoreTested')).toMatchObject({ state: 'warning', value: 'never', reason: 'never_tested' });
  });

  it('the deployment history: newest first, automatic and manual, malformed lines skipped', async () => {
    const s = await system();
    expect(s.deployments.available).toBe(true);
    expect(s.deployments.records.map((d: { kind: string; commit: string }) => [d.kind, d.commit])).toEqual([
      ['manual', A],
      ['auto', B],
    ]);
    expect(s.deployments.records[0]).toMatchObject({ result: 'deployed', exitCode: 0, durationSeconds: 140, previous: B });
  });

  it('only reads: nothing is written to the folder', async () => {
    const before = readdirSync(dir, { recursive: true }).map(String).sort();
    const mtime = statSync(join(dir, 'status.json')).mtimeMs;
    await system();
    expect(readdirSync(dir, { recursive: true }).map(String).sort()).toEqual(before);
    expect(statSync(join(dir, 'status.json')).mtimeMs).toBe(mtime);
  });
});

describe('reading the files defensively', () => {
  it('no folder, or a missing one: every host reading unknown', async () => {
    for (const d of [undefined, join(dir, 'does-not-exist')]) {
      const r = await readHostMonitor(d, now);
      expect(r.files).toMatchObject({ available: false, server: null, root: null, restoreTest: null });
      expect(r.deployments).toEqual({ available: false, records: [] });
    }
  });

  it('malformed or partial files are null or null fields — never invented values', () => {
    expect(parseServer({ checked_at: 'yesterday' })).toBeNull();
    expect(parseServer('garbage')).toBeNull();
    expect(parseServer({ checked_at: ago(0) })).toMatchObject({ cpuPct: null, memory: null, disk: null, cert: null });
    // The old status.json (before v2) has none of the new fields: those are unknown / missing, not "ok".
    const old = parseRoot({ state: 'ok', checked_at: ago(0), disk_pct: 4, backup: 'ok x', problems: [] })!;
    expect(old).toMatchObject({ containers: null, firewallActive: null, deployedCommit: null, backup: { status: 'missing' }, encrypted: { status: 'missing' } });
    expect(parseRoot({ checked_at: ago(0), firewall: 'maybe', deployed_commit: 'not-a-sha' })).toMatchObject({ firewallActive: null, deployedCommit: null });
    expect(parseDeploys('{"at":"x"}\n\n[]\n', 10)).toEqual({ records: [], skipped: 2 });
  });

  it('a restore test in the folder is read with its result', async () => {
    writeFileSync(join(dir, 'restore-test.json'), JSON.stringify({ status: 'ok', tested_at: ago(86_400), dump: 'mally-x.dump', duration_s: 12, tables: 118, migrations: 106, last_migration: '0106_monitoring', error: null }));
    const r = await readHostMonitor(dir, now);
    expect(r.files.restoreTest).toMatchObject({ status: 'ok', tables: 118, migrations: 106, lastMigration: '0106_monitoring' });
    rmSync(join(dir, 'restore-test.json'));
  });
});

describe('files from an older collector', () => {
  it('a v1 reading still parses; what it lacks is unknown, never healthy', async () => {
    const { parseServer } = await import('../src/services/host-monitor.service');
    const v1 = parseServer({ v: 1, checked_at: ago(60), cpu_pct: 3, cores: 4, load: [0.1, 0.1, 0.1], mem_total_kb: 1000, mem_available_kb: 500, disk_total_kb: 1000, disk_used_kb: 100, uptime_s: 100 })!;
    expect(v1).toMatchObject({ cpuPct: 3, os: null, network: null, diskIo: null, inodes: null });
    // A malformed field becomes unknown on its own; the rest of the reading stays.
    expect(parseServer({ checked_at: ago(60), cpu_pct: 'x', net: 'nope', os: { name: 1 } })).toMatchObject({ cpuPct: null, network: null });
  });
});
