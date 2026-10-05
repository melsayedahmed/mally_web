import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let wallet: number;

beforeEach(async () => {
  ctx = await createTestContext();
  wallet = await createWallet(ctx, 'Cash', '50000.00', '2025-01-01');
});
afterEach(() => ctx.close());

const forecast = async (date: string) => (await ctx.get(`/api/payday?date=${date}`)).body.data;
const plan = (year: number, month: number, expectedAmount: string) => ctx.put(`/api/income-plans/${year}/${month}`, { expectedAmount });
const association = (name: string, installmentAmount: string, startDate: string, installmentsCount = 12) =>
  ctx.post('/api/associations', { name, installmentAmount, installmentsCount, startDate });

describe('payday planner', () => {
  it('day 1 → next payday is the 16th, which has no association deduction', async () => {
    await plan(2026, 10, '20000');
    await association('جمعية', '3000', '2026-01-01');
    const f = await forecast('2026-10-01');
    expect(f.next).toMatchObject({ date: '2026-10-16', day: 16, daysUntil: 15 });
    expect(f.upcoming).toEqual({ day: 16, date: '2026-10-16', paydayAmount: '10000.00', associationDeduction: '0.00', available: '10000.00' });
  });

  it('day 15 → the 16th', async () => {
    expect((await forecast('2026-10-15')).next).toMatchObject({ date: '2026-10-16', daysUntil: 1 });
  });

  it('day 16 → the 1st of next month, with the association deducted', async () => {
    await plan(2026, 11, '20000');
    await association('جمعية', '3000', '2026-01-01');
    const f = await forecast('2026-10-16');
    expect(f.next).toMatchObject({ date: '2026-11-01', day: 1 });
    expect(f.month).toMatchObject({ label: 'نوفمبر 2026', expectedIncome: '20000.00', associationObligation: '3000.00' });
    expect(f.upcoming).toMatchObject({ paydayAmount: '10000.00', associationDeduction: '3000.00', available: '7000.00' });
  });

  it('day 20 → the 1st of next month', async () => {
    expect((await forecast('2026-10-20')).next).toMatchObject({ date: '2026-11-01', daysUntil: 12 });
  });

  it('December → January uses January’s plan and January’s installments', async () => {
    await plan(2026, 12, '10000');
    await plan(2027, 1, '30000');
    await association('تنتهي في ديسمبر', '1000', '2026-01-01', 12); // last installment Dec 2026
    await association('مستمرة', '2500', '2026-06-01', 12); // runs into 2027
    const f = await forecast('2026-12-20');
    expect(f.next).toMatchObject({ date: '2027-01-01', period: { year: 2027, month: 1 } });
    expect(f.month).toMatchObject({ expectedIncome: '30000.00', associationObligation: '2500.00' });
    expect(f.upcoming).toMatchObject({ paydayAmount: '15000.00', available: '12500.00' });
    expect(f.obligations.items.map((i: { name: string }) => i.name)).toEqual(['مستمرة']);
  });

  it('no expected income → no allocation, deduction still shown', async () => {
    await association('جمعية', '1500', '2026-01-01');
    const f = await forecast('2026-10-20');
    expect(f.month.expectedIncome).toBeNull();
    expect(f.upcoming).toMatchObject({ paydayAmount: null, associationDeduction: '1500.00', available: null });
  });

  it('no associations → nothing deducted', async () => {
    await plan(2026, 11, '15000.01');
    const f = await forecast('2026-10-20');
    expect(f.obligations.items).toEqual([]);
    expect(f.month.paydays).toEqual([
      { day: 1, date: '2026-11-01', paydayAmount: '7500.01', associationDeduction: '0.00', available: '7500.01' },
      { day: 16, date: '2026-11-16', paydayAmount: '7500.00', associationDeduction: '0.00', available: '7500.00' },
    ]);
  });

  it('active associations: every installment due that month is one deduction on day 1', async () => {
    await plan(2026, 11, '20000');
    await association('الشغل', '2000', '2026-01-01');
    await association('العيلة', '750.50', '2026-11-05', 4);
    await association('لم تبدأ', '999', '2027-01-01'); // not due in November
    const f = await forecast('2026-10-31');
    expect(f.obligations.total).toBe('2750.50');
    expect(f.month.paydays[0]).toMatchObject({ associationDeduction: '2750.50', available: '7249.50' });
    expect(f.month.paydays[1]).toMatchObject({ associationDeduction: '0.00', available: '10000.00' });
  });

  it('a paid installment is still part of the planned obligation', async () => {
    await plan(2026, 11, '20000');
    const a = await association('الشغل', '2000', '2026-11-01', 2);
    await ctx.post(`/api/associations/${a.body.data.id}/payments`, { date: '2026-11-01', walletId: wallet });
    expect((await forecast('2026-10-20')).upcoming.associationDeduction).toBe('2000.00');
  });

  it('defaults to today and validates the date', async () => {
    const res = await ctx.get('/api/payday');
    expect(res.status).toBe(200);
    expect([1, 16]).toContain(res.body.data.next.day);
    expect((await ctx.get('/api/payday?date=2026-02-30')).status).toBe(400);
  });
});
