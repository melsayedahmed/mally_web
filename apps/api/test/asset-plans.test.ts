/**
 * Asset payment plans (migration 0114): a free schedule (unequal amounts, any frequency, dates fixed or
 * relative to the delivery), payments from a wallet or outside the wallets (chosen per payment), the
 * principal kept apart from maintenance and fees, no double debit, reversal and correction that keep the
 * history, the liability in net worth, documents, and isolation between accounts.
 */
import { randomUUID } from 'node:crypto';
import { seriesDueDates } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let bank: number;

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '5000000.00', '2024-01-01');
});
afterEach(() => ctx.close());

interface Line {
  id: number;
  seriesId: number | null;
  kind: string;
  component: string;
  label: string;
  net: string;
  paid: string;
  remaining: string;
  status: string;
  resolvedDate: string | null;
  rescheduledFrom: string | null;
}
interface View {
  plan: { lines: Line[]; totals: { total: string; paid: string; remaining: string; byComponent: Record<string, { total: string; paid: string; remaining: string }>; overdue: { count: number; amount: string }; progressPercent: string | null; unscheduled: number } };
  payments: { id: number; amount: string; principalAmount: string; costAmount: string; method: string; costExpenseId: number | null; reversedAt: string | null; reversalReason: string | null; replacesId: number | null; allocations: { lineId: number; amount: string }[] }[];
  documents: { id: number; name: string; size: number }[];
  updates: { id: number; text: string }[];
}

async function ok<T = View>(p: Promise<{ status: number; body: { data?: unknown } }>, status = 200): Promise<T> {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data as T;
}
const apartment = async (details: Record<string, unknown> = {}) =>
  (await ok<{ asset: { id: number } }>(ctx.post('/api/assets', { category: 'real_estate', subtype: 'apartment', name: 'شقة التجمع', currentValue: '3000000', purchasePrice: '3000000', purchaseDate: '2025-01-10', details }), 201)).asset.id;
const line = (id: number, body: Record<string, unknown>) => ok(ctx.post(`/api/assets/${id}/plan/lines`, body));
const pay = (id: number, body: Record<string, unknown>) => ctx.post(`/api/assets/${id}/payments`, { requestId: randomUUID(), ...body });
const view = (id: number) => ok(ctx.get(`/api/assets/${id}/plan`));
const lineBy = (v: View, label: string) => v.plan.lines.find((l) => l.label === label)!;

describe('schedule', () => {
  it('any contract: booking, contract, unequal repeating payments, delivery-linked payments, a balloon and fees — principal, maintenance and fees apart', async () => {
    const id = await apartment();
    await line(id, { kind: 'booking', amount: '50000', timing: { mode: 'date', dueDate: '2025-01-10' } });
    await line(id, { kind: 'contract', amount: '200000', timing: { mode: 'date', dueDate: '2025-02-10' } });
    await ok(ctx.post(`/api/assets/${id}/plan/series`, { kind: 'installment', amount: '20000', intervalMonths: 1, count: 12, startDate: '2025-03-01' }));
    await ok(ctx.post(`/api/assets/${id}/plan/series`, { kind: 'installment', label: 'دفعة ربع سنوية', amount: '60000', intervalMonths: 3, count: 4, startDate: '2025-04-15' }));
    await line(id, { kind: 'maintenance_deposit', amount: '100000', timing: { mode: 'delivery', relativeMonths: 0, relativeDays: 0 } });
    await line(id, { kind: 'delivery', amount: '250000', timing: { mode: 'delivery', relativeMonths: 0 } });
    await line(id, { kind: 'balloon', amount: '300000', discount: '25000', timing: { mode: 'date', dueDate: '2029-06-30' } });
    let v = await line(id, { kind: 'admin_fee', amount: '5000', timing: { mode: 'date', dueDate: '2025-01-10' } });

    expect(v.plan.lines).toHaveLength(2 + 12 + 4 + 4);
    // Principal: 50 + 200 + 240 + 240 + 250 + (300 − 25) = 1,255,000; maintenance 100,000; fees 5,000.
    expect(v.plan.totals.byComponent).toMatchObject({ principal: { total: '1255000.00' }, maintenance: { total: '100000.00' }, fee: { total: '5000.00' } });
    expect(v.plan.totals.total).toBe('1360000.00');
    // The series wrote numbered lines on their own dates.
    expect(v.plan.lines.filter((l) => l.label.startsWith('قسط ')).map((l) => l.resolvedDate).slice(0, 3)).toEqual(['2025-03-01', '2025-04-01', '2025-05-01']);
    expect(lineBy(v, 'دفعة ربع سنوية 4').resolvedDate).toBe('2026-01-15');
    // Until a delivery date is known, the delivery payments wait; then they take its date.
    expect(v.plan.totals.unscheduled).toBe(2);
    expect(lineBy(v, 'وديعة صيانة')).toMatchObject({ status: 'unscheduled', resolvedDate: null, component: 'maintenance' });
    await ok(ctx.put(`/api/assets/${id}`, { category: 'real_estate', subtype: 'apartment', name: 'شقة التجمع', purchaseDate: '2025-01-10', purchasePrice: '3000000', valueBasis: 'whole', details: { expectedDelivery: '2028-12-31', developer: 'مطور', unit: 'B-12', rooms: 3 } }));
    v = await view(id);
    expect(v.plan.totals.unscheduled).toBe(0);
    expect(lineBy(v, 'دفعة استلام').resolvedDate).toBe('2028-12-31');
    // Past lines unpaid are overdue (the booking, contract and fees of 2025…).
    expect(v.plan.totals.overdue.count).toBeGreaterThanOrEqual(3);
    expect(v.plan.totals.progressPercent).toBe('0.00');
  });

  it('dates never come out invalid: month ends and 29 February', () => {
    expect(seriesDueDates({ startDate: '2028-01-31', intervalMonths: 1, count: 4 })).toEqual(['2028-01-31', '2028-02-29', '2028-03-31', '2028-04-30']);
    expect(seriesDueDates({ startDate: '2027-01-31', intervalMonths: 1, count: 2 })).toEqual(['2027-01-31', '2027-02-28']);
    expect(seriesDueDates({ startDate: '2025-01-05', intervalMonths: 12, count: 3, dayOfMonth: 29 })).toEqual(['2025-01-29', '2026-01-29', '2027-01-29']);
    expect(seriesDueDates({ startDate: '2024-02-29', intervalMonths: 12, count: 3 })).toEqual(['2024-02-29', '2025-02-28', '2026-02-28']);
  });

  it('a line is edited, rescheduled (its old date kept) or removed on its own; a series removes only what is unpaid', async () => {
    const id = await apartment();
    let v = await ok(ctx.post(`/api/assets/${id}/plan/series`, { kind: 'installment', amount: '15000', intervalMonths: 1, count: 3, startDate: '2030-01-10' }));
    const [first, second] = v.plan.lines;
    v = await ok(ctx.put(`/api/assets/${id}/plan/lines/${second!.id}`, { kind: 'installment', label: 'قسط معدّل', amount: '17500', timing: { mode: 'date', dueDate: '2030-02-20' } }));
    expect(lineBy(v, 'قسط معدّل')).toMatchObject({ net: '17500.00', resolvedDate: '2030-02-20' });
    v = await ok(ctx.post(`/api/assets/${id}/plan/lines/${first!.id}/reschedule`, { dueDate: '2030-05-10' }));
    expect(v.plan.lines.find((l) => l.id === first!.id)).toMatchObject({ resolvedDate: '2030-05-10', rescheduledFrom: '2030-01-10' });
    v = await ok(ctx.del(`/api/assets/${id}/plan/lines/${second!.id}`));
    expect(v.plan.lines).toHaveLength(2);
    v = await ok(ctx.del(`/api/assets/${id}/plan/series/${first!.seriesId}`));
    expect(v.plan.lines).toHaveLength(0);
    // Bad input is refused.
    expect((await ctx.post(`/api/assets/${id}/plan/lines`, { kind: 'installment', amount: '100', discount: '200', timing: { mode: 'date', dueDate: '2030-01-01' } })).status).toBe(400);
    expect((await ctx.post(`/api/assets/${id}/plan/lines`, { kind: 'nonsense', amount: '100', timing: { mode: 'date', dueDate: '2030-01-01' } })).status).toBe(400);
    expect((await ctx.post(`/api/assets/${id}/plan/series`, { kind: 'installment', amount: '100', intervalMonths: 1, count: 601, startDate: '2030-01-01' })).status).toBe(400);
  });
});

describe('payments', () => {
  async function planned() {
    const id = await apartment();
    await line(id, { kind: 'booking', amount: '50000', timing: { mode: 'date', dueDate: '2025-01-10' } });
    await line(id, { kind: 'installment', label: 'قسط 1', amount: '20000', timing: { mode: 'date', dueDate: '2025-03-01' } });
    await line(id, { kind: 'installment', label: 'قسط 2', amount: '20000', timing: { mode: 'date', dueDate: '2030-04-01' } });
    await line(id, { kind: 'maintenance', label: 'صيانة 2025', amount: '6000', timing: { mode: 'date', dueDate: '2025-06-01' } });
    return id;
  }

  it('from a wallet: the price is a wallet movement (not an expense), maintenance an expense of its own; partial, several payments, early payment', async () => {
    const id = await planned();
    const booking = lineBy(await view(id), 'مقدم حجز');
    // Part of the booking, from the bank.
    let v = await ok(pay(id, { date: '2025-01-10', amount: '30000', method: 'wallet', walletId: bank, lineId: booking.id }));
    expect(lineBy(v, 'مقدم حجز')).toMatchObject({ paid: '30000.00', remaining: '20000.00', status: 'overdue' });
    expect(await balanceOf(ctx, bank)).toBe('4970000.00');
    // Not an expense.
    const expenses = await ctx.get('/api/expenses?pageSize=100');
    expect(expenses.body.data.items).toHaveLength(0);
    // The rest of the booking + installment 1 + maintenance + part of installment 2 (early), in date order.
    v = await ok(pay(id, { date: '2025-07-01', amount: '50000', method: 'wallet', walletId: bank }));
    expect(lineBy(v, 'مقدم حجز').status).toBe('paid');
    expect(lineBy(v, 'قسط 1').status).toBe('paid');
    expect(lineBy(v, 'صيانة 2025').status).toBe('paid');
    expect(lineBy(v, 'قسط 2')).toMatchObject({ paid: '4000.00', remaining: '16000.00', status: 'partial' });
    const last = v.payments[0]!;
    expect(last).toMatchObject({ amount: '50000.00', principalAmount: '44000.00', costAmount: '6000.00' });
    expect(await balanceOf(ctx, bank)).toBe('4920000.00');
    // The maintenance is one expense, in its own category, linked to the payment: the expenses page can't change it.
    const list = (await ctx.get('/api/expenses?pageSize=100')).body.data.items as { id: number; amount: string; categoryName: string; linkedTo: string }[];
    expect(list).toEqual([expect.objectContaining({ id: last.costExpenseId, amount: '6000.00', categoryName: 'صيانة ورسوم الأصول', linkedTo: 'asset' })]);
    expect((await ctx.del(`/api/expenses/${last.costExpenseId}`)).status).toBe(422);
    // Totals.
    expect(v.plan.totals).toMatchObject({ paid: '80000.00', remaining: '16000.00' });
    expect(v.plan.totals.byComponent.principal).toMatchObject({ total: '90000.00', paid: '74000.00', remaining: '16000.00' });
    expect(v.plan.totals.progressPercent).toBe('82.22');
    // More than what is left is refused, to a line or to the plan.
    expect((await pay(id, { date: '2025-07-02', amount: '16000.01', method: 'external' })).status).toBe(422);
    expect((await pay(id, { date: '2025-07-02', amount: '20000', method: 'external', lineId: lineBy(v, 'قسط 2').id })).status).toBe(422);
    // A future date and a wallet payment without a wallet are refused.
    expect((await pay(id, { date: '2099-01-01', amount: '10', method: 'external' })).status).toBe(422);
    expect((await pay(id, { date: '2025-07-02', amount: '10', method: 'wallet' })).status).toBe(400);
  });

  it('outside the wallets: recorded on the asset only — no balance, income or expense moves', async () => {
    const id = await planned();
    // Booking 50,000 + installment 1 20,000 + maintenance 6,000 (paid in date order).
    const v = await ok(pay(id, { date: '2025-06-01', amount: '76000', method: 'external' }));
    expect(v.plan.totals.paid).toBe('76000.00');
    expect(v.payments[0]).toMatchObject({ method: 'external', costExpenseId: null, costAmount: '6000.00' });
    expect(await balanceOf(ctx, bank)).toBe('5000000.00');
    expect((await ctx.get('/api/expenses?pageSize=100')).body.data.items).toHaveLength(0);
  });

  it('never twice: the same request recorded once, debited once', async () => {
    const id = await planned();
    const requestId = randomUUID();
    const body = { date: '2025-01-10', amount: '10000', method: 'wallet', walletId: bank, requestId };
    await ok(ctx.post(`/api/assets/${id}/payments`, body));
    const again = await ok(ctx.post(`/api/assets/${id}/payments`, body));
    expect(again.payments).toHaveLength(1);
    expect(await balanceOf(ctx, bank)).toBe('4990000.00');
    expect((await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM asset_payments')).rows[0]!.n).toBe(1);
  });

  it('reversing keeps the payment with its reason and gives the money back; correcting replaces it in one step', async () => {
    const id = await planned();
    let v = await ok(pay(id, { date: '2025-06-01', amount: '76000', method: 'wallet', walletId: bank }));
    const p = v.payments[0]!;
    expect(p.costExpenseId).not.toBeNull();
    expect(await balanceOf(ctx, bank)).toBe('4924000.00');
    v = await ok(ctx.post(`/api/assets/${id}/payments/${p.id}/reverse`, { reason: 'سُجّل بالخطأ' }));
    expect(v.payments[0]).toMatchObject({ id: p.id, reversalReason: 'سُجّل بالخطأ', costExpenseId: null });
    expect(v.plan.totals.paid).toBe('0.00');
    expect(await balanceOf(ctx, bank)).toBe('5000000.00');
    expect((await ctx.get('/api/expenses?pageSize=100')).body.data.items).toHaveLength(0);
    expect((await ctx.post(`/api/assets/${id}/payments/${p.id}/reverse`, { reason: 'مرة أخرى' })).status).toBe(422);

    // Correct a payment: the old one reversed (kept), the new one in its place — the wallet moves once, by the new amount.
    v = await ok(pay(id, { date: '2025-06-01', amount: '20000', method: 'wallet', walletId: bank }));
    const wrong = v.payments.find((x) => !x.reversedAt)!;
    v = await ok(ctx.post(`/api/assets/${id}/payments/${wrong.id}/correct`, { reason: 'المبلغ الصحيح 25 ألف', payment: { date: '2025-06-02', amount: '25000', method: 'wallet', walletId: bank, requestId: randomUUID() } }));
    const live = v.payments.filter((x) => !x.reversedAt);
    expect(live).toEqual([expect.objectContaining({ amount: '25000.00', replacesId: wrong.id })]);
    expect(v.payments).toHaveLength(3);
    expect(await balanceOf(ctx, bank)).toBe('4975000.00');
  });

  it('a line with a payment can\'t be removed, lose its component or go below what is paid — until the payment is reversed', async () => {
    const id = await planned();
    const inst = lineBy(await view(id), 'قسط 1');
    const v = await ok(pay(id, { date: '2025-03-01', amount: '15000', method: 'external', lineId: inst.id }));
    expect((await ctx.del(`/api/assets/${id}/plan/lines/${inst.id}`)).status).toBe(422);
    expect((await ctx.put(`/api/assets/${id}/plan/lines/${inst.id}`, { kind: 'installment', amount: '10000', timing: { mode: 'date', dueDate: '2025-03-01' } })).status).toBe(422);
    expect((await ctx.put(`/api/assets/${id}/plan/lines/${inst.id}`, { kind: 'maintenance', amount: '20000', timing: { mode: 'date', dueDate: '2025-03-01' } })).status).toBe(422);
    await ok(ctx.post(`/api/assets/${id}/payments/${v.payments[0]!.id}/reverse`, { reason: 'خطأ' }));
    expect((await ctx.del(`/api/assets/${id}/plan/lines/${inst.id}`)).status).toBe(200);
  });
});

describe('net worth, documents and isolation', () => {
  it('what is left of the price counts as a liability in net worth; an asset left out of net worth leaves its liability out too', async () => {
    const id = await apartment();
    await line(id, { kind: 'installment', label: 'قسط', amount: '1000000', timing: { mode: 'date', dueDate: '2030-01-01' } });
    await line(id, { kind: 'maintenance', label: 'صيانة', amount: '50000', timing: { mode: 'date', dueDate: '2030-01-01' } });
    await ok(pay(id, { date: '2025-01-10', amount: '400000', method: 'external', lineId: (await view(id)).plan.lines.find((l) => l.label === 'قسط')!.id }));
    const overview = (await ctx.get('/api/assets')).body.data;
    expect(overview.summary.installmentsRemaining).toBe('600000.00');
    expect(overview.assets[0].plan).toMatchObject({ principalRemaining: '600000.00', progressPercent: '40.00' });
    const now = new Date().toISOString();
    const report = (await ctx.get(`/api/reports/monthly?year=${now.slice(0, 4)}&month=${Number(now.slice(5, 7))}`)).body.data;
    expect(report.money.assetInstallments).toBe('600000.00');
    expect(report.money.totalLiabilities).toBe('600000.00');
    await ok(ctx.put(`/api/assets/${id}`, { category: 'real_estate', subtype: 'apartment', name: 'شقة التجمع', purchaseDate: '2025-01-10', purchasePrice: '3000000', valueBasis: 'whole', includeInNetWorth: false }));
    expect((await ctx.get('/api/assets')).body.data.summary.installmentsRemaining).toBe('0.00');
  });

  it('documents: PDF or images up to 2 MB, checked by content; downloaded as they were; removed', async () => {
    const id = await apartment();
    const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(100, 7), Buffer.from('\n%%EOF\n')]);
    const v = await ok(ctx.post(`/api/assets/${id}/documents`, { name: 'العقد.pdf', type: 'application/pdf', data: pdf.toString('base64') }));
    expect(v.documents).toEqual([expect.objectContaining({ name: 'العقد.pdf', size: pdf.length })]);
    const file = await ctx.inject({ method: 'GET', url: `/api/assets/${id}/documents/${v.documents[0]!.id}` });
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(file.rawPayload.equals(pdf)).toBe(true);
    // Declared type ≠ content, or too big: refused.
    expect((await ctx.post(`/api/assets/${id}/documents`, { name: 'x.png', type: 'image/png', data: pdf.toString('base64') })).status).toBe(400);
    const big = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(2 * 1024 * 1024)]);
    expect((await ctx.post(`/api/assets/${id}/documents`, { name: 'big.pdf', type: 'application/pdf', data: big.toString('base64') })).status).toBeGreaterThanOrEqual(400);
    const after = await ok(ctx.del(`/api/assets/${id}/documents/${v.documents[0]!.id}`));
    expect(after.documents).toEqual([]);
    // Updates.
    const u = await ok(ctx.post(`/api/assets/${id}/updates`, { date: '2026-01-05', text: 'بدأ التشطيب' }));
    expect(u.updates[0]).toMatchObject({ text: 'بدأ التشطيب' });
  });

  it('another account can neither see nor pay nor change the plan', async () => {
    const id = await apartment();
    await line(id, { kind: 'booking', amount: '50000', timing: { mode: 'date', dueDate: '2025-01-10' } });
    const other = await ctx.registerUser('other.assets@example.com', testPhone());
    const as = (method: 'GET' | 'POST' | 'DELETE', url: string, body?: unknown) => ctx.request(method, url, body, other.cookie);
    expect((await as('GET', `/api/assets/${id}/plan`)).status).toBe(404);
    expect((await as('POST', `/api/assets/${id}/payments`, { date: '2025-01-10', amount: '100', method: 'external', requestId: randomUUID() })).status).toBe(404);
    expect((await as('POST', `/api/assets/${id}/plan/lines`, { kind: 'booking', amount: '5', timing: { mode: 'date', dueDate: '2025-01-10' } })).status).toBe(404);
    expect((await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM asset_payments')).rows[0]!.n).toBe(0);
  });
});
