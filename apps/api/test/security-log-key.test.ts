/**
 * The security log's pseudonym key (security audit 2026-11-29, M3): production needs its own SECURITY_LOG_SECRET,
 * each row says which key made its hashes, and rows written with the old built-in key stay searchable.
 */
import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config';
import { openDatabase } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import { LEGACY_SECURITY_LOG_KEY, configureSecurityLog, currentHashKey, keyIdOf, logSecurityEvent, pseudonym, pseudonymsFor } from '../src/lib/security-log';
import { createTestContext, type TestContext } from './helpers';

const SECRET = 'a'.repeat(16) + 'b'.repeat(16) + 'c'.repeat(16);
const PREVIOUS = 'p'.repeat(48);
const prod = { NODE_ENV: 'production', APP_URL: 'https://mally.example.com', MFA_ENCRYPTION_KEY: 'ab'.repeat(32) };
const legacyHash = (v: string) => createHmac('sha256', LEGACY_SECURITY_LOG_KEY).update(v.trim().toLowerCase()).digest('hex').slice(0, 16);

let ctx: TestContext | undefined;
afterEach(async () => {
  configureSecurityLog({});
  await ctx?.close();
  ctx = undefined;
});

describe('configuration', () => {
  it('production refuses to start without a key, with a short one, or with the built-in one — never printing it', () => {
    expect(() => loadConfig(prod)).toThrow(/SECURITY_LOG_SECRET is required in production/);
    for (const bad of ['short-secret-123', LEGACY_SECURITY_LOG_KEY]) {
      try {
        loadConfig({ ...prod, SECURITY_LOG_SECRET: bad });
        expect.unreachable();
      } catch (err) {
        expect(err).toBeInstanceOf(ConfigError);
        expect((err as Error).message).toMatch(/SECURITY_LOG_SECRET must/);
        expect((err as Error).message).not.toContain(bad);
      }
    }
    expect(() => loadConfig({ ...prod, SECURITY_LOG_SECRET: SECRET, SECURITY_LOG_SECRET_PREVIOUS: SECRET })).toThrow(/must differ/);
    expect(loadConfig({ ...prod, SECURITY_LOG_SECRET: SECRET }).securityLogSecret).toBe(SECRET);
  });
  it('development keeps working without one', () => {
    expect(loadConfig({}).securityLogSecret).toBeUndefined();
  });
});

describe('pseudonyms', () => {
  it('a configured key changes the hashes; the key id names the key without revealing it', () => {
    expect(currentHashKey()).toBe('legacy');
    expect(pseudonym('10.0.0.1')).toBe(legacyHash('10.0.0.1'));
    configureSecurityLog({ secret: SECRET });
    expect(pseudonym('10.0.0.1')).not.toBe(legacyHash('10.0.0.1'));
    expect(pseudonym('10.0.0.1')).toMatch(/^[0-9a-f]{16}$/);
    expect(currentHashKey()).toMatch(/^k[0-9a-f]{8}$/);
    expect(currentHashKey()).toBe(keyIdOf(SECRET));
    expect(currentHashKey()).not.toContain(SECRET.slice(0, 8));
  });
  it('a value can be found under every key that wrote rows: current, previous and legacy', () => {
    configureSecurityLog({ secret: SECRET, previous: PREVIOUS });
    const all = pseudonymsFor('Someone@Example.com ');
    expect(all.map((p) => p.hashKey)).toEqual([keyIdOf(SECRET), keyIdOf(PREVIOUS), 'legacy']);
    expect(all[0]!.hash).toBe(pseudonym('someone@example.com'));
    expect(all[2]!.hash).toBe(legacyHash('someone@example.com'));
  });
});

describe('the log', () => {
  it('rows written before migration 0122 keep their hashes and are marked legacy; new rows carry their key id', async () => {
    const db = await openDatabase();
    try {
      await runMigrations(db, migrations.filter((m) => m.id < '0122'));
      await db.query(`INSERT INTO security_events (kind, client_hash) VALUES ('login_failed', $1)`, [legacyHash('10.1.1.1')]);
      await runMigrations(db, migrations);
      configureSecurityLog({ secret: SECRET });
      await logSecurityEvent(db, { kind: 'login_failed', client: '10.1.1.1' });
      const { rows } = await db.query<{ hash_key: string; client_hash: string }>('SELECT hash_key, client_hash FROM security_events ORDER BY id');
      expect(rows).toEqual([
        { hash_key: 'legacy', client_hash: legacyHash('10.1.1.1') },
        { hash_key: keyIdOf(SECRET), client_hash: pseudonym('10.1.1.1') },
      ]);
      // Searching the whole log for one address finds both rows.
      const found = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM security_events e JOIN jsonb_to_recordset($1::jsonb) AS k("hashKey" text, hash text) ON e.hash_key = k."hashKey" AND e.client_hash = k.hash`,
        [JSON.stringify(pseudonymsFor('10.1.1.1'))],
      );
      expect(found.rows[0]!.n).toBe(2);
    } finally {
      await db.close();
    }
  });

  it('the release before 0122 keeps working after the migrations (a rollback): its rows are labelled legacy, which is the key it uses', async () => {
    const db = await openDatabase();
    try {
      await runMigrations(db, migrations);
      // Exactly how the previous release writes a security event (no hash_key column).
      await db.query(`INSERT INTO security_events (user_id, kind, subject_hash, client_hash, detail) VALUES (NULL, 'login_failed', NULL, $1, '{}'::jsonb)`, [legacyHash('10.2.2.2')]);
      configureSecurityLog({ secret: SECRET });
      await logSecurityEvent(db, { kind: 'login_failed', client: '10.2.2.2' });
      const { rows } = await db.query<{ hash_key: string }>('SELECT hash_key FROM security_events ORDER BY id');
      expect(rows.map((r) => r.hash_key)).toEqual(['legacy', keyIdOf(SECRET)]);
    } finally {
      await db.close();
    }
  });

  it('the admin security log shows which key made each row', async () => {
    ctx = await createTestContext();
    await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
    await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: ctx.user.email, password: 'wrong-password-9' }, remoteAddress: '10.3.3.3' });
    const res = await ctx.get('/api/admin/security-events');
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThan(0);
    for (const e of res.body.data) expect(e.hashKey).toBe('legacy');
  });
});
