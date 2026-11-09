/**
 * GET /api/wallets/trends: every wallet's end-of-day balance over the last
 * 30 days in one request. Each point equals the wallet's balance "as of"
 * that day (the existing rule), the last one its current balance; transfers
 * move each wallet its own way; currencies stay apart; deleted and edited
 * records count as the ledger now has them; reading changes nothing; one
 * account never sees another's wallets. Illustrative data only.
 */
import { type WalletTrend, addDays, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet, idOf, testPhone } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(async () => {
  await ctx.close();
});

async function ok<T = any>(p: Promise<{ status: number; body: any }>): Promise<T> {
  const res = await p;
  if (res.status >= 300) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
  return res.body?.data as T;
}

const TODAY = today();
const ago = (n: number) => addDays(TODAY, -n);
const trends = async () => ok<WalletTrend[]>(ctx.get('/api/wallets/trends'));
const trendOf = async (id: number) => (await trends()).find((t) => t.walletId === id)!;

async function scenario() {
  const salary = await idOf(ctx, 'income_sources', 'مرتب');
  const food = await idOf(ctx, 'expense_categories', 'أكل');
  const bank = await createWallet(ctx, 'بنك الاختبار', '5000.00', ago(90));
  const pocket = await createWallet(ctx, 'جيب الاختبار', '0.00', ago(90));
  const usd = (await ok<{ id: number }>(ctx.post('/api/wallets', { name: 'دولار الاختبار', type: 'bank', openingBalance: '100.00', openingDate: ago(90), currency: 'USD' }))).id;
  const recent = await createWallet(ctx, 'محفظة جديدة', '300.00', ago(5));

  await ok(ctx.post('/api/expenses', { date: ago(40), amount: '200.00', walletId: bank, categoryId: food })); // before the period
  const income = await ok<{ id: number }>(ctx.post('/api/income', { date: ago(10), amount: '1000.00', walletId: bank, incomeSourceId: salary }));
  await ok(ctx.post('/api/transfers', { date: ago(5), amount: '1000.00', fromWalletId: bank, toWalletId: pocket }));
  const expense = await ok<{ id: number }>(ctx.post('/api/expenses', { date: ago(3), amount: '300.00', walletId: bank, categoryId: food }));
  await ok(ctx.post('/api/income', { date: ago(2), amount: '50.00', walletId: usd, incomeSourceId: salary }));
  return { bank, pocket, usd, recent, income: income.id, expense: expense.id };
}

describe('wallet trends', () => {
  it('each point is the wallet’s balance as of that day; the last one is its current balance; the change and percentage', async () => {
    const { bank, pocket } = await scenario();
    const t = await trendOf(bank);
    expect(t).toMatchObject({ currency: 'EGP', days: 30, start: ago(30), end: TODAY, coverage: 'full' });
    expect(t.points).toHaveLength(31);
    for (const p of t.points) expect(p.balance).toBe(await balanceOf(ctx, bank, p.date));
    // 5,000 − 200 (before the period) = 4,800 → +1,000 − 1,000 (transfer) − 300 = 4,500: −6.25%
    expect(t).toMatchObject({ startBalance: '4800.00', endBalance: '4500.00', change: '-300.00', direction: 'down', percent: '-6.25' });
    expect(t.endBalance).toBe(await balanceOf(ctx, bank));
    // The pocket wallet started at zero: up, with no percentage invented.
    expect(await trendOf(pocket)).toMatchObject({ startBalance: '0.00', endBalance: '1000.00', direction: 'up', percent: null });
  });

  it('a transfer: the source goes down and the destination up on its day, in each wallet only', async () => {
    const { bank, pocket } = await scenario();
    const [b, p] = [await trendOf(bank), await trendOf(pocket)];
    const before = (t: WalletTrend) => t.points.find((x) => x.date === ago(6))!.balance;
    const on = (t: WalletTrend) => t.points.find((x) => x.date === ago(5))!.balance;
    expect([before(b), on(b)]).toEqual(['5800.00', '4800.00']);
    expect([before(p), on(p)]).toEqual(['0.00', '1000.00']);
  });

  it('currencies stay apart: the USD wallet moves in dollars, untouched by the pound wallets', async () => {
    const { usd } = await scenario();
    expect(await trendOf(usd)).toMatchObject({ currency: 'USD', startBalance: '100.00', endBalance: '150.00', percent: '50.00' });
  });

  it('a wallet opened during the period: a shorter line from its opening date, no percentage', async () => {
    const { recent } = await scenario();
    const t = await trendOf(recent);
    expect(t).toMatchObject({ coverage: 'partial', percent: null, direction: 'flat' });
    expect(t.points[0]).toEqual({ date: ago(5), balance: '300.00' });
  });

  it('deleted and edited records count as the ledger has them now', async () => {
    const { bank, income, expense } = await scenario();
    expect((await ctx.del(`/api/expenses/${expense}`)).status).toBe(204);
    expect((await trendOf(bank)).endBalance).toBe('4800.00');
    // The income moved to before the period: now part of the starting balance, not a rise inside it.
    await ok(ctx.patch(`/api/income/${income}`, { date: ago(45) }));
    const t = await trendOf(bank);
    expect(t).toMatchObject({ startBalance: '5800.00', endBalance: '4800.00' });
    for (const p of t.points) expect(p.balance).toBe(await balanceOf(ctx, bank, p.date));
  });

  it('reading the trends changes nothing: balances, records and XP are as before', async () => {
    const { bank, pocket, usd } = await scenario();
    const snapshot = async () => {
      const { rows } = await ctx.rawDb.query<{ n: string }>(
        `SELECT (SELECT count(*) FROM income_transactions) || '/' || (SELECT count(*) FROM expense_transactions) || '/' || (SELECT count(*) FROM wallet_transfers) || '/' || (SELECT coalesce(sum(xp), 0) FROM xp_transactions) || '/' || (SELECT count(*) FROM gamification_activity) AS n`,
      );
      return [rows[0]!.n, await balanceOf(ctx, bank), await balanceOf(ctx, pocket), await balanceOf(ctx, usd)];
    };
    const before = await snapshot();
    await trends();
    await trends();
    expect(await snapshot()).toEqual(before);
  });

  it('one account never sees another’s wallets', async () => {
    const { bank } = await scenario();
    const b = await ctx.registerUser('b.trends@example.com', testPhone());
    const res = await ctx.request('GET', '/api/wallets/trends', undefined, b.cookie);
    expect(res.status).toBe(200);
    expect((res.body.data as WalletTrend[]).some((t) => t.walletId === bank)).toBe(false);
  });
});
