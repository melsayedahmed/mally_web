/**
 * Salary planner API: schedules, deductions, receipts, deduction payments,
 * recurring transactions in the plan, history, monthly totals and isolation.
 */
import { addMonths, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, count, createTestContext, createWallet, idOf, testPhone } from './helpers';

let ctx: TestContext;
let bank: number;
let savings: number;
let salarySource: number;
let food: number;

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '0.00', '2025-01-01');
  savings = await createWallet(ctx, 'الادخار', '0.00', '2025-01-01');
  salarySource = await idOf(ctx, 'income_sources', 'مرتب');
  food = await idOf(ctx, 'expense_categories', 'أكل');
});
afterEach(() => ctx.close());

const semiMonthly = (extra: Record<string, unknown> = {}) => ({
  frequency: 'semi_monthly',
  anchorDate: '2025-01-01',
  amountSource: 'per_payment',
  slots: [
    { day: 1, amount: '15000' },
    { day: 16, amount: '10000' },
  ],
  incomeSourceId: salarySource,
  walletId: bank,
  ...extra,
});
const setSchedule = async (body: Record<string, unknown> = semiMonthly()) => {
  const res = await ctx.put('/api/salary/schedule', body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data;
};
const october = async (date = '2026-10-10') => (await ctx.get(`/api/salary/plan?year=2026&month=10&date=${date}`)).body.data;
const addDeduction = async (body: Record<string, unknown>) => {
  const res = await ctx.post('/api/salary/deductions', { startDate: '2025-01-01', ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
};
const receive = (date: string, body: Record<string, unknown>) => ctx.post(`/api/salary/payments/${date}/receive?date=2026-10-20`, body);
const pay = (id: number, body: Record<string, unknown>) => ctx.post(`/api/salary/deductions/${id}/pay?date=2026-10-20`, body);

describe('schedule', () => {
  it('saves any frequency; the plan follows it', async () => {
    const s = await setSchedule();
    expect(s).toMatchObject({ isDefault: false, frequency: 'semi_monthly', label: 'أيام 1 و 16 من كل شهر', incomeSourceName: 'مرتب', walletName: 'البنك' });
    expect((await october()).payments.map((p: { expectedDate: string; expectedAmount: string }) => [p.expectedDate, p.expectedAmount])).toEqual([
      ['2026-10-01', '15000.00'],
      ['2026-10-16', '10000.00'],
    ]);
    await setSchedule({ frequency: 'weekly', anchorDate: '2026-10-01', slots: [{ amount: '6000' }], incomeSourceId: salarySource });
    const weekly = await october();
    expect(weekly.payments).toHaveLength(5);
    expect(weekly.totals).toMatchObject({ expected: '30000.00', payments: 5 });
    expect(weekly.schedule.label).toBe('كل الخميس');
  });

  it('rejects schedules that don’t fit the frequency, and references the user doesn’t own', async () => {
    expect((await ctx.put('/api/salary/schedule', semiMonthly({ slots: [{ day: 1, amount: '1' }] }))).status).toBe(400);
    expect((await ctx.put('/api/salary/schedule', semiMonthly({ slots: [{ day: 30, amount: '1' }, { day: 31, amount: '1' }] }))).status).toBe(400);
    expect((await ctx.put('/api/salary/schedule', semiMonthly({ walletId: 999999 }))).status).toBe(422);
  });

  it('changing the schedule keeps received payments and every transaction as they were', async () => {
    await setSchedule();
    expect((await receive('2026-10-01', { mode: 'create', date: '2026-10-01', amount: '15000', walletId: bank })).status).toBe(200);
    const incomes = await count(ctx, 'income_transactions');
    await setSchedule({ frequency: 'monthly', anchorDate: '2026-10-01', slots: [{ day: 25, amount: '25000' }], incomeSourceId: salarySource });
    const m = await october();
    expect(m.payments.map((p: { scheduledDate: string; fromEarlierSchedule: boolean; status: string; received: string }) => [p.scheduledDate, p.fromEarlierSchedule, p.status, p.received])).toEqual([
      ['2026-10-01', true, 'received', '15000.00'],
      ['2026-10-25', false, 'upcoming', '0.00'],
    ]);
    expect(await count(ctx, 'income_transactions')).toBe(incomes);
    expect(await balanceOf(ctx, bank)).toBe('15000.00');
  });

  it('a single payment can move (e.g. a holiday) or change amount, within a month of its date', async () => {
    await setSchedule();
    const res = await ctx.put('/api/salary/payments/2026-10-16?date=2026-10-10', { expectedDate: '2026-10-14', expectedAmount: '9000', note: 'إجازة' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ scheduledDate: '2026-10-16', expectedDate: '2026-10-14', expectedAmount: '9000.00', note: 'إجازة' });
    expect((await ctx.put('/api/salary/payments/2026-10-16', { expectedDate: '2026-12-30' })).status).toBe(422);
    expect((await ctx.put('/api/salary/payments/2026-10-17', { expectedAmount: '1' })).status).toBe(404);
    // Clearing restores the schedule's.
    await ctx.put('/api/salary/payments/2026-10-16', { expectedDate: null, expectedAmount: null });
    expect((await october()).payments[1]).toMatchObject({ expectedDate: '2026-10-16', expectedAmount: '10000.00' });
  });
});

describe('receiving salary', () => {
  beforeEach(async () => {
    await setSchedule();
  });

  it('records an income through the income flow, once', async () => {
    const res = await receive('2026-10-01', { mode: 'create', date: '2026-10-02', amount: '15000', walletId: bank });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'received', received: '15000.00', receipts: [{ date: '2026-10-02', amount: '15000.00', walletName: 'البنك' }] });
    expect(await balanceOf(ctx, bank)).toBe('15000.00');
    const again = await receive('2026-10-01', { mode: 'create', date: '2026-10-02', amount: '15000', walletId: bank });
    expect(again.status).toBe(422);
    expect(await count(ctx, 'income_transactions')).toBe(1);
    // A further part, on purpose.
    expect((await receive('2026-10-01', { mode: 'create', date: '2026-10-03', amount: '500', walletId: bank, additional: true })).body.data.received).toBe('15500.00');
  });

  it('an income already recorded is linked instead of recorded twice', async () => {
    const existing = await ctx.post('/api/income', { date: '2026-10-16', amount: '10000', walletId: bank, incomeSourceId: salarySource });
    const dup = await receive('2026-10-16', { mode: 'create', date: '2026-10-16', amount: '10000', walletId: bank });
    expect(dup.status).toBe(422);
    expect(dup.body.error.rule).toBe('DUPLICATE');
    expect((await october('2026-10-20')).incomeCandidates.map((c: { id: number }) => c.id)).toEqual([existing.body.data.id]);

    const linked = await receive('2026-10-16', { mode: 'link', incomeTransactionId: existing.body.data.id });
    expect(linked.body.data).toMatchObject({ status: 'received', received: '10000.00' });
    expect(await count(ctx, 'income_transactions')).toBe(1);
    expect((await october('2026-10-20')).incomeCandidates).toEqual([]);
    // The same income can't be a second payment's salary.
    expect((await receive('2026-10-01', { mode: 'link', incomeTransactionId: existing.body.data.id })).body.error.rule).toBe('DUPLICATE');
    // allowDuplicate: the user confirms it is another income.
    expect((await receive('2026-10-01', { mode: 'create', date: '2026-10-16', amount: '10000', walletId: bank, allowDuplicate: true })).status).toBe(200);
  });

  it('unlinking keeps the income; deleting the income makes the payment unreceived again', async () => {
    const r = await receive('2026-10-01', { mode: 'create', date: '2026-10-01', amount: '15000', walletId: bank });
    const incomeId = r.body.data.receipts[0].incomeTransactionId;
    expect((await ctx.del(`/api/salary/payments/2026-10-01/receipts/${incomeId}`)).body.data.status).toBe('overdue');
    expect(await count(ctx, 'income_transactions')).toBe(1);
    await receive('2026-10-01', { mode: 'link', incomeTransactionId: incomeId });
    expect((await ctx.del(`/api/income/${incomeId}`)).status).toBe(204);
    expect((await october('2026-10-20')).payments[0]).toMatchObject({ status: 'overdue', received: '0.00', receipts: [] });
  });

  it('the month’s income counts the salary once; planned deductions change nothing', async () => {
    await addDeduction({ name: 'إيجار', kind: 'fixed', amount: '5000', timing: 'first_payment_of_month', action: 'expense', categoryId: food, walletId: bank });
    await receive('2026-10-01', { mode: 'create', date: '2026-10-01', amount: '15000', walletId: bank });
    const dash = (await ctx.get('/api/dashboard?year=2026&month=10')).body.data;
    expect(dash.cashflow).toMatchObject({ totalIncome: '15000.00', totalExpenses: '0.00' });
    expect(await balanceOf(ctx, bank)).toBe('15000.00');
    const m = await october('2026-10-20');
    expect(m.totals).toMatchObject({ expected: '25000.00', received: '15000.00', deductions: '5000.00', remainingPlanned: '20000.00', paid: '0.00' });
  });
});

describe('deductions', () => {
  beforeEach(async () => {
    await setSchedule();
  });

  it('the example plan: rent and internet on the 1st, loan on the 16th, 10% savings each payment', async () => {
    await addDeduction({ name: 'إيجار', kind: 'fixed', amount: '5000', timing: 'first_payment_of_month', action: 'expense', categoryId: food });
    await addDeduction({ name: 'إنترنت', kind: 'fixed', amount: '500', timing: 'first_payment_of_month' });
    await addDeduction({ name: 'قسط القرض', kind: 'fixed', amount: '2000', timing: 'second_payment_of_month' });
    await addDeduction({ name: 'ادخار', kind: 'percent_gross', percent: '10', timing: 'every_payment', action: 'transfer', walletId: bank, toWalletId: savings });
    const m = await october();
    expect(m.payments[0].totals).toMatchObject({ deductions: '7000.00', remainingPlanned: '8000.00' });
    expect(m.payments[1].totals).toMatchObject({ deductions: '3000.00', remainingPlanned: '7000.00' });
    expect(m.deductions.map((d: { name: string }) => d.name)).toEqual(['إيجار', 'إنترنت', 'قسط القرض', 'ادخار']);
    expect(m.totals).toMatchObject({ expected: '25000.00', deductions: '10000.00', remainingPlanned: '15000.00' });
  });

  it('paying records the right transaction and moves balances; once per due date; undo deletes it', async () => {
    await receive('2026-10-01', { mode: 'create', date: '2026-10-01', amount: '15000', walletId: bank });
    const rent = await addDeduction({ name: 'إيجار', kind: 'fixed', amount: '5000', timing: 'first_payment_of_month', action: 'expense', categoryId: food, walletId: bank });
    const save = await addDeduction({ name: 'ادخار', kind: 'percent_gross', percent: '10', timing: 'first_payment_of_month', action: 'transfer', walletId: bank, toWalletId: savings });
    const envelope = await addDeduction({ name: 'مصروف جيب', kind: 'fixed', amount: '700', timing: 'first_payment_of_month' });

    const paid = await pay(rent.id, { dueDate: '2026-10-01', date: '2026-10-02', amount: '5000' });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(paid.body.data.deductions.find((l: { name: string }) => l.name === 'إيجار')).toMatchObject({ status: 'paid', paidAmount: '5000.00', transaction: { type: 'expense' } });
    expect(await balanceOf(ctx, bank)).toBe('10000.00');
    expect((await pay(rent.id, { dueDate: '2026-10-01', date: '2026-10-02', amount: '5000' })).status).toBe(422);
    expect(await count(ctx, 'expense_transactions')).toBe(1);

    expect((await pay(save.id, { dueDate: '2026-10-01', date: '2026-10-02', amount: '1500' })).status).toBe(200);
    expect(await balanceOf(ctx, bank)).toBe('8500.00');
    expect(await balanceOf(ctx, savings)).toBe('1500.00');

    // Set aside only: no transaction, no balance change.
    expect((await pay(envelope.id, { dueDate: '2026-10-01', date: '2026-10-02', amount: '700' })).status).toBe(200);
    expect(await balanceOf(ctx, bank)).toBe('8500.00');

    const m = await october('2026-10-05');
    expect(m.payments[0].totals).toMatchObject({ paid: '7200.00', remainingActual: '7800.00' });

    // Not due then → refused.
    expect((await pay(rent.id, { dueDate: '2026-10-16', date: '2026-10-16', amount: '5000' })).status).toBe(422);

    expect((await ctx.del(`/api/salary/deductions/${rent.id}/payments/2026-10-01`)).status).toBe(204);
    expect(await count(ctx, 'expense_transactions')).toBe(0);
    expect(await balanceOf(ctx, bank)).toBe('13500.00');
    expect((await ctx.del(`/api/salary/deductions/${save.id}/payments/2026-10-01`)).status).toBe(204);
    expect(await balanceOf(ctx, savings)).toBe('0.00');
  });

  it('a debt repayment goes through the debt’s repayments', async () => {
    const debt = (await ctx.post('/api/debts', { date: '2026-01-01', lenderName: 'أحمد', principal: '6000', affectsWallet: false })).body.data;
    const d = await addDeduction({ name: 'سداد أحمد', kind: 'fixed', amount: '2000', timing: 'second_payment_of_month', action: 'debt_repayment', debtId: debt.id, walletId: bank });
    await ctx.post('/api/income', { date: '2026-10-01', amount: '5000', walletId: bank, incomeSourceId: salarySource });
    expect((await pay(d.id, { dueDate: '2026-10-16', date: '2026-10-16', amount: '2000' })).status).toBe(200);
    expect((await ctx.get(`/api/debts/${debt.id}`)).body.data).toMatchObject({ remaining: '4000.00' });
    expect(await balanceOf(ctx, bank)).toBe('3000.00');
    await ctx.del(`/api/salary/deductions/${d.id}/payments/2026-10-16`);
    expect((await ctx.get(`/api/debts/${debt.id}`)).body.data.remaining).toBe('6000.00');
  });

  it('editing a deduction never rewrites what was already paid', async () => {
    await receive('2026-10-01', { mode: 'create', date: '2026-10-01', amount: '15000', walletId: bank });
    const rent = await addDeduction({ name: 'إيجار', kind: 'fixed', amount: '5000', timing: 'first_payment_of_month', action: 'expense', categoryId: food, walletId: bank });
    await pay(rent.id, { dueDate: '2026-10-01', date: '2026-10-01', amount: '5000' });
    const edit = await ctx.put(`/api/salary/deductions/${rent.id}`, { name: 'إيجار جديد', kind: 'fixed', amount: '6500', timing: 'first_payment_of_month', startDate: '2025-01-01', action: 'expense', categoryId: food, walletId: bank });
    expect(edit.status).toBe(200);
    const line = (await october()).payments[0].deductions[0];
    expect(line).toMatchObject({ name: 'إيجار جديد', amount: '6500.00', paidAmount: '5000.00', status: 'paid' });
    expect((await ctx.get('/api/expenses?pageSize=10')).body.data.items.map((e: { amount: string }) => e.amount)).toEqual(['5000.00']);
  });

  it('variable amounts per payment; enable, disable and delete', async () => {
    const bill = await addDeduction({ name: 'كهرباء', kind: 'variable', amount: '300', timing: 'every_payment' });
    expect((await ctx.put(`/api/salary/deductions/${bill.id}/amounts/2026-10-16`, { amount: '420.50' })).status).toBe(200);
    const m = await october();
    expect(m.payments.map((p: { deductions: { amount: string }[] }) => p.deductions[0]!.amount)).toEqual(['300.00', '420.50']);
    const fixed = await addDeduction({ name: 'ثابت', kind: 'fixed', amount: '1', timing: 'every_payment' });
    expect((await ctx.put(`/api/salary/deductions/${fixed.id}/amounts/2026-10-16`, { amount: '2' })).status).toBe(422);

    expect((await ctx.post(`/api/salary/deductions/${bill.id}/status`, { active: false })).body.data.active).toBe(false);
    expect((await october()).payments[0].deductions.map((l: { name: string }) => l.name)).toEqual(['ثابت']);
    expect((await ctx.del(`/api/salary/deductions/${bill.id}`)).status).toBe(204);
    expect((await ctx.get('/api/salary/deductions')).body.data.map((d: { name: string }) => d.name)).toEqual(['ثابت']);
  });
});

describe('recurring transactions', () => {
  // Recurring schedules start today or later: plan next month.
  const firstOfNext = addMonths(`${today().slice(0, 8)}01`, 1);
  const [year, month] = firstOfNext.split('-').map(Number) as [number, number];
  const nextMonth = async () => (await ctx.get(`/api/salary/plan?year=${year}&month=${month}&date=${today()}`)).body.data;
  const rent = () =>
    ctx.post('/api/recurring-transactions', { kind: 'expense', name: 'إيجار الشقة', amount: '5000', walletId: bank, categoryId: food, frequency: 'monthly', startDate: `${firstOfNext.slice(0, 8)}05` });

  beforeEach(async () => {
    await setSchedule();
  });

  it('obligations due before the next salary are planned against the current one', async () => {
    const r = (await rent()).body.data;
    await ctx.post('/api/recurring-transactions', { kind: 'transfer', name: 'ادخار شهري', amount: '1000', walletId: bank, toWalletId: savings, frequency: 'monthly', startDate: `${firstOfNext.slice(0, 8)}20` });
    const m = await nextMonth();
    expect(m.payments[0].obligations).toMatchObject([{ name: 'إيجار الشقة', recurringId: r.id, dueDate: `${firstOfNext.slice(0, 8)}05`, onPaymentDate: false, status: 'planned', amount: '5000.00' }]);
    expect(m.payments[1].obligations.map((o: { name: string }) => o.name)).toEqual(['ادخار شهري']);
    expect(m.payments[0].totals.remainingPlanned).toBe('10000.00');
    expect(m.recurring.map((x: { name: string; included: boolean }) => [x.name, x.included])).toEqual([
      ['إيجار الشقة', true],
      ['ادخار شهري', true],
    ]);
  });

  it('the user decides which recurring transactions are in the plan', async () => {
    const r = (await rent()).body.data;
    expect((await ctx.put(`/api/salary/recurring/${r.id}`, { included: false })).status).toBe(204);
    const m = await nextMonth();
    expect(m.payments[0].obligations).toEqual([]);
    expect(m.payments[0].excluded.map((o: { name: string }) => o.name)).toEqual(['إيجار الشقة']);
    expect(m.payments[0].totals.planned).toBe('0.00');
  });

  it('a deduction linked to a recurring transaction is one obligation, paid only through the recurring transaction', async () => {
    const r = (await rent()).body.data;
    const linked = await addDeduction({ name: 'الإيجار', recurringId: r.id });
    const m = await nextMonth();
    expect(m.payments[0].obligations).toEqual([]);
    expect(m.payments[0].deductions).toMatchObject([{ name: 'الإيجار', detail: 'إيجار الشقة', recurringId: r.id, amount: '5000.00' }]);
    expect(m.payments[0].totals.planned).toBe('5000.00');
    expect(m.recurring[0]).toMatchObject({ deductionId: linked.id, deductionName: 'الإيجار' });
    // One link per recurring transaction.
    const twice = await ctx.post('/api/salary/deductions', { name: 'مرة أخرى', recurringId: r.id, startDate: '2025-01-01' });
    expect(twice.status).toBe(409);
    expect((await pay(linked.id, { dueDate: `${firstOfNext.slice(0, 8)}05`, date: `${firstOfNext.slice(0, 8)}05`, amount: '5000' })).status).toBe(422);
    // A linked income rule is refused.
    const income = (await ctx.post('/api/recurring-transactions', { kind: 'income', name: 'مرتب', amount: '1', walletId: bank, incomeSourceId: salarySource, frequency: 'monthly', startDate: firstOfNext })).body.data;
    expect((await ctx.post('/api/salary/deductions', { name: 'x', recurringId: income.id, startDate: '2025-01-01' })).status).toBe(422);
    // Deleting the recurring transaction removes its link.
    await ctx.del(`/api/recurring-transactions/${r.id}`);
    expect((await ctx.get('/api/salary/deductions')).body.data).toEqual([]);
  });

  it('a look-alike deduction is flagged so it isn’t counted twice by mistake', async () => {
    await rent();
    await addDeduction({ name: 'إيجار الشقة', kind: 'fixed', amount: '5000', timing: 'first_payment_of_month' });
    expect((await nextMonth()).payments[0].obligations[0].duplicateOf).toBe('إيجار الشقة');
  });
});

describe('isolation', () => {
  it('another account sees none of it and can use none of it', async () => {
    await setSchedule();
    const d = await addDeduction({ name: 'إيجار A', kind: 'fixed', amount: '5000', timing: 'first_payment_of_month', action: 'expense', categoryId: food, walletId: bank });
    const income = (await ctx.post('/api/income', { date: '2026-10-01', amount: '15000', walletId: bank, incomeSourceId: salarySource })).body.data;
    const before = await ctx.rawDb.query('SELECT count(*)::int AS n FROM salary_deductions');

    const b = await ctx.registerUser('b@example.com', testPhone());
    const as = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => ctx.request(method, url, body, b.cookie);
    const plan = (await as('GET', '/api/salary/plan?year=2026&month=10')).body.data;
    expect(plan.schedule.isDefault).toBe(true);
    expect(plan.deductions).toEqual([]);
    expect(JSON.stringify(plan)).not.toMatch(/إيجار A|15000/);
    expect((await as('GET', '/api/salary/deductions')).body.data).toEqual([]);
    expect((await as('PUT', `/api/salary/deductions/${d.id}`, { name: 'x', kind: 'fixed', amount: '1', timing: 'every_payment', startDate: '2025-01-01' })).status).toBe(404);
    expect((await as('DELETE', `/api/salary/deductions/${d.id}`)).status).toBe(404);
    expect((await as('POST', `/api/salary/deductions/${d.id}/pay`, { dueDate: '2026-10-01', date: '2026-10-01', amount: '5000' })).status).toBe(404);
    expect((await as('POST', '/api/salary/payments/2026-10-01/receive', { mode: 'link', incomeTransactionId: income.id })).status).toBe(404);
    expect((await as('PUT', '/api/salary/schedule', semiMonthly())).status).toBe(422); // A's source and wallet
    expect((await as('POST', '/api/salary/deductions', { name: 'x', kind: 'fixed', amount: '1', timing: 'every_payment', startDate: '2025-01-01', action: 'transfer', toWalletId: savings })).status).toBe(422);
    expect((await ctx.rawDb.query('SELECT count(*)::int AS n FROM salary_deductions')).rows).toEqual(before.rows);
  });
});
