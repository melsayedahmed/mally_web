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
