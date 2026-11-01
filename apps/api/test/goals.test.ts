/**
 * Savings goals:
 * - figures: saved, remaining, progress and the pace to the target date;
 * - an entry without a wallet only records the saving (no wallet changes);
 *   with a wallet it is a transfer to or from the goal's linked wallet — never
 *   an expense or income — and deleting either side deletes the other;
 * - a withdrawal never takes more than is saved, a transfer never more than its
 *   wallet holds; a retried submission records nothing twice;
 * - EGP and USD are never mixed: the linked wallet and every wallet an entry
 *   uses must be of the goal's currency, and totals are per currency;
 * - pause / complete / cancel / reopen, history kept; another account sees nothing.
 */
import { type GoalDetail, type GoalsOverview, addDays, today } from '@pfm/shared';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, count, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

async function ok<T = any>(p: Promise<{ status: number; body: any }>): Promise<T> {
  const res = await p;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data as T;
}
const now = today();
const goal = (body: Record<string, unknown>) => ok<GoalDetail>(ctx.post('/api/goals', { currency: 'EGP', ...body }));
const entry = (id: number, body: Record<string, unknown>) => ctx.post(`/api/goals/${id}/entries`, { date: now, requestId: randomUUID(), ...body });
const usdWallet = (name: string, balance: string) => ok<{ id: number }>(ctx.post('/api/wallets', { name, type: 'bank', openingBalance: balance, openingDate: '2026-01-01', currency: 'USD' }));

describe('savings goals', () => {
  it('works out saved, remaining, progress and the pace to the target date', async () => {
    const g = await goal({ name: 'سيارة', description: 'سيارة جديدة', targetAmount: '120000', targetDate: addDays(now, 300) });
    expect(g.figures).toMatchObject({ saved: '0.00', remaining: '120000.00', percent: '0.00', reached: false, daysLeft: 300 });
    // 120000 over 300 days = 400.00 a day; 300 days is 10 average months (rounded up) = 12000.00 a month.
    expect(g.figures.requiredDaily).toBe('400.00');
    expect(g.figures.requiredMonthly).toBe('12000.00');

    const after = await ok<GoalDetail>(entry(g.id, { kind: 'contribution', amount: '30000' }));
    expect(after.figures).toMatchObject({ saved: '30000.00', remaining: '90000.00', percent: '25.00' });
    expect(after.figures.milestones[0]).toMatchObject({ percent: 25, reached: true, reachedOn: now });
    expect(after.figures.milestones[1]).toMatchObject({ percent: 50, reached: false, reachedOn: null });
    expect(after.history[0]).toMatchObject({ kind: 'contribution', amount: '30000.00', savedAfter: '30000.00', transferId: null });

    // A pace that doesn't divide evenly is rounded up, so saving it reaches the target.
    const odd = await goal({ name: 'هاتف', targetAmount: '100', targetDate: addDays(now, 3) });
    expect(odd.figures.requiredDaily).toBe('33.34');
  });

  it('records a saving without touching any wallet, or moves money as a transfer — never an expense', async () => {
    const salary = await createWallet(ctx, 'الحساب الجاري', '50000');
    const savings = await createWallet(ctx, 'حساب التوفير', '0');
    const g = await goal({ name: 'صندوق الطوارئ', targetAmount: '60000', walletId: savings });
    const expenses = await count(ctx, 'expense_transactions');
    const incomes = await count(ctx, 'income_transactions');

    // Recorded only: no wallet changes.
    await ok(entry(g.id, { kind: 'contribution', amount: '1000' }));
    expect(await balanceOf(ctx, salary)).toBe('50000.00');
    expect(await balanceOf(ctx, savings)).toBe('0.00');

    // From a wallet: a transfer into the goal's wallet.
    const moved = await ok<GoalDetail>(entry(g.id, { kind: 'contribution', amount: '5000', walletId: salary, notes: 'من المرتب' }));
    expect(await balanceOf(ctx, salary)).toBe('45000.00');
    expect(await balanceOf(ctx, savings)).toBe('5000.00');
    expect(moved.history[0]).toMatchObject({ amount: '5000.00', walletName: 'الحساب الجاري', savedAfter: '6000.00' });
    const transferId = moved.history[0]!.transferId!;
    const transfer = await ok(ctx.get(`/api/transfers/${transferId}`));
    expect(transfer).toMatchObject({ fromWalletId: salary, toWalletId: savings, amount: '5000.00', feeAmount: '0.00' });

    // A withdrawal to a wallet: back out of the goal's wallet.
    const out = await ok<GoalDetail>(entry(g.id, { kind: 'withdrawal', amount: '2000', walletId: salary }));
    expect(out.figures.saved).toBe('4000.00');
    expect(await balanceOf(ctx, salary)).toBe('47000.00');
    expect(await balanceOf(ctx, savings)).toBe('3000.00');

    // Neither is income or an expense.
    expect(await count(ctx, 'expense_transactions')).toBe(expenses);
    expect(await count(ctx, 'income_transactions')).toBe(incomes);
  });

  it('refuses taking more than is saved or than a wallet holds, and records a retry once', async () => {
    const cash = await createWallet(ctx, 'محفظة يومية', '1000');
    const box = await createWallet(ctx, 'حصالة', '0');
    const g = await goal({ name: 'رحلة', targetAmount: '20000', walletId: box });
    await ok(entry(g.id, { kind: 'contribution', amount: '500', walletId: cash }));

    const tooMuch = await entry(g.id, { kind: 'withdrawal', amount: '500.01' });
    expect(tooMuch.status).toBe(422);
    expect(tooMuch.body.error.rule).toBe('OVERPAYMENT');
    const broke = await entry(g.id, { kind: 'contribution', amount: '600', walletId: cash });
    expect(broke.status).toBe(422);
    expect(broke.body.error.rule).toBe('INSUFFICIENT_FUNDS');
    expect(await balanceOf(ctx, cash)).toBe('500.00');

    // The same submission twice (a double click, a retry): one entry, one transfer.
    const requestId = randomUUID();
    const transfers = await count(ctx, 'wallet_transfers');
    await ok(entry(g.id, { kind: 'contribution', amount: '100', walletId: cash, requestId }));
    const again = await ok<GoalDetail>(entry(g.id, { kind: 'contribution', amount: '100', walletId: cash, requestId }));
    expect(again.figures.saved).toBe('600.00');
    expect(again.history).toHaveLength(2);
    expect(await count(ctx, 'wallet_transfers')).toBe(transfers + 1);
    expect(await balanceOf(ctx, cash)).toBe('400.00');

    // A future date or a wallet without a linked one is refused.
    expect((await entry(g.id, { kind: 'contribution', amount: '1', date: addDays(now, 1) })).status).toBe(422);
    const plain = await goal({ name: 'بدون محفظة', targetAmount: '1000' });
    expect((await entry(plain.id, { kind: 'contribution', amount: '1', walletId: cash })).body.error.message).toMatch(/اربط الهدف بمحفظة/);
  });

  it('never mixes EGP and USD: wallets of another currency are refused, totals stay per currency', async () => {
    const egp = await createWallet(ctx, 'جنيه', '10000');
    const dollars = (await usdWallet('دولار', '500')).id;
    const dollarBox = (await usdWallet('توفير دولار', '0')).id;

    // A USD wallet can't hold an EGP goal.
    const wrong = await ctx.post('/api/goals', { name: 'هدف', targetAmount: '1000', currency: 'EGP', walletId: dollars });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.rule).toBe('CURRENCY_MISMATCH');

    const usdGoal = await ok<GoalDetail>(ctx.post('/api/goals', { name: 'لابتوب', targetAmount: '1500', currency: 'USD', walletId: dollarBox }));
    // Moving EGP into a USD goal would need a rate: refused, nothing moves.
    const cross = await entry(usdGoal.id, { kind: 'contribution', amount: '100', walletId: egp });
    expect(cross.status).toBe(422);
    expect(cross.body.error.rule).toBe('CURRENCY_MISMATCH');
    expect(await balanceOf(ctx, egp)).toBe('10000.00');
    await ok(entry(usdGoal.id, { kind: 'contribution', amount: '200', walletId: dollars }));
    expect(await balanceOf(ctx, dollars)).toBe('300.00');

    const egpGoal = await goal({ name: 'هاتف', targetAmount: '30000' });
    await ok(entry(egpGoal.id, { kind: 'contribution', amount: '3000' }));
    const all = await ok<GoalsOverview>(ctx.get('/api/goals'));
    expect(all.totals).toEqual(
      expect.arrayContaining([
        { currency: 'USD', target: '1500.00', saved: '200.00', remaining: '1300.00', goals: 1 },
        { currency: 'EGP', target: '30000.00', saved: '3000.00', remaining: '27000.00', goals: 1 },
      ]),
    );
    // The currency of a goal with history is fixed.
    const change = await ctx.put(`/api/goals/${egpGoal.id}`, { name: 'هاتف', targetAmount: '30000', currency: 'USD' });
    expect(change.status).toBe(422);
  });

  it('deleting the transfer deletes the entry; deleting the entry deletes its transfer', async () => {
    const cash = await createWallet(ctx, 'محفظة يومية', '5000');
    const box = await createWallet(ctx, 'حصالة', '0');
    const g = await goal({ name: 'لابتوب', targetAmount: '25000', walletId: box });
    const a = await ok<GoalDetail>(entry(g.id, { kind: 'contribution', amount: '1000', walletId: cash }));
    const b = await ok<GoalDetail>(entry(g.id, { kind: 'contribution', amount: '700', walletId: cash }));

    // The transfer removed from the transfers page: the goal no longer counts it.
    expect((await ctx.del(`/api/transfers/${a.history[0]!.transferId}`)).status).toBe(204);
    const after = await ok<GoalDetail>(ctx.get(`/api/goals/${g.id}`));
    expect(after.figures.saved).toBe('700.00');
    expect(await balanceOf(ctx, cash)).toBe('4300.00');

    // The entry removed from the goal: its transfer goes too, the wallets come back.
    const left = await ok<GoalDetail>(ctx.del(`/api/goals/${g.id}/entries/${b.history[0]!.id}`));
    expect(left.figures.saved).toBe('0.00');
    expect(await balanceOf(ctx, cash)).toBe('5000.00');
    expect(await balanceOf(ctx, box)).toBe('0.00');
    expect(await count(ctx, 'wallet_transfers')).toBe(0);

    // A contribution a later withdrawal relies on can't go.
    const c = await ok<GoalDetail>(entry(g.id, { kind: 'contribution', amount: '300' }));
    await ok(entry(g.id, { kind: 'withdrawal', amount: '200' }));
    const blocked = await ctx.del(`/api/goals/${g.id}/entries/${c.history[0]!.id}`);
    expect(blocked.status).toBe(422);
  });

  it('pauses, completes, cancels and reopens, keeping the history', async () => {
    const g = await goal({ name: 'زواج', targetAmount: '1000', targetDate: addDays(now, 30) });
    await ok(entry(g.id, { kind: 'contribution', amount: '400' }));

    const paused = await ok<GoalDetail>(ctx.post(`/api/goals/${g.id}/status`, { action: 'pause' }));
    expect(paused.status).toBe('paused');
    expect(paused.figures.requiredDaily).toBeNull();
    expect((await entry(g.id, { kind: 'contribution', amount: '1' })).status).toBe(422);
    // A withdrawal is still allowed: the money is the user's.
    await ok(entry(g.id, { kind: 'withdrawal', amount: '100' }));

    expect((await ok<GoalDetail>(ctx.post(`/api/goals/${g.id}/status`, { action: 'resume' }))).status).toBe('active');
    const done = await ok<GoalDetail>(ctx.post(`/api/goals/${g.id}/status`, { action: 'complete' }));
    expect(done).toMatchObject({ status: 'completed', completedOn: now });
    expect((await ctx.post(`/api/goals/${g.id}/status`, { action: 'pause' })).status).toBe(422);
    const reopened = await ok<GoalDetail>(ctx.post(`/api/goals/${g.id}/status`, { action: 'reopen' }));
    expect(reopened).toMatchObject({ status: 'active', completedOn: null });
    const cancelled = await ok<GoalDetail>(ctx.post(`/api/goals/${g.id}/status`, { action: 'cancel' }));
    expect(cancelled).toMatchObject({ status: 'cancelled', cancelledOn: now });
    expect(cancelled.history).toHaveLength(2);
    expect(cancelled.figures.saved).toBe('300.00');

    // A goal with history is cancelled, not deleted; an empty one can be deleted.
    expect((await ctx.del(`/api/goals/${g.id}`)).status).toBe(422);
    const empty = await goal({ name: 'فارغ', targetAmount: '10' });
    expect((await ctx.del(`/api/goals/${empty.id}`)).status).toBe(204);
  });

  it('offers every wallet and card of an account with many — any of its active wallets can hold a goal, never a card or another account’s', async () => {
    // Far more than three: EGP and USD, every kind, two cards.
    const egp = [await createWallet(ctx, 'البنك الأهلي', '1000'), await createWallet(ctx, 'حساب التوفير', '0'), await createWallet(ctx, 'بنك مصر', '500')];
    const wallet = await ok<{ id: number }>(ctx.post('/api/wallets', { name: 'محفظة إنستاباي', type: 'e_wallet', openingBalance: '300', openingDate: '2026-01-01' }));
    const usd = [(await usdWallet('حساب الدولار', '100')).id, (await usdWallet('باي بال', '50')).id];
    const visa = await ok<{ walletId: number }>(ctx.post('/api/credit-cards', { name: 'فيزا', creditLimit: '20000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2026-01-01' }));
    const master = await ok<{ walletId: number }>(ctx.post('/api/credit-cards', { name: 'ماستركارد', creditLimit: '1000', currency: 'USD', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2026-01-01' }));
    const before = await ok<{ id: number; balance: { balance: string } }[]>(ctx.get('/api/wallets'));

    // The list the pickers read has them all, in both currencies, cards included — no limit, no paging.
    const ids = before.map((w) => w.id);
    for (const id of [...egp, wallet.id, ...usd, visa.walletId, master.walletId]) expect(ids).toContain(id);
    expect(ids.length).toBeGreaterThanOrEqual(9);
    expect(new Set(before.map((w: any) => w.currency))).toEqual(new Set(['EGP', 'USD']));

    // Any of them (beyond the first three) can hold a goal of its currency.
    expect((await goal({ name: 'هدف الخامسة', targetAmount: '1000', walletId: wallet.id })).walletName).toBe('محفظة إنستاباي');
    expect((await goal({ name: 'هدف بنك مصر', targetAmount: '1000', walletId: egp[2] })).walletId).toBe(egp[2]);
    expect((await ok<GoalDetail>(ctx.post('/api/goals', { name: 'هدف بالدولار', targetAmount: '900', currency: 'USD', walletId: usd[1] }))).walletName).toBe('باي بال');

    // A card holds debt, not savings: refused, in either currency.
    for (const [card, currency] of [[visa.walletId, 'EGP'], [master.walletId, 'USD']] as const) {
      const res = await ctx.post('/api/goals', { name: 'على البطاقة', targetAmount: '100', currency, walletId: card });
      expect(res.status).toBe(422);
      expect(res.body.error.message).toMatch(/بطاقة ائتمان/);
    }

    // Another account sees none of these wallets, and can't link one.
    const other = await ctx.registerUser('goals-wallets@example.com', testPhone());
    const theirs = await ctx.request('GET', '/api/wallets', undefined, other.cookie);
    expect(theirs.body.data.map((w: { id: number }) => w.id).filter((id: number) => ids.includes(id))).toEqual([]);
    const stolen = await ctx.request('POST', '/api/goals', { name: 'ليس لي', targetAmount: '100', currency: 'EGP', walletId: egp[0] }, other.cookie);
    expect(stolen.status).toBe(422);
    expect(stolen.body.error.rule).toBe('INVALID_REFERENCE');

    // Linking moved no money and changed no record.
    const after = await ok<{ id: number; balance: { balance: string } }[]>(ctx.get('/api/wallets'));
    expect(after.map((w) => [w.id, w.balance.balance])).toEqual(before.map((w) => [w.id, w.balance.balance]));
  });

  it('keeps each account’s goals to itself', async () => {
    const g = await goal({ name: 'سري', targetAmount: '500' });
    const other = await ctx.registerUser('goals-other@example.com', testPhone());
    expect((await ctx.request('GET', `/api/goals/${g.id}`, undefined, other.cookie)).status).toBe(404);
    expect((await ctx.request('POST', `/api/goals/${g.id}/entries`, { kind: 'contribution', amount: '1', date: now, requestId: randomUUID() }, other.cookie)).status).toBe(404);
    const theirs = await ctx.request('GET', '/api/goals', undefined, other.cookie);
    expect(theirs.body.data.goals).toEqual([]);
  });
});
