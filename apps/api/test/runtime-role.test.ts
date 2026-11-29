/**
 * The API's runtime privileges (security audit 2026-11-29, M1; migration 0124, deploy/vps/scripts/owner-separation.sql).
 * The running API may read and write data and append to the audit logs — never change the schema, the audit
 * history or the migration record. Checked as the runtime role on every database; on PostgreSQL with
 * TEST_APP_DATABASE_URL also as the app's own login (as in production), which must own nothing.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Queryable } from '../src/db/client';
import { openDatabase } from '../src/db/client';
import { verifyMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined as unknown as TestContext;
});

/** Run `sql` as the runtime role (no user in scope), in a transaction that is always rolled back. */
async function asRuntime(sql: string, params: unknown[] = []) {
  let result: unknown;
  await ctx.rawDb
    .transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE mally_runtime');
      result = await tx.query(sql, params);
      throw new Error('rollback');
    })
    .catch((err: Error) => {
      if (err.message !== 'rollback') throw err;
    });
  return result;
}
const denied = (sql: string) => expect(asRuntime(sql)).rejects.toThrow(/permission denied|must be owner/);

describe('the runtime role', () => {
  it('cannot change the schema: no CREATE, ALTER, DROP or TRUNCATE', async () => {
    ctx = await createTestContext();
    await denied('CREATE TABLE public.sneaky (id int)');
    await denied('ALTER TABLE wallets ADD COLUMN sneaky int');
    await denied('DROP TABLE wallets');
    await denied('TRUNCATE wallets');
    await denied('ALTER TABLE security_events DISABLE TRIGGER trg_security_events_append_only');
    await denied('CREATE INDEX sneaky ON wallets (id)');
  });

  it('may only read and append to the audit logs; anchors, sealing and the migration record are not its own', async () => {
    ctx = await createTestContext();
    await expect(asRuntime(`INSERT INTO security_events (kind, hash_key) VALUES ('logout', 'legacy')`)).resolves.toBeDefined();
    await expect(asRuntime('SELECT count(*) FROM security_events')).resolves.toBeDefined();
    await denied("UPDATE security_events SET kind = 'logout'");
    await denied('DELETE FROM security_events');
    await denied("UPDATE admin_actions SET reason = 'rewritten history'");
    await denied('DELETE FROM admin_actions');
    await denied(`INSERT INTO audit_log_anchors (log, from_id, upto_id, row_count, prev_digest, digest) VALUES ('security_events', 0, 1, 1, repeat('0', 64), repeat('0', 64))`);
    await denied("SELECT audit_log_anchor('security_events')");
    await denied("SELECT * FROM audit_log_verify('security_events')");
    await denied(`INSERT INTO schema_migrations (id, checksum) VALUES ('9999_sneaky', 'x')`);
    await denied('DELETE FROM schema_migrations');
    await expect(asRuntime('SELECT count(*) FROM schema_migrations')).resolves.toBeDefined();
  });

  it('reads and writes the data it needs (accounts, sessions, rate limits) and runs the functions', async () => {
    ctx = await createTestContext();
    for (const sql of ['SELECT count(*) FROM users', 'UPDATE sessions SET last_seen_at = last_seen_at', 'DELETE FROM login_attempts WHERE false', "INSERT INTO login_attempts (kind, client) VALUES ('login', 'x')", 'SELECT app_user_id()']) {
      await expect(asRuntime(sql)).resolves.toBeDefined();
    }
  });

  it('every table is reachable by the runtime role (guards tables added later), and none is writable where it must not be', async () => {
    ctx = await createTestContext();
    const { rows } = await ctx.rawDb.query<{ t: string; s: boolean; u: boolean; d: boolean; tr: boolean }>(
      `SELECT c.relname AS t, has_table_privilege('mally_runtime', c.oid, 'SELECT') AS s, has_table_privilege('mally_runtime', c.oid, 'UPDATE') AS u,
              has_table_privilege('mally_runtime', c.oid, 'DELETE') AS d, has_table_privilege('mally_runtime', c.oid, 'TRUNCATE') AS tr
         FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')`,
    );
    expect(rows.length).toBeGreaterThan(100);
    expect(rows.filter((r) => !r.s).map((r) => r.t)).toEqual([]);
    expect(rows.filter((r) => r.tr).map((r) => r.t)).toEqual([]);
    const readOnlyOrAppend = ['security_events', 'admin_actions', 'audit_log_anchors', 'schema_migrations'];
    expect(rows.filter((r) => readOnlyOrAppend.includes(r.t) && (r.u || r.d)).map((r) => r.t)).toEqual([]);
  });

  it('a table a later migration creates gets the runtime privileges automatically', async () => {
    ctx = await createTestContext();
    await ctx.rawDb.exec('CREATE TABLE later_feature (id int)');
    const { rows } = await ctx.rawDb.query<{ s: boolean; c: boolean }>(
      `SELECT has_table_privilege('mally_runtime', 'later_feature', 'SELECT, INSERT, UPDATE, DELETE') AS s, has_table_privilege('mally_runtime', 'later_feature', 'TRUNCATE') AS c`,
    );
    expect(rows[0]).toEqual({ s: true, c: false });
  });
});

describe('the API without migration rights', () => {
  it('verifies the schema instead of migrating: up to date passes, a pending migration is named', async () => {
    ctx = await createTestContext();
    expect(await verifyMigrations(ctx.rawDb)).toEqual({ pending: [] });
    const extra = [...migrations, { id: '9999_future', sql: 'SELECT 1' }];
    expect(await verifyMigrations(ctx.rawDb, extra)).toEqual({ pending: ['9999_future'] });
    const changed = migrations.map((m, i) => (i === 3 ? { ...m, sql: m.sql + ' ' } : m));
    await expect(verifyMigrations(ctx.rawDb, changed)).rejects.toThrow(/checksum mismatch/);
    const empty = await openDatabase();
    try {
      expect((await verifyMigrations(empty)).pending.length).toBe(migrations.length);
    } finally {
      await empty.close();
    }
  });
});

const appLogin = process.env.TEST_DATABASE_URL ? process.env.TEST_APP_DATABASE_URL : undefined;
describe.skipIf(!appLogin)("production's role model (PostgreSQL, the app's own login)", () => {
  it('the app login is no superuser, owns nothing, and cannot create in public', async () => {
    ctx = await createTestContext();
    const app = await openDatabase({ databaseUrl: appLogin!, poolMax: 1 });
    try {
      const q = (sql: string) => (app as Queryable).query<Record<string, unknown>>(sql);
      const me = (await q(`SELECT rolname, rolsuper, rolbypassrls, rolcreaterole FROM pg_roles WHERE rolname = current_user`)).rows[0]!;
      expect(me).toMatchObject({ rolsuper: false, rolcreaterole: false });
      const owned = await q(`SELECT count(*)::int AS n FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)`);
      expect(owned.rows[0]!.n).toBe(0);
      const create = await q(`SELECT has_schema_privilege('public', 'CREATE') AS c`);
      expect(create.rows[0]!.c).toBe(false);
      await expect(q('DROP TABLE wallets')).rejects.toThrow(/must be owner|permission denied/);
      await expect(q('DELETE FROM security_events')).rejects.toThrow(/permission denied/);
      await expect(q('TRUNCATE security_events')).rejects.toThrow(/permission denied/);
    } finally {
      await app.close();
    }
  });
});
