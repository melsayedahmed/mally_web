/**
 * Time Share (migration 0115): an asset with usage periods and beneficiaries, bought with a down
 * payment and installments (the asset plan), and a maintenance that depends on whether the unit is
 * used that year — year by year, each year keeping its own amounts.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let bank: number;
beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '100000.00', '2024-01-01');
});
afterEach(() => ctx.close());

interface Year {
  year: number;
  willUse: boolean | null;
  usedAmount: string;
  unusedAmount: string;
  overrideAmount: string | null;
  amount: string;
  dueDate: string;
  lineId: number | null;
  paid: string;
  remaining: string;
  status: string | null;
}
interface View {
  plan: { lines: { id: number; label: string; component: string; net: string }[]; totals: { byComponent: Record<string, { total: string; paid: string; remaining: string }> } };
  timeShareYears: Year[];
}
async function ok<T = View>(p: Promise<{ status: number; body: { data?: unknown } }>, status = 200): Promise<T> {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data as T;
}
const details = {
  resort: 'قرية مراسي',
  location: 'الساحل الشمالي',
  unitName: 'شاليه بحري',
  unitNumber: 'C-07',
  maxPersons: 6,
  usageAmount: 1,
  usageUnit: 'weeks',
  ownershipStart: '2024-06-01',
  maintenanceUsed: '5000',
  maintenanceUnused: '800',
  maintenanceDueMonth: 3,
  maintenanceDueDay: 31,
  periods: [{ label: 'الأسبوع 28', from: '07-10', to: '07-17' }, { from: '12-28', to: '01-04' }],
  beneficiaries: [{ name: 'سارة', relation: 'ابنة', sharePercent: '50' }, { name: 'عمر', relation: 'ابن', sharePercent: 50 }],
};
const create = async () =>
  (await ok<{ asset: { id: number; details: typeof details } }>(ctx.post('/api/assets', { category: 'time_share', subtype: 'time_share', name: 'تايم شير مراسي', purchaseDate: '2024-06-01', purchasePrice: '120000', currentValue: '120000', details }), 201)).asset;
const setYear = (id: number, body: Record<string, unknown>) => ctx.put(`/api/assets/${id}/timeshare/years`, body);
const yearOf = (v: View, y: number) => v.timeShareYears.find((x) => x.year === y)!;

describe('Time Share', () => {
  it('keeps its details: resort, unit, people, usage periods (also across the new year) and beneficiaries', async () => {
    const a = await create();
    expect(a.details).toMatchObject({ resort: 'قرية مراسي', unitNumber: 'C-07', maxPersons: 6, usageUnit: 'weeks', maintenanceUsed: '5000.00', periods: [{ label: 'الأسبوع 28', from: '07-10', to: '07-17' }, { label: null, from: '12-28', to: '01-04' }] });
    expect(a.details.beneficiaries).toEqual([
      { name: 'سارة', relation: 'ابنة', sharePercent: '50', notes: null },
      { name: 'عمر', relation: 'ابن', sharePercent: '50', notes: null },
    ]);
    // Invalid periods or shares are refused.
    expect((await ctx.post('/api/assets', { category: 'time_share', subtype: 'time_share', name: 'x', currentValue: '1', details: { periods: [{ from: '13-01', to: '01-02' }] } })).status).toBe(400);
    expect((await ctx.post('/api/assets', { category: 'time_share', subtype: 'time_share', name: 'x', currentValue: '1', details: { beneficiaries: [{ name: 'a', sharePercent: '120' }] } })).status).toBe(400);
  });

  it('maintenance by use: used 5,000 / not used 800, by hand when needed; a later change of the defaults never rewrites a past year', async () => {
    const a = await create();
    let v = await ok(setYear(a.id, { year: 2025, willUse: true }));
    expect(yearOf(v, 2025)).toMatchObject({ amount: '5000.00', dueDate: '2025-03-31', status: 'overdue' });
    v = await ok(setYear(a.id, { year: 2026, willUse: false }));
    expect(yearOf(v, 2026)).toMatchObject({ amount: '800.00', willUse: false });
    // Undecided plans the higher ("used") amount.
    v = await ok(setYear(a.id, { year: 2027, willUse: null }));
    expect(yearOf(v, 2027).amount).toBe('5000.00');
    // The maintenance lines are maintenance (apart from the price).
    expect(v.plan.totals.byComponent.maintenance?.total).toBe('10800.00');
    expect(v.plan.lines.find((l) => l.label === 'صيانة 2026')).toMatchObject({ component: 'maintenance', net: '800.00' });

    // Change of mind for 2027: not used.
    v = await ok(setYear(a.id, { year: 2027, willUse: false }));
    expect(yearOf(v, 2027).amount).toBe('800.00');
    // An amount by hand for 2026, with its own due date.
    v = await ok(setYear(a.id, { year: 2026, willUse: false, overrideAmount: '950', dueDate: '2026-04-15' }));
    expect(yearOf(v, 2026)).toMatchObject({ amount: '950.00', overrideAmount: '950.00', dueDate: '2026-04-15' });

    // New defaults (the resort raised the fees): only years set from now on take them.
    await ok(ctx.put(`/api/assets/${a.id}`, { category: 'time_share', subtype: 'time_share', name: 'تايم شير مراسي', purchaseDate: '2024-06-01', purchasePrice: '120000', valueBasis: 'whole', details: { ...details, maintenanceUsed: '6500', maintenanceUnused: '1000' } }));
    v = await ok(setYear(a.id, { year: 2028, willUse: true }));
    expect(yearOf(v, 2028)).toMatchObject({ amount: '6500.00', usedAmount: '6500.00' });
    expect(yearOf(v, 2025)).toMatchObject({ amount: '5000.00', usedAmount: '5000.00', unusedAmount: '800.00' });
    v = await ok(setYear(a.id, { year: 2025, willUse: false }));
    expect(yearOf(v, 2025).amount).toBe('800.00'); // its own 800, not the new 1,000
  });

  it('maintenance is paid like any payment (in parts, from a wallet as an expense); it can\'t go below what is paid; an unpaid year can be removed', async () => {
    const a = await create();
    let v = await ok(setYear(a.id, { year: 2026, willUse: true }));
    const line = yearOf(v, 2026).lineId!;
    v = await ok(ctx.post(`/api/assets/${a.id}/payments`, { date: '2026-03-01', amount: '3000', method: 'wallet', walletId: bank, lineId: line, requestId: randomUUID() }));
    v = await ok(ctx.post(`/api/assets/${a.id}/payments`, { date: '2026-03-20', amount: '1000', method: 'external', lineId: line, requestId: randomUUID() }));
    expect(yearOf(v, 2026)).toMatchObject({ paid: '4000.00', remaining: '1000.00' });
    expect(await balanceOf(ctx, bank)).toBe('97000.00');
    const expenses = (await ctx.get('/api/expenses?pageSize=100')).body.data.items as { amount: string; categoryName: string }[];
    expect(expenses).toEqual([expect.objectContaining({ amount: '3000.00', categoryName: 'صيانة ورسوم الأصول' })]);
    // Not used after all (800) — but 4,000 is already paid: refused; by hand ≥ 4,000 is fine.
    expect((await setYear(a.id, { year: 2026, willUse: false })).status).toBe(422);
    v = await ok(setYear(a.id, { year: 2026, willUse: false, overrideAmount: '4000' }));
    expect(yearOf(v, 2026)).toMatchObject({ amount: '4000.00', remaining: '0.00', status: 'paid' });
    expect((await ctx.del(`/api/assets/${a.id}/timeshare/years/2026`)).status).toBe(422);
    await ok(setYear(a.id, { year: 2030, willUse: true }));
    v = await ok(ctx.del(`/api/assets/${a.id}/timeshare/years/2030`));
    expect(v.timeShareYears.map((y) => y.year)).toEqual([2026]);
  });

  it('the purchase: down payment, quarterly installments, early payment and extra fees use the shared plan', async () => {
    const a = await create();
    await ok(ctx.post(`/api/assets/${a.id}/plan/lines`, { kind: 'down_payment', amount: '30000', timing: { mode: 'date', dueDate: '2024-06-01' } }));
    await ok(ctx.post(`/api/assets/${a.id}/plan/series`, { kind: 'installment', amount: '15000', intervalMonths: 3, count: 6, startDate: '2024-09-01' }));
    await ok(ctx.post(`/api/assets/${a.id}/plan/lines`, { kind: 'change_fee', amount: '1500', timing: { mode: 'date', dueDate: '2025-07-01' } }));
    // Early payment: in date order, so the change fee (due mid-way) is paid with the installments.
    let v = await ok(ctx.post(`/api/assets/${a.id}/payments`, { date: '2025-01-15', amount: '121500', method: 'external', requestId: randomUUID() }));
    expect(v.plan.totals.byComponent.principal).toMatchObject({ total: '120000.00', paid: '120000.00', remaining: '0.00' });
    expect(v.plan.totals.byComponent.fee).toMatchObject({ total: '1500.00', paid: '1500.00', remaining: '0.00' });
    // A year's maintenance is still for this asset only.
    v = await ok(setYear(a.id, { year: 2026, willUse: true }));
    expect(v.timeShareYears).toHaveLength(1);
  });

  it('year-by-year maintenance is for Time Shares only', async () => {
    const flat = (await ok<{ asset: { id: number } }>(ctx.post('/api/assets', { category: 'real_estate', subtype: 'apartment', name: 'شقة', currentValue: '1000' }), 201)).asset;
    expect((await setYear(flat.id, { year: 2026, willUse: true })).status).toBe(422);
    expect((await ok(ctx.get(`/api/assets/${flat.id}/plan`))).timeShareYears).toEqual([]);
  });
});
