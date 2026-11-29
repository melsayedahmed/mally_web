/**
 * Tamper-proof audit logs (security audit 2026-11-29, M2; migration 0123): the security log and the admin support
 * audit cannot be changed or erased, and any change made anyway (e.g. by a superuser who disables the triggers) is
 * detected by the anchor chain.
 */
import { ACCOUNT_DELETE_CONFIRMATION } from '@pfm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { logSecurityEvent } from '../src/lib/security-log';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined as unknown as TestContext;
});

// Tests seal everything already written (a negative settle time: the clock may give a new row this very instant).
const anchor = async (log = 'security_events', settle = '-1 minute') =>
  (await ctx.rawDb.query<{ id: string | number | null }>(`SELECT audit_log_anchor($1, $2::interval) AS id`, [log, settle])).rows[0]!.id;
const verify = async (log = 'security_events') =>
  (await ctx.rawDb.query<{ ok: boolean; anchors: number; bad_anchor: string | number | null; reason: string | null }>('SELECT * FROM audit_log_verify($1)', [log])).rows[0]!;
const events = async (n: number) => {
  for (let i = 0; i < n; i++) await logSecurityEvent(ctx.rawDb, { kind: 'login_failed', subject: `x${i}@example.com`, client: `10.0.0.${i}`, detail: { device: 'test' } });
};
/** As a superuser bypassing the triggers (what an attacker with full database access could do). */
const tamper = (table: string, trigger: string, sql: string) =>
  ctx.rawDb.exec(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}; ${sql}; ALTER TABLE ${table} ENABLE TRIGGER ${trigger};`);

describe('append-only', () => {
  it('nobody — not even the table owner or a superuser — can update, delete or truncate the security log', async () => {
    ctx = await createTestContext();
    await events(2);
    for (const sql of ["UPDATE security_events SET kind = 'logout'", 'DELETE FROM security_events', 'TRUNCATE security_events']) {
      await expect(ctx.rawDb.query(sql)).rejects.toThrow(/append-only/);
    }
    await ctx.rawDb.query(
      `INSERT INTO admin_actions (admin_id, target_user_id, entity_type, entity_id, action, reason, outcome) VALUES ($1, $1, 'wallet', 1, 'wallet.archive', 'a reason of ten chars', 'succeeded')`,
      [ctx.user.id],
    );
    await expect(ctx.rawDb.query('TRUNCATE admin_actions')).rejects.toThrow(/append-only/);
    await expect(ctx.rawDb.query('DELETE FROM admin_actions')).rejects.toThrow();
    await expect(ctx.rawDb.query("UPDATE admin_actions SET reason = 'rewritten history'")).rejects.toThrow();
    const { rows } = await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM security_events');
    expect(rows[0]!.n).toBeGreaterThanOrEqual(2);
  });

  it('the app role has no access to the audit logs or their anchors at all', async () => {
    ctx = await createTestContext();
    await events(1);
    for (const sql of ['SELECT * FROM security_events', 'INSERT INTO security_events (kind, hash_key) VALUES ($$x$$, $$legacy$$)', 'SELECT * FROM audit_log_anchors', "SELECT audit_log_anchor('security_events')"]) {
      await expect(
        ctx.rawDb.transaction(async (tx) => {
          await tx.exec('SET LOCAL ROLE pfm_app');
          return tx.query(sql);
        }),
      ).rejects.toThrow(/permission denied/);
    }
  });

  it('a deleted account keeps its security events (and nothing has to change them)', async () => {
    ctx = await createTestContext();
    const before = (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM security_events WHERE user_id = $1', [ctx.user.id])).rows[0]!.n;
    expect(before).toBeGreaterThan(0);
    const res = await ctx.post('/api/account/delete', { password: 'test-password-1', confirmation: ACCOUNT_DELETE_CONFIRMATION });
    expect(res.status).toBe(200);
    const after = (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM security_events WHERE user_id = $1', [ctx.user.id])).rows[0]!.n;
    expect(after).toBeGreaterThan(before); // its events stay, and the deletion itself is recorded
  });
});

describe('tamper evidence (anchors)', () => {
  it('seals settled rows into a chain that verifies, in any session timezone', async () => {
    ctx = await createTestContext();
    await events(3);
    expect(await anchor()).not.toBeNull();
    expect(await anchor()).toBeNull(); // nothing new
    await events(2);
    expect(await anchor()).not.toBeNull();
    expect(await verify()).toMatchObject({ ok: true, anchors: 2 });
    await ctx.rawDb.exec("SET TIME ZONE 'Asia/Tokyo'");
    expect(await verify()).toMatchObject({ ok: true, anchors: 2 });
  });

  it('rows still being written (younger than the settle time) are not sealed yet', async () => {
    ctx = await createTestContext();
    await events(2);
    expect(await anchor('security_events', '10 minutes')).toBeNull();
  });

  it('detects a changed row, a removed row, and a removed or altered anchor', async () => {
    ctx = await createTestContext();
    await events(3);
    await anchor();
    await events(3);
    await anchor();
    const ids = (await ctx.rawDb.query<{ id: string }>('SELECT id::text FROM security_events ORDER BY id')).rows.map((r) => r.id);

    await tamper('security_events', 'trg_security_events_append_only', `UPDATE security_events SET detail = '{"device":"forged"}' WHERE id = ${ids[1]}`);
    expect(await verify()).toMatchObject({ ok: false, reason: expect.stringMatching(/rows sealed by this anchor/) });
    await tamper('security_events', 'trg_security_events_append_only', `UPDATE security_events SET detail = '{"device":"test"}' WHERE id = ${ids[1]}`);
    // (the original text form is back)
    expect((await verify()).ok).toBe(true);

    await tamper('security_events', 'trg_security_events_append_only', `DELETE FROM security_events WHERE id = ${ids.at(-1)}`);
    expect(await verify()).toMatchObject({ ok: false, reason: expect.stringMatching(/rows sealed/) });
  });

  it('detects an anchor removed from the middle of the chain', async () => {
    ctx = await createTestContext();
    for (let i = 0; i < 3; i++) {
      await events(1);
      await anchor();
    }
    const first = (await ctx.rawDb.query<{ id: string }>("SELECT id::text FROM audit_log_anchors WHERE log = 'security_events' ORDER BY upto_id LIMIT 1")).rows[0]!.id;
    await tamper('audit_log_anchors', 'trg_audit_log_anchors_append_only', `DELETE FROM audit_log_anchors WHERE id = ${first}`);
    expect(await verify()).toMatchObject({ ok: false, reason: expect.stringMatching(/chain is broken/) });
  });

  it('the anchors themselves are append-only', async () => {
    ctx = await createTestContext();
    await events(1);
    await anchor();
    await expect(ctx.rawDb.query("UPDATE audit_log_anchors SET digest = repeat('a', 64)")).rejects.toThrow(/append-only/);
    await expect(ctx.rawDb.query('DELETE FROM audit_log_anchors')).rejects.toThrow(/append-only/);
  });

  it('the admin support audit is sealed the same way', async () => {
    ctx = await createTestContext();
    await ctx.rawDb.query(
      `INSERT INTO admin_actions (admin_id, target_user_id, entity_type, entity_id, action, reason, outcome) VALUES ($1, $1, 'wallet', 1, 'wallet.archive', 'a reason of ten chars', 'succeeded')`,
      [ctx.user.id],
    );
    expect(await anchor('admin_actions')).not.toBeNull();
    expect(await verify('admin_actions')).toMatchObject({ ok: true, anchors: 1 });
  });
});

describe('what the security log holds', () => {
  it('times, account, kind and a pseudonymous source — never a password, token or secret', async () => {
    ctx = await createTestContext();
    await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: ctx.user.email, password: 'wrong-password-77' }, remoteAddress: '10.9.0.1' });
    await ctx.post('/api/account/change-password', { currentPassword: 'test-password-1', password: 'brand-new-pass-1', confirmPassword: 'brand-new-pass-1' });
    const { rows } = await ctx.rawDb.query<{ row: string }>('SELECT row_to_json(e)::text AS row FROM security_events e');
    expect(rows.length).toBeGreaterThan(0);
    for (const { row } of rows) {
      expect(row).not.toMatch(/wrong-password-77|brand-new-pass-1|test-password-1|10\.9\.0\.1|pfm_session|"(password|token|secret)"/i);
      const e = JSON.parse(row) as Record<string, unknown>;
      expect(e.created_at).toBeTruthy();
      expect(e.kind).toMatch(/^[a-z_]+$/);
    }
  });
});
