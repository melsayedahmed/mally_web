/**
 * Payday planner: debt payments in the plan by their due date (loan installments and simple debts),
 * and postponing an item to the next payday (migration 0113) — and undoing it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet, idOf, testPhone } from './helpers';

let ctx: TestContext;
let bank: number;

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '0.00', '2025-01-01');
  const salarySource = await idOf(ctx, 'income_sources', 'مرتب');
  const res = await ctx.put('/api/salary/schedule', {
    frequency: 'semi_monthly',
    anchorDate: '2025-01-01',
    amountSource: 'per_payment',
    slots: [
      { day: 1, amount: '15000' },
      { day: 16, amount: '10000' },
    ],
    incomeSourceId: salarySource,
    walletId: bank,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
});
afterEach(() => ctx.close());

interface Line {
  key: string;
  source: string;
  name: string;
  detail: string | null;
  dueDate: string;
  amount: string | null;
  status: string;
  debtId: number | null;
  postponable: boolean;
  postponedFrom: string | null;
  postponedTo: string | null;
}
interface Payment {
  scheduledDate: string;
  obligations: Line[];
  postponed: Line[];
  totals: { obligations: string };
}
const plan = async (month: number, date = '2026-10-10'): Promise<Payment[]> => {
  const res = await ctx.get(`/api/salary/plan?year=2026&month=${month}&date=${date}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data.payments;
};
const debts = (p: Payment) => p.obligations.filter((l) => l.source === 'debt');
const loan = async () => {
  const res = await ctx.post('/api/debts', {
    date: '2026-09-01',
    lenderName: 'بنك التعمير',
    principal: '3000',
    walletId: bank,
    debtType: 'installment',
    loan: { firstDueDate: '2026-10-05', frequency: 'monthly', count: 3, interestMethod: 'fixed_amount', interestAmount: '300', fees: '60' },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data as { id: number };
};
const postpone = (date: string, key: string) => ctx.post(`/api/salary/payments/${date}/postpone?date=2026-10-10`, { key });

describe('debts in the payday plan', () => {
  it('loan installments and simple debts with a due date enter the payment whose period holds the date, with what is still owed', async () => {
    const l = await loan();
    const simple = (await ctx.post('/api/debts', { date: '2026-09-01', lenderName: 'أحمد', principal: '1000', dueDate: '2026-10-20', walletId: bank })).body.data;
    await ctx.post('/api/debts', { date: '2026-09-01', lenderName: 'بلا موعد', principal: '500', walletId: bank });

    const [oct1, oct16] = await plan(10);
    expect(debts(oct1!)).toEqual([
      expect.objectContaining({ key: expect.stringMatching(/^l:\d+$/), name: 'دين بنك التعمير', detail: 'القسط 1 من 3', dueDate: '2026-10-05', amount: '1160.00', status: 'planned', debtId: l.id, postponable: true }),
    ]);
    expect(debts(oct16!)).toEqual([expect.objectContaining({ key: `s:${simple.id}`, name: 'دين أحمد', dueDate: '2026-10-20', amount: '1000.00', debtId: simple.id })]);
    expect(oct1!.totals.obligations).toBe('1160.00');
    // A debt with no due date has no place in the plan.
    expect(JSON.stringify(await plan(10))).not.toContain('بلا موعد');
    // The next installment is in November's first payment.
    expect(debts((await plan(11))[0]!).map((x) => x.detail)).toEqual(['القسط 2 من 3']);

    // Paid installments show as paid (and can't be postponed); a partly repaid debt shows what is left.
    expect((await ctx.post(`/api/debts/${l.id}/prior-installments`, { throughNumber: 1 })).status).toBe(200);
    expect(debts((await plan(10))[0]!)[0]).toMatchObject({ status: 'paid', postponable: false });
    expect((await ctx.post(`/api/debts/${simple.id}/repayments`, { date: '2026-10-02', amount: '400', walletId: bank })).status).toBeLessThan(300);
    expect(debts((await plan(10))[1]!)[0]).toMatchObject({ amount: '600.00', detail: 'سداد الدين — متبقٍ من 1000.00' });
  });

  it('a debt already planned by an active deduction linked to it is not counted twice', async () => {
    const simple = (await ctx.post('/api/debts', { date: '2026-09-01', lenderName: 'أحمد', principal: '1000', dueDate: '2026-10-20', walletId: bank })).body.data;
    const d = await ctx.post('/api/salary/deductions', { name: 'سداد أحمد', kind: 'fixed', amount: '500', timing: 'second_payment_of_month', action: 'debt_repayment', debtId: simple.id, walletId: bank, startDate: '2025-01-01' });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    expect(debts((await plan(10))[1]!)).toEqual([]);
    await ctx.post(`/api/salary/deductions/${d.body.data.id}/status`, { active: false });
    expect(debts((await plan(10))[1]!)).toHaveLength(1);
  });
});

describe('postponing to the next payday', () => {
  it('moves an item to the next payment (counted there, listed here), further again, and back; nothing is recorded', async () => {
    await loan();
    const before = await balanceOf(ctx, bank);
    const key = debts((await plan(10))[0]!)[0]!.key;

    const res = await postpone('2026-10-01', key);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    let [oct1, oct16] = await plan(10);
    expect(debts(oct1!)).toEqual([]);
    expect(oct1!.totals.obligations).toBe('0.00');
    expect(oct1!.postponed).toEqual([expect.objectContaining({ key, postponedTo: '2026-10-16' })]);
    expect(debts(oct16!)).toEqual([expect.objectContaining({ key, dueDate: '2026-10-16', postponedFrom: '2026-10-05', amount: '1160.00', postponable: true })]);
    expect(oct16!.totals.obligations).toBe('1160.00');

    // Again, from the payment it is in now: on to November's first payday.
    expect((await postpone('2026-10-16', key)).status).toBe(200);
    [oct1, oct16] = await plan(10);
    expect(debts(oct16!)).toEqual([]);
    expect(oct1!.postponed[0]).toMatchObject({ key, postponedTo: '2026-11-01' });
    const nov1 = (await plan(11))[0]!;
    expect(debts(nov1).map((x) => [x.key, x.postponedFrom])).toEqual([
      [key, '2026-10-05'],
      [expect.stringMatching(/^l:\d+$/), null], // November's own installment
    ]);

    // Undo: back on its own date.
    expect((await ctx.del(`/api/salary/postponements?key=${encodeURIComponent(key)}`)).status).toBe(204);
    [oct1] = await plan(10);
    expect(debts(oct1!)).toEqual([expect.objectContaining({ key, dueDate: '2026-10-05', postponedFrom: null })]);
    expect(oct1!.postponed).toEqual([]);
    expect(await balanceOf(ctx, bank)).toBe(before);
    expect((await ctx.del(`/api/salary/postponements?key=${encodeURIComponent(key)}`)).status).toBe(404);
  });

  it('refuses a key that is not in this payment, a malformed one, and a paid item; another account sees none of it', async () => {
    const l = await loan();
    const key = debts((await plan(10))[0]!)[0]!.key;
    expect((await postpone('2026-10-16', key)).status).toBe(404); // not in that payment
    expect((await postpone('2026-10-01', 'x:1')).status).toBe(400);
    expect((await postpone('2026-10-01', "a:1:1'; DROP TABLE debts; --")).status).toBe(400);
    await postpone('2026-10-01', key);

    const other = await ctx.registerUser('other.payday@example.com', testPhone());
    expect((await ctx.request('DELETE', `/api/salary/postponements?key=${encodeURIComponent(key)}`, undefined, other.cookie)).status).toBe(404);
    expect((await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM salary_postponements')).rows[0]!.n).toBe(1);

    await ctx.del(`/api/salary/postponements?key=${encodeURIComponent(key)}`);
    await ctx.post(`/api/debts/${l.id}/prior-installments`, { throughNumber: 1 });
    expect((await postpone('2026-10-01', key)).status).toBe(422);
  });
});
