/**
 * The application keys on the VPS (deploy/vps/scripts/app-secrets.sh; security review 2026-11-29, items 4 and 7):
 * generated only when missing, never replaced, never printed, and escrowed encrypted for the off-server pull.
 * A real run (real openssl, throwaway files) on Linux CI; the safety rules are checked statically everywhere.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const vps = resolve(__dirname, '../../../deploy/vps');
const script = resolve(vps, 'scripts/app-secrets.sh');
const text = readFileSync(script, 'utf8').replace(/\r\n/g, '\n');
const has = (cmd: string) => spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0;
const runnable = process.platform === 'linux' && has('openssl') && has('bash');

describe('app secrets: safety rules (static)', () => {
  it('no tracing, private files, and the values never reach a command line or a log', () => {
    expect(text).toMatch(/^set \+x$/m);
    expect(text).toMatch(/^umask 077$/m);
    // A line that writes a value goes into the env file, a pipe (sha256sum / openssl) or a fingerprint only.
    const writes = text.split('\n').filter((l) => /\b(echo|printf)\b.*"\$(v|log|mfa)"/.test(l));
    expect(writes.length).toBeGreaterThan(0);
    for (const l of writes) expect(l, l).toMatch(/fingerprint|>> "\$f"$|\|\s*(sha256sum|$)/);
    expect(text).not.toMatch(/-in\s+"?\$\(?(log|mfa)/);
  });
  it('the escrow uses the public backup certificate and the same CMS envelope as the backups', () => {
    expect(text).toContain('CERT=${CERT:-/etc/mally/backup-recipient.pem}');
    expect(text).toContain('openssl cms -encrypt -binary -aes-256-gcm -recip "$CERT"');
  });
  it('the legacy security-log key is refused, matching the API', () => {
    const api = readFileSync(resolve(__dirname, '../src/lib/security-log.ts'), 'utf8');
    const legacy = /LEGACY_SECURITY_LOG_KEY = '([^']+)'/.exec(api)![1]!;
    expect(text).toContain(`LEGACY_LOG_KEY='${legacy}'`);
  });
  it('the Windows pull fetches and test-decrypts the key escrow', () => {
    const pull = readFileSync(resolve(vps, 'windows/pull-backups.ps1'), 'utf8');
    expect(pull).toContain('/var/backups/mally/encrypted/keys');
    expect(pull).toContain("$f.Directory.Name -eq 'keys'");
  });
});

describe.skipIf(!runnable)('app secrets: a real run', () => {
  let dir = '';
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

  function setup() {
    dir = mkdtempSync(join(tmpdir(), 'mally-secrets-'));
    mkdirSync(join(dir, 'vps/scripts'), { recursive: true });
    copyFileSync(script, join(dir, 'vps/scripts/app-secrets.sh'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'), '-days', '2', '-subj', '/CN=test'], { stdio: 'ignore' });
    writeFileSync(join(dir, 'vps/app.env'), 'NODE_ENV=production\nAPP_URL=https://example.test'); // no final newline
    writeFileSync(join(dir, 'vps/.env'), 'POSTGRES_PASSWORD=x\n');
  }
  const run = (cmd: string) =>
    spawnSync('bash', [join(dir, 'vps/scripts/app-secrets.sh'), cmd], { env: { ...process.env, ENC_DIR: join(dir, 'enc'), CERT: join(dir, 'cert.pem') }, encoding: 'utf8' });
  const env = (f: string) => Object.fromEntries(readFileSync(join(dir, 'vps', f), 'utf8').trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));

  it('creates the missing keys, prints none of them, keeps them on a second run and escrows them once', () => {
    setup();
    const first = run('generate');
    expect(first.status).toBe(0);
    const app = env('app.env');
    const dot = env('.env');
    expect(app.APP_URL).toBe('https://example.test');
    expect(app.SECURITY_LOG_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(app.MFA_ENCRYPTION_KEY).toMatch(/^[0-9a-f]{64}$/);
    expect(dot).toMatchObject({ POSTGRES_PASSWORD: 'x', MIGRATION_DB_USER: 'mally_owner' });
    expect(dot.MIGRATION_DB_PASSWORD).toMatch(/^[0-9a-f]{64}$/);
    for (const v of [app.SECURITY_LOG_SECRET, app.MFA_ENCRYPTION_KEY, dot.MIGRATION_DB_PASSWORD]) expect(first.stdout + first.stderr).not.toContain(v);

    const before = readFileSync(join(dir, 'vps/app.env'), 'utf8');
    const second = run('generate');
    expect(second.status).toBe(0);
    expect(readFileSync(join(dir, 'vps/app.env'), 'utf8')).toBe(before);
    expect(second.stdout).toContain('already escrowed');

    const cms = readdirSync(join(dir, 'enc/keys')).filter((f) => f.endsWith('.cms'));
    expect(cms).toHaveLength(1);
    const plain = execFileSync('openssl', ['cms', '-decrypt', '-binary', '-inform', 'DER', '-inkey', join(dir, 'key.pem'), '-in', join(dir, 'enc/keys', cms[0]!)], { encoding: 'utf8' });
    expect(plain).toBe(`SECURITY_LOG_SECRET=${app.SECURITY_LOG_SECRET}\nMFA_ENCRYPTION_KEY=${app.MFA_ENCRYPTION_KEY}\n`);
    expect(run('status').status).toBe(0);
  });

  it('an invalid existing key is refused, never replaced', () => {
    setup();
    writeFileSync(join(dir, 'vps/app.env'), 'MFA_ENCRYPTION_KEY=short\n');
    const r = run('generate');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('never replaced');
    expect(readFileSync(join(dir, 'vps/app.env'), 'utf8')).toBe('MFA_ENCRYPTION_KEY=short\n');
  });
});
