/**
 * Financial reports (read only): consumption, accrual expenses, true cash
 * flow, the corrected savings rate and financing costs — built on the expense
 * classification and wallet_movements. Every cash movement lands on exactly
 * one line, the cash flow reconciles to the wallets, nothing counts twice,
 * and no record or balance changes.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let bank: number;
let cash: number;
let food: number;
const T = '2026-10-15';

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '200000.00', '2025-01-01');
  cash = await createWallet(ctx, 'الكاش', '20000.00', '2025-01-01');
  food = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
});
afterEach(() => ctx.close());

const ok = async (res: Promise<{ status: number; body: any }>, status = 201) => {
  const r = await res;
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body.data;
};
const report = async (scope: 'month' | 'year' = 'month', month = 10) => ok(ctx.get(`/api/reports/financial?year=2026&month=${month}&scope=${scope}`), 200);
const line = (r: any, name: string) => r.cashFlow.lines.find((l: any) => l.line === name);
const kind = (r: any, name: string) => r.accrual.kinds.find((k: any) => k.kind === name);
const cost = (r: any, name: string) => r.financingCosts.kinds.find((k: any) => k.kind === name);
const spend = (amount: string, date = '2026-10-05', walletId = bank) => ok(ctx.post('/api/expenses', { date, amount, walletId, categoryId: food, description: 'مشتريات' }));
const card = () => ok(ctx.post('/api/credit-cards', { name: 'بطاقة', creditLimit: '80000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2025-01-01' }));
const plan = async (cardId: number, extra: Record<string, unknown> = {}) =>
  (await ok(ctx.post(`/api/credit-cards/${cardId}/installments?date=${T}`, { description: 'ثلاجة', amount: '6000', date: '2026-10-01', categoryId: food, count: 3, firstDueDate: '2026-10-10', method: 'interest_free', ...extra }))).plan;
const lines = async (planId: number) => (await ok(ctx.get(`/api/credit-cards/installments/${planId}?date=${T}`), 200)).lines.filter((l: any) => !l.superseded);

async function snapshot() {
  const { rows: wallets } = await ctx.db.query<{ id: number }>('SELECT id FROM wallets ORDER BY id');
  const q = async (sql: string) => (await ctx.rawDb.query(sql)).rows;
  return {
    balances: await Promise.all(wallets.map((w) => balanceOf(ctx, w.id))),
    expenses: await q('SELECT id, date::text, amount::text, wallet_id, category_id, updated_at FROM expense_transactions ORDER BY id'),
    income: await q('SELECT id, date::text, amount::text, updated_at FROM income_transactions ORDER BY id'),
    transfers: await q('SELECT id, amount::text, updated_at FROM wallet_transfers ORDER BY id'),
    movements: await q('SELECT count(*)::int AS n, coalesce(sum(amount), 0)::text AS s FROM wallet_movements'),
  };
}

/** One month with every kind of movement. */
async function everything() {
  await ok(ctx.post('/api/income', { date: '2026-10-01', amount: '30000', walletId: bank, incomeSourceId: (await ctx.get('/api/income-sources')).body.data[0].id }));
  await spend('1200');
  // Association: a contribution (saving) and the payout of an earlier pot.
  const a = await ok(ctx.post('/api/associations', { name: 'جمعية', installmentAmount: '1000', installmentsCount: 10, startDate: '2026-10-01' }));
  await ok(ctx.post(`/api/associations/${a.id}/payments`, { date: '2026-10-02', walletId: bank }));
  await ok(ctx.post(`/api/associations/${a.id}/payouts`, { date: '2026-10-20', amount: '10000', walletId: bank }));
  // Card: an ordinary purchase, an installment plan with interest and fees, a repayment, an external installment payment.
  const c = await card();
  await ok(ctx.post(`/api/credit-cards/${c.id}/purchases`, { date: '2026-10-03', amount: '800', categoryId: food }));
  const p = await plan(c.id, { amount: '12000', count: 6, method: 'flat_rate', rate: '1', rateBasis: 'monthly', fees: '60' });
  await ok(ctx.post(`/api/credit-cards/${c.id}/repayments?date=${T}`, { fromWalletId: bank, date: '2026-10-12', amount: '800' }));
  const [first] = await lines(p.id);
  await ok(ctx.post(`/api/credit-cards/installment-lines/${first.id}/pay?date=${T}`, { method: 'external', date: '2026-10-11' }));
  // Debt: received, repaid with interest and fees.
  const d = await ok(
    ctx.post('/api/debts', { date: '2026-10-01', lenderName: 'بنك', principal: '3000', walletId: bank, debtType: 'installment', loan: { firstDueDate: '2026-10-10', frequency: 'monthly', count: 3, interestMethod: 'fixed_amount', interestAmount: '300', fees: '60' } }),
  );
  await ok(ctx.post(`/api/debts/${d.id}/repayments`, { date: '2026-10-10', amount: '1160', walletId: bank }));
  // Loans given and received back.
  const loan = await ok(ctx.post('/api/loans', { date: '2026-10-04', borrowerName: 'أحمد', walletId: cash, principal: '1500' }));
  await ok(ctx.post(`/api/loans/${loan.id}/repayments`, { date: '2026-10-25', amount: '500', walletId: cash }));
  // Own wallets: a transfer between them.
  await ok(ctx.post('/api/transfers', { date: '2026-10-06', amount: '2500', fromWalletId: bank, toWalletId: cash }));
  // Investments: gold bought and sold with fees, a certificate, a linked portfolio deposit and withdrawal.
  const g = await ok(ctx.post('/api/gold', { date: '2026-10-07', karat: 24, weightGrams: '10', purchasePrice: '70000', walletId: bank }));
  await ok(ctx.post('/api/gold/sales', { date: '2026-10-21', sourcePurchaseId: g.id, weightGrams: '2', grossProceeds: '15000', saleFees: '400', walletId: bank }));
  await ok(ctx.post('/api/certificates', { certificateNumber: 'A-1', principal: '20000', annualRatePercent: '20', maturityDate: '2027-10-05', durationYears: 1, walletId: bank }));
  const port = (await ok(ctx.post('/api/investments/portfolios', { name: 'البورصة', initialDate: '2026-10-01' }))).portfolio.id;
  await ok(ctx.post(`/api/investments/portfolios/${port}/transactions`, { tradeDate: '2026-10-08', type: 'deposit', amount: '6000', walletId: bank }));
  await ok(ctx.post(`/api/investments/portfolios/${port}/transactions`, { tradeDate: '2026-10-09', type: 'withdrawal', amount: '1000', walletId: cash }));
}

describe('the month with every kind of movement', () => {
  it('cash flow: each movement on one line, own transfers netted, card purchases not cash, reconciled to the wallets', async () => {
    await everything();
    const r = await report();
    const cf = r.cashFlow;
    expect(cf.reconciliation.difference).toBe('0.00');
    expect(cf.reconciliation.reportNet).toBe(cf.reconciliation.walletMovementsNet);

    expect(line(r, 'income')).toMatchObject({ inflow: '30000.00', count: 1 });
    expect(line(r, 'consumption')).toMatchObject({ outflow: '1200.00', count: 1 }); // the card purchase is not here
    expect(line(r, 'card_repayment')).toMatchObject({ outflow: '800.00', count: 1 }); // its cash is the repayment
    expect(line(r, 'association_contribution')).toMatchObject({ outflow: '1000.00' });
    expect(line(r, 'association_payout')).toMatchObject({ inflow: '10000.00' });
    expect(line(r, 'debt_received')).toMatchObject({ inflow: '3000.00' });
    expect(line(r, 'debt_principal_repayment')).toMatchObject({ outflow: '1000.00' });
    expect(line(r, 'debt_costs')).toMatchObject({ outflow: '160.00' });
    expect(line(r, 'loan_given')).toMatchObject({ outflow: '1500.00' });
    expect(line(r, 'loan_repayment_received')).toMatchObject({ inflow: '500.00' });
    expect(line(r, 'gold_purchase')).toMatchObject({ outflow: '70000.00' });
    expect(line(r, 'gold_sale')).toMatchObject({ inflow: '14600.00' }); // net proceeds: the fees already left
    expect(line(r, 'certificate_purchase')).toMatchObject({ outflow: '20000.00' });
    expect(line(r, 'investment_funding')).toMatchObject({ outflow: '6000.00' });
    expect(line(r, 'investment_return')).toMatchObject({ inflow: '1000.00' });
    expect(line(r, 'unclassified_expense')).toMatchObject({ count: 0 });
    expect(cf.internalTransfers).toEqual({ amount: '5000.00', count: 2 }); // both sides of the 2,500 transfer, net 0
    expect(cf.externalCardPayments.count).toBe(1);
    expect(Number(cf.cardLedger.amount)).toBeGreaterThan(0);

    const section = (s: string) => cf.sections.find((x: any) => x.section === s);
    expect(section('operating')).toMatchObject({ inflow: '30000.00', outflow: '1200.00' });
    expect(section('investing')).toMatchObject({ inflow: '15600.00', outflow: '96000.00' });
  });

  it('consumption, accrual, savings rate and costs: association money is saving, installments split, nothing twice', async () => {
    await everything();
    const r = await report();
    const raw = (await ctx.db.query<{ n: number; s: string }>(`SELECT count(*)::int AS n, sum(amount)::numeric(20,2)::text AS s FROM expense_transactions WHERE date >= '2026-10-01' AND date < '2026-11-01'`)).rows[0]!;
    expect(r.accrual.total).toBe(raw.s);
    expect(r.accrual.kinds.reduce((n: number, k: any) => n + k.count, 0)).toBe(raw.n);

    expect(r.consumption).toMatchObject({ consumption: '2000.00', installmentPrincipal: '12000.00', total: '14000.00' }); // 1,200 cash + 800 card
    expect(r.consumption.excluded.map((k: any) => k.kind).sort()).toEqual(['association_contribution', 'debt_cost', 'installment_fees', 'installment_interest']);
    expect(kind(r, 'association_contribution')).toMatchObject({ amount: '1000.00', count: 1 });
    expect(kind(r, 'installment_fees')).toMatchObject({ amount: '60.00' });
    expect(Number(kind(r, 'installment_interest').amount)).toBeGreaterThan(0);
    expect(r.accrual.unknown).toEqual({ amount: '0.00', count: 0 });

    // The collection is income (40,000 in all); the corrected rate leaves it out, as it leaves out the contribution.
    expect(r.savingsRate.income).toBe('40000.00');
    expect(r.savingsRate.correctedIncome).toBe('30000.00');
    expect(r.savingsRate.currentExpenses).toBe(raw.s);
    expect(Number(r.savingsRate.correctedExpenses)).toBe(Number(raw.s) - 1000);
    // (income without collections − expenses without contributions) ÷ income without collections; the current rate counts the collection.
    expect(Number(r.savingsRate.correctedPercent)).toBeCloseTo(((30000 - (Number(raw.s) - 1000)) / 30000) * 100, 2);
    expect(Number(r.savingsRate.currentPercent)).toBeCloseTo(((40000 - Number(raw.s)) / 40000) * 100, 2);
    expect(r.savingsRate.incomplete).toBe(false);

    expect(cost(r, 'debt_interest')).toMatchObject({ amount: '100.00' });
    expect(cost(r, 'debt_fees')).toMatchObject({ amount: '60.00' });
    expect(cost(r, 'installment_fees')).toMatchObject({ amount: '60.00' });
    expect(cost(r, 'gold_sale_fees')).toEqual({ kind: 'gold_sale_fees', amount: '400.00', count: 1 });
    // Gold sale fees are not expense records: the accrual total doesn't include them.
    expect((await ctx.db.query(`SELECT 1 FROM expense_transactions WHERE amount = 400`)).rows).toEqual([]);
  });

  it('records, balances and the existing reports stay exactly as they were', async () => {
    await everything();
    const monthly = (await ctx.get('/api/reports/monthly?year=2026&month=10')).body.data.summary;
    const before = await snapshot();
    await report();
    await report('year');
    expect(await snapshot()).toEqual(before);
    expect((await ctx.get('/api/reports/monthly?year=2026&month=10')).body.data.summary).toEqual(monthly);
  });
});

describe('focused cases', () => {
  it('a cancelled installment plan has no expense left; the cash already repaid stays a card repayment', async () => {
    const c = await card();
    const p = await plan(c.id);
    await ok(ctx.post(`/api/credit-cards/${c.id}/repayments?date=${T}`, { fromWalletId: bank, date: '2026-10-12', amount: '2000' }));
    expect((await ctx.post(`/api/credit-cards/installments/${p.id}/cancel?date=${T}`, { reason: 'إرجاع' })).status).toBe(200);
    const r = await report();
    expect(r.consumption.installmentPrincipal).toBe('0.00');
    expect(r.accrual.total).toBe('0.00');
    expect(line(r, 'card_repayment')).toMatchObject({ outflow: '2000.00' });
    expect(r.cashFlow.reconciliation.difference).toBe('0.00');
  });

  it('date range: the first and last day count, the days around them do not; the year scope covers them all', async () => {
    for (const d of ['2026-09-30', '2026-10-01', '2026-10-31', '2026-11-01']) await spend('100', d);
    expect((await report()).consumption.consumption).toBe('200.00');
    expect((await report('year')).consumption.consumption).toBe('400.00');
    expect((await report()).range).toEqual({ start: '2026-10-01', end: '2026-10-31' });
  });

  it('an unlinked expense in a financial category is unknown: listed, unclassified in cash flow, rate incomplete', async () => {
    const a = await ok(ctx.post('/api/associations', { name: 'جمعية', installmentAmount: '1000', installmentsCount: 10, startDate: '2026-10-01' }));
    await ok(ctx.post(`/api/associations/${a.id}/payments`, { date: '2026-10-02', walletId: bank }));
    await ctx.rawDb.query(
      `INSERT INTO expense_transactions (user_id, date, amount, wallet_id, category_id, description)
       SELECT user_id, date, amount, wallet_id, category_id, 'سجل قديم' FROM expense_transactions WHERE user_id = $1 LIMIT 1`,
      [ctx.user.id],
    );
    const r = await report();
    expect(r.accrual.unknown).toEqual({ amount: '1000.00', count: 1 });
    expect(line(r, 'unclassified_expense')).toMatchObject({ outflow: '1000.00', count: 1 });
    expect(r.savingsRate.incomplete).toBe(true);
    expect(r.cashFlow.reconciliation.difference).toBe('0.00');
  });

  it('each account sees only its own figures', async () => {
    await spend('500');
    const other = await ctx.registerUser('fin.reports.b@example.com', '01055500661');
    const res = await ctx.request('GET', '/api/reports/financial?year=2026&month=10', undefined, other.cookie);
    expect(res.status).toBe(200);
    expect(res.body.data.accrual.total).toBe('0.00');
    expect(res.body.data.cashFlow.lines.every((l: any) => l.count === 0)).toBe(true);
  });

  it('the headline compares with the period before; the year compares with the year before', async () => {
    await spend('100', '2026-09-10');
    await spend('250', '2026-10-10');
    await spend('40', '2025-06-01');
    const r = await report();
    expect(r.headline).toMatchObject({ consumption: '250.00', cashNet: '-250.00' });
    expect(r.previous).toMatchObject({ consumption: '100.00', cashNet: '-100.00' });
    expect((await report('year')).previous).toMatchObject({ consumption: '40.00' });
    expect(r.headline.obligations).toBe('0.00');
  });

  it('a past period stays the same when later transactions are recorded', async () => {
    await everything();
    const before = await report();
    await spend('999', '2026-11-05');
    await ok(ctx.post('/api/transfers', { date: '2026-11-06', amount: '100', fromWalletId: bank, toWalletId: cash }));
    const after = await report();
    expect({ ...after, previous: null }).toEqual({ ...before, previous: null });
  });

  it('a bad scope or period is refused', async () => {
    expect((await ctx.get('/api/reports/financial?year=2026&month=10&scope=week')).status).toBe(400);
    expect((await ctx.get('/api/reports/financial?year=2026&month=13')).status).toBe(400);
  });
});
