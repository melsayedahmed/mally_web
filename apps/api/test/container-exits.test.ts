/**
 * Container exits (2026-11-29): the cron container ignored `docker stop` (node as PID 1 without a SIGTERM handler),
 * was killed after 10 s with exit 137 on every deployment, and the monitor counted it as a failure. And the monitor's
 * "last 24 hours" really covered ~8 minutes: Docker keeps only its last 256 events in memory.
 * Run for real on Linux CI (bash, a stub docker); checked statically everywhere.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const scripts = resolve(__dirname, '../../../deploy/vps/scripts');
const monitor = readFileSync(resolve(scripts, 'monitor.sh'), 'utf8').replace(/\r\n/g, '\n');
const linux = process.platform === 'linux' && spawnSync('sh', ['-c', 'command -v bash']).status === 0;

const start = monitor.indexOf('exits_ledger=');
const end = monitor.indexOf('else exits=null; fi', start) + 'else exits=null; fi'.length;
const snippet = monitor.slice(start, end);

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Runs the monitor's exit-ledger block with `now` and a stub docker printing `events` (one per line). */
function runLedger(out: string, now: number, events: string[], dockerFails = false) {
  const bin = mkdtempSync(join(tmpdir(), 'exits-bin-'));
  dirs.push(bin);
  writeFileSync(join(bin, 'docker'), `#!/bin/sh\necho "$@" >> "${out}/docker-args"\n${dockerFails ? 'exit 1' : `cat "${out}/events"`}\n`);
  chmodSync(join(bin, 'docker'), 0o755);
  writeFileSync(join(out, 'events'), events.map((e) => `${e}\n`).join(''));
  const r = spawnSync('bash', ['-c', `set -uo pipefail; OUT="${out}"; now=${now}\n${snippet}\necho "exits=$exits"`], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  expect(r.stderr).toBe('');
  return r.stdout.trim();
}

describe('monitor: error exits of the last 24 hours', () => {
  it('reads only the events since its previous run and keeps a ledger', () => {
    expect(snippet).toContain('--since "$last" --until "$now"');
    expect(snippet).not.toContain('--since 24h');
    expect(snippet).toContain('$3 != 0 && $3 != 143');
  });

  it.skipIf(!linux)('counts error exits across runs, ignores clean stops, and forgets them after 24 hours', () => {
    const out = mkdtempSync(join(tmpdir(), 'exits-out-'));
    dirs.push(out);
    const t0 = 1_800_000_000;
    // First run: no marker, so it reads the last 24 hours. Clean stops (0, 143) are not counted.
    expect(runLedger(out, t0, [`${t0 - 100}\tmally-cron-1\t137`, `${t0 - 90}\tmally-app-1\t143`, `${t0 - 80}\tmally-migrate-1\t0`])).toBe('exits=1');
    expect(readFileSync(join(out, 'docker-args'), 'utf8')).toContain(`--since ${t0 - 86_400} --until ${t0}`);
    // Next run: Docker has forgotten the old event, the ledger has not; the new run reads from the previous one.
    expect(runLedger(out, t0 + 300, [`${t0 + 200}\tmally-app-1\t1`])).toBe('exits=2');
    expect(readFileSync(join(out, 'docker-args'), 'utf8')).toContain(`--since ${t0} --until ${t0 + 300}`);
    // The same event read twice (a second on the boundary) counts once.
    expect(runLedger(out, t0 + 600, [`${t0 + 200}\tmally-app-1\t1`])).toBe('exits=2');
    // A day later both are gone.
    expect(runLedger(out, t0 + 86_400 + 250, [])).toBe('exits=0');
  });

  it.skipIf(!linux)('reports null when Docker cannot be read, and keeps the marker so nothing is skipped', () => {
    const out = mkdtempSync(join(tmpdir(), 'exits-out-'));
    dirs.push(out);
    const t0 = 1_800_000_000;
    expect(runLedger(out, t0, [`${t0 - 10}\tmally-cron-1\t137`])).toBe('exits=1');
    expect(runLedger(out, t0 + 300, [], true)).toBe('exits=null');
    expect(readFileSync(join(out, '.exits-since'), 'utf8').trim()).toBe(String(t0));
  });
});

describe('cron container: stops cleanly', () => {
  it('handles SIGTERM (it is PID 1, which ignores signals it has no handler for)', () => {
    const s = readFileSync(resolve(scripts, 'daily-jobs.mjs'), 'utf8');
    expect(s).toMatch(/\['SIGTERM', 'SIGINT'\]/);
    expect(s).toMatch(/process\.exit\(0\)/);
  });

  it.skipIf(process.platform === 'win32')('exits 0 on SIGTERM instead of waiting for the next run', async () => {
    const child = spawn(process.execPath, [resolve(scripts, 'daily-jobs.mjs')], {
      env: { ...process.env, CRON_SECRET: 'test-secret', DAILY_JOBS_URL: 'http://127.0.0.1:9/none' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    child.stdout.on('data', (d) => (stdout += d));
    await new Promise<void>((r) => child.stdout.once('data', () => r()));
    child.kill('SIGTERM');
    const code = await new Promise<number | null>((r) => child.on('exit', (c) => r(c)));
    expect(code).toBe(0);
    expect(stdout).toContain('daily jobs stopping (SIGTERM)');
  });
});
