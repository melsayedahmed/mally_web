/**
 * Volume tests: 1,000 and 10,000 income + expense transactions spread over a
 * year (bulk-inserted in SQL). Every endpoint must stay correct (totals equal
 * an independent SQL sum) and respond within a generous budget on the
 * embedded database.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, createWallet, idOf } from './helpers';

const BUDGET_MS = 3000;

async function timed<T>(fn: () => Promise<T>): Promise<{ ms: number; value: T }> {
  const start = performance.now();
  const value = await fn();
  return { ms: performance.now() - start, value };
}

for (const N of [1_000, 10_000]) {
  describe(`${N.toLocaleString('en')} transactions of each kind`, () => {
    let ctx: TestContext;

    beforeAll(async () => {
      ctx = await createTestContext();
      const cash = await createWallet(ctx, 'خزنة', '0.00', '2025-01-01');
      const bank = await createWallet(ctx, 'حساب', '0.00', '2025-01-01');
      const salary = await idOf(ctx, 'income_sources', 'مرتب');
      const food = await idOf(ctx, 'expense_categories', 'أكل');
      const fuel = await idOf(ctx, 'expense_categories', 'بنزين');
      // Deterministic spread over 2026: amount has piasters so sums exercise decimals.
      await ctx.db.query(
        `INSERT INTO income_transactions (date, amount, wallet_id, income_source_id, notes)
         SELECT DATE '2026-01-01' + (i % 365), 100 + (i % 977) + 0.37, CASE WHEN i % 2 = 0 THEN $1::int ELSE $2::int END, $3::int, 'دخل ' || i
         FROM generate_series(1, ${N}) AS i`,
        [cash, bank, salary],
      );
      await ctx.db.query(
        `INSERT INTO expense_transactions (date, amount, wallet_id, category_id, notes)
         SELECT DATE '2026-01-01' + ((i * 7) % 365), 1 + (i % 499) + 0.19, CASE WHEN i % 3 = 0 THEN $1::int ELSE $2::int END, CASE WHEN i % 4 = 0 THEN $3::int ELSE $4::int END, 'مصروف ' || i
         FROM generate_series(1, ${N}) AS i`,
        [cash, bank, food, fuel],
      );
      await ctx.db.query('ANALYZE');
    }, 120_000);
    afterAll(() => ctx.close());

    const sqlTotal = async (table: string, from: string, to: string) =>
      (await ctx.db.query<{ s: string | null; n: number }>(`SELECT COALESCE(sum(amount), 0)::numeric(16,2)::text AS s, count(*)::int AS n FROM ${table} WHERE date BETWEEN $1 AND $2`, [from, to])).rows[0]!;

    it('monthly list: filtered, paginated, searched and sorted in the database', async () => {
      const { ms, value } = await timed(() => ctx.get('/api/expenses?year=2026&month=6&pageSize=50&page=2&sortBy=amount&sortDir=desc'));
      const exact = await sqlTotal('expense_transactions', '2026-06-01', '2026-06-30');
      expect(value.body.data.total).toBe(exact.n);
      expect(value.body.data.totalAmount).toBe(exact.s);
      expect(value.body.data.items.length).toBe(Math.min(50, Math.max(0, exact.n - 50)));
      const amounts = value.body.data.items.map((i: { amount: string }) => Number(i.amount));
      expect(amounts).toEqual([...amounts].sort((a, b) => b - a));
      const search = await timed(() => ctx.get(`/api/income?year=2026&month=3&search=${encodeURIComponent('دخل 7')}`));
      expect(search.value.status).toBe(200);
      expect(Math.max(ms, search.ms)).toBeLessThan(BUDGET_MS);
    });

    it('dashboard overview and monthly report are exact and fast', async () => {
      const dash = await timed(() => ctx.get('/api/dashboard/overview?year=2026&month=6'));
      const report = await timed(() => ctx.get('/api/reports/monthly?year=2026&month=6'));
      const inc = await sqlTotal('income_transactions', '2026-06-01', '2026-06-30');
      const exp = await sqlTotal('expense_transactions', '2026-06-01', '2026-06-30');
      expect(dash.value.body.data.kpis).toMatchObject({ monthlyIncome: inc.s, monthlyExpenses: exp.s });
      expect(report.value.body.data.summary).toMatchObject({ totalIncome: inc.s, totalExpenses: exp.s });
      expect(report.value.body.data.statistics.totalTransactions).toBe(inc.n + exp.n);
      expect(dash.ms).toBeLessThan(BUDGET_MS);
      expect(report.ms).toBeLessThan(BUDGET_MS);
    });

    it('annual report covers every row of the year', async () => {
      const { ms, value } = await timed(() => ctx.get('/api/reports/annual?year=2026'));
      const inc = await sqlTotal('income_transactions', '2026-01-01', '2026-12-31');
      const exp = await sqlTotal('expense_transactions', '2026-01-01', '2026-12-31');
      expect(value.body.data.totals).toMatchObject({ totalIncome: inc.s, totalExpenses: exp.s });
      expect(ms).toBeLessThan(BUDGET_MS);
    });

    it('wallet balances reconcile at volume', async () => {
      const { ms, value } = await timed(() => ctx.get('/api/wallets?status=all'));
      const inc = await sqlTotal('income_transactions', '2000-01-01', '2100-12-31');
      const exp = await sqlTotal('expense_transactions', '2000-01-01', '2100-12-31');
      const total = value.body.data.reduce((s: bigint, w: { balance: { balance: string } }) => s + BigInt(w.balance.balance.replace('.', '')), 0n);
      expect(total).toBe(BigInt(inc.s!.replace('.', '')) - BigInt(exp.s!.replace('.', '')));
      expect(ms).toBeLessThan(BUDGET_MS);
    });

    it('month filters are index-backed', async () => {
      const { rows } = await ctx.db.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE tablename IN ('income_transactions', 'expense_transactions') AND indexdef LIKE '%(date)%'`,
      );
      expect(rows.map((r) => r.indexname).sort()).toEqual(['idx_expense_transactions_date', 'idx_income_transactions_date']);
      // Fresh statistics, as autovacuum keeps them in production (PGlite never analyzes on its own, and an index
      // created on the empty table during migrations leaves "0 rows" estimates behind).
      await ctx.rawDb.query('ANALYZE expense_transactions');
      await ctx.db.query('SET enable_seqscan = off');
      const plan = await ctx.db.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN SELECT sum(amount) FROM expense_transactions WHERE date >= '2026-06-01' AND date < '2026-07-01'`,
      );
      await ctx.db.query('RESET enable_seqscan');
      expect(plan.rows.map((r) => r['QUERY PLAN']).join('\n')).toMatch(/idx_expense_transactions_(date|category|wallet)/);
    });
  });
}
