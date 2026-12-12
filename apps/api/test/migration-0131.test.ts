/**
 * Migration 0131 (payment instruments) on a database that already has records: it only adds. Every income, expense
 * and transfer keeps every value it had, the new instrument columns are empty, no instrument is made, every balance
 * and report figure is the same, and the new table has row-level security, audit and NO ACTION keys (so deleting an
 * account, which cascades from users, is never blocked).
 */
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { runMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import { TEST_PASSWORD, openTestDatabase, schemaBefore, testPhone } from './helpers';

describe('migration 0131_payment_instruments', () => {
  it('adds a table and empty columns: no record, balance or report changes', async () => {
    const db = await openTestDatabase();
    // Today's API reads the calculator rows' karat (0135, independent of this migration): applied with the older schema.
    await runMigrations(db, [...schemaBefore('0131'), ...migrations.filter((m) => m.id === '0135_gold_calculator_karats')]);
    // The free plan's limits are off, as in every API test (createTestContext): this test is about the data only.
    await db.query(`UPDATE billing_settings SET free_limits = (SELECT jsonb_object_agg(key, null) FROM jsonb_each(free_limits))`);
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    try {
      const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'm131@example.com', phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
      const cookie = String(reg.headers['set-cookie']).split(';')[0]!;
      const call = async (method: 'GET' | 'POST', url: string, payload?: object) => {
        const res = await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
        expect(res.statusCode, res.body).toBeLessThan(300);
        return res.json().data;
      };
      const bank = (await call('POST', '/api/wallets', { name: 'بنك', type: 'bank', openingBalance: '10000', openingDate: '2026-01-01' })).id;
      const cash = (await call('POST', '/api/wallets', { name: 'خزنة', type: 'cash', openingBalance: '500', openingDate: '2026-01-01' })).id;
      const user = (await db.query<{ id: number }>(`SELECT id FROM users WHERE email = 'm131@example.com'`)).rows[0]!.id;
      const food = (await db.query<{ id: number }>(`SELECT id FROM expense_categories WHERE user_id = $1 AND name = 'أكل'`, [user])).rows[0]!.id;
      const salary = (await db.query<{ id: number }>(`SELECT id FROM income_sources WHERE user_id = $1 AND name = 'مرتب'`, [user])).rows[0]!.id;
      // Records as the app wrote them before 0131 (today's code writes the instrument columns, so they are written here).
      await db.query(`INSERT INTO income_transactions (user_id, date, amount, wallet_id, income_source_id) VALUES ($1, '2026-02-01', 7000, $2, $3)`, [user, bank, salary]);
      await db.query(`INSERT INTO expense_transactions (user_id, date, amount, wallet_id, category_id) VALUES ($1, '2026-02-03', 350.25, $2, $3)`, [user, bank, food]);
      await db.query(`INSERT INTO wallet_transfers (user_id, date, amount, from_wallet_id, to_wallet_id) VALUES ($1, '2026-02-04', 1000, $2, $3)`, [user, bank, cash]);

      const rows = async () => ({
        income: (await db.query('SELECT id, user_id, date::text, amount::text, wallet_id, income_source_id, description FROM income_transactions ORDER BY id')).rows,
        expenses: (await db.query('SELECT id, user_id, date::text, amount::text, wallet_id, category_id, description, fee_amount::text FROM expense_transactions ORDER BY id')).rows,
        transfers: (await db.query('SELECT id, user_id, date::text, amount::text, from_wallet_id, to_wallet_id, fee_amount::text FROM wallet_transfers ORDER BY id')).rows,
        wallets: (await db.query('SELECT id, user_id, name, type, opening_balance::text, status FROM wallets ORDER BY id')).rows,
        movements: (await db.query('SELECT kind, source_id, wallet_id, date::text, amount::text FROM wallet_movements ORDER BY kind, source_id, wallet_id')).rows,
      });
      const money = async () => ({
        wallets: (await call('GET', '/api/wallets?status=all')).map((w: { id: number; balance: { balance: string } }) => [w.id, w.balance.balance]),
        report: (await call('GET', '/api/reports/monthly?year=2026&month=2')).money,
      });
      const before = { rows: await rows(), money: await money() };
      expect(before.money.wallets).toEqual(expect.arrayContaining([[bank, '15649.75'], [cash, '1500.00']]));

      await runMigrations(db);

      expect({ rows: await rows(), money: await money() }).toEqual(before);
      // The new columns are empty on every existing record; no instrument was made.
      const filled = (await db.query<{ n: number }>(`SELECT
          (SELECT count(*) FROM expense_transactions WHERE instrument_id IS NOT NULL) +
          (SELECT count(*) FROM income_transactions WHERE instrument_id IS NOT NULL) +
          (SELECT count(*) FROM wallet_transfers WHERE from_instrument_id IS NOT NULL OR to_instrument_id IS NOT NULL) +
          (SELECT count(*) FROM payment_instruments) AS n`)).rows[0]!;
      expect(Number(filled.n)).toBe(0);

      // Row-level security, its policy, the audit trigger, and NO ACTION keys (never RESTRICT, never CASCADE from records).
      const rls = (await db.query(`SELECT relrowsecurity FROM pg_class WHERE relname = 'payment_instruments'`)).rows[0];
      expect(rls).toEqual({ relrowsecurity: true });
      expect((await db.query(`SELECT policyname FROM pg_policies WHERE tablename = 'payment_instruments'`)).rows).toEqual([{ policyname: 'tenant_isolation' }]);
      expect((await db.query(`SELECT tgname FROM pg_trigger WHERE tgrelid = 'payment_instruments'::regclass AND NOT tgisinternal ORDER BY tgname`)).rows.map((r) => r.tgname)).toEqual([
        'trg_payment_instruments_audit',
        'trg_payment_instruments_updated_at',
      ]);
      const keys = (await db.query<{ conname: string; confdeltype: string }>(
        `SELECT conname, confdeltype FROM pg_constraint WHERE contype = 'f' AND confrelid = 'payment_instruments'::regclass ORDER BY conname`,
      )).rows;
      expect(keys.map((k) => k.conname)).toEqual([
        // A refund's instrument (0133, applied with it here).
        'fk_expense_refunds_instrument',
        'fk_expense_transactions_instrument',
        'fk_income_transactions_instrument',
        // A merge's instrument (0132, applied with it here).
        'fk_wallet_consolidations_instrument',
        'fk_wallet_transfers_from_instrument',
        'fk_wallet_transfers_to_instrument',
      ]);
      expect(new Set(keys.map((k) => k.confdeltype))).toEqual(new Set(['a']));
      // wallet_movements does not read instruments at all.
      const view = (await db.query<{ d: string }>(`SELECT pg_get_viewdef('wallet_movements'::regclass) AS d`)).rows[0]!.d;
      expect(view).not.toMatch(/instrument/);
    } finally {
      await app.close();
    }
  });
});
