/**
 * Retention of the event dumps (deploy/vps/scripts/backup-retention.sh, security audit 2026-11-29 M7).
 * The script is run for real against a throwaway backup tree (real openssl, a stub docker) on Linux CI,
 * and its safety rules are also checked statically everywhere.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const vps = resolve(__dirname, '../../../deploy/vps');
const script = resolve(vps, 'scripts/backup-retention.sh');
const text = readFileSync(script, 'utf8').replace(/\r\n/g, '\n');
const has = (cmd: string) => spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0;
const runnable = process.platform === 'linux' && has('openssl') && has('bash');
const DAY = 86_400_000;

describe('backup retention: safety rules (static)', () => {
  it('a dry run is the default; only --apply deletes', () => {
    expect(text).toMatch(/^APPLY=false$/m);
    expect(text).toMatch(/--apply\) APPLY=true/);
    expect(readFileSync(resolve(vps, 'systemd/mally-backup-retention.service'), 'utf8')).toMatch(/backup-retention\.sh --apply/);
  });
  it('never touches the nightly dumps: deletions are limited to the event dump names', () => {
    expect(text).toContain("EVENT_RE='^(pre-deploy|pre-migration|pre-redeploy|manual)-.*\\.dump$'");
    const rms = text.split('\n').filter((l) => /\brm -f\b/.test(l));
    expect(rms.length).toBeGreaterThan(0);
    for (const l of rms) expect(l).not.toMatch(/mally-\*/);
  });
  it('requires a recent passing restore test, the encrypted copy and an archive before deleting', () => {
    for (const s of ['restore-test.json', 'RESTORE_MAX_AGE_DAYS', 'encrypted copy of', 'pg_restore --list', 'if ! archive "$e"']) expect(text).toContain(s);
  });
  it('does not schedule a restore test (a person runs it)', () => {
    expect(text).not.toMatch(/backup-restore-test\.sh\s*(--|$|;|&)/m);
  });
  it('the nightly pruning always keeps the newest BACKUP_MIN_KEEP dumps', () => {
    const loop = readFileSync(resolve(vps, 'scripts/backup-loop.sh'), 'utf8');
    expect(loop).toContain('min_keep="${BACKUP_MIN_KEEP:-3}"');
    expect(loop).not.toMatch(/-mtime \+"\$keep" -delete/);
  });
});

describe.skipIf(!runnable)('backup retention: a real run', () => {
  let dir = '';
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

  function setup(opts: { restoreTestAgeDays?: number | null } = {}) {
    dir = mkdtempSync(join(tmpdir(), 'mally-retention-'));
    for (const d of ['src', 'mirror', 'enc/daily', 'out', 'bin']) mkdirSync(join(dir, d), { recursive: true });
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'), '-days', '2', '-subj', '/CN=test'], { stdio: 'ignore' });
    writeFileSync(join(dir, 'bin/docker'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(dir, 'bin/docker'), 0o755);
    const mk = (sub: string, name: string, ageDays: number) => {
      const f = join(dir, sub, name);
      writeFileSync(f, `PGDMP ${name}`);
      const t = new Date(Date.now() - ageDays * DAY);
      utimesSync(f, t, t);
    };
    for (const d of [100, 90, 80, 70, 60, 50, 40, 20]) mk('src', `pre-deploy-${d}.dump`, d);
    mk('mirror', 'pre-migration-old.dump', 95);
    mk('src', 'mally-20261128-013000.dump', 1);
    mk('src', 'mally-20200101-013000.dump', 400); // an old NIGHTLY dump: never this script's business
    writeFileSync(join(dir, 'src/.status'), 'ok 2026-11-28T01:30:07Z mally-20261128-013000.dump\n');
    writeFileSync(join(dir, 'enc/daily/mally-20261128-013000.dump.cms'), 'x');
    writeFileSync(join(dir, 'enc/.status'), 'ok 2026-11-28T02:15:07Z mally-20261128-013000\n');
    if (opts.restoreTestAgeDays !== null) {
      const at = new Date(Date.now() - (opts.restoreTestAgeDays ?? 0) * DAY).toISOString().replace(/\.\d+Z$/, 'Z');
      writeFileSync(join(dir, 'out/restore-test.json'), JSON.stringify({ v: 1, status: 'ok', tested_at: at, dump: 'mally-20261128-013000.dump' }) + '\n');
    }
  }
  const run = (...args: string[]) =>
    spawnSync('bash', [script, ...args], {
      env: { PATH: process.env.PATH, SRC: join(dir, 'src'), MIRROR: join(dir, 'mirror'), ENC_DIR: join(dir, 'enc'), CERT: join(dir, 'cert.pem'), OUT: join(dir, 'out'), DOCKER: join(dir, 'bin/docker') },
      encoding: 'utf8',
    });
  const files = (sub: string) => (existsSync(join(dir, sub)) ? readdirSync(join(dir, sub)).filter((f) => !f.startsWith('.')).sort() : []);
  const report = () => JSON.parse(readFileSync(join(dir, 'out/retention.json'), 'utf8')) as Record<string, unknown>;

  it('a dry run deletes nothing', () => {
    setup();
    const before = [...files('src'), ...files('mirror')];
    expect(run().status).toBe(0);
    expect([...files('src'), ...files('mirror')]).toEqual(before);
    expect(report()).toMatchObject({ mode: 'dry-run', pending: 4, deleted: 0 });
  });

  it('without a recent passing restore test nothing is deleted', () => {
    for (const age of [null, 10]) {
      setup({ restoreTestAgeDays: age });
      const before = files('src');
      expect(run('--apply').status).toBe(0);
      expect(files('src')).toEqual(before);
      expect(String(report().blocked)).toMatch(/restore test/);
      rmSync(dir, { recursive: true, force: true });
      dir = '';
    }
  });

  it('applies: keeps the newest 5 (here 20–70 days) and those under 30 days, archives the rest encrypted, never touches nightly dumps', () => {
    setup();
    expect(run('--apply').status).toBe(0);
    expect(files('src')).toEqual(['mally-20200101-013000.dump', 'mally-20261128-013000.dump', 'pre-deploy-20.dump', 'pre-deploy-40.dump', 'pre-deploy-50.dump', 'pre-deploy-60.dump', 'pre-deploy-70.dump']);
    expect(files('mirror')).toEqual([]);
    expect(files('enc/events').filter((f) => f.endsWith('.cms'))).toEqual(['pre-deploy-100.dump.cms', 'pre-deploy-80.dump.cms', 'pre-deploy-90.dump.cms', 'pre-migration-old.dump.cms']);
    // Each archive decrypts to the original (the private key is the owner's; here the test's).
    const out = join(dir, 'dec');
    execFileSync('openssl', ['cms', '-decrypt', '-binary', '-inform', 'DER', '-inkey', join(dir, 'key.pem'), '-in', join(dir, 'enc/events/pre-deploy-100.dump.cms'), '-out', out]);
    expect(readFileSync(out, 'utf8')).toBe('PGDMP pre-deploy-100.dump');
    expect(report()).toMatchObject({ status: 'ok', deleted: 4, archived: 4, pending: 0 });
  });

  it('a failed nightly backup blocks every deletion', () => {
    setup();
    writeFileSync(join(dir, 'src/.status'), 'failed 2026-11-28T01:30:07Z pg_dump\n');
    const before = files('src');
    expect(run('--apply').status).toBe(0);
    expect(files('src')).toEqual(before);
    expect(String(report().blocked)).toMatch(/nightly backup status is failed/);
  });
});
