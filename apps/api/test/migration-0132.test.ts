/**
 * Migration 0132 (merging a wallet into an account) on a database that already has records: it only adds. Every
 * record, balance, movement and report figure is the same; no merge exists; the transfers' new column is empty; the
 * new table has row-level security, audit and NO ACTION keys; the view's new branch reads only the new table.
 */
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { runMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import { TEST_PASSWORD, openTestDatabase, schemaBefore, testPhone } from './helpers';

describe('migration 0132_wallet_consolidations', () => {
  it('adds a table, an empty column and a view branch: no record, balance or report changes', async () => {
    const db = await openTestDatabase();
    // Today's API reads the calculator rows' karat (0135, independent of this migration): applied with the older schema.
    await runMigrations(db, [...schemaBefore('0132'), ...migrations.filter((m) => m.id === '0135_gold_calculator_karats')]);
    await db.query(`UPDATE billing_settings SET free_limits = (SELECT jsonb_object_agg(key, null) FROM jsonb_each(free_limits))`);
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    try {
      const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'm132@example.com', phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
      const cookie = String(reg.headers['set-cookie']).split(';')[0]!;
      const call = async (method: 'GET' | 'POST', url: string, payload?: object) => {
        const res = await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
        expect(res.statusCode, res.body).toBeLessThan(300);
        return res.json().data;
      };
      const bank = (await call('POST', '/api/wallets', { name: 'بنك', type: 'bank', openingBalance: '10000', openingDate: '2026-01-01' })).id;
      const card = (await call('POST', '/api/wallets', { name: 'كارت', type: 'cash', openingBalance: '500', openingDate: '2026-01-01' })).id;
      const user = (await db.query<{ id: number }>(`SELECT id FROM users WHERE email = 'm132@example.com'`)).rows[0]!.id;
      const food = (await db.query<{ id: number }>(`SELECT id FROM expense_categories WHERE user_id = $1 AND name = 'أكل'`, [user])).rows[0]!.id;
      await call('POST', '/api/expenses', { date: '2026-02-03', amount: '120.50', walletId: card, categoryId: food });
      await call('POST', '/api/transfers', { date: '2026-02-04', amount: '1000', fromWalletId: bank, toWalletId: card, applyFee: false });

      const state = async () => ({
        transfers: (await db.query('SELECT id, date::text, amount::text, from_wallet_id, to_wallet_id, fee_amount::text FROM wallet_transfers ORDER BY id')).rows,
        movements: (await db.query('SELECT kind, source_id, wallet_id, date::text, amount::text FROM wallet_movements ORDER BY kind, source_id, wallet_id')).rows,
        wallets: (await call('GET', '/api/wallets?status=all')).map((w: { id: number; status: string; balance: { balance: string } }) => [w.id, w.status, w.balance.balance]),
        report: (await call('GET', '/api/reports/monthly?year=2026&month=2')).summary,
      });
      const before = await state();
      expect(before.wallets).toEqual(expect.arrayContaining([[card, 'active', '1379.50']]));

      await runMigrations(db);

      expect(await state()).toEqual(before);
      expect(Number((await db.query<{ n: number }>('SELECT (SELECT count(*) FROM wallet_consolidations) + (SELECT count(*) FROM wallet_transfers WHERE consolidation_id IS NOT NULL) AS n')).rows[0]!.n)).toBe(0);
      expect((await db.query(`SELECT relrowsecurity FROM pg_class WHERE relname = 'wallet_consolidations'`)).rows[0]).toEqual({ relrowsecurity: true });
      expect((await db.query(`SELECT policyname FROM pg_policies WHERE tablename = 'wallet_consolidations'`)).rows).toEqual([{ policyname: 'tenant_isolation' }]);
      expect((await db.query(`SELECT tgname FROM pg_trigger WHERE tgrelid = 'wallet_consolidations'::regclass AND NOT tgisinternal`)).rows).toEqual([{ tgname: 'trg_wallet_consolidations_audit' }]);
      const keys = (await db.query<{ confdeltype: string }>(`SELECT confdeltype FROM pg_constraint WHERE contype = 'f' AND (conrelid = 'wallet_consolidations'::regclass OR confrelid = 'wallet_consolidations'::regclass) AND conname <> 'wallet_consolidations_user_id_fkey'`)).rows;
      expect(keys.length).toBe(4);
      expect(new Set(keys.map((k) => k.confdeltype))).toEqual(new Set(['a']));
    } finally {
      await app.close();
    }
  });
});
