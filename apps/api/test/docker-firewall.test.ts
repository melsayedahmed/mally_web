/**
 * The firewall in front of Docker's published ports (deploy/vps/scripts/docker-firewall.sh, audit 2026-11-29 M4).
 * The generated rules are checked here; applying them needs root and iptables (done on the server, with an
 * automatic revert, and verified from outside).
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const vps = resolve(__dirname, '../../../deploy/vps');
const text = readFileSync(resolve(vps, 'scripts/docker-firewall.sh'), 'utf8').replace(/\r\n/g, '\n');
const bash = process.platform === 'linux' && spawnSync('sh', ['-c', 'command -v bash']).status === 0;

/** The rules() function of the script, run with the given environment (prints the commands, runs none). */
function generated(table: string, env: Record<string, string>) {
  const fn = text.slice(text.indexOf('rules() {'), text.indexOf('\n}\n', text.indexOf('rules() {')) + 3);
  const r = spawnSync('bash', ['-c', `TAG=mally-docker-firewall\n${fn}\nrules ${table}`], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  return r.stdout.trim().split('\n');
}

describe('docker firewall: scope', () => {
  it('only ever changes DOCKER-USER (and only adds the FORWARD jump Docker itself uses)', () => {
    const writes = text.match(/\$t -w -(A|I|D|F|N|X|P) [A-Z-]+/g) ?? [];
    expect(writes.length).toBeGreaterThan(0);
    for (const w of writes) expect(w).toMatch(/ (DOCKER-USER|FORWARD)$/);
    expect(text).toContain('$t -w -C FORWARD -j DOCKER-USER 2>/dev/null || $t -w -I FORWARD 1 -j DOCKER-USER');
    const code = text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
    expect(code).not.toMatch(/\b(INPUT|OUTPUT|PREROUTING|POSTROUTING)\b/);
    expect(code).not.toMatch(/\bufw (allow|deny|delete|reset|disable)\b|docker compose|systemctl restart/);
  });
  it('no published port is allowed from the internet by default', () => {
    expect(text).toContain('ALLOW_PORTS=${ALLOW_PORTS:-}');
  });
  it('the first apply can revert itself', () => {
    expect(text).toMatch(/--revert-in[\s\S]*systemd-run --unit "\$REVERT_UNIT" --on-active/);
  });
  it('is applied at boot after Docker', () => {
    const unit = readFileSync(resolve(vps, 'systemd/mally-docker-firewall.service'), 'utf8');
    expect(unit).toMatch(/^After=docker\.service/m);
    expect(unit).toMatch(/docker-firewall\.sh apply$/m);
  });
});

describe.skipIf(!bash)('docker firewall: generated rules', () => {
  it('replies first, then NEW from the public interface dropped, everything else back to Docker', () => {
    expect(generated('iptables', { PUBLIC_IF: 'eth0', ALLOW_PORTS: '' })).toEqual([
      'iptables -w -F DOCKER-USER',
      'iptables -w -A DOCKER-USER -m conntrack --ctstate RELATED,ESTABLISHED -m comment --comment mally-docker-firewall -j RETURN',
      'iptables -w -A DOCKER-USER -i eth0 -m conntrack --ctstate NEW -m comment --comment mally-docker-firewall -j DROP',
      'iptables -w -A DOCKER-USER -m comment --comment mally-docker-firewall -j RETURN',
    ]);
  });
  it('an explicitly allowed port is matched on its original (published) port, before the drop', () => {
    const r = generated('ip6tables', { PUBLIC_IF: 'eth0', ALLOW_PORTS: '3000' });
    const allow = r.findIndex((l) => l.includes('--ctorigdstport 3000'));
    const drop = r.findIndex((l) => l.endsWith('-j DROP'));
    expect(allow).toBeGreaterThan(0);
    expect(allow).toBeLessThan(drop);
  });
});

describe('docker firewall: the outside check (windows/firewall-check.ps1)', () => {
  const check = readFileSync(resolve(vps, 'windows/firewall-check.ps1'), 'utf8');
  it('checks both sites through nginx, :3000 as decided, and that no container or database port is public', () => {
    for (const s of ['https://mally-finance.com/api/health', 'https://tamleha.213-199-62-206.sslip.io/', "[ValidateSet('Open', 'Closed')][string]$Port3000 = 'Open'"]) expect(check).toContain(s);
    expect(check).toContain('foreach ($p in 2019, 4000, 5432, 6379, 8000, 8080)');
  });
  it('never probes SSH (fail2ban; the firewall does not touch it)', () => {
    expect(check).not.toMatch(/Test-Tcp 22\b|\b22,/);
  });
});
