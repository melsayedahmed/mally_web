/**
 * Credit cards are liabilities, wallets are assets. A card's ledger is a wallet of type "card": a purchase is an
 * expense on it (no cash wallet moves), a payment is a transfer into it from a real wallet (the wallet and the
 * card's debt go down by the same amount). Its negative balance is owed — never negative cash — so:
 *   إجمالي أرصدة المحافظ = Σ balances of the wallets that are not cards;
 *   إجمالي مديونية البطاقات = Σ owed on the cards (each negative card balance, positive);
 *   صافي المركز المالي = total assets − total liabilities — the same total as every balance added, each once.
 * Several cards and wallets, installments (down payment, interest, fees), partial and full payments, an
 * overpaid card, a refund and a fee; the dashboard, the monthly report and the cards' own figures agree,
 * and a fresh read gives the same numbers.
 */
import { type MonthlyReport, Money, today as todayDate } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { query } from '../src/ai/actions';
import { loadDirectory } from '../src/ai/resolve';
import { type TestContext, balanceOf, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let bank: number;
let cash: number;
let food: number;
const DAY = '2026-10-15';

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '100000.00', '2025-01-01');
  cash = await createWallet(ctx, 'الكاش', '5000.00', '2025-01-01');
  food = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
});
afterEach(() => ctx.close());

const ok = async <T = Record<string, unknown>>(p: Promise<{ status: number; body: { data: T } }>, status = 200): Promise<T> => {
  const res = await p;
  expect([status, 201]).toContain(res.status);
  if (res.status >= 300) throw new Error(JSON.stringify(res.body));
  return res.body.data;
};
const newCard = (body: Record<string, unknown>) =>
  ok<{ id: number; walletId: number }>(ctx.post('/api/credit-cards', { creditLimit: '50000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2025-01-01', ...body }), 201);
const buy = (id: number, amount: string, date = '2026-10-01') => ok(ctx.post(`/api/credit-cards/${id}/purchases?date=${DAY}`, { date, amount, categoryId: food, description: 'مشتريات' }), 201);
const repay = (id: number, from: number, amount: string, date = '2026-10-12') => ok(ctx.post(`/api/credit-cards/${id}/repayments`, { fromWalletId: from, date, amount }), 201);
const cardOf = async (id: number) => (await ok<{ figures: { outstanding: string; creditBalance: string } }>(ctx.get(`/api/credit-cards/${id}?date=${DAY}`))).figures;
const today = new Date();
const period = `year=${today.getFullYear()}&month=${today.getMonth() + 1}`;
const overview = () => ok<{ kpis: Record<string, string>; topWallet: { walletId: number } | null; wallets: { walletId: number; isCard?: boolean; balance: string }[] }>(ctx.get(`/api/dashboard/overview?${period}`));
const monthly = () => ok<{ money: MonthlyReport['money'] }>(ctx.get(`/api/reports/monthly?${period}`));

describe('wallets are assets, credit cards are liabilities', () => {
  it('a purchase raises the card debt only; a payment lowers the wallet and the debt by the same amount', async () => {
    const a = await newCard({ name: 'Cleaver' });
    await buy(a.id, '4928.05');
    let o = await overview();
    // The wallets' total is cash + bank only; the card owes 4,928.05 as a positive amount.
    expect(o.kpis).toMatchObject({ totalWalletBalance: '105000.00', creditCardDebt: '4928.05', creditCardCredit: '0.00' });
    expect(await balanceOf(ctx, bank)).toBe('100000.00'); // no cash wallet moved by the purchase
    expect(await balanceOf(ctx, a.walletId)).toBe('-4928.05'); // the card's own ledger
    expect((await cardOf(a.id)).outstanding).toBe('4928.05');
    let m = (await monthly()).money;
    expect(m).toMatchObject({ totalWalletBalance: '105000.00', creditCardDebt: '4928.05', totalAssets: '105000.00', totalLiabilities: '4928.05', netFinancialPosition: '100071.95' });

    // Partial payment from the bank: −1,000 from the bank, −1,000 from the debt; the net position does not move.
    await repay(a.id, bank, '1000');
    o = await overview();
    expect(o.kpis).toMatchObject({ totalWalletBalance: '104000.00', creditCardDebt: '3928.05' });
    m = (await monthly()).money;
    expect(m.netFinancialPosition).toBe('100071.95');

    // Full payment: the debt is gone.
    await repay(a.id, bank, '3928.05');
    o = await overview();
    expect(o.kpis).toMatchObject({ totalWalletBalance: '100071.95', creditCardDebt: '0.00', creditCardCredit: '0.00' });
    expect((await monthly()).money.netFinancialPosition).toBe('100071.95');
    expect(await balanceOf(ctx, bank)).toBe('95071.95');
  });

  it('several cards and wallets, installments, an overpaid card, a refund and a fee: every figure once, the same after a fresh read', async () => {
    const a = await newCard({ name: 'Cleaver' });
    const b = await newCard({ name: 'بطاقة ب', creditLimit: '20000' });
    // A: a purchase, an installment plan (down payment, interest, fees), a separate fee and a refund.
    await buy(a.id, '4000');
    const planRes = await ctx.post(`/api/credit-cards/${a.id}/installments?date=${DAY}`, {
      description: 'ثلاجة', amount: '12000', date: '2026-10-10', categoryId: food, count: 12, firstDueDate: '2026-11-10',
      method: 'reducing_balance', rate: '24', rateBasis: 'annual_nominal', fees: '150', downPayment: '2000',
    });
    expect(planRes.status, JSON.stringify(planRes.body)).toBe(201);
    await ok(ctx.post('/api/expenses', { date: '2026-10-11', amount: '75.50', walletId: a.walletId, categoryId: food, description: 'رسوم سنوية' }), 201);
    const source = (await ok<{ id: number }[]>(ctx.get('/api/income-sources')))[0]!.id;
    await ok(ctx.post('/api/income', { date: '2026-10-13', amount: '500', walletId: a.walletId, incomeSourceId: source, description: 'استرداد مشتريات' }), 201);
    await repay(a.id, bank, '2500');
    // B: a purchase paid in full from the cash wallet, then a 200 refund on it: a credit owed back to you
    // (a payment above what is owed is refused — the card can only go into credit by a refund).
    await buy(b.id, '1000');
    await repay(b.id, cash, '1000');
    expect((await ctx.post(`/api/credit-cards/${b.id}/repayments`, { fromWalletId: cash, date: '2026-10-14', amount: '1' })).status).toBe(422);
    await ok(ctx.post('/api/income', { date: '2026-10-14', amount: '200', walletId: b.walletId, incomeSourceId: source, description: 'استرداد' }), 201);

    const cardA = await balanceOf(ctx, a.walletId);
    const cardB = await balanceOf(ctx, b.walletId);
    expect(cardB).toBe('200.00');
    expect(Money.of(cardA).isNegative()).toBe(true);
    // The card's own figure agrees with the split: outstanding = −balance.
    expect((await cardOf(a.id)).outstanding).toBe(Money.of(cardA).negated().toString());
    expect(await cardOf(b.id)).toMatchObject({ outstanding: '0.00', creditBalance: '200.00' });

    // Wallets moved only by payments: bank −2,500; cash −1,000.
    expect(await balanceOf(ctx, bank)).toBe('97500.00');
    expect(await balanceOf(ctx, cash)).toBe('4000.00');

    const o = await overview();
    expect(o.kpis).toMatchObject({ totalWalletBalance: '101500.00', creditCardDebt: Money.of(cardA).negated().toString(), creditCardCredit: '200.00' });
    // The cards are listed apart (isCard) and never the "highest balance" wallet.
    expect(o.wallets.filter((w) => w.isCard).map((w) => w.walletId).sort()).toEqual([a.walletId, b.walletId].sort());
    expect(o.topWallet?.walletId).toBe(bank);

    const m = (await monthly()).money;
    // Assets: wallets + the card credit; liabilities: the card debt (no other debts here).
    expect(m.totalAssets).toBe('101700.00');
    expect(m.totalLiabilities).toBe(Money.of(cardA).negated().toString());
    expect(m.netFinancialPosition).toBe(Money.of(m.totalAssets).minus(m.totalLiabilities).toString());
    // Nothing counted twice: the net position is every balance (wallets and cards) added once.
    const everyBalance = Money.of('97500.00').plus('4000.00').plus(cardA).plus(cardB);
    expect(m.netFinancialPosition).toBe(everyBalance.toString());
    expect(m.availableLiquidity).toBe(everyBalance.toString()); // wallets + card credit − card debt − debts (none)

    // A fresh read: the same figures, the same balances.
    expect((await overview()).kpis).toEqual(o.kpis);
    expect((await monthly()).money).toEqual(m);
    expect(await balanceOf(ctx, bank)).toBe('97500.00');
  });

  it('the AI assistant snapshot keeps the cards apart too', async () => {
    const a = await newCard({ name: 'Cleaver' });
    await buy(a.id, '4928.05');
    const snap = await ok<{ totalBalance: string; creditCardDebt: string }>(ctx.get('/api/ai/snapshot'));
    expect(snap).toMatchObject({ totalBalance: '105000.00', creditCardDebt: '4928.05' });
  });
});

describe('regression: a wallet of type «بطاقة» without a linked credit card is an ordinary wallet', () => {
  // The Fawry case: kept as type "card" only for its negative opening balance (−14); salary is received in it.
  // Only a linked credit card record makes a wallet a credit card — never the type.
  const fawry = async () => {
    const res = await ctx.post('/api/wallets', { name: 'Fawry', type: 'card', openingBalance: '-14', openingDate: '2025-01-01' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const source = (await ok<{ id: number }[]>(ctx.get('/api/income-sources')))[0]!.id;
    await ok(ctx.post('/api/income', { date: '2026-10-01', amount: '165', walletId: res.body.data.id, incomeSourceId: source, description: 'مرتب' }), 201);
    return res.body.data.id as number;
  };

  it('counted in the wallets everywhere, never as card debt — beside a real credit card', async () => {
    const plain = await fawry();
    expect(await balanceOf(ctx, plain)).toBe('151.00');
    const a = await newCard({ name: 'Cleaver' });
    await buy(a.id, '4928.05');

    // The wallets list says which is which.
    const wallets = await ok<{ id: number; type: string; isCreditCard: boolean }[]>(ctx.get('/api/wallets'));
    expect(wallets.find((w) => w.id === plain)).toMatchObject({ type: 'card', isCreditCard: false });
    expect(wallets.find((w) => w.id === a.walletId)).toMatchObject({ isCreditCard: true });
    expect((await ok<{ isCreditCard: boolean }>(ctx.get(`/api/wallets/${plain}`))).isCreditCard).toBe(false);

    // Dashboard and monthly report: 100,000 + 5,000 + 151 owned; only Cleaver owed.
    const o = await overview();
    expect(o.kpis).toMatchObject({ totalWalletBalance: '105151.00', creditCardDebt: '4928.05', creditCardCredit: '0.00' });
    expect(o.wallets.find((w) => w.walletId === plain)?.isCard).toBeUndefined();
    const m = (await monthly()).money;
    expect(m).toMatchObject({ totalWalletBalance: '105151.00', creditCardDebt: '4928.05', totalLiabilities: '4928.05', netFinancialPosition: '100222.95' });

    // The AI assistant: its snapshot, its wallet balances and the wallets it can record on.
    expect(await ok(ctx.get('/api/ai/snapshot'))).toMatchObject({ totalBalance: '105151.00', creditCardDebt: '4928.05' });
    const dir = await loadDirectory(ctx.db);
    expect(dir.wallets.map((w) => w.id)).toContain(plain);
    expect(dir.wallets.map((w) => w.id)).not.toContain(a.walletId);
    const balances = await query(ctx.db, 'get_wallet_balances', {}, dir, todayDate());
    expect(balances.total).toBe('105151.00');
    expect((balances.wallets as { name: string }[]).map((w) => w.name)).toContain('Fawry');

    // The life-events plan (Pro): Fawry is liquid money, only Cleaver is card debt.
    await ctx.rawDb.query(`INSERT INTO user_plans (user_id, source, starts_at, ends_at) VALUES ($1, 'admin', now() - interval '1 day', now() + interval '30 days')`, [ctx.user.id]);
    // Holdings are given for the currencies the planned events are in: one event in EGP.
    await ok(ctx.post('/api/life-events', { name: 'سيارة', template: 'car', mode: 'advanced', targetAmount: '90000', currency: 'EGP', targetDate: '2027-06-01', items: [{ name: 'مقدم السيارة', plannedAmount: '30000', dueDate: '2027-03-01' }] }), 201);
    const life = await ok<{ holdings: { currency: string; liquid: string; cardDebt: string }[] }>(ctx.get('/api/life-events'));
    expect(life.holdings.find((h) => h.currency === 'EGP')).toMatchObject({ liquid: '105151.00', cardDebt: '4928.05' });
  });

  it('negative, it stays the wallet’s own (an overdraft), not a card debt', async () => {
    const res = await ctx.post('/api/wallets', { name: 'Fawry', type: 'card', openingBalance: '-14', openingDate: '2025-01-01' });
    expect(res.status).toBe(201);
    const o = await overview();
    expect(o.kpis).toMatchObject({ totalWalletBalance: '104986.00', creditCardDebt: '0.00', creditCardCredit: '0.00' });
    expect((await monthly()).money).toMatchObject({ totalLiabilities: '0.00', netFinancialPosition: '104986.00' });
  });
});
