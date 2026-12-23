/**
 * Financial intelligence endpoints (P5, migration 0129) on one realistic account: salary, groceries, a monthly
 * internet bill, a recurring rule that already ran (its expense never counted as variable spending), an apartment's
 * installments, an unusual purchase and a double entry. Checks that every figure agrees with the page that owns it
 * (dashboard, monthly report, expenses), that each scheduled payment is counted once, that dismissing works, that
 * the alert settings are validated and kept, that the daily job notifies once, and that nothing crosses accounts.
 */
import { LIQUIDITY_EXTRAS, Money, addDays, addMonths, checkBreakdown, liquidityOf, periodOf, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as recurring from '../src/services/recurring.service';
import { TEST_CRON_SECRET, type TestContext, balanceOf, createTestContext, createWallet, idOf, testPhone } from './helpers';

let ctx: TestContext;
let bank: number;
let cash: number;
let food: number;
let salary: number;
const T = today();
const ago = (n: number) => addDays(T, -n);

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'بنك التجربة', '50000.00', '2024-01-01');
  cash = await createWallet(ctx, 'كاش التجربة', '20000.00', '2024-01-01');
  food = await idOf(ctx, 'expense_categories', 'أكل');
  salary = await idOf(ctx, 'income_sources', 'مرتب');
});
afterEach(async () => ctx.close());

const expense = async (date: string, amount: string, extra: Record<string, unknown> = {}) => {
  const r = await ctx.post('/api/expenses', { date, amount, walletId: cash, categoryId: food, ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data.id as number;
};

/** Five months of a realistic account. */
async function scenario() {
  for (let m = 4; m >= 1; m--) {
    const r = await ctx.post('/api/income', { date: addMonths(T, -m), amount: '20000.00', walletId: bank, incomeSourceId: salary });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
  // Groceries about every 10 days for five months (≈ 300 each).
  for (let n = 150; n >= 12; n -= 10) await expense(ago(n), ['300.00', '320.00', '280.00', '310.00', '290.00'][n % 5]!);
  // The internet bill on the same day of three months.
  for (const m of [3, 2, 1]) await expense(addMonths(T, -m), '450.00', { walletId: bank, description: 'باقة النت 140 جيجا' });
  // A recurring rule that already ran once (its expense is the rule's, not variable spending).
  const rule = await ctx.post('/api/recurring-transactions', { kind: 'expense', name: 'اشتراك النادي', amount: '250.00', walletId: bank, categoryId: food, frequency: 'monthly', startDate: addMonths(T, 1) });
  expect(rule.status, JSON.stringify(rule.body)).toBe(201);
  await ctx.rawDb.query('UPDATE recurring_transactions SET start_date = $2, next_date = $2, next_index = 0 WHERE id = $1', [rule.body.data.id, ago(5)]);
  await recurring.processDueForUser(ctx.rawDb, ctx.user.id, T);
  // An apartment paid in three monthly installments from next month.
  const asset = await ctx.post('/api/assets', { category: 'real_estate', subtype: 'apartment', name: 'شقة', purchasePrice: '900000.00', currentValue: '1000000.00' });
  expect(asset.status, JSON.stringify(asset.body)).toBe(201);
  const series = await ctx.post(`/api/assets/${asset.body.data.asset.id}/plan/series`, { kind: 'installment', amount: '10000.00', intervalMonths: 1, count: 3, startDate: addMonths(T, 1) });
  expect(series.status, JSON.stringify(series.body)).toBe(200);
  // An unusual purchase and a double entry this week.
  const big = await expense(ago(2), '2500.00', { description: 'ثلاجة' });
  const dup1 = await expense(ago(3), '850.00', { description: 'كارفور' });
  const dup2 = await expense(ago(2), '850.00', { description: 'كارفور' });
  return { ruleId: rule.body.data.id as number, assetId: asset.body.data.asset.id as number, big, dup1, dup2 };
}

describe('insights on a realistic account', () => {
  it('forecast: today’s wallets, each scheduled payment once, the rule’s own expense never variable spending, a consistent projection', async () => {
    const s = await scenario();
    const f = (await ctx.get('/api/insights/forecast')).body.data;
    const start = (await balanceOf(ctx, bank)) ;
    expect(f.startBalance).toBe((Number(start) + Number(await balanceOf(ctx, cash))).toFixed(2));
    // The rule: its next occurrences ahead, once per date; its past expense left out of the variable spending.
    const club = f.items.filter((i: { source: string }) => i.source === 'recurring_expense');
    expect(new Set(club.map((i: { date: string }) => i.date)).size).toBe(club.length);
    expect(club.length).toBeGreaterThanOrEqual(2);
    // Variable spending: the last 90 days' expenses that no schedule made (groceries, the bills, the purchase, both entries).
    const { rows } = await ctx.db.query<{ s: string }>(
      `SELECT coalesce(sum(e.amount), 0)::text AS s FROM expense_transactions e
        WHERE e.date >= $1 AND e.date < $2 AND NOT EXISTS (SELECT 1 FROM recurring_occurrences o WHERE o.transaction_id = e.id)`,
      [ago(90), T],
    );
    expect(f.dailyVariable).toBe((Math.round((Number(rows[0]!.s) / 90) * 100) / 100).toFixed(2));
    // The apartment's three installments (the calendar does not list them; the forecast does, once each).
    expect(f.items.filter((i: { source: string }) => i.source === 'asset_payment').map((i: { amount: string }) => i.amount)).toEqual(['10000.00', '10000.00', '10000.00']);
    // Every horizon adds up: start + in − out − variable.
    for (const h of f.horizons) {
      const expected = Number(f.startBalance) + Number(h.scheduledIn) - Number(h.scheduledOut) - Number(h.variableOut);
      expect(Number(h.balance)).toBeCloseTo(expected, 2);
      expect(h.confidence.score).toBeGreaterThanOrEqual(0);
      expect(h.confidence.score).toBeLessThanOrEqual(100);
    }
    expect(f.horizons.map((h: { days: number }) => h.days)).toEqual([7, 30, 90]);
    expect(f.assumptions.map((a: { code: string }) => a.code)).toContain('no_salary_schedule');
    expect(s.ruleId).toBeGreaterThan(0);
  });

  it('summary and spending agree with the dashboard and the expenses page', async () => {
    await scenario();
    const { year, month } = periodOf(T);
    const sum = (await ctx.get('/api/insights/summary?period=month')).body.data;
    const dash = (await ctx.get(`/api/dashboard/overview?year=${year}&month=${month}`)).body.data;
    expect(sum.expenses).toBe(dash.kpis.monthlyExpenses);
    expect(sum.income).toBe(dash.kpis.monthlyIncome);
    const sp = (await ctx.get('/api/insights/spending')).body.data;
    const exp = (await ctx.get(`/api/expenses/summary?year=${year}&month=${month}`)).body.data;
    expect(sp.total).toBe(exp.total);
    expect(sp.categories.reduce((s: number, c: { current: string }) => s + Number(c.current), 0).toFixed(2)).toBe(sp.total);
    expect(sp.history).toHaveLength(6);
    // The internet bill repeats with no rule yet: suggested.
    expect(sp.recurring.map((c: { amount: string; frequency: string }) => [c.amount, c.frequency])).toContainEqual(['450.00', 'monthly']);
    expect((await ctx.get('/api/insights/summary?period=year')).status).toBe(400);
    expect((await ctx.get('/api/insights/spending?year=2026')).status).toBe(400);
  });

  it('net worth is the monthly report’s, its parts add up, and one snapshot a day is kept', async () => {
    await scenario();
    const { year, month } = periodOf(T);
    const nw = (await ctx.get('/api/insights/net-worth')).body.data;
    const report = (await ctx.get(`/api/reports/monthly?year=${year}&month=${month}`)).body.data;
    expect(nw.netWorth).toBe(report.money.netFinancialPosition);
    expect(nw.totalAssets).toBe(report.money.totalAssets);
    expect(nw.liquidity).toBe(report.money.availableLiquidity);
    expect(checkBreakdown(nw.breakdown, nw.totalAssets, nw.totalLiabilities)).toBe(true);
    // «صافي السيولة» (web and app) works from these parts: nothing ticked is this liquidity, everything the net worth.
    expect(liquidityOf(nw.breakdown, [])).toBe(nw.liquidity);
    expect(liquidityOf(nw.breakdown, LIQUIDITY_EXTRAS)).toBe(nw.netWorth);
    // The apartment adds its value net of its unpaid price.
    expect(liquidityOf(nw.breakdown, ['assets'])).toBe(Money.of(nw.liquidity).plus('1000000').minus('30000').toString());
    // The apartment counts at its value, its unpaid price as a liability — once each.
    expect(nw.breakdown.assets).toBe('1000000.00');
    expect(nw.breakdown.assetInstallments).toBe('30000.00');
    await ctx.get('/api/insights/net-worth');
    const { rows } = await ctx.db.query<{ n: number }>('SELECT count(*)::int AS n FROM net_worth_snapshots');
    expect(rows[0]!.n).toBe(1);
    expect(nw.since).toBe(T);
    expect(nw.history).toHaveLength(1);
  });

  it('anomalies with their reasons; dismissing hides one until it is restored', async () => {
    const s = await scenario();
    const a = (await ctx.get('/api/insights/anomalies')).body.data.anomalies as { key: string; kind: string; transactionIds: number[]; reason: { code: string } }[];
    const unusual = a.find((x) => x.kind === 'unusual_expense')!;
    expect(unusual.transactionIds).toEqual([s.big]);
    expect(a.find((x) => x.kind === 'possible_duplicate')!.transactionIds).toEqual([s.dup1, s.dup2]);
    expect((await ctx.post('/api/insights/dismissals', { key: unusual.key })).status).toBe(204);
    expect((await ctx.get('/api/insights/anomalies')).body.data.anomalies.map((x: { key: string }) => x.key)).not.toContain(unusual.key);
    expect((await ctx.del(`/api/insights/dismissals?key=${encodeURIComponent(unusual.key)}`)).status).toBe(204);
    expect((await ctx.get('/api/insights/anomalies')).body.data.anomalies.map((x: { key: string }) => x.key)).toContain(unusual.key);
    expect((await ctx.post('/api/insights/dismissals', { key: '' })).status).toBe(400);
  });

  it('a suggested recurring transaction disappears once a rule covers it (only the user creates the rule)', async () => {
    await scenario();
    const before = (await ctx.get('/api/insights/recurring')).body.data.candidates as { amount: string; walletId: number; categoryId: number }[];
    const bill = before.find((c) => c.amount === '450.00')!;
    const { rows } = await ctx.db.query<{ n: number }>('SELECT count(*)::int AS n FROM recurring_transactions');
    expect(rows[0]!.n).toBe(1); // suggesting created nothing
    const r = await ctx.post('/api/recurring-transactions', { kind: 'expense', name: 'النت', amount: '450.00', walletId: bill.walletId, categoryId: bill.categoryId, frequency: 'monthly', startDate: addMonths(T, 1) });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(((await ctx.get('/api/insights/recurring')).body.data.candidates as { amount: string }[]).map((c) => c.amount)).not.toContain('450.00');
  });

  it('health score and recommendations from the same figures', async () => {
    await scenario();
    const h = (await ctx.get('/api/insights/health')).body.data;
    expect(h.factors.map((f: { key: string }) => f.key)).toEqual(['income_vs_expenses', 'savings_rate', 'obligations', 'liquidity', 'debts', 'stability']);
    expect(h.months).toBe(6);
    if (h.score !== null) expect(h.score).toBeGreaterThanOrEqual(0);
    const r = (await ctx.get('/api/insights/recommendations')).body.data;
    expect(r.health.score).toBe(h.score);
    for (const x of r.recommendations) expect(['shortfall', 'over_budget', 'reallocate_budget', 'reduce_category', 'budget_top_category', 'emergency_fund', 'savings_rate', 'obligations_high', 'idle_cash', 'make_recurring']).toContain(x.kind);
  });
});

describe('alert settings, the alerts list and the daily job', () => {
  it('defaults, validated changes kept, a low balance raised by the account’s own threshold', async () => {
    const d = (await ctx.get('/api/insights/alert-settings')).body.data;
    expect(d).toMatchObject({ lowBalanceEnabled: false, lowBalanceThreshold: '0.00', spendingChangePercent: 30, dueDays: 3, updatedAt: null });
    // Off by default: no low-balance alert until the user writes their own limit.
    expect(((await ctx.get('/api/insights/alerts')).body.data.alerts as { kind: string }[]).some((a) => a.kind === 'low_balance')).toBe(false);
    expect((await ctx.put('/api/insights/alert-settings', { lowBalanceEnabled: true })).status).toBe(400);
    expect((await ctx.put('/api/insights/alert-settings', { lowBalanceEnabled: true, lowBalanceThreshold: '0' })).status).toBe(400);
    expect((await ctx.put('/api/insights/alert-settings', { spendingChangePercent: 5 })).status).toBe(400);
    expect((await ctx.put('/api/insights/alert-settings', { dueDays: 31 })).status).toBe(400);
    expect((await ctx.put('/api/insights/alert-settings', { lowBalanceThreshold: '-1' })).status).toBe(400);
    const saved = (await ctx.put('/api/insights/alert-settings', { lowBalanceEnabled: true, lowBalanceThreshold: '25000.00', dueDays: 7 })).body.data;
    expect(saved).toMatchObject({ lowBalanceEnabled: true, lowBalanceThreshold: '25000.00', dueDays: 7, spendingChangePercent: 30 });
    const alerts = (await ctx.get('/api/insights/alerts')).body.data.alerts as { kind: string; params: { walletId: number } }[];
    const low = alerts.filter((a) => a.kind === 'low_balance').map((a) => a.params.walletId);
    expect(low).toContain(cash); // 20,000 < 25,000
    expect(low).not.toContain(bank); // 50,000
    const off = await ctx.put('/api/insights/alert-settings', { lowBalanceEnabled: false });
    expect(off.body.data.lowBalanceEnabled, JSON.stringify(off.body)).toBe(false);
    expect(((await ctx.get('/api/insights/alerts')).body.data.alerts as { kind: string }[]).some((a) => a.kind === 'low_balance')).toBe(false);
  });

  it('the daily job saves the snapshot and notifies once (never twice for the same alert)', async () => {
    await scenario();
    await ctx.put('/api/insights/alert-settings', { lowBalanceEnabled: true, lowBalanceThreshold: '25000.00' });
    const job = () => ctx.app.inject({ method: 'GET', url: '/api/internal/daily-jobs', headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } });
    const run1 = await job();
    expect(run1.statusCode, run1.body).toBe(200);
    expect(JSON.parse(run1.body).data.insights, run1.body).toMatchObject({ users: 1 });
    const notices = async () => (await ctx.db.query<{ type: string }>(`SELECT type FROM notifications WHERE type IN ('low_balance', 'unusual_expense', 'possible_duplicate', 'category_spike', 'forecast_shortfall') ORDER BY id`)).rows.map((r) => r.type);
    const first = await notices();
    expect(first).toContain('low_balance');
    expect(first).toContain('unusual_expense');
    expect(first).toContain('possible_duplicate');
    expect((await job()).statusCode).toBe(200);
    expect(await notices()).toEqual(first);
    const { rows } = await ctx.db.query<{ n: number }>('SELECT count(*)::int AS n FROM net_worth_snapshots WHERE day = $1', [T]);
    expect(rows[0]!.n).toBe(1);
  });

  it('a website-only account gets its snapshot and its smart-alert notifications too; the financial setting turns them off', async () => {
    await scenario();
    const job = () => ctx.app.inject({ method: 'GET', url: '/api/internal/daily-jobs', headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } });
    const notices = async () => (await ctx.rawDb.query<{ type: string }>(`SELECT type FROM notifications WHERE user_id = $1 AND category = 'financial' AND dedupe_key LIKE 'insight:%' ORDER BY id`, [ctx.user.id])).rows.map((r) => r.type);
    // No phone, no alert settings: the website alone.
    const run1 = await job();
    expect(run1.statusCode, run1.body).toBe(200);
    const after = await notices();
    expect(after).toContain('unusual_expense');
    expect(after).toContain('possible_duplicate');
    const { rows } = await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM net_worth_snapshots WHERE user_id = $1 AND day = $2', [ctx.user.id, T]);
    expect(rows[0]!.n).toBe(1);
    // Financial notifications switched off: the same alerts are not sent again.
    await ctx.rawDb.query(`DELETE FROM notifications WHERE user_id = $1 AND dedupe_key LIKE 'insight:%'`, [ctx.user.id]);
    await ctx.rawDb.query(`INSERT INTO notification_preferences (user_id, in_app_financial) VALUES ($1, false) ON CONFLICT (user_id) DO UPDATE SET in_app_financial = false`, [ctx.user.id]);
    expect((await job()).statusCode).toBe(200);
    expect(await notices()).toEqual([]);
  });

  it('another account sees none of it', async () => {
    await scenario();
    await ctx.put('/api/insights/alert-settings', { lowBalanceEnabled: true, lowBalanceThreshold: '25000.00' });
    await ctx.get('/api/insights/net-worth');
    const other = await ctx.registerUser('other-insights@example.com', testPhone());
    const get = async (url: string) => (await ctx.request('GET', url, undefined, other.cookie)).body.data;
    expect((await get('/api/insights/alert-settings')).lowBalanceThreshold).toBe('0.00');
    expect((await get('/api/insights/anomalies')).anomalies).toEqual([]);
    expect((await get('/api/insights/recurring')).candidates).toEqual([]);
    expect((await get('/api/insights/net-worth')).history).toHaveLength(1); // its own first snapshot only
    const { rows } = await ctx.rawDb.query<{ n: number }>('SELECT count(DISTINCT user_id)::int AS n FROM net_worth_snapshots');
    expect(rows[0]!.n).toBe(2);
  });
});
