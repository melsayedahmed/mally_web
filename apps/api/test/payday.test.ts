/**
 * The salary planner without a saved schedule keeps the original plan:
 * paydays on the 1st and the 16th, each half of the month's expected income
 * (Income Planning), every association installment due in the month
 * deducted from the month's first payday.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let wallet: number;

beforeEach(async () => {
  ctx = await createTestContext();
  wallet = await createWallet(ctx, 'Cash', '50000.00', '2025-01-01');
});
afterEach(() => ctx.close());

const summary = async (date: string) => (await ctx.get(`/api/payday?date=${date}`)).body.data;
const month = async (year: number, m: number, date = '2026-10-01') => (await ctx.get(`/api/salary/plan?year=${year}&month=${m}&date=${date}`)).body.data;
const plan = (year: number, m: number, expectedAmount: string) => ctx.put(`/api/income-plans/${year}/${m}`, { expectedAmount });
const association = (name: string, installmentAmount: string, startDate: string, installmentsCount = 12) =>
  ctx.post('/api/associations', { name, installmentAmount, installmentsCount, startDate });
const associationTotal = (p: { obligations: { source: string; amount: string }[] }) =>
  p.obligations.filter((o) => o.source === 'association').reduce((s, o) => s + Number(o.amount), 0);

describe('salary planner — original plan (no schedule saved)', () => {
  it('the 16th has no association deduction', async () => {
    await plan(2026, 10, '20000');
    await association('جمعية', '3000', '2026-01-01');
    const s = await summary('2026-10-02');
    expect(s.scheduleConfigured).toBe(false);
    expect(s.next).toMatchObject({ expectedDate: '2026-10-16', daysUntil: 14, expectedAmount: '10000.00', obligations: [] });
    expect(s.next.totals).toMatchObject({ planned: '0.00', remainingPlanned: '10000.00' });
  });

  it('a payday is "next" on its own day until its salary is received', async () => {
    expect((await summary('2026-10-16')).next).toMatchObject({ expectedDate: '2026-10-16', daysUntil: 0, status: 'today' });
    expect((await summary('2026-10-15')).next).toMatchObject({ expectedDate: '2026-10-16', daysUntil: 1 });
  });

  it('after the 16th → the 1st of next month, with the month’s association installments deducted', async () => {
    await plan(2026, 11, '20000');
    await association('جمعية', '3000', '2026-01-01');
    const s = await summary('2026-10-17');
    expect(s.next).toMatchObject({ expectedDate: '2026-11-01', expectedAmount: '10000.00' });
    expect(associationTotal(s.next)).toBe(3000);
    expect(s.next.totals).toMatchObject({ obligations: '3000.00', remainingPlanned: '7000.00' });
  });

  it('December → January uses January’s plan and January’s installments', async () => {
    await plan(2026, 12, '10000');
    await plan(2027, 1, '30000');
    await association('تنتهي في ديسمبر', '1000', '2026-01-01', 12); // last installment Dec 2026
    await association('مستمرة', '2500', '2026-06-01', 12); // runs into 2027
    const s = await summary('2026-12-20');
    expect(s.next).toMatchObject({ expectedDate: '2027-01-01', expectedAmount: '15000.00' });
    expect(s.next.obligations.map((o: { name: string }) => o.name)).toEqual(['مستمرة']);
    expect(s.next.totals.remainingPlanned).toBe('12500.00');
  });

  it('no expected income → no amount, the deduction is still shown', async () => {
    await association('جمعية', '1500', '2026-01-01');
    const s = await summary('2026-10-20');
    expect(s.next).toMatchObject({ expectedAmount: null, totals: { obligations: '1500.00', remainingPlanned: null } });
  });

  it('the month: both paydays, the extra piaster on the 1st, installments only on the 1st', async () => {
    await plan(2026, 11, '15000.01');
    await association('الشغل', '2000', '2026-01-01');
    await association('العيلة', '750.50', '2026-11-05', 4);
    await association('لم تبدأ', '999', '2027-01-01'); // not due in November
    const m = await month(2026, 11);
    expect(m.payments.map((p: { expectedDate: string; expectedAmount: string }) => [p.expectedDate, p.expectedAmount])).toEqual([
      ['2026-11-01', '7500.01'],
      ['2026-11-16', '7500.00'],
    ]);
    expect(associationTotal(m.payments[0])).toBe(2750.5);
    expect(m.payments[0].totals.remainingPlanned).toBe('4749.51');
    expect(m.payments[1].obligations).toEqual([]);
    expect(m.totals).toMatchObject({ expected: '15000.01', obligations: '2750.50', remainingPlanned: '12249.51' });
  });

  it('a paid installment stays part of the plan, shown as paid', async () => {
    await plan(2026, 11, '20000');
    const a = await association('الشغل', '2000', '2026-11-01', 2);
    await ctx.post(`/api/associations/${a.body.data.id}/payments`, { date: '2026-11-01', walletId: wallet });
    const s = await summary('2026-10-20');
    expect(s.next.obligations[0]).toMatchObject({ amount: '2000.00', status: 'paid', paidAmount: '2000.00' });
    expect(s.next.totals).toMatchObject({ obligations: '2000.00', remainingPlanned: '8000.00' });
  });

  it('defaults to today and validates the date', async () => {
    const res = await ctx.get('/api/payday');
    expect(res.status).toBe(200);
    expect(['01', '16']).toContain(res.body.data.next.scheduledDate.slice(8));
    expect((await ctx.get('/api/payday?date=2026-02-30')).status).toBe(400);
  });
});
