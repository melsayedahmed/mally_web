/**
 * The host's monitoring folder, mounted read-only into the API (MONITOR_DIR, /monitor in production):
 *
 *   host/host.json      the unprivileged collector (scripts/host-metrics.sh, user mally-monitor):
 *                       OS, CPU, memory, disk, inodes, network, disk I/O, load, uptime, the public certificate
 *   host/history.jsonl  a compact line of the same every 5 minutes, 30 days (the history charts)
 *   status.json         the root monitor (scripts/monitor.sh): containers, Docker's disk use, the database's
 *                       sessions, backups, firewall, fail2ban, services, updates, timers, commits
 *   restore-test.json   the last restore test a person ran (scripts/backup-restore-test.sh)
 *   deploys.jsonl       every deployment, automatic (ci-deploy.sh) and manual (record-deploy.sh)
 *
 * Every file is optional and parsed defensively: anything missing or malformed is null (unknown on the page),
 * never a guess. File sizes are capped. The API never writes there and has no Docker socket.
 */
import { open, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type ContainerReading,
  type DeployRecord,
  type HostFiles,
  type HostHistoryPoint,
  type HostRootReadings,
  type RestoreTestReading,
  type ServerReadings,
  NO_HOST_FILES,
  roundTo,
} from '@pfm/shared';
import { z } from 'zod';

/** Largest file read whole; longer files are read from their end (deployments). */
const MAX_FILE_BYTES = 512 * 1024;
/** The host history: 30 days of compact lines every 5 minutes is ~3 MB; anything past this is cut from the start. */
const MAX_HISTORY_BYTES = 8 * 1024 * 1024;

/** The last `maxBytes` of a file (whole lines only), or null when it cannot be read. */
async function readTail(path: string, maxBytes: number): Promise<string | null> {
  let fh;
  try {
    fh = await open(path, 'r');
    const { size } = await fh.stat();
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } catch {
    return null;
  } finally {
    await fh?.close();
  }
}

async function readJson(path: string): Promise<unknown> {
  const text = await readTail(path, MAX_FILE_BYTES);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const iso = z.string().refine((s) => Number.isFinite(Date.parse(s)));
const num = z.number().finite();
const nnum = num.nonnegative();
const kb = (n: number) => n * 1024;
/** A value that is unreadable becomes null (unknown) instead of failing the whole reading. */
const opt = <T extends z.ZodTypeAny>(t: T) => t.nullable().optional().catch(null);
const label = (max: number) => z.string().max(max);

const hostSchema = z.object({
  checked_at: iso,
  os: opt(z.object({ name: opt(label(120)), kernel: opt(label(80)), arch: opt(label(20)) })),
  cpu_pct: opt(num),
  cores: opt(num.int().positive()),
  load: opt(z.tuple([num, num, num])),
  mem_total_kb: opt(num),
  mem_available_kb: opt(num),
  swap_total_kb: opt(num),
  swap_free_kb: opt(num),
  disk_total_kb: opt(num),
  disk_used_kb: opt(num),
  inodes_total: opt(nnum),
  inodes_used: opt(nnum),
  net: opt(
    z
      .array(z.object({ name: label(32), rx_bytes: nnum, tx_bytes: nnum, rx_bps: opt(nnum), tx_bps: opt(nnum), errors: nnum.catch(0), drops: nnum.catch(0), new_problems: opt(nnum) }))
      .max(32),
  ),
  disk_io: opt(z.array(z.object({ name: label(32), read_bps: opt(nnum), write_bps: opt(nnum), util_pct: opt(nnum) })).max(32)),
  uptime_s: opt(num),
  cert: opt(z.object({ not_after: opt(iso), days_left: opt(num), error: opt(label(200)) })),
});

export function parseServer(raw: unknown): ServerReadings | null {
  const p = hostSchema.safeParse(raw);
  if (!p.success) return null;
  const h = p.data;
  const memory =
    typeof h.mem_total_kb === 'number' && typeof h.mem_available_kb === 'number'
      ? { totalBytes: kb(h.mem_total_kb), availableBytes: kb(h.mem_available_kb), swapTotalBytes: kb(h.swap_total_kb ?? 0), swapUsedBytes: kb((h.swap_total_kb ?? 0) - (h.swap_free_kb ?? h.swap_total_kb ?? 0)) }
      : null;
  return {
    checkedAt: new Date(h.checked_at).toISOString(),
    os: h.os ? { name: h.os.name ?? null, kernel: h.os.kernel ?? null, arch: h.os.arch ?? null } : null,
    cpuPct: h.cpu_pct ?? null,
    cores: h.cores ?? null,
    load: h.load ? { one: h.load[0], five: h.load[1], fifteen: h.load[2] } : null,
    memory,
    disk: typeof h.disk_total_kb === 'number' && typeof h.disk_used_kb === 'number' ? { totalBytes: kb(h.disk_total_kb), usedBytes: kb(h.disk_used_kb) } : null,
    inodes: typeof h.inodes_total === 'number' && typeof h.inodes_used === 'number' && h.inodes_total > 0 ? { total: h.inodes_total, used: h.inodes_used } : null,
    network: h.net
      ? h.net.map((n) => ({ name: n.name, rxBytes: n.rx_bytes, txBytes: n.tx_bytes, rxBps: n.rx_bps ?? null, txBps: n.tx_bps ?? null, errors: n.errors, drops: n.drops, newProblems: n.new_problems ?? null }))
      : null,
    diskIo: h.disk_io ? h.disk_io.map((d) => ({ name: d.name, readBps: d.read_bps ?? null, writeBps: d.write_bps ?? null, utilPct: d.util_pct ?? null })) : null,
    uptimeSeconds: h.uptime_s ?? null,
    cert: h.cert ? { notAfter: h.cert.not_after ?? null, daysLeft: h.cert.days_left ?? null, error: h.cert.error ?? null } : null,
  };
}

const stepStatus = z.enum(['ok', 'failed', 'missing']).catch('missing');
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const containerSchema = z.object({
  name: label(100),
  status: label(40),
  health: opt(label(40)),
  restarts: num.int().nonnegative().catch(0),
  image: opt(label(200)),
  started_at: opt(iso),
  cpu_pct: opt(nnum),
  mem_used_bytes: opt(nnum),
  mem_limit_bytes: opt(nnum),
  failing_streak: opt(nnum),
  oom_killed: opt(z.boolean()),
  exit_code: opt(num.int()),
});
const rootSchema = z.object({
  checked_at: iso,
  containers: opt(z.array(containerSchema).max(50)),
  unexpected_exits_24h: opt(num.int().nonnegative()),
  docker_df: opt(z.object({ checked_at: iso, rows: z.array(z.object({ type: label(40), count: opt(nnum), bytes: opt(nnum), reclaimable: opt(nnum) })).max(10) })),
  postgres: opt(
    z.object({
      total: nnum,
      active: nnum,
      idle: nnum,
      idle_tx: nnum,
      waiting: nnum,
      max: nnum,
      waiting_locks: nnum,
      oldest_xact_s: opt(nnum),
      temp_bytes: opt(nnum),
    }),
  ),
  firewall: opt(z.enum(['active', 'inactive'])),
  fail2ban: opt(z.object({ jails: num.int().nonnegative(), banned: num.int().nonnegative() })),
  services: opt(z.object({ fail2ban: opt(z.boolean()), ssh: opt(z.boolean()), docker: opt(z.boolean()) })),
  updates: opt(z.object({ total: nnum, security: nnum })),
  reboot_required: opt(z.boolean()),
  timers: opt(z.array(z.object({ unit: label(80), active: z.boolean(), last_run_at: opt(iso), result: opt(label(40)) })).max(20)),
  backups_kept: opt(z.object({ count: nnum, total_bytes: nnum })),
  deployed_commit: opt(sha),
  main_commit: opt(sha),
  backup_detail: z
    .object({ status: stepStatus, at: opt(iso), name: opt(label(120)), size_bytes: opt(num), mirror: opt(z.boolean()) })
    .nullable()
    .optional(),
  encrypted_detail: z.object({ status: stepStatus, at: opt(iso), name: opt(label(120)) }).nullable().optional(),
});

const at = (s: string | null | undefined) => (s ? new Date(s).toISOString() : null);

export function parseRoot(raw: unknown): HostRootReadings | null {
  const p = rootSchema.safeParse(raw);
  if (!p.success) return null;
  const r = p.data;
  const df = r.docker_df ?? null;
  const row = (type: string) => df?.rows.find((x) => x.type === type) ?? null;
  const containers: ContainerReading[] | null = r.containers
    ? r.containers.map((c) => ({
        name: c.name,
        status: c.status,
        health: c.health || null,
        restarts: c.restarts,
        image: c.image ?? null,
        startedAt: at(c.started_at),
        cpuPct: c.cpu_pct ?? null,
        memUsedBytes: c.mem_used_bytes ?? null,
        memLimitBytes: c.mem_limit_bytes ?? null,
        failingStreak: c.failing_streak ?? null,
        oomKilled: c.oom_killed ?? null,
        exitCode: c.exit_code ?? null,
      }))
    : null;
  const pg = r.postgres ?? null;
  return {
    checkedAt: new Date(r.checked_at).toISOString(),
    containers,
    unexpectedExits24h: r.unexpected_exits_24h ?? null,
    docker: df
      ? {
          checkedAt: new Date(df.checked_at).toISOString(),
          imagesCount: row('Images')?.count ?? null,
          imagesBytes: row('Images')?.bytes ?? null,
          imagesReclaimableBytes: row('Images')?.reclaimable ?? null,
          containersBytes: row('Containers')?.bytes ?? null,
          volumesCount: row('Local Volumes')?.count ?? null,
          volumesBytes: row('Local Volumes')?.bytes ?? null,
          buildCacheBytes: row('Build Cache')?.bytes ?? null,
        }
      : null,
    postgres: pg
      ? { total: pg.total, active: pg.active, idle: pg.idle, idleInTransaction: pg.idle_tx, waiting: pg.waiting, max: pg.max, waitingLocks: pg.waiting_locks, oldestXactSeconds: pg.oldest_xact_s ?? null, tempBytes: pg.temp_bytes ?? null }
      : null,
    firewallActive: !r.firewall ? null : r.firewall === 'active',
    fail2ban: r.fail2ban ?? null,
    services: r.services ? { fail2ban: r.services.fail2ban ?? null, ssh: r.services.ssh ?? null, docker: r.services.docker ?? null } : null,
    updates: r.updates ?? null,
    rebootRequired: r.reboot_required ?? null,
    timers: r.timers ? r.timers.map((t) => ({ unit: t.unit, active: t.active, lastRunAt: at(t.last_run_at), result: t.result ?? null })) : null,
    deployedCommit: r.deployed_commit ?? null,
    mainCommit: r.main_commit ?? null,
    backup: r.backup_detail
      ? { status: r.backup_detail.status, at: at(r.backup_detail.at), name: r.backup_detail.name ?? null, sizeBytes: r.backup_detail.size_bytes ?? null, mirrorVerified: r.backup_detail.mirror ?? null }
      : { status: 'missing', at: null, name: null, sizeBytes: null, mirrorVerified: null },
    backupsKept: r.backups_kept ? { count: r.backups_kept.count, totalBytes: r.backups_kept.total_bytes } : null,
    encrypted: r.encrypted_detail ? { status: r.encrypted_detail.status, at: at(r.encrypted_detail.at), name: r.encrypted_detail.name ?? null } : { status: 'missing', at: null, name: null },
  };
}

const restoreSchema = z.object({
  status: z.enum(['ok', 'failed']),
  tested_at: iso,
  dump: z.string().max(120).nullable().optional(),
  duration_s: num.nullable().optional(),
  tables: num.int().nullable().optional(),
  migrations: num.int().nullable().optional(),
  last_migration: z.string().max(120).nullable().optional(),
  error: z.string().max(300).nullable().optional(),
});

export function parseRestoreTest(raw: unknown): RestoreTestReading | null {
  const p = restoreSchema.safeParse(raw);
  if (!p.success) return null;
  const r = p.data;
  return {
    status: r.status,
    testedAt: new Date(r.tested_at).toISOString(),
    dump: r.dump ?? null,
    durationSeconds: r.duration_s ?? null,
    tables: r.tables ?? null,
    migrations: r.migrations ?? null,
    lastMigration: r.last_migration ?? null,
    error: r.error ?? null,
  };
}

const deploySchema = z.object({
  at: iso,
  kind: z.enum(['auto', 'manual']),
  commit: sha,
  previous: sha.nullable().optional().catch(null),
  exit: num.int(),
  result: z.enum(['deployed', 'already_deployed', 'rolled_back', 'failed', 'needs_approval', 'needs_manual', 'refused']).catch('failed'),
  message: z.string().max(400).nullable().optional(),
  duration_s: num.nonnegative().nullable().optional(),
  source: z.enum(['recorded', 'log']).catch('recorded'),
});

/** The newest `limit` deployments, newest first. Malformed lines are skipped (counted). */
export function parseDeploys(text: string, limit: number): { records: DeployRecord[]; skipped: number } {
  const records: DeployRecord[] = [];
  let skipped = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      skipped++;
      continue;
    }
    const p = deploySchema.safeParse(raw);
    if (!p.success) {
      skipped++;
      continue;
    }
    const d = p.data;
    records.push({
      at: new Date(d.at).toISOString(),
      kind: d.kind,
      commit: d.commit,
      previous: d.previous ?? null,
      exitCode: d.exit,
      result: d.result,
      message: d.message ?? null,
      durationSeconds: d.duration_s ?? null,
      source: d.source,
    });
  }
  records.sort((a, b) => b.at.localeCompare(a.at));
  return { records: records.slice(0, limit), skipped };
}

/** The deployments recorded in <dir>/deploys.jsonl, newest first, or null when the file cannot be read. */
export async function readDeploys(dir: string | undefined, limit = 30): Promise<DeployRecord[] | null> {
  if (!dir) return null;
  const text = await readTail(join(dir, 'deploys.jsonl'), MAX_FILE_BYTES);
  return text === null ? null : parseDeploys(text, limit).records;
}

export interface HostMonitorRead {
  files: HostFiles;
  deployments: { available: boolean; records: DeployRecord[] };
}

async function isDir(dir: string | undefined): Promise<boolean> {
  if (!dir) return false;
  try {
    return (await stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

/** Everything the API reads from the host folder; with no folder, every host reading is unknown. */
export async function readHostMonitor(dir: string | undefined, now = new Date(), deployLimit = 30): Promise<HostMonitorRead> {
  const none: HostMonitorRead = { files: NO_HOST_FILES(now), deployments: { available: false, records: [] } };
  if (!dir || !(await isDir(dir))) return none;
  const [host, root, restore, deploys] = await Promise.all([
    readJson(join(dir, 'host', 'host.json')),
    readJson(join(dir, 'status.json')),
    readJson(join(dir, 'restore-test.json')),
    readTail(join(dir, 'deploys.jsonl'), MAX_FILE_BYTES),
  ]);
  return {
    files: { available: true, readAt: now.toISOString(), server: parseServer(host), root: parseRoot(root), restoreTest: parseRestoreTest(restore) },
    deployments: { available: deploys !== null, records: deploys === null ? [] : parseDeploys(deploys, deployLimit).records },
  };
}

const historyLine = z.object({
  checked_at: iso,
  cpu_pct: opt(num),
  load1: opt(num),
  mem_pct: opt(num),
  disk_pct: opt(num),
  net_rx_bps: opt(nnum),
  net_tx_bps: opt(nnum),
  disk_read_bps: opt(nnum),
  disk_write_bps: opt(nnum),
  disk_util_pct: opt(nnum),
  // v1 lines (before the compact history) carried the raw reading:
  load: opt(z.tuple([num, num, num])),
  mem_total_kb: opt(num),
  mem_available_kb: opt(num),
  disk_total_kb: opt(num),
  disk_used_kb: opt(num),
});

type HostKey = Exclude<keyof HostHistoryPoint, 't'>;
const HOST_KEYS: HostKey[] = ['cpuPct', 'memoryPct', 'diskPct', 'load1', 'netRxBps', 'netTxBps', 'diskReadBps', 'diskWriteBps', 'diskUtilPct'];

/**
 * The host's history between `from` and `to`, averaged into points `bucketMinutes` apart (null where the collector
 * read nothing in that span). null when the file cannot be read.
 */
export async function readHostHistory(dir: string | undefined, from: Date, to: Date, bucketMinutes: number): Promise<HostHistoryPoint[] | null> {
  if (!dir || !(await isDir(dir))) return null;
  const text = await readTail(join(dir, 'host', 'history.jsonl'), MAX_HISTORY_BYTES);
  if (text === null) return null;
  const span = bucketMinutes * 60_000;
  const buckets = new Map<number, { sums: Record<HostKey, number>; counts: Record<HostKey, number> }>();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      continue;
    }
    const p = historyLine.safeParse(raw);
    if (!p.success) continue;
    const h = p.data;
    const t = Date.parse(h.checked_at);
    if (t < from.getTime() || t > to.getTime()) continue;
    const values: Partial<Record<HostKey, number | null | undefined>> = {
      cpuPct: h.cpu_pct,
      memoryPct: h.mem_pct ?? (h.mem_total_kb && typeof h.mem_available_kb === 'number' ? ((h.mem_total_kb - h.mem_available_kb) / h.mem_total_kb) * 100 : null),
      diskPct: h.disk_pct ?? (h.disk_total_kb && typeof h.disk_used_kb === 'number' ? (h.disk_used_kb / h.disk_total_kb) * 100 : null),
      load1: h.load1 ?? h.load?.[0] ?? null,
      netRxBps: h.net_rx_bps,
      netTxBps: h.net_tx_bps,
      diskReadBps: h.disk_read_bps,
      diskWriteBps: h.disk_write_bps,
      diskUtilPct: h.disk_util_pct,
    };
    const key = from.getTime() + Math.floor((t - from.getTime()) / span) * span;
    let b = buckets.get(key);
    if (!b) {
      b = { sums: Object.fromEntries(HOST_KEYS.map((k) => [k, 0])) as Record<HostKey, number>, counts: Object.fromEntries(HOST_KEYS.map((k) => [k, 0])) as Record<HostKey, number> };
      buckets.set(key, b);
    }
    for (const k of HOST_KEYS) {
      const v = values[k];
      if (typeof v === 'number' && Number.isFinite(v)) {
        b.sums[k] += v;
        b.counts[k]++;
      }
    }
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([t, b]) => ({
      t: new Date(t).toISOString(),
      // Load averages are read to two decimals (0.52); the percentages and rates to one.
      ...(Object.fromEntries(HOST_KEYS.map((k) => [k, b.counts[k] ? roundTo(b.sums[k] / b.counts[k], k === 'load1' ? 2 : 1) : null])) as Record<HostKey, number | null>),
    }));
}
