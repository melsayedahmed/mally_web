/**
 * The step-4 rollout script (deploy/vps/scripts/security-rollout.sh; security review 2026-11-29, runbook): its
 * stop points and rollbacks, checked statically (it runs on the VPS only, as root, against the real compose project).
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const vps = resolve(__dirname, '../../../deploy/vps');
const script = resolve(vps, 'scripts/security-rollout.sh');
const text = readFileSync(script, 'utf8').replace(/\r\n/g, '\n');
const runBody = text.slice(text.indexOf('\nrun() {'), text.indexOf('\ncase "${1:-}" in'));
const bash = spawnSync('bash', ['-n', script]);

describe('security rollout script', () => {
  it('is valid bash, never traces, and runs git under umask 022 (deploy lessons)', () => {
    if (bash.error === undefined) expect(bash.status, String(bash.stderr)).toBe(0);
    expect(text).toMatch(/^set \+x$/m);
    expect(text).toMatch(/^umask 022/m);
  });

  it('the phases run in the rehearsed order: preflight, images, stop, dump, separation, migrations, app, web+cron, stability', () => {
    const at = (s: string) => {
      const i = runBody.indexOf(s);
      expect(i, s).toBeGreaterThan(-1);
      return i;
    };
    const order = [
      at('preflight "$target" || exit 1'),
      at('docker compose build --pull app web'),
      at('docker compose stop app cron'),
      at('pg_dump -Fc'),
      at('scripts/owner-separation.sql'),
      at('docker compose run --rm --no-deps migrate'),
      at('--wait-timeout "$WAIT_TIMEOUT" app'),
      at('--wait-timeout "$WAIT_TIMEOUT" web cron'),
      at('stability window'),
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('before the database changes a failure only starts the stopped containers again; afterwards it rolls back fully', () => {
    expect(runBody).toMatch(/stop app cron[^\n]*\|\| fail_soft D1/);
    expect(runBody).toMatch(/fail_soft D2/);
    expect(runBody).toMatch(/owner-separation\.sql[^\n]*\n?[^\n]*fail_soft D3/);
    for (const s of ['fail_hard D4', 'fail_hard "D4 (', 'fail_hard "D5 (', 'fail_hard "D6 (', 'fail_hard "P7 (']) expect(runBody).toContain(s);
    // The separation result is checked, not only psql's status (the SQL quits with 0 without its password).
    expect(runBody).toContain('fail_soft "D3 (not separated)"');
  });

  it('the rollback undoes only what exists: ownership, the hash_key default for the previous release, checkout, images', () => {
    const rb = text.slice(text.indexOf('\nrollback() {'), text.indexOf('\nfail_soft() {'));
    for (const s of ['owner-separation-rollback.sql', "SET DEFAULT 'legacy'", 'git -C "$REPO" reset --keep "$prev"', 'mally-$i:prev-$prev12']) expect(rb).toContain(s);
    expect(rb).not.toMatch(/pg_restore|DROP |down\b/); // never restores or drops data on its own
  });

  it('a verified dump is taken after the stop, so nothing newer exists outside it', () => {
    expect(runBody).toContain('pg_restore --list');
    expect(runBody.indexOf('pg_dump -Fc')).toBeGreaterThan(runBody.indexOf('docker compose stop app cron'));
  });

  it('never touches Tamleha, the firewall, SSH or volumes; never restarts postgres', () => {
    const lines = text.split('\n').filter((l) => /docker|systemctl|iptables|ufw|sshd/.test(l) && !l.trim().startsWith('#'));
    for (const l of lines) {
      expect(l, l).not.toMatch(/iptables|ufw|sshd|systemctl (stop|restart)|compose down|down -v|volume rm|restart postgres|compose up[^\n]*postgres/);
      if (/tamleha/.test(l)) expect(l, l).toMatch(/docker ps --filter name=tamleha/);
    }
  });

  it('the preflight requires the keys, the owner login, a fresh restore test and the encrypted backup', () => {
    const pf = text.slice(text.indexOf('\npreflight() {'), text.indexOf('\n# Back to the recorded release'));
    for (const s of ['app-secrets.sh status', 'MIGRATION_DB_USER', 'restore-test.json', '/var/backups/mally/encrypted/.status', 'merge-base --is-ancestor', 'backup window'])
      expect(pf).toContain(s);
  });
});
