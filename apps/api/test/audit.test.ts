/**
 * Production financial audit — cross-module invariants.
 *
 * Every check here compares the application's figures with an independent
 * computation (raw SQL over the base tables, or hand-computed values), never
 * with the same code path that produced them.
 */
import { Money } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hostName } from '../src/app';
import { likePattern } from '../src/lib/rows';
import { type TestContext, createTestContext, createWallet, idOf } from './helpers';

let ctx: TestContext;
let cash: number;
let bank: number;
let fawry: number;
let salary: number;
let food: number;
let fuel: number;

beforeEach(async () => {
  ctx = await createTestContext();
  cash = await createWallet(ctx, 'خزنة', '5000.00', '2025-01-01');
  bank = await createWallet(ctx, 'حساب', '100000.00', '2025-01-01');
  fawry = await createWallet(ctx, 'فوري - تدقيق', '0.00', '2025-01-01');
  salary = await idOf(ctx, 'income_sources', 'مرتب');
  food = await idOf(ctx, 'expense_categories', 'أكل');
  fuel = await idOf(ctx, 'expense_categories', 'بنزين');
});
afterEach(() => ctx.close());

// ------------------------------------------------------------------ helpers

const ok = async <T extends { status: number; body: any }>(p: Promise<T>): Promise<T['body']['data']> => {
  const res = await p;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body?.data;
};
const income = (amount: string, date: string, walletId = cash) => ok(ctx.post('/api/income', { date, amount, walletId, incomeSourceId: salary }));
const expense = (amount: string, date: string, categoryId = food, walletId = cash) => ok(ctx.post('/api/expenses', { date, amount, walletId, categoryId }));

/** Balance of each wallet straight from the base tables — independent of the ledger view and the engine. */
async function independentBalances(): Promise<Map<number, string>> {
  const { rows } = await ctx.db.query<{ id: number; balance: string }>(`
    SELECT w.id, (w.opening_balance
      + COALESCE((SELECT sum(amount)    FROM income_transactions x WHERE x.wallet_id = w.id), 0)
      - COALESCE((SELECT sum(amount)    FROM expense_transactions x WHERE x.wallet_id = w.id), 0)
      + COALESCE((SELECT sum(amount)    FROM wallet_transfers x WHERE x.to_wallet_id = w.id), 0)
      - COALESCE((SELECT sum(amount)    FROM wallet_transfers x WHERE x.from_wallet_id = w.id), 0)
      - COALESCE((SELECT sum(principal) FROM loans x WHERE x.wallet_id = w.id), 0)
      + COALESCE((SELECT sum(amount)    FROM loan_repayments x WHERE x.wallet_id = w.id), 0)
      + COALESCE((SELECT sum(principal) FROM debts x WHERE x.wallet_id = w.id), 0)
      - COALESCE((SELECT sum(amount)    FROM debt_repayments x WHERE x.wallet_id = w.id), 0)
      - COALESCE((SELECT sum(CASE WHEN type = 'buy' THEN purchase_price ELSE -purchase_price END) FROM gold_transactions x WHERE x.wallet_id = w.id), 0)
      - COALESCE((SELECT sum(principal) FROM bank_certificates x WHERE x.wallet_id = w.id), 0)
      + COALESCE((SELECT sum(principal) FROM bank_certificates x WHERE x.redemption_wallet_id = w.id AND x.redeemed_date IS NOT NULL), 0)
      + COALESCE((SELECT sum(amount)    FROM association_payouts x WHERE x.wallet_id = w.id), 0)
    )::numeric(16,2)::text AS balance
    FROM wallets w ORDER BY w.id`);
  return new Map(rows.map((r) => [r.id, r.balance]));
}

interface WalletRow {
  id: number;
  name: string;
  openingBalance: string;
  balance: { balance: string; totals: Record<string, string> };
}
const walletList = async (): Promise<WalletRow[]> => ok(ctx.get('/api/wallets?status=all'));

/** Asserts every wallet balance equals the spec formula AND the independent SQL. */
async function reconcile() {
  const sql = await independentBalances();
  const list = await walletList();
  expect(list.length).toBe(sql.size);
  for (const w of list) {
    const t = w.balance.totals;
    const formula = Money.of(w.openingBalance)
      .plus(t.income!)
      .minus(t.expense!)
      .plus(t.transfer_in!)
      .minus(t.transfer_out!)
      .minus(t.loan_given!)
      .plus(t.loan_repayment_received!)
      .plus(t.debt_received!)
      .minus(t.debt_repayment!)
      .minus(t.gold_purchase!)
      .plus(t.gold_sale!)
      .minus(t.certificate_purchase!)
      .plus(t.certificate_redemption!)
      .plus(t.association_payout!)
      .toString();
    expect(w.balance.balance, `wallet ${w.name} formula`).toBe(formula);
    expect(w.balance.balance, `wallet ${w.name} vs SQL`).toBe(sql.get(w.id));
    // The single-wallet endpoint agrees with the list.
    expect((await ok(ctx.get(`/api/wallets/${w.id}`))).balance.balance).toBe(w.balance.balance);
  }
  return list;
}

interface Snapshot {
  money: string;
  wallet: Record<number, string>;
  income: string;
  expenses: string;
  net: string;
  loans: string;
  debts: string;
  foodActual: string;
}
async function snapshot(year = 2026, month = 9): Promise<Snapshot> {
  const [list, o, budget] = await Promise.all([
    walletList(),
    ok(ctx.get(`/api/dashboard/overview?year=${year}&month=${month}`)),
    ok(ctx.get(`/api/budgets?year=${year}&month=${month}`)),
  ]);
  return {
    money: list.reduce((s, w) => s.plus(w.balance.balance), Money.zero()).toString(),
    wallet: Object.fromEntries(list.map((w) => [w.id, w.balance.balance])),
    income: o.kpis.monthlyIncome,
    expenses: o.kpis.monthlyExpenses,
    net: o.kpis.net,
    loans: o.kpis.outstandingLoans,
    debts: o.kpis.outstandingDebts,
    foodActual: budget.lines.find((l: { categoryId: number }) => l.categoryId === food).actual,
  };
}
const diff = (a: string, b: string) => Money.of(b).minus(a).toString();

// ------------------------------------------------------------------ wallet reconciliation

describe('wallet reconciliation across every module', () => {
  it('every wallet balance = opening + all movements, after a full year of mixed activity', async () => {
    await income('12000.50', '2026-01-01', bank);
    await expense('350.25', '2026-01-02');
    await ok(ctx.post('/api/transfers', { date: '2026-01-03', amount: '2000', fromWalletId: bank, toWalletId: fawry }));
    const loan = await ok(ctx.post('/api/loans', { date: '2026-02-01', borrowerName: 'أحمد', walletId: cash, principal: '1500' }));
    await ok(ctx.post(`/api/loans/${loan.id}/repayments`, { date: '2026-03-01', amount: '400.40', walletId: fawry }));
    const debt = await ok(ctx.post('/api/debts', { date: '2026-02-10', lenderName: 'محمد', walletId: fawry, principal: '3000' }));
    await ok(ctx.post(`/api/debts/${debt.id}/repayments`, { date: '2026-04-10', amount: '999.99', walletId: bank }));
    await ok(ctx.post('/api/gold', { date: '2026-05-10', weightGrams: '10', purchasePrice: '37500.75', goldPricePerGram: '3600', walletId: bank }));
    const cert = await ok(
      ctx.post('/api/certificates', { certificateNumber: 'A-1', principal: '20000', annualRatePercent: '20', maturityDate: '2027-06-01', durationYears: 1, walletId: bank }),
    );
    await ok(ctx.post(`/api/certificates/${cert.id}/returns/${cert.returns[0].id}/receive`, { receivedDate: '2026-09-01', walletId: fawry }));
    const assoc = await ok(
      ctx.post('/api/associations', { name: 'جمعية', installmentAmount: '1000', installmentsCount: 10, startDate: '2026-01-01', defaultWalletId: cash }),
    );
    await ok(ctx.post(`/api/associations/${assoc.id}/payments`, { date: '2026-01-05', walletId: cash }));
    await expense('0.01', '2026-12-31', fuel, fawry);
    await income('100.10', '2026-12-31', fawry);

    const list = await reconcile();
    // Spot-check against hand arithmetic.
    const byName = Object.fromEntries(list.map((w) => [w.name, w.balance.balance]));
    expect(byName['خزنة']).toBe('2149.75'); // 5000 − 350.25 − 1500 − 1000 installment
    // 2000 transfer + 400.40 loan repayment + 3000 debt + 1000 return (20000 × 20% ÷ 4) − 0.01 + 100.10
    expect(byName['فوري - تدقيق']).toBe('6500.49');
    // 100000 + 12000.50 − 2000 − 999.99 − 37500.75 gold − 20000 certificate
    expect(byName['حساب']).toBe('51499.76');
  });

  it('balances as of a past date only count movements up to that date', async () => {
    await income('1000', '2026-03-01');
    await expense('300', '2026-03-15');
    await expense('200', '2026-04-01');
    const asOf = async (d: string) => (await ok(ctx.get(`/api/wallets/${cash}?asOf=${d}`))).balance.balance;
    expect(await asOf('2026-02-28')).toBe('5000.00');
    expect(await asOf('2026-03-15')).toBe('5700.00');
    expect(await asOf('2026-04-01')).toBe('5500.00');
  });
});

// ------------------------------------------------------------------ invariants

describe('financial invariants (deltas per operation)', () => {
  it('INCOME: wallet +x, income total +x, nothing else', async () => {
    const before = await snapshot();
    const tx = await income('1234.56', '2026-09-10', fawry);
    const after = await snapshot();
    expect(diff(before.wallet[fawry]!, after.wallet[fawry]!)).toBe('1234.56');
    expect(diff(before.money, after.money)).toBe('1234.56');
    expect(diff(before.income, after.income)).toBe('1234.56');
    expect(diff(before.expenses, after.expenses)).toBe('0.00');
    expect(diff(before.net, after.net)).toBe('1234.56');
    // Edit then delete fully reverse.
    await ok(ctx.patch(`/api/income/${tx.id}`, { amount: '1000' }));
    expect((await snapshot()).income).toBe('1000.00');
    await ok(ctx.del(`/api/income/${tx.id}`));
    expect(await snapshot()).toEqual(before);
    await reconcile();
  });

  it('EXPENSE: wallet −x, expense total +x, budget actual +x', async () => {
    const before = await snapshot();
    const tx = await expense('250.75', '2026-09-10', food, bank);
    const after = await snapshot();
    expect(diff(before.wallet[bank]!, after.wallet[bank]!)).toBe('-250.75');
    expect(diff(before.money, after.money)).toBe('-250.75');
    expect(diff(before.expenses, after.expenses)).toBe('250.75');
    expect(diff(before.foodActual, after.foodActual)).toBe('250.75');
    expect(diff(before.income, after.income)).toBe('0.00');
    // Moving it to another category/wallet moves the effect with it.
    await ok(ctx.patch(`/api/expenses/${tx.id}`, { categoryId: fuel, walletId: cash }));
    const moved = await snapshot();
    expect(moved.foodActual).toBe(before.foodActual);
    expect(moved.wallet[bank]).toBe(before.wallet[bank]);
    expect(diff(before.wallet[cash]!, moved.wallet[cash]!)).toBe('-250.75');
    await ok(ctx.del(`/api/expenses/${tx.id}`));
    expect(await snapshot()).toEqual(before);
  });

  it('TRANSFER: total money unchanged; income, expenses and net unchanged', async () => {
    await income('5000', '2026-09-01');
    const before = await snapshot();
    const t = await ok(ctx.post('/api/transfers', { date: '2026-09-05', amount: '777.77', fromWalletId: cash, toWalletId: fawry }));
    const after = await snapshot();
    expect(after.money).toBe(before.money);
    expect(diff(before.wallet[cash]!, after.wallet[cash]!)).toBe('-777.77');
    expect(diff(before.wallet[fawry]!, after.wallet[fawry]!)).toBe('777.77');
    expect([after.income, after.expenses, after.net]).toEqual([before.income, before.expenses, before.net]);
    await ok(ctx.patch(`/api/transfers/${t.id}`, { amount: '10' }));
    expect((await snapshot()).money).toBe(before.money);
    await ok(ctx.del(`/api/transfers/${t.id}`));
    expect(await snapshot()).toEqual(before);
    await reconcile();
  });

  it('LOAN: giving → cash −x, receivable +x; returning → cash +x, receivable −x; income/expense untouched', async () => {
    const before = await snapshot();
    const loan = await ok(ctx.post('/api/loans', { date: '2026-09-02', borrowerName: 'أحمد', walletId: cash, principal: '2000' }));
    const given = await snapshot();
    expect(diff(before.wallet[cash]!, given.wallet[cash]!)).toBe('-2000.00');
    expect(diff(before.loans, given.loans)).toBe('2000.00');
    expect([given.income, given.expenses, given.net]).toEqual([before.income, before.expenses, before.net]);
    // Net worth (money + receivables) is conserved.
    expect(Money.of(given.money).plus(given.loans).toString()).toBe(Money.of(before.money).plus(before.loans).toString());

    await ok(ctx.post(`/api/loans/${loan.id}/repayments`, { date: '2026-09-20', amount: '750.50', walletId: bank }));
    const returned = await snapshot();
    expect(diff(given.wallet[bank]!, returned.wallet[bank]!)).toBe('750.50');
    expect(diff(given.loans, returned.loans)).toBe('-750.50');
    expect([returned.income, returned.expenses]).toEqual([before.income, before.expenses]);
    // Over-repayment is refused.
    expect((await ctx.post(`/api/loans/${loan.id}/repayments`, { date: '2026-09-21', amount: '1249.51', walletId: cash })).status).toBe(422);
    await reconcile();
  });

  it('DEBT: receiving → cash +x, liability +x; repaying → cash −x, liability −x; no income or consumption expense', async () => {
    const before = await snapshot();
    const debt = await ok(ctx.post('/api/debts', { date: '2026-09-02', lenderName: 'محمد', walletId: fawry, principal: '3000' }));
    const received = await snapshot();
    expect(diff(before.wallet[fawry]!, received.wallet[fawry]!)).toBe('3000.00');
    expect(diff(before.debts, received.debts)).toBe('3000.00');
    expect(received.income).toBe(before.income);

    await ok(ctx.post(`/api/debts/${debt.id}/repayments`, { date: '2026-09-15', amount: '1000.01', walletId: fawry }));
    const repaid = await snapshot();
    expect(diff(received.wallet[fawry]!, repaid.wallet[fawry]!)).toBe('-1000.01');
    expect(diff(received.debts, repaid.debts)).toBe('-1000.01');
    expect(repaid.expenses).toBe(before.expenses);
    expect(repaid.foodActual).toBe(before.foodActual);
    expect((await ctx.post(`/api/debts/${debt.id}/repayments`, { date: '2026-09-16', amount: '2000.00', walletId: fawry })).status).toBe(422);
    await reconcile();
  });

  it('concurrent repayments can never over-settle a loan', async () => {
    const loan = await ok(ctx.post('/api/loans', { date: '2026-09-02', borrowerName: 'أحمد', walletId: cash, principal: '1000' }));
    const results = await Promise.all(
      Array.from({ length: 4 }, () => ctx.post(`/api/loans/${loan.id}/repayments`, { date: '2026-09-03', amount: '400', walletId: cash })),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(2);
    expect((await snapshot()).loans).toBe('200.00');
  });
});

// ------------------------------------------------------------------ module formulas

describe('budget audit', () => {
  const line = async (categoryId: number, month = 9) =>
    (await ok(ctx.get(`/api/budgets?year=2026&month=${month}`))).lines.find((l: { categoryId: number }) => l.categoryId === categoryId);

  it('actual = category expense total; remaining = budget − actual; usage = actual ÷ budget', async () => {
    await ok(ctx.put(`/api/budgets/${food}`, { year: 2026, month: 9, scope: 'month', amount: '1000' }));
    await expense('333.33', '2026-09-01');
    await expense('100.10', '2026-09-30');
    await expense('999', '2026-10-01'); // other month
    const { rows } = await ctx.db.query<{ s: string }>(`SELECT sum(amount)::text AS s FROM expense_transactions WHERE category_id = $1 AND date BETWEEN '2026-09-01' AND '2026-09-30'`, [food]);
    expect(await line(food)).toMatchObject({ actual: rows[0]!.s, budget: '1000.00', remaining: '566.57', usagePercent: '43.34', status: 'normal' });
  });

  it('80% → near limit; above 100% → over budget; exactly 100% is not over', async () => {
    await ok(ctx.put(`/api/budgets/${food}`, { year: 2026, month: 9, scope: 'month', amount: '1000' }));
    await expense('799.99', '2026-09-01');
    expect((await line(food)).status).toBe('normal');
    await expense('0.01', '2026-09-01');
    expect(await line(food)).toMatchObject({ usagePercent: '80.00', status: 'near_limit' });
    await expense('200', '2026-09-02');
    expect(await line(food)).toMatchObject({ usagePercent: '100.00', remaining: '0.00', status: 'near_limit' });
    await expense('0.01', '2026-09-02');
    expect(await line(food)).toMatchObject({ remaining: '-0.01', status: 'over_budget' });
  });

  it('zero budget: no division by zero, usage is null', async () => {
    await ok(ctx.put(`/api/budgets/${fuel}`, { year: 2026, month: 9, scope: 'month', amount: '0' }));
    await expense('50', '2026-09-03', fuel);
    const l = await line(fuel);
    expect(l.usagePercent).toBeNull();
    expect(l.remaining).toBe('-50.00');
    const empty = await line(fuel, 10);
    expect(empty.usagePercent).toBeNull();
  });
});

describe('association audit', () => {
  it('total = installment × count; paid = current × installment; remaining = total − paid; end = start + count − 1 months', async () => {
    const a = await ok(
      ctx.post('/api/associations', { name: 'سنة', installmentAmount: '1250.50', installmentsCount: 12, startDate: '2026-11-01', currentInstallment: 5 }),
    );
    expect(a).toMatchObject({ totalAmount: '15006.00', paidAmount: '6252.50', remainingAmount: '8753.50', endDate: '2027-10-01' });
    // December → January rollover inside the schedule.
    const b = await ok(ctx.post('/api/associations', { name: 'قصيرة', installmentAmount: '100', installmentsCount: 3, startDate: '2026-12-01' }));
    expect(b).toMatchObject({ endDate: '2027-02-01', paidAmount: '0.00', remainingAmount: '300.00' });
    const two = await ok(ctx.post('/api/associations', { name: 'اثنتان', installmentAmount: '100', installmentsCount: 2, startDate: '2026-12-31' }));
    expect(two.endDate).toBe('2027-01-31');
    // Validation matches the database rule (2–120 turns): a clear field error, not a generic DB error.
    const one = await ctx.post('/api/associations', { name: 'واحدة', installmentAmount: '100', installmentsCount: 1, startDate: '2026-12-01' });
    expect(one.status).toBe(400);
    expect(one.body.error.fields.installmentsCount).toBeTruthy();
  });

  it('paying an installment creates exactly one expense and advances the installment', async () => {
    const a = await ok(ctx.post('/api/associations', { name: 'ج', installmentAmount: '500', installmentsCount: 4, startDate: '2026-09-01' }));
    const before = await snapshot();
    await ok(ctx.post(`/api/associations/${a.id}/payments`, { date: '2026-09-05', walletId: cash }));
    const after = await snapshot();
    expect(diff(before.expenses, after.expenses)).toBe('500.00');
    expect(diff(before.wallet[cash]!, after.wallet[cash]!)).toBe('-500.00');
    expect((await ok(ctx.get(`/api/associations/${a.id}`))).currentInstallment).toBe(1);
    await reconcile();
  });
});

describe('gold audit', () => {
  it('per-gram price, commission, sale value, profit and portfolio totals', async () => {
    await ok(ctx.post('/api/gold', { date: '2026-09-10', weightGrams: '8', purchasePrice: '28800', goldPricePerGram: '3500', walletId: bank }));
    await ok(ctx.post('/api/gold', { date: '2026-09-11', weightGrams: '2.5', purchasePrice: '9000.50', goldPricePerGram: '3550' }));
    await ok(ctx.put('/api/gold/weight-prices', { weightGrams: '8', salePrice: '30400' }));
    const g = await ok(ctx.get('/api/gold'));
    const p8 = g.transactions.find((p: { weightGrams: string }) => p.weightGrams === '8.000');
    // 28800 ÷ 8 = 3600/g; commission = (3600 − 3500) × 8 = 800; profit = 30400 − 28800
    expect(p8).toMatchObject({ pricePerGram: '3600.00', commission: '800.00', saleValue: '30400.00', profit: '1600.00' });
    const p25 = g.transactions.find((p: { weightGrams: string }) => p.weightGrams === '2.500');
    expect(p25).toMatchObject({ pricePerGram: '3600.20', commission: '125.50', saleValue: null, profit: null });
    // No 24K price is recorded, so the calculator prices nothing: 2.5 g has no price and counts at its cost.
    expect(g.summary).toMatchObject({ totalGrams: '10.500', totalInvested: '37800.50', estimatedCurrentValue: '39400.50', pricedValue: '30400.00', unpricedCost: '9000.50', totalProfit: '1600.00' });
    await reconcile();
  });
});

describe('certificate audit', () => {
  it('returns, totals, issue date, schedule, and an actual return that differs from expected', async () => {
    const c = await ok(
      ctx.post('/api/certificates', { certificateNumber: 'X', principal: '50000', annualRatePercent: '19.25', maturityDate: '2028-02-29', durationYears: 2, walletId: bank }),
    );
    expect(c).toMatchObject({ payoutFrequency: 'quarterly', periodicReturn: '2406.25', totalReturn: '19250.00', maturityPrincipal: '50000.00', totalReceived: '69250.00', issueDate: '2026-02-28' });
    expect(c.returns).toHaveLength(8);
    expect(c.returns.map((r: { dueDate: string }) => r.dueDate)).toEqual([
      // Counted back from maturity (29th), clamped only in non-leap Februaries; the last return is on maturity.
      '2026-05-29', '2026-08-29', '2026-11-29', '2027-02-28', '2027-05-29', '2027-08-29', '2027-11-29', '2028-02-29',
    ]);
    const before = await snapshot(2026, 5);
    await ok(ctx.post(`/api/certificates/${c.id}/returns/${c.returns[0].id}/receive`, { receivedDate: '2026-05-29', walletId: cash, actualAmount: '2400.00' }));
    const after = await snapshot(2026, 5);
    expect(diff(before.income, after.income)).toBe('2400.00');
    const detail = await ok(ctx.get(`/api/certificates/${c.id}`));
    expect(detail.returns[0]).toMatchObject({ actualAmount: '2400.00', difference: '-6.25' });
    await reconcile();
  });
});

// ------------------------------------------------------------------ reports = dashboard

describe('dashboard, monthly report, annual report and current month agree', () => {
  it('for every month of a busy year', async () => {
    for (let m = 1; m <= 12; m++) {
      const d = `2026-${String(m).padStart(2, '0')}`;
      await income(`${m * 1000}.10`, `${d}-01`, m % 2 ? cash : bank);
      await expense(`${m * 100}.05`, `${d}-${m === 2 ? '28' : '15'}`, m % 3 ? food : fuel, fawry);
      await expense('0.01', `${d}-01`);
    }
    const annual = await ok(ctx.get('/api/reports/annual?year=2026'));
    let inc = Money.zero();
    let exp = Money.zero();
    for (let m = 1; m <= 12; m++) {
      const [o, r, incList, expList] = await Promise.all([
        ok(ctx.get(`/api/dashboard/overview?year=2026&month=${m}`)),
        ok(ctx.get(`/api/reports/monthly?year=2026&month=${m}`)),
        ok(ctx.get(`/api/income?year=2026&month=${m}`)),
        ok(ctx.get(`/api/expenses?year=2026&month=${m}`)),
      ]);
      const a = annual.months[m - 1];
      expect(o.kpis.monthlyIncome).toBe(`${m * 1000}.10`);
      expect(o.kpis.monthlyExpenses).toBe(Money.of(`${m * 100}.05`).plus('0.01').toString());
      for (const figures of [
        [r.summary.totalIncome, r.summary.totalExpenses, r.summary.net],
        [a.totalIncome, a.totalExpenses, a.net],
        [incList.totalAmount, expList.totalAmount, Money.of(incList.totalAmount).minus(expList.totalAmount).toString()],
      ]) {
        expect(figures).toEqual([o.kpis.monthlyIncome, o.kpis.monthlyExpenses, o.kpis.net]);
      }
      expect(r.statistics.totalTransactions).toBe(incList.total + expList.total);
      inc = inc.plus(o.kpis.monthlyIncome);
      exp = exp.plus(o.kpis.monthlyExpenses);
    }
    expect(annual.totals).toMatchObject({ totalIncome: inc.toString(), totalExpenses: exp.toString(), net: inc.minus(exp).toString() });
  });
});

// ------------------------------------------------------------------ dates

describe('date edge cases', () => {
  it('month lengths, leap years and invalid dates', async () => {
    const days = async (y: number, m: number) => (await ok(ctx.get(`/api/reports/monthly?year=${y}&month=${m}`))).statistics.daysInMonth;
    expect(await days(2026, 1)).toBe(31);
    expect(await days(2026, 2)).toBe(28);
    expect(await days(2028, 2)).toBe(29);
    expect(await days(2100, 2)).toBe(28); // century, not a leap year
    expect(await days(2000, 2)).toBe(29);
    for (const m of [4, 6, 9, 11]) expect(await days(2026, m)).toBe(30);
    for (const m of [3, 12]) expect(await days(2026, m)).toBe(31);

    expect((await ctx.post('/api/income', { date: '2026-02-29', amount: '1', walletId: cash, incomeSourceId: salary })).status).toBe(400);
    expect((await ctx.post('/api/income', { date: '2026-04-31', amount: '1', walletId: cash, incomeSourceId: salary })).status).toBe(400);
    expect((await ctx.post('/api/income', { date: '2026-13-01', amount: '1', walletId: cash, incomeSourceId: salary })).status).toBe(400);
    expect((await ctx.post('/api/income', { date: '2026-9-1', amount: '1', walletId: cash, incomeSourceId: salary })).status).toBe(400);
    expect((await ctx.post('/api/income', { date: '2028-02-29', amount: '1', walletId: cash, incomeSourceId: salary })).status).toBe(201);
  });

  it('boundary days belong to the right month; Feb 28/29 and Dec 31 → Jan 1', async () => {
    await expense('1', '2026-02-28');
    await expense('2', '2026-03-01');
    await expense('4', '2028-02-29');
    await expense('8', '2026-12-31');
    await expense('16', '2027-01-01');
    const exp = async (y: number, m: number) => (await ok(ctx.get(`/api/dashboard/overview?year=${y}&month=${m}`))).kpis.monthlyExpenses;
    expect(await exp(2026, 2)).toBe('1.00');
    expect(await exp(2026, 3)).toBe('2.00');
    expect(await exp(2028, 2)).toBe('4.00');
    expect(await exp(2026, 12)).toBe('8.00');
    expect(await exp(2027, 1)).toBe('16.00');
  });

  it('previous-month comparison crosses the year boundary', async () => {
    await income('1000', '2026-12-10');
    await income('1500', '2027-01-10');
    const o = await ok(ctx.get('/api/dashboard/overview?year=2027&month=1'));
    expect(o.previousLabel).toBe('ديسمبر 2026');
    expect(o.comparison.find((c: { key: string }) => c.key === 'income')).toMatchObject({ previous: '1000.00', current: '1500.00', change: '500.00', changePercent: '50.00' });
  });
});

// ------------------------------------------------------------------ money

describe('money edge cases', () => {
  it('0 is rejected; 0.01, 100.10 and 999,999,999.99 are exact', async () => {
    expect((await ctx.post('/api/expenses', { date: '2026-09-01', amount: '0', walletId: cash, categoryId: food })).status).toBe(400);
    expect((await ctx.post('/api/expenses', { date: '2026-09-01', amount: '-1', walletId: cash, categoryId: food })).status).toBe(400);
    for (const a of ['0.01', '100.10', '999999999.99']) await income(a, '2026-09-01', fawry);
    const s = await snapshot();
    expect(s.income).toBe('1000000100.10');
    expect(s.wallet[fawry]).toBe('1000000100.10');
    await reconcile();
  });

  it('rejects float artefacts, 3 decimals, exponents and non-numbers', async () => {
    for (const amount of [0.1 + 0.2, '1.005', '1e3', 'abc', '', null, '١٠٠', '1,000', ' 1 2 ', Number.NaN, '9999999999999.99']) {
      const res = await ctx.post('/api/income', { date: '2026-09-01', amount, walletId: cash, incomeSourceId: salary });
      expect(res.status, `amount ${String(amount)}`).toBe(400);
    }
  });

  it('many transactions on the same date sum exactly (no float drift)', async () => {
    for (let i = 0; i < 30; i++) await expense('0.10', '2026-09-15');
    for (let i = 0; i < 7; i++) await expense('33.33', '2026-09-15', fuel);
    const s = await snapshot();
    expect(s.expenses).toBe('236.31'); // 3.00 + 233.31
    const cal = (await ok(ctx.get('/api/dashboard/overview?year=2026&month=9'))).calendar.weeks.flat().find((c: { day?: number } | null) => c?.day === 15);
    expect(cal).toMatchObject({ total: '236.31', count: 37 });
  });
});

// ------------------------------------------------------------------ security

describe('security', () => {
  it('SQL injection attempts are treated as data', async () => {
    await income('10', '2026-09-01');
    const attacks = ["'; DROP TABLE income_transactions; --", "' OR '1'='1", '%', '_', '\\'];
    for (const search of attacks) {
      const res = await ctx.get(`/api/income?search=${encodeURIComponent(search)}`);
      expect(res.status).toBe(200);
    }
    // '%', '_' and '\' must match literally, not as wildcards.
    expect(likePattern('50%_a\\b')).toBe('%50\\%\\_a\\\\b%');
    expect((await ok(ctx.get(`/api/income?search=${encodeURIComponent('%')}`))).total).toBe(0);
    expect((await ok(ctx.get(`/api/income?search=${encodeURIComponent('_')}`))).total).toBe(0);
    await ok(ctx.post('/api/income', { date: '2026-09-02', amount: '20', walletId: cash, incomeSourceId: salary, notes: 'خصم 50%_x\\y' }));
    expect((await ok(ctx.get(`/api/income?search=${encodeURIComponent('50%_x\\y')}`))).total).toBe(1);
    expect((await ok(ctx.get(`/api/income?search=${encodeURIComponent('%')}`))).total).toBe(1);
    expect((await ctx.get('/api/income?sortBy=amount;DROP TABLE wallets')).status).toBe(400);
    expect((await ctx.get('/api/income?sortDir=sideways')).status).toBe(400);
    expect((await ctx.get('/api/income/1%20OR%201=1')).status).toBe(400);
    expect((await ctx.get('/api/wallets/-1')).status).toBe(400);
    const { rows } = await ctx.db.query<{ n: number }>('SELECT count(*)::int AS n FROM income_transactions');
    expect(rows[0]!.n).toBe(2);
  });

  it('notes are stored verbatim (HTML is escaped by the UI, never interpreted)', async () => {
    const xss = '<img src=x onerror=alert(1)>';
    const tx = await ok(ctx.post('/api/income', { date: '2026-09-01', amount: '1', walletId: cash, incomeSourceId: salary, notes: xss }));
    expect((await ok(ctx.get(`/api/income/${tx.id}`))).notes).toBe(xss);
  });

  it('control characters (NUL) are rejected with 400, never a 500', async () => {
    const res = await ctx.post('/api/income', { date: '2026-09-01', amount: '1', walletId: cash, incomeSourceId: salary, notes: 'a\u0000b' });
    expect(res.status).toBe(400);
    const name = await ctx.post('/api/categories', { name: 'x\u0000y' });
    expect(name.status).toBe(400);
  });

  it('wrong types, unknown references and malformed bodies are rejected', async () => {
    expect((await ctx.post('/api/income', { date: '2026-09-01', amount: '1', walletId: '1; DROP', incomeSourceId: salary })).status).toBe(400);
    expect((await ctx.post('/api/income', { date: '2026-09-01', amount: '1', walletId: 99999, incomeSourceId: salary })).status).toBeGreaterThanOrEqual(404);
    expect((await ctx.post('/api/income', [])).status).toBe(400);
    const raw = await ctx.inject({ method: 'POST', url: '/api/income', headers: { 'content-type': 'application/json' }, payload: '{bad json' });
    expect(raw.statusCode).toBe(400);
    expect(raw.json().error.message).not.toMatch(/at |stack|SyntaxError/);
    const text = await ctx.inject({ method: 'POST', url: '/api/income', headers: { 'content-type': 'text/plain' }, payload: 'x' });
    expect([400, 415]).toContain(text.statusCode);
  });

  it('linked records cannot be changed from the wrong module', async () => {
    const a = await ok(ctx.post('/api/associations', { name: 'ج', installmentAmount: '500', installmentsCount: 4, startDate: '2026-09-01' }));
    await ok(ctx.post(`/api/associations/${a.id}/payments`, { date: '2026-09-05', walletId: cash }));
    const { rows } = await ctx.db.query<{ id: number }>('SELECT expense_transaction_id AS id FROM association_payments WHERE association_id = $1', [a.id]);
    const expenseId = rows[0]?.id;
    expect(expenseId).toBeTruthy();
    expect((await ctx.patch(`/api/expenses/${expenseId}`, { amount: '1' })).status).toBe(422);
    expect((await ctx.del(`/api/expenses/${expenseId}`)).status).toBe(422);
  });

  it('rejects requests whose Host is not local (DNS-rebinding protection)', async () => {
    const res = await ctx.inject({ method: 'GET', url: '/api/wallets', headers: { host: 'evil.example.com' } });
    expect(res.statusCode).toBe(403);
    const local = await ctx.inject({ method: 'GET', url: '/api/wallets', headers: { host: 'localhost:4000' } });
    expect(local.statusCode).toBe(200);
    for (const host of ['127.0.0.1:4000', '[::1]:4000', 'LOCALHOST']) {
      expect((await ctx.inject({ method: 'GET', url: '/api/health', headers: { host } })).statusCode, host).toBe(200);
    }
    for (const host of ['localhost.evil.com', '127.0.0.1.nip.io', 'evil.com:4000']) {
      expect((await ctx.inject({ method: 'GET', url: '/api/health', headers: { host } })).statusCode, host).toBe(403);
    }
    expect([hostName('[::1]:4000'), hostName('LocalHost:5173'), hostName(undefined)]).toEqual(['::1', 'localhost', '']);
  });

  it('sends defensive security headers', async () => {
    const res = await ctx.inject({ method: 'GET', url: '/api/health' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['cache-control']).toContain('no-store');
  });

  it('CSV export neutralises spreadsheet formulas in user-entered names', async () => {
    const cat = await ok(ctx.post('/api/categories', { name: '=HYPERLINK("http://x","y")' }));
    await expense('50', '2026-09-01', cat.id);
    const csv = (await ctx.inject({ method: 'GET', url: '/api/reports/monthly/export.csv?year=2026&month=9' })).body;
    expect(csv).not.toMatch(/(^|,)"?=HYPERLINK/m);
    expect(csv).toContain("'=HYPERLINK");
    // Negative money values stay numeric.
    expect(csv).toMatch(/,-50\.00\r\n/);
  });
});

// ------------------------------------------------------------------ validation parity with database rules

describe('validation matches database rules (field errors, never a generic DB failure)', () => {
  it('partial updates are checked against the stored record', async () => {
    const w = await ctx.patch(`/api/wallets/${cash}`, { openingBalance: '-5.00' });
    expect([400, 422]).toContain(w.status);
    expect(w.body.error.fields?.openingBalance).toBeTruthy();

    const loan = await ok(ctx.post('/api/loans', { date: '2026-09-10', borrowerName: 'أحمد', walletId: cash, principal: '100' }));
    const due = await ctx.patch(`/api/loans/${loan.id}`, { dueDate: '2026-09-01' });
    expect([400, 422]).toContain(due.status);
    expect(due.body.error.fields?.dueDate).toBeTruthy();
    const date = await ctx.patch(`/api/loans/${loan.id}`, { dueDate: '2026-09-20' });
    expect(date.status).toBe(200);
    const moved = await ctx.patch(`/api/loans/${loan.id}`, { date: '2026-09-25' });
    expect([400, 422]).toContain(moved.status);

    const a = await ok(ctx.post('/api/associations', { name: 'ج', installmentAmount: '500', installmentsCount: 4, startDate: '2026-09-01', myTurnNumber: 4 }));
    const shrink = await ctx.patch(`/api/associations/${a.id}`, { installmentsCount: 3 });
    expect([400, 422]).toContain(shrink.status);
    expect(shrink.body.error.fields).toBeTruthy();
  });

  it('search text containing NUL never reaches the database as an error', async () => {
    expect((await ctx.get(`/api/income?search=${encodeURIComponent('a\u0000')}`)).status).toBe(400);
    expect((await ctx.get(`/api/expenses?search=${encodeURIComponent('\u0000')}`)).status).toBe(400);
  });
});
