/**
 * Migration 0140 (expense subcategories) on a database that already has records: every record, balance and report
 * figure is the same; the suggested subcategories appear under the categories with a known name (and only those),
 * for each account in its own rows; the new table has row-level security and audit; an expense can only point at a
 * subcategory of its own category, and deleting the subcategory keeps the expense in its category.
 */
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { runMigrations } from '../src/db/migrate';
import { TEST_PASSWORD, openTestDatabase, schemaBefore, testPhone } from './helpers';

describe('migration 0140_expense_subcategories', () => {
  it('adds subcategories without changing a figure; suggestions per known category; same-category key', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, schemaBefore('0140'));
    await db.query(`UPDATE billing_settings SET free_limits = (SELECT jsonb_object_agg(key, null) FROM jsonb_each(free_limits))`);
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    try {
      const register = async (email: string) => {
        const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email, phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
        const cookie = String(reg.headers['set-cookie']).split(';')[0]!;
        return async (method: 'GET' | 'POST', url: string, payload?: object) => {
          const res = await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
          expect(res.statusCode, res.body).toBeLessThan(300);
          return res.json().data;
        };
      };
      const call = await register('m140@example.com');
      const other = await register('m140b@example.com');
      const bank = (await call('POST', '/api/wallets', { name: 'بنك', type: 'bank', openingBalance: '10000', openingDate: '2026-01-01' })).id;
      const user = (await db.query<{ id: number }>(`SELECT id FROM users WHERE email = 'm140@example.com'`)).rows[0]!.id;
      const cat = async (name: string) => (await db.query<{ id: number }>(`SELECT id FROM expense_categories WHERE user_id = $1 AND name = $2`, [user, name])).rows[0]?.id;
      const food = (await cat('أكل'))!;
      const transport = (await call('POST', '/api/categories', { name: 'مواصلات' })).id;
      await call('POST', '/api/categories', { name: 'هدايا' });
      await call('POST', '/api/expenses', { date: '2026-02-03', amount: '120.50', walletId: bank, categoryId: food });
      await call('POST', '/api/expenses', { date: '2026-02-09', amount: '79.50', walletId: bank, categoryId: transport });

      const state = async () => ({
        expenses: (await db.query('SELECT id, date::text, amount::text, wallet_id, category_id FROM expense_transactions ORDER BY id')).rows,
        wallets: (await call('GET', '/api/wallets?status=all')).map((w: { id: number; balance: { balance: string } }) => [w.id, w.balance.balance]),
        month: (await call('GET', '/api/dashboard?year=2026&month=2')).cashflow,
        budgetTotals: (await call('GET', '/api/budgets?year=2026&month=2')).totals,
        financial: (await call('GET', '/api/reports/financial?year=2026&month=2&scope=month')).headline,
      });
      const before = await state();

      await runMigrations(db);

      expect(await state()).toEqual(before);
      // Suggestions: under أكل and مواصلات (known names), nothing under هدايا; each account's in its own rows.
      const subs = (await db.query<{ category: string; name: string; user_id: number }>(
        `SELECT c.name AS category, s.name, s.user_id FROM expense_subcategories s JOIN expense_categories c ON c.id = s.category_id WHERE s.user_id = $1 ORDER BY c.name, s.sort_order`,
        [user],
      )).rows;
      expect(subs.filter((s) => s.category === 'أكل').map((s) => s.name)).toEqual(['فطار', 'غدا', 'عشا', 'أكل برة', 'حلويات']);
      expect(subs.filter((s) => s.category === 'مواصلات').map((s) => s.name)).toEqual(['تاكسي', 'أوبر', 'مترو', 'ميكروباص']);
      expect(subs.some((s) => s.category === 'هدايا')).toBe(false);
      const otherUser = (await db.query<{ id: number }>(`SELECT id FROM users WHERE email = 'm140b@example.com'`)).rows[0]!.id;
      const otherFood = (await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM expense_subcategories s JOIN expense_categories c ON c.id = s.category_id AND c.user_id = s.user_id WHERE s.user_id = $1 AND c.name = 'أكل'`,
        [otherUser],
      )).rows[0]!.n;
      expect(otherFood).toBe(5);
      expect((await other('GET', '/api/categories')).length).toBeGreaterThan(0);

      // The table: row-level security, audit.
      expect((await db.query(`SELECT relrowsecurity FROM pg_class WHERE relname = 'expense_subcategories'`)).rows[0]).toEqual({ relrowsecurity: true });
      expect((await db.query(`SELECT policyname FROM pg_policies WHERE tablename = 'expense_subcategories'`)).rows).toEqual([{ policyname: 'tenant_isolation' }]);
      expect((await db.query(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgrelid = 'expense_subcategories'::regclass AND tgname = 'trg_expense_subcategories_audit'`)).rows[0]).toEqual({ n: 1 });

      // An expense points only at a subcategory of its own category; deleting the subcategory keeps the expense.
      const lunch = (await db.query<{ id: number }>(`SELECT s.id FROM expense_subcategories s WHERE s.category_id = $1 AND s.name = 'غدا'`, [food])).rows[0]!.id;
      const [foodExpense, transportExpense] = (await db.query<{ id: number }>('SELECT id FROM expense_transactions ORDER BY id')).rows.map((r) => r.id);
      await expect(db.query('UPDATE expense_transactions SET subcategory_id = $1 WHERE id = $2', [lunch, transportExpense])).rejects.toThrow();
      await db.query('UPDATE expense_transactions SET subcategory_id = $1 WHERE id = $2', [lunch, foodExpense]);
      expect((await db.query('SELECT subcategory_id FROM expense_spending WHERE id = $1 AND NOT is_refund', [foodExpense])).rows[0]).toEqual({ subcategory_id: lunch });
      await db.query('DELETE FROM expense_subcategories WHERE id = $1', [lunch]);
      expect((await db.query('SELECT category_id, subcategory_id FROM expense_transactions WHERE id = $1', [foodExpense])).rows[0]).toEqual({ category_id: food, subcategory_id: null });

      // A new account gets the suggestions too.
      const third = await register('m140c@example.com');
      const cats = await third('GET', '/api/categories');
      expect(cats.length).toBeGreaterThan(0);
      const thirdUser = (await db.query<{ id: number }>(`SELECT id FROM users WHERE email = 'm140c@example.com'`)).rows[0]!.id;
      expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM expense_subcategories WHERE user_id = $1', [thirdUser])).rows[0]!.n).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  });
});
