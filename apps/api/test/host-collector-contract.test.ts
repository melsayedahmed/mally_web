/**
 * The unprivileged host collector (deploy/vps/scripts/host-metrics.sh) and the API's parser agree: the script is
 * run against a fabricated /proc (twice, so the second reading has rates), and what it writes is read back by
 * parseServer and readHostHistory exactly as the status page would. Needs bash and jq (Linux CI; skipped where
 * they are missing).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseServer, readHostHistory } from '../src/services/host-monitor.service';

const has = (cmd: string) => {
  try {
    execFileSync('bash', ['-c', `command -v ${cmd}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
const runnable = process.platform === 'linux' && has('jq');
const script = resolve(__dirname, '../../../deploy/vps/scripts/host-metrics.sh');
const root = mkdtempSync(join(tmpdir(), 'mally-collector-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function fakeProc(step: number) {
  const p = join(root, 'proc');
  mkdirSync(join(p, 'net'), { recursive: true });
  writeFileSync(join(p, 'stat'), `cpu  ${1000 + step * 100} 0 ${500 + step * 50} ${9000 + step * 850} 10 0 5 0 0 0\n`);
  writeFileSync(join(p, 'meminfo'), 'MemTotal:       49330000 kB\nMemAvailable:   41000000 kB\nSwapTotal:             0 kB\nSwapFree:              0 kB\n');
  writeFileSync(join(p, 'loadavg'), '0.52 0.40 0.31 1/400 12345\n');
  writeFileSync(join(p, 'uptime'), '864000.12 9000000.00\n');
  writeFileSync(
    join(p, 'net', 'dev'),
    'Inter-|   Receive                                                |  Transmit\n' +
      ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed\n' +
      `    lo: 999999 10 0 0 0 0 0 0 999999 10 0 0 0 0 0 0\n` +
      `  eth0: ${1_000_000 + step * 300_000} 100 0 ${step} 0 0 0 0 ${2_000_000 + step * 600_000} 200 0 0 0 0 0 0\n` +
      `docker0: 5 1 0 0 0 0 0 0 5 1 0 0 0 0 0 0\n` +
      `veth12ab: 5 1 0 0 0 0 0 0 5 1 0 0 0 0 0 0\n`,
  );
  // whole disk sda and a partition sda1 (skipped)
  writeFileSync(join(p, 'diskstats'), `   8       0 sda 100 0 ${2000 + step * 2000} 50 300 0 ${8000 + step * 40000} 400 0 ${1000 + step * 3000} 500\n   8       1 sda1 100 0 2000 50 300 0 8000 400 0 1000 500\n`);
  return p;
}

describe.skipIf(!runnable)('host-metrics.sh ↔ the API parser', () => {
  it('writes a reading the parser accepts, with rates from the second run, and a history the charts read', async () => {
    const out = join(root, 'out');
    mkdirSync(out, { recursive: true });
    const env = { ...process.env, OUT: out, TLS_HOST: '127.0.0.1:1', DOMAIN: 'example.invalid' };
    execFileSync('bash', [script], { env: { ...env, PROC: fakeProc(0) }, stdio: 'pipe' });
    // The rates need time between the two readings (they are per second).
    await new Promise((r) => setTimeout(r, 1100));
    execFileSync('bash', [script], { env: { ...env, PROC: fakeProc(1) }, stdio: 'pipe' });
    const reading = parseServer(JSON.parse(readFileSync(join(out, 'host.json'), 'utf8')));
    expect(reading).not.toBeNull();
    const r = reading!;
    expect(r.cores).toBeGreaterThan(0);
    expect(r.load).toEqual({ one: 0.52, five: 0.4, fifteen: 0.31 });
    expect(r.uptimeSeconds).toBe(864000);
    expect(r.cpuPct).toBeCloseTo(15, 0); // 150 busy of 1000 jiffies
    // Only the physical interface (not lo, docker0 or veth*), with rates and the new drop since the first run.
    expect(r.network?.map((n) => n.name)).toEqual(['eth0']);
    expect(r.network![0]!.rxBps).toBeGreaterThan(0);
    expect(r.network![0]!.newProblems).toBe(1);
    // Only the whole disk, with its write rate and busy time.
    expect(r.diskIo?.map((d) => d.name)).toEqual(['sda']);
    expect(r.diskIo![0]!.writeBps).toBeGreaterThan(0);
    expect(r.diskIo![0]!.utilPct).toBeGreaterThan(0);
    // The certificate could not be read here: said as an error, never a made-up date.
    expect(r.cert).toMatchObject({ daysLeft: null, error: 'unreadable' });
    expect(readFileSync(join(out, 'host.json'), 'utf8')).not.toMatch(/hostname|password|secret/i);

    // readHostHistory reads <dir>/host/history.jsonl: a folder laid out like the real one.
    const dir = join(root, 'monitor');
    mkdirSync(join(dir, 'host'), { recursive: true });
    writeFileSync(join(dir, 'host', 'history.jsonl'), readFileSync(join(out, 'history.jsonl')));
    const points = (await readHostHistory(dir, new Date(Date.now() - 3600_000), new Date(Date.now() + 60_000), 15))!;
    expect(points.length).toBeGreaterThanOrEqual(1);
    expect(points.at(-1)).toMatchObject({ load1: 0.52 });
    expect(points.at(-1)!.memoryPct).toBeGreaterThan(0);
  });
});
