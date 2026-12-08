/**
 * Migration 0133 (expense refunds) on a database that already has records: it only adds. Every record, balance,
 * movement and report figure is the same; there is no refund; spending read through the new view equals the
 * expenses; the new table has row-level security, audit and NO ACTION keys.
 */
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { runMigrations } from '../src/db/migrate';
import { TEST_PASSWORD, openTestDatabase, schemaBefore, testPhone } from './helpers';

describe('migration 0133_expense_refunds', () => {
  it('adds a table and two views: no record, balance or report changes', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, schemaBefore('0133'));
    await db.query(`UPDATE billing_settings SET free_limits = (SELECT jsonb_object_agg(key, null) FROM jsonb_each(free_limits))`);
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    try {
      const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'm133@example.com', phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
      const cookie = String(reg.headers['set-cookie']).split(';')[0]!;
      const call = async (method: 'GET' | 'POST', url: string, payload?: object) => {
        const res = await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
        expect(res.statusCode, res.body).toBeLessThan(300);
        return res.json().data;
      };
      const bank = (await call('POST', '/api/wallets', { name: 'بنك', type: 'bank', openingBalance: '10000', openingDate: '2026-01-01' })).id;
      const user = (await db.query<{ id: number }>(`SELECT id FROM users WHERE email = 'm133@example.com'`)).rows[0]!.id;
      const food = (await db.query<{ id: number }>(`SELECT id FROM expense_categories WHERE user_id = $1 AND name = 'أكل'`, [user])).rows[0]!.id;
      await call('POST', '/api/expenses', { date: '2026-02-03', amount: '120.50', walletId: bank, categoryId: food });
      await call('POST', '/api/expenses', { date: '2026-02-09', amount: '79.50', walletId: bank, categoryId: food });

      const state = async () => ({
        expenses: (await db.query('SELECT id, date::text, amount::text, wallet_id, category_id FROM expense_transactions ORDER BY id')).rows,
        movements: (await db.query('SELECT kind, source_id, wallet_id, date::text, amount::text FROM wallet_movements ORDER BY kind, source_id')).rows,
        wallets: (await call('GET', '/api/wallets?status=all')).map((w: { id: number; balance: { balance: string } }) => [w.id, w.balance.balance]),
        month: await call('GET', '/api/dashboard?year=2026&month=2'),
        budget: await call('GET', '/api/budgets?year=2026&month=2'),
        financial: (await call('GET', '/api/reports/financial?year=2026&month=2&scope=month')).headline,
      });
      const before = await state();
      expect(before.month.cashflow.totalExpenses).toBe('200.00');

      await runMigrations(db);

      expect(await state()).toEqual(before);
      expect((await db.query('SELECT count(*)::int AS n FROM expense_refunds')).rows[0]).toEqual({ n: 0 });
      const spending = (await db.query<{ total: string }>('SELECT sum(amount)::text AS total FROM expense_spending')).rows[0]!.total;
      expect(spending).toBe('200.00');
      expect((await db.query(`SELECT relrowsecurity FROM pg_class WHERE relname = 'expense_refunds'`)).rows[0]).toEqual({ relrowsecurity: true });
      expect((await db.query(`SELECT policyname FROM pg_policies WHERE tablename = 'expense_refunds'`)).rows).toEqual([{ policyname: 'tenant_isolation' }]);
      const keys = (await db.query<{ confdeltype: string }>(`SELECT confdeltype FROM pg_constraint WHERE contype = 'f' AND conrelid = 'expense_refunds'::regclass AND conname <> 'expense_refunds_user_id_fkey'`)).rows;
      expect(keys.length).toBe(3);
      expect(new Set(keys.map((k) => k.confdeltype))).toEqual(new Set(['a']));
    } finally {
      await app.close();
    }
  });
});
