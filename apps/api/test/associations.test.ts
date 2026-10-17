import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, count, createTestContext, createWallet, idOf } from './helpers';

let ctx: TestContext;
let cash: number;
let assocCategory: number;

beforeEach(async () => {
  ctx = await createTestContext();
  cash = await createWallet(ctx, 'Cash', '20000.00', '2026-01-01');
  assocCategory = await idOf(ctx, 'expense_categories', 'جمعيات');
});
afterEach(() => ctx.close());

const create = (extra: Record<string, unknown> = {}) =>
  ctx.post('/api/associations', {
    name: 'جمعية الشغل',
    installmentAmount: '2000',
    installmentsCount: 10,
    startDate: '2026-01-31',
    ...extra,
  });
const pay = (id: number, date: string, extra: Record<string, unknown> = {}) =>
  ctx.post(`/api/associations/${id}/payments`, { date, walletId: cash, ...extra });

describe('association figures', () => {
  it('computes total, paid, remaining and end date', async () => {
    const res = await create({ currentInstallment: 3, myTurnNumber: 5 });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      installmentsCount: 10,
      installmentAmount: '2000.00',
      currentInstallment: 3,
      priorPaidCount: 3,
      recordedPaymentsCount: 0,
      totalAmount: '20000.00', // 2000 × 10
      paidAmount: '6000.00', // 3 × 2000
      remainingAmount: '14000.00',
      remainingInstallments: 7,
      endDate: '2026-10-31', // EDATE(2026-01-31, 9)
      payoutDate: '2026-05-31',
      status: 'active',
      nextInstallment: { number: 4, dueDate: '2026-04-30' },
    });
    // Installments paid before tracking do not create expenses.
    expect(await count(ctx, 'expense_transactions')).toBe(0);
    expect(await balanceOf(ctx, cash)).toBe('20000.00');
  });

  it('is منتهية when every installment is paid, نشطة otherwise', async () => {
    expect((await create({ currentInstallment: 10 })).body.data.status).toBe('completed');
    const active = await create({ name: 'جمعية 2', currentInstallment: 9 });
    expect(active.body.data.status).toBe('active');
    const done = await pay(active.body.data.id, '2026-10-31');
    expect(done.body.data).toMatchObject({ status: 'completed', currentInstallment: 10, remainingAmount: '0.00', nextInstallment: null });
    expect((await ctx.get('/api/associations?status=completed')).body.data).toHaveLength(2);
    expect((await ctx.get('/api/associations?status=active')).body.data).toHaveLength(0);
  });

  it('validates input', async () => {
    const missing = await ctx.post('/api/associations', {});
    expect(Object.keys(missing.body.error.fields).sort()).toEqual(['installmentsCount', 'name', 'shareAmount', 'startDate']); // the amount is entered per share (installmentAmount alone is still accepted)
    expect((await create({ installmentAmount: '0' })).status).toBe(400);
    expect((await create({ currentInstallment: 11 })).status).toBe(400);
    expect((await create({ installmentsCount: 0 })).status).toBe(400);
  });
});

describe('expense integration', () => {
  it('paying records an expense under جمعيات and advances the current installment', async () => {
    const { body } = await create({ currentInstallment: 2 });
    const res = await pay(body.data.id, '2026-03-31', { notes: 'قسط مارس' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ currentInstallment: 3, paidAmount: '6000.00', recordedPaymentsCount: 1 });
    expect(res.body.data.payments[0]).toMatchObject({ installmentNumber: 3, dueDate: '2026-03-31', amount: '2000.00', walletName: 'Cash' });

    const expense = (await ctx.get(`/api/expenses/${res.body.data.payments[0].expenseTransactionId}`)).body.data;
    expect(expense).toMatchObject({ categoryId: assocCategory, amount: '2000.00', date: '2026-03-31', linkedTo: 'association', notes: 'قسط مارس' });
    expect(await balanceOf(ctx, cash)).toBe('18000.00');
    const march = (await ctx.get('/api/dashboard?year=2026&month=3')).body.data;
    expect(march.cashflow.totalExpenses).toBe('2000.00');
    expect(march.expensesByCategory[0]).toMatchObject({ name: 'جمعيات', amount: '2000.00' });
  });

  it('never accepts more than the installment (part of it is a partial payment)', async () => {
    const { body } = await create();
    expect((await pay(body.data.id, '2026-01-31', { amount: '2000.01' })).status).toBe(422);
    expect(await count(ctx, 'expense_transactions')).toBe(0);
  });

  it('editing a payment updates its expense; deleting the latest payment removes its expense', async () => {
    const bank = await createWallet(ctx, 'البنك', '5000.00', '2026-01-01');
    const { body } = await create();
    await pay(body.data.id, '2026-01-31');
    const second = await pay(body.data.id, '2026-02-28');
    const [first, latest] = second.body.data.payments;

    const edited = await ctx.patch(`/api/associations/${body.data.id}/payments/${latest.id}`, { walletId: bank, date: '2026-03-01' });
    expect(edited.body.data.payments[1]).toMatchObject({ walletName: 'البنك', date: '2026-03-01' });
    expect((await ctx.get(`/api/expenses/${latest.expenseTransactionId}`)).body.data).toMatchObject({ walletId: bank, date: '2026-03-01' });
    expect(await balanceOf(ctx, bank)).toBe('3000.00');

    expect((await ctx.del(`/api/associations/${body.data.id}/payments/${first.id}`)).body.error.rule).toBe('INVALID_STATE');
    const removed = await ctx.del(`/api/associations/${body.data.id}/payments/${latest.id}`);
    expect(removed.body.data).toMatchObject({ currentInstallment: 1, recordedPaymentsCount: 1 });
    expect((await ctx.get(`/api/expenses/${latest.expenseTransactionId}`)).status).toBe(404);
    expect(await balanceOf(ctx, bank)).toBe('5000.00');
  });

  it('deleting an association removes its payments and their expenses', async () => {
    const { body } = await create();
    await pay(body.data.id, '2026-01-31');
    await pay(body.data.id, '2026-02-28');
    expect((await ctx.del(`/api/associations/${body.data.id}`)).status).toBe(204);
    expect(await count(ctx, 'association_payments')).toBe(0);
    expect(await count(ctx, 'expense_transactions')).toBe(0);
    expect(await balanceOf(ctx, cash)).toBe('20000.00');
  });
});

describe('editing an association', () => {
  it('can move the current installment but never below payments recorded as expenses', async () => {
    const { body } = await create({ currentInstallment: 2 });
    const id = body.data.id;
    await pay(id, '2026-03-31'); // installment 3
    expect((await ctx.patch(`/api/associations/${id}`, { currentInstallment: 0 })).body.error.rule).toBe('INVALID_INPUT');

    const moved = await ctx.patch(`/api/associations/${id}`, { currentInstallment: 5 });
    expect(moved.body.data).toMatchObject({ currentInstallment: 5, priorPaidCount: 4, paidAmount: '10000.00' });
    expect(moved.body.data.payments[0].installmentNumber).toBe(5); // renumbered after the prior installments

    const lowered = await ctx.patch(`/api/associations/${id}`, { currentInstallment: 1 });
    expect(lowered.body.data).toMatchObject({ currentInstallment: 1, priorPaidCount: 0 });
    expect(lowered.body.data.payments[0].installmentNumber).toBe(1);
  });

  it('recomputes end date and status when the number of installments changes', async () => {
    const { body } = await create({ currentInstallment: 6 });
    const res = await ctx.patch(`/api/associations/${body.data.id}`, { installmentsCount: 6 });
    expect(res.body.data).toMatchObject({ endDate: '2026-06-30', status: 'completed', totalAmount: '12000.00', remainingAmount: '0.00' });
    expect((await ctx.patch(`/api/associations/${body.data.id}`, { installmentsCount: 5 })).status).toBe(422);
  });

  it('locks the installment amount once payments are recorded', async () => {
    const { body } = await create();
    expect((await ctx.patch(`/api/associations/${body.data.id}`, { installmentAmount: '2500' })).body.data.totalAmount).toBe('25000.00');
    await pay(body.data.id, '2026-01-31');
    expect((await ctx.patch(`/api/associations/${body.data.id}`, { installmentAmount: '3000' })).body.error.rule).toBe('INVALID_STATE');
  });
});

describe('monthly obligations', () => {
  it('each active association contributes one whole installment to the month', async () => {
    const a = await create({ currentInstallment: 2 }); // Jan → Oct 2026, 2000/month
    await create({ name: 'جمعية العيلة', installmentAmount: '750.50', installmentsCount: 4, startDate: '2026-03-10' }); // Mar → Jun
    await create({ name: 'جمعية قديمة', installmentAmount: '999', installmentsCount: 2, startDate: '2025-01-01', currentInstallment: 2 });

    const april = (await ctx.get('/api/associations/obligations?year=2026&month=4')).body.data;
    expect(april.items.map((i: { name: string; installmentNumber: number; amount: string; paid: boolean }) => [i.name, i.installmentNumber, i.amount, i.paid])).toEqual([
      ['جمعية العيلة', 2, '750.50', false],
      ['جمعية الشغل', 4, '2000.00', false],
    ]);
    expect(april).toMatchObject({ total: '2750.50', paid: '0.00', unpaid: '2750.50' });

    await pay(a.body.data.id, '2026-03-31'); // installment 3
    await pay(a.body.data.id, '2026-04-30'); // installment 4 → April paid
    const after = (await ctx.get('/api/associations/obligations?year=2026&month=4')).body.data;
    expect(after).toMatchObject({ total: '2750.50', paid: '2000.00', unpaid: '750.50' });

    expect((await ctx.get('/api/associations/obligations?year=2026&month=11')).body.data.total).toBe('0.00');
    expect((await ctx.get('/api/dashboard?year=2026&month=4')).body.data.obligations.total).toBe('2750.50');
  });
});
