/**
 * VPS deployment hardening (deploy/vps): checks the settings that keep the database reachable by
 * app and backup only, and Caddy (web) running without root or capabilities. They are run for real
 * with Docker before a deployment; this test only keeps them from being dropped by accident.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const vps = resolve(__dirname, '../../../deploy/vps');
const compose = readFileSync(resolve(vps, 'docker-compose.yml'), 'utf8').replace(/\r\n/g, '\n');
const dockerfile = readFileSync(resolve(vps, 'Dockerfile'), 'utf8').replace(/\r\n/g, '\n');
const hba = readFileSync(resolve(vps, 'pg_hba.conf'), 'utf8').replace(/\r\n/g, '\n');

/** A top-level section ("services:", "networks:") of the compose file. */
function section(name: string): string {
  const m = compose.match(new RegExp(`^${name}:\\n([\\s\\S]*?)(?=^\\S|(?![\\s\\S]))`, 'm'));
  if (!m) throw new Error(`no ${name}: section`);
  return m[1]!;
}
/** One service's block (its own lines, comments stripped). */
function service(name: string): string {
  const m = section('services').match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z][\\w-]*:\\s*$|(?![\\s\\S]))`, 'm'));
  if (!m) throw new Error(`no service ${name}`);
  return m[1]!.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
}
const networksOf = (name: string) => service(name).match(/^ {4}networks: \[([^\]]*)\]/m)?.[1]?.split(',').map((s) => s.trim()) ?? null;

describe('the database network', () => {
  it('is internal, and postgres is on it alone', () => {
    expect(section('networks')).toMatch(/^ {2}db:\n {4}internal: true$/m);
    expect(networksOf('postgres')).toEqual(['db']);
    expect(service('postgres')).not.toMatch(/^ {4}ports:/m);
  });

  it('only app and backup join it; app keeps the default network (web → app, the internet)', () => {
    expect(networksOf('app')).toEqual(['default', 'db']);
    expect(networksOf('backup')).toEqual(['db']);
    // No networks key → the default network only.
    expect(networksOf('web')).toBeNull();
    expect(networksOf('cron')).toBeNull();
    expect(service('web-volumes')).toMatch(/^ {4}network_mode: none$/m);
  });

  it('pg_hba: password (scram) on the networks postgres is on, everything else refused', () => {
    const rules = hba.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#')).map((l) => l.trim().split(/\s+/));
    expect(rules.every((r) => r.at(-1) === 'scram-sha-256' || r.at(-1) === 'reject')).toBe(true);
    expect(rules.filter((r) => r[0] === 'host').map((r) => r[3])).toEqual(['127.0.0.1/32', '::1/128', 'samenet', 'all']);
    expect(rules.at(-1)).toEqual(['host', 'all', 'all', 'all', 'reject']);
  });
});

describe('Caddy (web) without root', () => {
  it('the image runs as uid 10001, owns only /data and /config, and drops the binary\'s file capability', () => {
    const web = dockerfile.slice(dockerfile.indexOf('AS web'));
    expect(web).toMatch(/^USER 10001:10001$/m);
    expect(web).toMatch(/adduser -S -D -H -u 10001/);
    expect(web).toMatch(/chown -R 10001:10001 \/data \/config/);
    expect(web).toMatch(/install -m 0755 \/usr\/bin\/caddy \/usr\/bin\/caddy\.nocap && mv \/usr\/bin\/caddy\.nocap \/usr\/bin\/caddy/);
    // The site and the Caddyfile are copied as root's, so Caddy cannot change them.
    expect(web).not.toMatch(/COPY --chown/);
  });

  it('the service: that user, no capabilities, read-only, low ports from the sysctl', () => {
    const web = service('web');
    expect(web).toMatch(/^ {4}user: "10001:10001"$/m);
    expect(web).not.toMatch(/cap_add/);
    expect(web).toMatch(/^ {4}<<: \*hardened$/m);
    expect(web).toMatch(/^ {4}read_only: true$/m);
    expect(web).toMatch(/^ {6}net\.ipv4\.ip_unprivileged_port_start: 0$/m);
    expect(web).toMatch(/web-volumes:\n {8}condition: service_completed_successfully/);
    expect(compose).toMatch(/x-hardened: &hardened\n {2}security_opt: \["no-new-privileges:true"\]\n {2}cap_drop: \[ALL\]/);
  });

  it('web-volumes: CAP_CHOWN only, and a no-op once the volumes are handed over', () => {
    const v = service('web-volumes');
    expect(v).toMatch(/^ {4}cap_add: \[CHOWN\]$/m);
    expect(v).toMatch(/^ {4}<<: \*hardened$/m);
    expect(v).toMatch(/^ {4}read_only: true$/m);
    expect(v).toMatch(/^ {4}restart: "no"$/m);
    expect(v).toMatch(/stat -c %u \/data\)" = 10001 \] && \[ "\$\$\(stat -c %u \/config\)" = 10001 \]; then .*exit 0; fi/);
  });
});

describe('deployment safety (ci-deploy.sh)', () => {
  const script = (name: string) => readFileSync(resolve(vps, 'scripts', name), 'utf8').replace(/\r\n/g, '\n');

  it('every automatic deployment is recorded in the deployment history', () => {
    expect(script('ci-deploy.sh')).toContain('DEPLOY_HISTORY=${MALLY_DEPLOY_HISTORY:-/var/lib/mally-monitor/deploys.jsonl}');
  });

  // 2026-11-21: a deployment under umask 077 left pg_hba.conf 0600 and postgres (uid 999) could not start.
  it('ci-deploy keeps the checkout readable and checks it before anything restarts', () => {
    const s = script('ci-deploy.sh');
    // Every git step that writes the checkout runs under umask 022.
    for (const line of s.split('\n').filter((l) => /git -C "\$REPO" (merge|reset|checkout) /.test(l))) expect(line).toContain('umask 022');
    // The files are read as the postgres image's own user, with the service's real bind mounts, never pulling.
    expect(s).toContain('--user 999:999');
    expect(s).toContain('.services.postgres.volumes[]? | select(.type == "bind")');
    // Checked before the deployment, right after the merge (nothing restarted yet) and after a rollback's reset.
    expect(s).toContain('checkout_ok "before the deployment" || die 4');
    expect(s).toMatch(/checkout_ok "after the merge"[\s\S]*nothing restarted/);
    expect(s.indexOf('checkout_ok "after the merge"')).toBeLessThan(s.indexOf('docker compose build'));
    expect(s).toContain('checkout_ok "after resetting the code"');
    // A container that restarts every few seconds can pass point-in-time checks: they must also stay up.
    expect(s).toMatch(/\[ "\$ok" = 1 \] \|\| return 1\n\s*stable "\$STABLE_WAIT"/);
    expect(s).toContain('STABLE_WAIT=${MALLY_STABLE_WAIT:-90}');
    // compose's own failure ("dependency failed to start") must not end the script before the rollback, and an
    // unexpected stop is recorded as 2 (needs a person), never as 1 ("rolled back").
    for (const line of s.split('\n').filter((l) => l.includes('docker compose up -d --no-build app web cron'))) expect(line).toContain('|| true');
    expect(s).toContain('result 2 "STOPPED UNEXPECTEDLY');
    // postgres must be healthy before an automatic deployment touches anything.
    expect(s).toContain(`[ "$(docker compose ps postgres --format '{{.Health}}')" = healthy ] || die 4`);
  });

  it('ci-deploy overrides (staging) cannot come through sudo: only SSH_ORIGINAL_COMMAND is kept', () => {
    expect(script('install-ci-deploy.sh')).toContain('env_keep += "SSH_ORIGINAL_COMMAND"');
    expect(script('install-ci-deploy.sh')).not.toMatch(/env_keep[^\n]*MALLY_/);
    // The run refuses a compose project other than the one it was meant for.
    expect(script('ci-deploy.sh')).toContain('die 5 "the compose project is not $PROJECT"');
  });
});
