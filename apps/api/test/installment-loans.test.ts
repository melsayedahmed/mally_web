/**
 * Debts (الديون): simple debts unchanged, and installment loans (قرض بالتقسيط)
 * in the same module — the schedule, payments split fees → interest →
 * principal, the principal never income nor a consumption expense, interest
 * and fees one linked expense, wallets moved only by real money, payments
 * recorded once, corrections and reversals, early settlement, editing future
 * installments, the overview and the dashboard, reminders, and existing data
 * through migration 0069. Illustrative amounts.
 */
import { addDays, addMonths, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { runMigrations } from '../src/db/migrate';
import { generateReminders } from '../src/services/reminders.service';
import { TEST_PASSWORD, type TestContext, balanceOf, count, createTestContext, createWallet, openTestDatabase, testPhone, schemaBefore } from './helpers';

let ctx: TestContext;
let cash: number;
let bank: number;
beforeEach(async () => {
  ctx = await createTestContext();
  cash = await createWallet(ctx, 'Cash', '10000.00', '2025-01-01');
  bank = await createWallet(ctx, 'البنك', '50000.00', '2025-01-01');
});
afterEach(() => ctx.close());

const flat = { firstDueDate: '2026-02-01', frequency: 'monthly', count: 3, interestMethod: 'fixed_amount', interestAmount: '300', fees: '60' };
const createLoan = async (extra: Record<string, unknown> = {}, loan: Record<string, unknown> = flat) => {
  const res = await ctx.post('/api/debts', { date: '2026-01-01', lenderName: 'بنك التعمير', principal: '3000', walletId: cash, debtType: 'installment', loan, ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
};
const pay = (id: number, amount: string, extra: Record<string, unknown> = {}) => ctx.post(`/api/debts/${id}/repayments`, { date: '2026-02-01', amount, walletId: bank, ...extra });
const detail = async (id: number) => (await ctx.get(`/api/debts/${id}`)).body.data;
const costExpenses = async () =>
  (await ctx.db.query<{ amount: string; wallet_id: number; date: string }>(
    `SELECT e.amount, e.wallet_id, e.date::text AS date FROM expense_transactions e JOIN expense_categories c ON c.id = e.category_id WHERE c.name = 'فوائد ورسوم التقسيط' ORDER BY e.id`,
  )).rows;
const monthly = async (month: number) => (await ctx.get(`/api/dashboard/overview?year=2026&month=${month}`)).body.data.kpis;

describe('simple debts (دين عادي) — unchanged', () => {
  it('both recording modes behave as before; the type is simple; no schedule', async () => {
    const withWallet = await ctx.post('/api/debts', { date: '2026-01-05', lenderName: 'خالد', principal: '1000', walletId: cash });
    expect(withWallet.status).toBe(201);
    expect(withWallet.body.data).toMatchObject({ debtType: 'simple', loan: null, principal: '1000.00', remaining: '1000.00' });
    expect(withWallet.body.data.installments).toBeUndefined();
    expect(await balanceOf(ctx, cash)).toBe('11000.00');
    const recordOnly = await ctx.post('/api/debts', { date: '2026-01-05', lenderName: 'سامي', principal: '700', affectsWallet: false });
    expect(recordOnly.body.data).toMatchObject({ walletId: null, debtType: 'simple' });
    expect(await balanceOf(ctx, cash)).toBe('11000.00');
    // Partial then full repayment, never an expense.
    expect((await pay(withWallet.body.data.id, '400')).body.data).toMatchObject({ settled: '400.00', status: 'open' });
    expect((await pay(withWallet.body.data.id, '600')).body.data).toMatchObject({ remaining: '0.00', status: 'settled' });
    expect(await balanceOf(ctx, bank)).toBe('49000.00');
    expect((await monthly(2)).monthlyExpenses).toBe('0.00');
    expect(await costExpenses()).toEqual([]);
  });

  it('a simple debt never gains loan terms', async () => {
    const d = (await ctx.post('/api/debts', { date: '2026-01-05', lenderName: 'خالد', principal: '1000', walletId: cash })).body.data;
    expect((await ctx.patch(`/api/debts/${d.id}`, { loan: flat })).status).toBe(422);
  });
});

describe('creating an installment loan', () => {
  it('the principal enters the receiving wallet once and is not income; the schedule reconciles to the contract', async () => {
    const loan = await createLoan({}, { ...flat, contractTotal: '3360' });
    expect(loan).toMatchObject({ debtType: 'installment', principal: '3000.00', remaining: '3000.00', dueDate: '2026-04-01' });
    expect(loan.installments.map((i: { amount: string }) => i.amount)).toEqual(['1160.00', '1100.00', '1100.00']);
    expect(loan.loan).toMatchObject({ count: 3, totalInterest: '300.00', totalFees: '60.00', contractTotal: '3360.00', contractRemaining: '3360.00' });
    expect(await balanceOf(ctx, cash)).toBe('13000.00');
    expect((await monthly(1)).monthlyIncome).toBe('0.00');
  });

  it('recorded only: no wallet is credited, now or later', async () => {
    const loan = await createLoan({ affectsWallet: false, walletId: undefined });
    expect(loan.walletId).toBeNull();
    expect(await balanceOf(ctx, cash)).toBe('10000.00');
    expect((await ctx.patch(`/api/debts/${loan.id}`, { walletId: cash })).status).toBe(422);
    expect(await balanceOf(ctx, cash)).toBe('10000.00');
  });

  it('terms that cannot give a reliable schedule are refused, naming the field; nothing is recorded', async () => {
    const res = await ctx.post('/api/debts', { date: '2026-01-01', lenderName: 'بنك', principal: '3000', walletId: cash, debtType: 'installment', loan: { ...flat, interestMethod: 'flat_rate', interestAmount: null } });
    expect(res.status).toBe(422);
    expect(Object.keys(res.body.error.fields)).toEqual(['rate']);
    const mismatch = await ctx.post('/api/debts', { date: '2026-01-01', lenderName: 'بنك', principal: '3000', walletId: cash, debtType: 'installment', loan: { ...flat, contractTotal: '4000' } });
    expect(mismatch.status).toBe(422);
    expect(mismatch.body.error.fields).toHaveProperty('contractTotal');
    expect(await count(ctx, 'debts')).toBe(0);
    expect(await balanceOf(ctx, cash)).toBe('10000.00');
  });

  it('a schedule preview records nothing', async () => {
    const res = await ctx.post('/api/debts/schedule-preview', { principal: '12000', date: '2026-01-01', loan: { firstDueDate: '2026-02-01', frequency: 'quarterly', count: 4, interestMethod: 'reducing_balance', rate: '12', rateBasis: 'annual_nominal' } });
    expect(res.status).toBe(200);
    expect(res.body.data.lines.map((l: { dueDate: string }) => l.dueDate)).toEqual(['2026-02-01', '2026-05-01', '2026-08-01', '2026-11-01']);
    expect(res.body.data.periodicRate).toBe('0.03');
    expect(await count(ctx, 'debts')).toBe(0);
  });
});

describe('paying an installment loan', () => {
  it('a payment covers fees → interest → principal; only the principal reduces the debt; costs are one linked expense', async () => {
    const loan = await createLoan();
    const res = await pay(loan.id, '1160');
    expect(res.status).toBe(201);
    const d = res.body.data;
    expect(d).toMatchObject({ settled: '1000.00', remaining: '2000.00', status: 'open' });
    expect(d.repayments[0]).toMatchObject({ amount: '1000.00', interestPaid: '100.00', feesPaid: '60.00', total: '1160.00', installmentNumbers: [1] });
    expect(d.installments[0]).toMatchObject({ status: 'paid', remaining: '0.00', editable: false });
    expect(d.loan).toMatchObject({ paidTotal: '1160.00', contractRemaining: '2200.00', interestPaid: '100.00', feesPaid: '60.00', paidCount: 1 });
    // The wallet loses exactly what was paid; spending counts only the interest and fees.
    expect(await balanceOf(ctx, bank)).toBe('48840.00');
    expect(await costExpenses()).toEqual([{ amount: '160.00', wallet_id: bank, date: '2026-02-01' }]);
    expect((await monthly(2)).monthlyExpenses).toBe('160.00');
    expect((await monthly(2)).outstandingDebts).toBe('2000.00');
  });

  it('partial, early and full repayments; then nothing more can be paid', async () => {
    const loan = await createLoan();
    // Past its date and partly paid: overdue, with what was paid.
    expect((await pay(loan.id, '500')).body.data.installments[0]).toMatchObject({ status: 'overdue', paid: '500.00', principalPaid: '340.00' });
    // Early: beyond the first installment, into the second.
    const early = (await pay(loan.id, '1000', { date: '2026-01-20' })).body.data;
    expect(early.installments.map((i: { status: string }) => i.status).slice(0, 2)).toEqual(['paid', expect.stringMatching(/partial|overdue/)]);
    const rest = (await detail(loan.id)).loan.contractRemaining;
    const done = (await pay(loan.id, rest)).body.data;
    expect(done).toMatchObject({ status: 'settled', remaining: '0.00' });
    expect(done.loan).toMatchObject({ contractRemaining: '0.00', paidTotal: '3360.00', paidCount: 3 });
    expect((await pay(loan.id, '1')).status).toBe(422);
    expect(await balanceOf(ctx, bank)).toBe('46640.00');
    expect((await costExpenses()).reduce((s, e) => s + Number(e.amount), 0)).toBe(360);
  });

  it('more than what is owed is refused and changes nothing', async () => {
    const loan = await createLoan();
    const res = await pay(loan.id, '3360.01');
    expect(res.status).toBe(422);
    expect(await balanceOf(ctx, bank)).toBe('50000.00');
    expect(await count(ctx, 'debt_repayments')).toBe(0);
    expect(await costExpenses()).toEqual([]);
  });

  it('a retried payment (same requestId) is recorded once — one wallet movement, one installment payment', async () => {
    const loan = await createLoan();
    const requestId = '7d1f4f3e-3b8c-4c55-9a8e-2f6a1e0b9c11';
    expect((await pay(loan.id, '1160', { requestId })).status).toBe(201);
    expect((await pay(loan.id, '1160', { requestId })).status).toBe(201);
    expect(await count(ctx, 'debt_repayments')).toBe(1);
    expect(await count(ctx, 'debt_repayment_allocations')).toBe(1);
    expect(await balanceOf(ctx, bank)).toBe('48840.00');
    // The same request id on another debt is refused.
    const other = await createLoan({ lenderName: 'بنك آخر' });
    expect((await pay(other.id, '1160', { requestId })).status).toBe(422);
  });

  it('a payment from a wallet that does not exist fails and leaves no trace', async () => {
    const loan = await createLoan();
    expect((await pay(loan.id, '1160', { walletId: 999999 })).status).toBeGreaterThanOrEqual(400);
    expect(await count(ctx, 'debt_repayments')).toBe(0);
    expect(await count(ctx, 'debt_repayment_allocations')).toBe(0);
    expect(await costExpenses()).toEqual([]);
  });

  it('a payment that only covers fees and interest repays no principal and moves the wallet once', async () => {
    const loan = await createLoan();
    const d = (await pay(loan.id, '100')).body.data;
    expect(d.repayments[0]).toMatchObject({ amount: '0.00', feesPaid: '60.00', interestPaid: '40.00' });
    expect(d.remaining).toBe('3000.00');
    expect(await balanceOf(ctx, bank)).toBe('49900.00');
    const movements = (await ctx.db.query<{ kind: string; amount: string }>(`SELECT kind, amount FROM wallet_movements WHERE wallet_id = $1 AND date = '2026-02-01'`, [bank])).rows;
    expect(movements).toEqual([{ kind: 'expense', amount: '100.00' }]);
  });
});

describe('corrections and reversals', () => {
  it('any payment can be corrected or removed on its own; other payments and their allocations are untouched', async () => {
    const loan = await createLoan();
    const first = (await pay(loan.id, '1160')).body.data.repayments[0];
    const second = (await pay(loan.id, '1100', { date: '2026-03-01' })).body.data.repayments[1];
    // The older payment: amount corrected (wallet follows — "apply"), still on installment 1.
    const res = await ctx.patch(`/api/debts/${loan.id}/repayments/${first.id}`, { amount: '1000', date: '2026-02-03', walletId: cash });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    let d = res.body.data;
    expect(d.repayments[0]).toMatchObject({ total: '1000.00', feesPaid: '60.00', interestPaid: '100.00', amount: '840.00', installmentNumbers: [1], walletImpact: 'wallet' });
    expect(d.repayments[1]).toMatchObject({ total: '1100.00', installmentNumbers: [2] });
    expect(d.installments.map((i: { status: string }) => i.status).slice(0, 2)).toEqual(['overdue', 'paid']);
    expect(await balanceOf(ctx, cash)).toBe('12000.00');
    expect(await balanceOf(ctx, bank)).toBe('48900.00');
    expect((await costExpenses())[0]).toMatchObject({ date: '2026-02-03', wallet_id: cash, amount: '160.00' });

    // Removing the older payment reverses its wallet effect only.
    expect((await ctx.del(`/api/debts/${loan.id}/repayments/${first.id}`)).status).toBe(200);
    d = await detail(loan.id);
    expect(d.installments[0]).toMatchObject({ paid: '0.00', editable: true });
    expect(d.installments[1]).toMatchObject({ paid: '1100.00', status: 'paid' });
    expect(d.remaining).toBe('2000.00');
    expect(await balanceOf(ctx, cash)).toBe('13000.00');
    expect(await balanceOf(ctx, bank)).toBe('48900.00');
    expect((await costExpenses()).length).toBe(1);
    expect(second.id).toBe(d.repayments[0].id);
  });

  it('the interest / fees expense is managed from the debt, not the expenses screen', async () => {
    const loan = await createLoan();
    await pay(loan.id, '1160');
    const id = (await ctx.db.query<{ id: number }>('SELECT cost_expense_id AS id FROM debt_repayments')).rows[0]!.id;
    const exp = await ctx.get(`/api/expenses/${id}`);
    expect(exp.body.data.linkedTo).toBe('debt');
    expect((await ctx.patch(`/api/expenses/${id}`, { amount: '1' })).status).toBe(422);
    expect((await ctx.del(`/api/expenses/${id}`)).status).toBe(422);
  });

  it('deleting the loan removes its schedule, payments and expenses, and every wallet effect', async () => {
    const loan = await createLoan();
    await pay(loan.id, '1160');
    expect((await ctx.del(`/api/debts/${loan.id}`)).status).toBe(204);
    expect(await balanceOf(ctx, cash)).toBe('10000.00');
    expect(await balanceOf(ctx, bank)).toBe('50000.00');
    expect(await count(ctx, 'debt_installments')).toBe(0);
    expect(await costExpenses()).toEqual([]);
  });

  it('terms change only before any payment (the schedule is rebuilt); afterwards only untouched installments can be edited', async () => {
    const loan = await createLoan();
    const edited = await ctx.patch(`/api/debts/${loan.id}`, { loan: { ...flat, count: 6 } });
    expect(edited.status).toBe(200);
    expect(edited.body.data.installments).toHaveLength(6);
    expect(edited.body.data.dueDate).toBe('2026-07-01');

    await pay(loan.id, '600');
    expect((await ctx.patch(`/api/debts/${loan.id}`, { loan: flat })).status).toBe(422);
    expect((await ctx.patch(`/api/debts/${loan.id}`, { principal: '4000' })).status).toBe(422);
    expect((await ctx.patch(`/api/debts/${loan.id}`, { lenderName: 'بنك التعمير والإسكان', notes: 'عقد رقم 5' })).status).toBe(200);

    const d = await detail(loan.id);
    const [paid, , , , , last] = d.installments;
    expect((await ctx.patch(`/api/debts/${loan.id}/installments/${paid.id}`, { interest: '0' })).status).toBe(422);
    const res = await ctx.patch(`/api/debts/${loan.id}/installments/${last.id}`, { dueDate: '2026-08-15', interest: '0' });
    expect(res.status).toBe(200);
    expect(res.body.data.installments[5]).toMatchObject({ dueDate: '2026-08-15', interest: '0.00' });
    expect(res.body.data.dueDate).toBe('2026-08-15');
    // History is untouched: the payment and what it paid are the same.
    expect(res.body.data.repayments[0]).toMatchObject({ total: '600.00' });
  });

  it('early settlement: everything owed, or without the future installments’ interest', async () => {
    const a = await createLoan();
    await pay(a.id, '1160');
    const settled = await ctx.post(`/api/debts/${a.id}/settle`, { date: '2026-02-10', walletId: bank, waiveFutureInterest: true });
    expect(settled.status).toBe(200);
    expect(settled.body.data).toMatchObject({ status: 'settled', remaining: '0.00' });
    expect(settled.body.data.repayments[1]).toMatchObject({ total: '2000.00', interestPaid: '0.00' });
    expect(settled.body.data.loan.totalInterest).toBe('100.00');
    expect((await ctx.post(`/api/debts/${a.id}/settle`, { date: '2026-02-11', walletId: bank })).status).toBe(422);

    const b = await createLoan({ lenderName: 'بنك آخر' });
    const full = await ctx.post(`/api/debts/${b.id}/settle`, { date: '2026-01-15', walletId: bank });
    expect(full.body.data.repayments[0]).toMatchObject({ total: '3360.00' });
  });
});

describe('marking installments paid and correcting payments (wallet impact)', () => {
  const linesOf = async (id: number) => (await detail(id)).installments as { id: number; number: number; status: string; paid: string; remaining: string }[];

  it('installments paid before the loan was entered: recorded paid without any wallet transaction', async () => {
    const loan = await createLoan();
    const res = await ctx.post(`/api/debts/${loan.id}/prior-installments`, { throughNumber: 2 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const d = res.body.data;
    expect(d.installments.map((i: { status: string }) => i.status)).toEqual(['paid', 'paid', expect.any(String)]);
    expect(d.repayments.map((r: { walletImpact: string; walletId: number | null; date: string }) => [r.walletImpact, r.walletId, r.date])).toEqual([
      ['none', null, '2026-02-01'],
      ['none', null, '2026-03-01'],
    ]);
    expect(d).toMatchObject({ settled: '2000.00', remaining: '1000.00' });
    expect(d.loan).toMatchObject({ interestPaid: '200.00', feesPaid: '60.00', contractRemaining: '1100.00' });
    expect(await balanceOf(ctx, bank)).toBe('50000.00');
    expect(await balanceOf(ctx, cash)).toBe('13000.00');
    expect(await costExpenses()).toEqual([]);
    expect((await ctx.db.query(`SELECT 1 FROM wallet_movements WHERE kind = 'debt_repayment'`)).rows).toEqual([]);
    // Nothing left to mark: refused, nothing added.
    expect((await ctx.post(`/api/debts/${loan.id}/prior-installments`, { throughNumber: 2 })).status).toBe(422);
    expect(await count(ctx, 'debt_repayments')).toBe(2);
  });

  it('a chosen installment, partly then fully paid, with an explicit principal / interest / fees split', async () => {
    const loan = await createLoan();
    const [, second] = await linesOf(loan.id);
    const part = await pay(loan.id, '400', { installmentId: second!.id, split: { principal: '300', interest: '100', fees: '0' } });
    expect(part.status, JSON.stringify(part.body)).toBe(201);
    let d = part.body.data;
    expect(d.installments[1]).toMatchObject({ paid: '400.00', principalPaid: '300.00', interestPaid: '100.00' });
    expect(d.installments[0]).toMatchObject({ paid: '0.00' });
    expect(d.repayments[0]).toMatchObject({ amount: '300.00', interestPaid: '100.00', installmentNumbers: [2] });
    // A split beyond what the installment still owes of a part is refused; nothing changes.
    const over = await pay(loan.id, '200', { installmentId: second!.id, split: { principal: '100', interest: '100', fees: '0' } });
    expect(over.status).toBe(422);
    expect(await count(ctx, 'debt_repayments')).toBe(1);
    // Paying the rest of it ("mark as paid").
    d = (await pay(loan.id, '700', { installmentId: second!.id })).body.data;
    expect(d.installments[1]).toMatchObject({ paid: '1100.00', remaining: '0.00', status: 'paid' });
    expect((await pay(loan.id, '1', { installmentId: second!.id })).status).toBe(422);
    expect(await balanceOf(ctx, bank)).toBe('48900.00');
    expect(await costExpenses()).toEqual([{ amount: '100.00', wallet_id: bank, date: '2026-02-01' }]);
  });

  it('correcting with "keep": the payment and its installment change, the wallet transaction stays exactly as it was', async () => {
    const loan = await createLoan();
    const r = (await pay(loan.id, '1160')).body.data.repayments[0];
    const res = await ctx.patch(`/api/debts/${loan.id}/repayments/${r.id}`, { amount: '1000', date: '2026-02-05', walletImpact: 'keep' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const d = res.body.data;
    expect(d.repayments[0]).toMatchObject({ total: '1000.00', date: '2026-02-05', walletImpact: 'kept', walletTotal: '1160.00' });
    expect(d.installments[0]).toMatchObject({ paid: '1000.00', status: 'overdue' });
    expect(await balanceOf(ctx, bank)).toBe('48840.00');
    expect(await costExpenses()).toEqual([{ amount: '160.00', wallet_id: bank, date: '2026-02-01' }]);
    // A wallet change is not possible with "keep".
    expect((await ctx.patch(`/api/debts/${loan.id}/repayments/${r.id}`, { walletId: cash, walletImpact: 'keep' })).status).toBe(400);
    // Later "apply": the wallet follows the payment — adjusted in place, not deducted again.
    const applied = await ctx.patch(`/api/debts/${loan.id}/repayments/${r.id}`, { amount: '1000', walletImpact: 'apply', walletId: bank });
    expect(applied.body.data.repayments[0]).toMatchObject({ walletImpact: 'wallet', walletTotal: '1000.00' });
    expect(await balanceOf(ctx, bank)).toBe('49000.00');
    expect((await ctx.db.query(`SELECT count(*)::int AS n FROM wallet_movements WHERE kind = 'debt_repayment'`)).rows[0]).toEqual({ n: 1 });
  });

  it('a payment that had no wallet impact gains one once ("apply"), and can lose it again; never deducted twice', async () => {
    const loan = await createLoan();
    const r = (await pay(loan.id, '1160', { affectsWallet: false, walletId: undefined })).body.data.repayments[0];
    expect(r).toMatchObject({ walletImpact: 'none', walletId: null });
    expect(await balanceOf(ctx, bank)).toBe('50000.00');
    // "keep" on a payment without a wallet: still no wallet transaction.
    await ctx.patch(`/api/debts/${loan.id}/repayments/${r.id}`, { amount: '1100', walletImpact: 'keep' });
    expect(await balanceOf(ctx, bank)).toBe('50000.00');
    // "apply" with a wallet: created once.
    for (let i = 0; i < 2; i++) {
      const res = await ctx.patch(`/api/debts/${loan.id}/repayments/${r.id}`, { amount: '1160', affectsWallet: true, walletId: bank });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }
    expect(await balanceOf(ctx, bank)).toBe('48840.00');
    expect((await costExpenses()).length).toBe(1);
    // "apply" without a wallet: its transaction and expense are removed.
    await ctx.patch(`/api/debts/${loan.id}/repayments/${r.id}`, { affectsWallet: false });
    expect(await balanceOf(ctx, bank)).toBe('50000.00');
    expect(await costExpenses()).toEqual([]);
    expect((await detail(loan.id)).repayments[0]).toMatchObject({ walletImpact: 'none', total: '1160.00' });
  });

  it('a simple debt: a payment without wallet impact, and corrections either way', async () => {
    const d = (await ctx.post('/api/debts', { date: '2026-01-05', lenderName: 'خالد', principal: '1000', walletId: cash })).body.data;
    const r = (await pay(d.id, '300', { affectsWallet: false, walletId: undefined })).body.data;
    expect(r).toMatchObject({ settled: '300.00', remaining: '700.00' });
    expect(await balanceOf(ctx, bank)).toBe('50000.00');
    const id = r.repayments[0].id;
    await ctx.patch(`/api/debts/${d.id}/repayments/${id}`, { affectsWallet: true, walletId: bank });
    expect(await balanceOf(ctx, bank)).toBe('49700.00');
    await ctx.patch(`/api/debts/${d.id}/repayments/${id}`, { amount: '400', walletImpact: 'keep' });
    expect(await balanceOf(ctx, bank)).toBe('49700.00');
    expect((await detail(d.id))).toMatchObject({ settled: '400.00', remaining: '600.00' });
    expect((await pay(d.id, '1', { installmentId: 1 })).status).toBe(422);
  });

  it('a failed correction changes nothing', async () => {
    const loan = await createLoan();
    const r = (await pay(loan.id, '1160')).body.data.repayments[0];
    const before = await detail(loan.id);
    // More than the whole contract.
    expect((await ctx.patch(`/api/debts/${loan.id}/repayments/${r.id}`, { amount: '5000' })).status).toBe(422);
    expect((await ctx.patch(`/api/debts/${loan.id}/repayments/${r.id}`, { amount: '900', walletId: 999999 })).status).toBeGreaterThanOrEqual(400);
    expect(await detail(loan.id)).toEqual(before);
    expect(await balanceOf(ctx, bank)).toBe('48840.00');
  });
});

describe('overview, overdue and upcoming installments, reminders', () => {
  it('outstanding principal vs. remaining contract; overdue and upcoming installments; the month’s interest and fees', async () => {
    const now = today();
    const simple = await ctx.post('/api/debts', { date: '2026-01-05', lenderName: 'خالد', principal: '1000', walletId: cash });
    expect(simple.status).toBe(201);
    // Every 5 days from 3 days ago: the first is 3 days late, the second due in 2 days, the third in 7.
    const loan = await createLoan({ date: addMonths(now, -1) }, { ...flat, frequency: 'custom', intervalDays: 5, firstDueDate: addDays(now, -3) });
    const o = (await ctx.get(`/api/debts/summary?year=${now.slice(0, 4)}&month=${Number(now.slice(5, 7))}`)).body.data;
    expect(o.outstanding).toBe('4000.00');
    expect(o.loans).toMatchObject({ count: 1, contractRemaining: '4360.00', costsRemaining: '360.00', overdueCount: 1, overdueAmount: '1160.00', upcomingCount: 2, upcomingAmount: '2200.00' });
    expect(o.overdueCount).toBe(1);
    const row = (await ctx.get('/api/debts')).body.data.items.find((i: { id: number }) => i.id === loan.id);
    expect(row).toMatchObject({ isOverdue: true, loan: { overdueCount: 1, nextInstallment: { number: 1 } } });

    // Reminders: one per installment and stage, however many times the job runs.
    await generateReminders(ctx.rawDb, now, ctx.user.id);
    await generateReminders(ctx.rawDb, now, ctx.user.id);
    const notices = (await ctx.db.query<{ type: string; dedupe_key: string }>(`SELECT type, dedupe_key FROM notifications WHERE type LIKE 'debt_installment%' ORDER BY id`)).rows;
    expect(notices.map((n) => n.type)).toEqual(['debt_installment_overdue', 'debt_installment_due']);
    expect(new Set(notices.map((n) => n.dedupe_key)).size).toBe(2);
  });
});

describe('migration 0069_installment_loans', () => {
  it('keeps every existing debt, repayment and wallet balance; existing debts are simple and interest-free', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, schemaBefore('0069'));
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'm69@example.com', phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
    const cookie = String(reg.headers['set-cookie']).split(';')[0]!;
    const uid = (await db.query<{ id: number }>(`SELECT id FROM users WHERE email = 'm69@example.com'`)).rows[0]!.id;
    const wallet = (await db.query<{ id: number }>('SELECT id FROM wallets WHERE user_id = $1 ORDER BY id LIMIT 1', [uid])).rows[0]!.id;
    // Written directly, as the build before 0069 stored them.
    const d1 = (await db.query<{ id: number }>(`INSERT INTO debts (user_id, date, lender_name, wallet_id, principal, status) VALUES ($1, '2026-01-01', 'خالد', $2, 2000, 'open') RETURNING id`, [uid, wallet])).rows[0]!.id;
    await db.query(`INSERT INTO debts (user_id, date, lender_name, affects_wallet, wallet_id, principal, status) VALUES ($1, '2026-01-02', 'سامي', false, NULL, 500, 'open')`, [uid]);
    await db.query(`INSERT INTO debt_repayments (user_id, debt_id, date, amount, wallet_id) VALUES ($1, $2, '2026-02-01', 750, $3)`, [uid, d1, wallet]);
    const snapshot = async () => ({
      debts: (await db.query('SELECT id, date::text, lender_name, wallet_id, principal, status, due_date FROM debts ORDER BY id')).rows,
      repayments: (await db.query('SELECT id, debt_id, date::text, amount, wallet_id FROM debt_repayments ORDER BY id')).rows,
      movements: (await db.query('SELECT kind, source_id, wallet_id, amount FROM wallet_movements ORDER BY kind, source_id')).rows,
    });
    const before = await snapshot();
    expect((await runMigrations(db)).applied).toEqual(['0069_installment_loans', '0070_debt_payment_wallet_impact', '0071_device_tokens', '0072_card_statement_credits', '0073_credit_card_appearance', '0074_credit_card_deletion', '0075_wallet_order', '0076_silver', '0077_app_updates', '0078_app_releases', '0079_app_update_languages', '0080_billing', '0081_platform_wealth_silver', '0082_billing_period_fees', '0083_billing_telegram_url', '0084_billing_revenue_baseline', '0085_referrals', '0086_admin_support', '0087_assets', '0088_referral_paid_ladder', '0089_xp_price_rewards', '0090_multi_currency', '0091_conversion_settings', '0092_mcp', '0093_association_collection_income', '0094_financial_goals', '0095_life_events', '0096_life_event_entry_edits', '0097_market_news_integrity', '0098_price_history', '0099_strategy_lab', '0100_price_reading_time', '0101_investment_decisions', '0102_transaction_tags', '0104_request_ids_and_definer_search_path', '0105_association_twice_a_month', '0106_monitoring', '0107_market_data', '0108_reference_rates', '0109_fundamentals_calendar', '0110_trade_reviews', '0111_dividends_settlement_alerts', '0112_public_avatars', '0113_salary_postponements', '0114_asset_payment_plans', '0115_timeshare_years', '0116_investment_prices_asset_date', '0117_investment_price_request_ids', '0118_gamification_lock_order', '0119_association_half_turns', '0120_freelance_client_delete', '0121_login_known_devices', '0122_security_log_key', '0123_audit_log_integrity', '0124_runtime_role', '0125_mfa', '0126_security_log_key_default', '0127_calendar_tasks', '0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
    expect(await snapshot()).toEqual(before);
    const list = await app.inject({ method: 'GET', url: '/api/debts', headers: { cookie } });
    expect(list.json().data.items.map((i: { debtType: string; loan: unknown; remaining: string }) => [i.debtType, i.loan, i.remaining])).toEqual([
      ['simple', null, '500.00'],
      ['simple', null, '1250.00'],
    ]);
    const repay = await app.inject({ method: 'GET', url: `/api/debts/${d1}`, headers: { cookie } });
    expect(repay.json().data.repayments[0]).toMatchObject({ amount: '750.00', interestPaid: '0.00', feesPaid: '0.00', total: '750.00' });
    await app.close();
    await db.close();
  });
});
