/**
 * «حذف عملية الشراء»: deleting an installment purchase reverses every
 * financial effect it has — its expenses (purchase, interest, fees) leave the
 * card, each payment tied to it is reversed once by its own method (money
 * back to its wallet; a payment made without a wallet touches no wallet) —
 * and keeps the plan in history, cancelled. Refused with nothing changed when
 * a payment can't be attributed or reversed safely. Illustrative amounts.
 */
import type { InstallmentLine } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let bank: number;
let cash: number;
let food: number;
const T = '2026-10-15';

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '100000.00', '2025-01-01');
  cash = await createWallet(ctx, 'الكاش', '5000.00', '2025-01-01');
  food = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
});
afterEach(() => ctx.close());

async function card(mode: 'purchase_days' | 'statement' = 'purchase_days') {
  return (
    await ctx.post(
      '/api/credit-cards',
      mode === 'purchase_days'
        ? { name: 'بطاقة', creditLimit: '50000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2025-01-01' }
        : { name: 'بطاقة كشف', creditLimit: '50000', repaymentMode: 'statement', statementClosingDay: 20, dueRule: 'days_after_close', paymentDueDays: 15, openingDate: '2025-01-01' },
    )
  ).body.data.id as number;
}
async function plan(cardId: number, extra: Record<string, unknown> = {}) {
  const res = await ctx.post(`/api/credit-cards/${cardId}/installments?date=${T}`, {
    description: 'ثلاجة',
    amount: '6000',
    date: '2026-09-01',
    categoryId: food,
    count: 3,
    firstDueDate: '2026-10-01',
    method: 'interest_free',
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.plan.id as number;
}
const detail = async (id: number) => (await ctx.get(`/api/credit-cards/installments/${id}?date=${T}`)).body.data;
const lines = async (id: number): Promise<InstallmentLine[]> => (await detail(id)).lines.filter((l: InstallmentLine) => !l.superseded);
const figures = async (cardId: number) => (await ctx.get(`/api/credit-cards/${cardId}?date=${T}`)).body.data.figures;
const line = (id: number, action: string, body: Record<string, unknown> = {}) => ctx.post(`/api/credit-cards/installment-lines/${id}/${action}?date=${T}`, body);
const preview = async (id: number) => (await ctx.get(`/api/credit-cards/installments/${id}/delete-preview?date=${T}`)).body.data;
const del = (id: number, reason = 'سجلتها بالخطأ') => ctx.post(`/api/credit-cards/installments/${id}/delete?date=${T}`, { reason });
const n = async (sql: string) => (await ctx.rawDb.query<{ n: number }>(sql)).rows[0]!.n;
/** Every figure a deletion could touch. */
const state = async (cardId: number) => ({
  card: (({ outstanding, available }) => ({ outstanding, available }))(await figures(cardId)),
  bank: await balanceOf(ctx, bank),
  cash: await balanceOf(ctx, cash),
  expenses: await n('SELECT count(*)::int AS n FROM expense_transactions'),
  transfers: await n('SELECT count(*)::int AS n FROM wallet_transfers'),
  incomes: await n('SELECT count(*)::int AS n FROM income_transactions'),
});

describe('deleting an installment purchase', () => {
  it('all unpaid: the purchase leaves the card, its installments are cancelled, nothing else moves', async () => {
    const c = await card();
    const before = await state(c);
    const id = await plan(c);
    expect(await figures(c)).toMatchObject({ outstanding: '6000.00', available: '44000.00' });
    const p = await preview(id);
    expect(p).toMatchObject({ canDelete: true, blockers: [], purchaseAmount: '6000.00', cardName: 'بطاقة', count: 3, paidLines: 0, unpaidLines: 3, expensesTotal: '6000.00', reversals: [], walletRefunds: [] });
    const res = await del(id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'cancelled', cancelReason: 'سجلتها بالخطأ', paidTotal: '0.00' });
    expect(await state(c)).toEqual(before);
    expect((await lines(id)).length).toBe(0);
    expect((await detail(id)).lines.every((l: InstallmentLine) => l.superseded)).toBe(true);
  });

  it('some paid from a wallet, some unpaid: the wallet gets its money back once, debt and limit back to before', async () => {
    const c = await card();
    const before = await state(c);
    const id = await plan(c);
    const [first, second] = await lines(id);
    await line(first!.id, 'pay', { method: 'wallet', fromWalletId: bank, date: '2026-10-05' });
    await line(second!.id, 'pay', { method: 'wallet', fromWalletId: cash, date: '2026-10-06', amount: '500' });
    expect([await balanceOf(ctx, bank), await balanceOf(ctx, cash)]).toEqual(['98000.00', '4500.00']);
    const p = await preview(id);
    expect(p).toMatchObject({ canDelete: true, paidLines: 1, unpaidLines: 2 });
    expect(p.walletRefunds).toEqual(expect.arrayContaining([{ walletName: 'البنك', amount: '2000.00' }, { walletName: 'الكاش', amount: '500.00' }]));
    expect((await del(id)).status).toBe(200);
    expect(await state(c)).toEqual(before);
    // Reversals kept in the card's history with the reason, each once.
    const reversed = (await ctx.rawDb.query<{ amount: string; reason: string }>('SELECT amount, reason FROM credit_card_repayment_reversals ORDER BY amount')).rows;
    expect(reversed).toEqual([
      { amount: '500.00', reason: 'حذف عملية الشراء: سجلتها بالخطأ' },
      { amount: '2000.00', reason: 'حذف عملية الشراء: سجلتها بالخطأ' },
    ]);
  });

  it('paid without a wallet: reversed with no wallet touched, no transaction invented', async () => {
    const c = await card();
    const before = await state(c);
    const id = await plan(c);
    const [first] = await lines(id);
    await line(first!.id, 'pay', { method: 'external', date: '2026-10-05' });
    expect((await preview(id)).reversals).toEqual([expect.objectContaining({ method: 'external', amount: '2000.00', fromWalletName: null })]);
    expect((await preview(id)).walletRefunds).toEqual([]);
    expect((await del(id)).status).toBe(200);
    expect(await state(c)).toEqual(before);
    expect((await ctx.rawDb.query('SELECT method, reversed_at IS NOT NULL AS reversed, reversal_reason FROM credit_card_installment_payments')).rows).toEqual([
      { method: 'external', reversed: true, reversal_reason: 'حذف عملية الشراء: سجلتها بالخطأ' },
    ]);
    expect(await n(`SELECT count(*)::int AS n FROM wallet_movements WHERE kind = 'card_external_payment'`)).toBe(0);
  });

  it('interest and fees: their expenses leave the card with the purchase (the existing cancellation rule)', async () => {
    const c = await card();
    const before = await state(c);
    const id = await plan(c, { method: 'flat_rate', rate: '1', rateBasis: 'monthly', fees: '60' });
    const d = await detail(id);
    expect(Number(d.totalInterest)).toBeGreaterThan(0);
    const p = await preview(id);
    expect(p).toMatchObject({ totalInterest: d.totalInterest, totalFees: d.totalFees });
    expect(p.expensesTotal).toBe(d.totalPayable);
    expect((await del(id)).status).toBe(200);
    expect(await state(c)).toEqual(before);
    expect((await ctx.get('/api/reports/monthly?year=2026&month=9')).body.data.summary.totalExpenses).toBe('0.00');
  });

  it('other purchases and transactions stay exactly as they were', async () => {
    const c = await card();
    const other = await plan(c, { description: 'غسالة', amount: '3000', count: 3 });
    const otherLine = (await lines(other))[0]!;
    await line(otherLine.id, 'pay', { method: 'wallet', fromWalletId: bank, date: '2026-10-05' });
    await ctx.post(`/api/credit-cards/${c}/purchases?date=${T}`, { amount: '700', date: '2026-10-02', categoryId: food, description: 'مطعم' });
    const before = await state(c);
    const otherBefore = (await lines(other)).map((l) => [l.number, l.paid, l.remaining]);
    const id = await plan(c);
    await line((await lines(id))[0]!.id, 'pay', { method: 'wallet', fromWalletId: cash, date: '2026-10-06' });
    expect((await del(id)).status).toBe(200);
    expect(await state(c)).toEqual(before);
    expect((await lines(other)).map((l) => [l.number, l.paid, l.remaining])).toEqual(otherBefore);
    expect((await detail(other)).status).toBe('active');
  });

  it('reminders, the installments overview and reports no longer count it', async () => {
    const c = await card();
    const id = await plan(c);
    const owing = async () => (await ctx.get(`/api/credit-cards/installments?date=${T}`)).body.data;
    const o = await owing();
    expect(JSON.stringify(o)).toContain('ثلاجة');
    expect((await ctx.get('/api/reports/monthly?year=2026&month=9')).body.data.summary.totalExpenses).toBe('6000.00');
    await del(id);
    const after = await owing();
    expect([...(after.upcoming ?? []), ...(after.overdue ?? []), ...(after.dueThisMonth ?? [])].some((x: { planId: number }) => x.planId === id)).toBe(false);
    expect((await ctx.get('/api/reports/monthly?year=2026&month=9')).body.data.summary.totalExpenses).toBe('0.00');
    expect((await ctx.get(`/api/dashboard/overview?year=2026&month=9`)).body.data.kpis.monthlyExpenses).toBe('0.00');
  });
});

describe('blocked when it cannot be reversed safely — nothing changes', () => {
  it('an installment paid by a general card payment (shared, applied oldest first): blocked until linked; then deleted', async () => {
    const c = await card();
    const id = await plan(c);
    const rep = await ctx.post(`/api/credit-cards/${c}/repayments?date=${T}`, { fromWalletId: bank, date: '2026-10-05', amount: '2000' });
    expect(rep.status).toBe(201);
    const before = await state(c);
    const p = await preview(id);
    expect(p.canDelete).toBe(false);
    expect(p.blockers.join(' ')).toContain('سداد عام للبطاقة');
    const res = await del(id);
    expect(res.status).toBe(422);
    expect(res.body.error.rule).toBe('LINKED_RECORD');
    expect(await state(c)).toEqual(before);
    expect((await detail(id)).status).toBe('active');
    // Linked to the installment it paid: now the purchase's own payment, reversed with it.
    expect((await line((await lines(id))[0]!.id, 'assign', { transferId: rep.body.data.transferId })).status).toBe(200);
    expect((await del(id)).status).toBe(200);
    expect(await balanceOf(ctx, bank)).toBe('100000.00');
    expect(await figures(c)).toMatchObject({ outstanding: '0.00', available: '50000.00' });
  });

  it('an installment on a closed statement (history): blocked, nothing changes', async () => {
    const c = await card('statement');
    const id = await plan(c);
    const before = await state(c);
    const p = await preview(id);
    expect(p.canDelete).toBe(false);
    expect(p.blockers.join(' ')).toContain('كشف حساب مغلق');
    expect((await del(id)).status).toBe(422);
    expect(await state(c)).toEqual(before);
  });

  it('a reversal that fails mid-way rolls everything back', async () => {
    const c = await card();
    const id = await plan(c);
    const [first, second] = await lines(id);
    await line(first!.id, 'pay', { method: 'wallet', fromWalletId: bank, date: '2026-10-05' });
    await line(second!.id, 'pay', { method: 'external', date: '2026-10-06' });
    const before = await state(c);
    const paymentsBefore = (await ctx.rawDb.query('SELECT id, method, reversed_at FROM credit_card_installment_payments ORDER BY id')).rows;
    // The second reversal fails (the payment record is made un-reversable underneath): the first must be undone too.
    await ctx.rawDb.query(`CREATE FUNCTION qa_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused for the test'; END $$`);
    await ctx.rawDb.query(`CREATE TRIGGER qa_refuse BEFORE UPDATE ON credit_card_installment_payments FOR EACH ROW EXECUTE FUNCTION qa_refuse()`);
    expect((await del(id)).status).toBeGreaterThanOrEqual(400);
    await ctx.rawDb.query('DROP TRIGGER qa_refuse ON credit_card_installment_payments');
    expect(await state(c)).toEqual(before);
    expect((await ctx.rawDb.query('SELECT id, method, reversed_at FROM credit_card_installment_payments ORDER BY id')).rows).toEqual(paymentsBefore);
    expect(await n('SELECT count(*)::int AS n FROM credit_card_repayment_reversals')).toBe(0);
    expect((await detail(id)).status).toBe('active');
  });
});

describe('repeats, concurrency, isolation, history', () => {
  it('a repeated or concurrent delete reverses once', async () => {
    const c = await card();
    const before = await state(c);
    const id = await plan(c);
    await line((await lines(id))[0]!.id, 'pay', { method: 'wallet', fromWalletId: bank, date: '2026-10-05' });
    const [a, b] = await Promise.all([del(id), del(id)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const again = await del(id);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('CONFLICT');
    expect(await state(c)).toEqual(before);
    expect(await n('SELECT count(*)::int AS n FROM credit_card_repayment_reversals')).toBe(1);
    expect((await preview(id)).blockers).toEqual(['تم حذف عملية الشراء هذه من قبل']);
  });

  it("another account can't preview or delete it", async () => {
    const c = await card();
    const id = await plan(c);
    const other = await ctx.registerUser('delete.b@example.com', '01055500009');
    expect((await ctx.request('GET', `/api/credit-cards/installments/${id}/delete-preview?date=${T}`, undefined, other.cookie)).status).toBe(404);
    expect((await ctx.request('POST', `/api/credit-cards/installments/${id}/delete?date=${T}`, { reason: 'x' }, other.cookie)).status).toBe(404);
    expect((await detail(id)).status).toBe('active');
    expect(await figures(c)).toMatchObject({ outstanding: '6000.00' });
  });

  it('history: the plan stays (cancelled) with every step; the reason is required', async () => {
    const c = await card();
    const id = await plan(c);
    await line((await lines(id))[0]!.id, 'pay', { method: 'wallet', fromWalletId: bank, date: '2026-10-05' });
    expect((await ctx.post(`/api/credit-cards/installments/${id}/delete?date=${T}`, { reason: '' })).status).toBe(400);
    await del(id, 'أُرجعت للمتجر');
    const d = await detail(id);
    const kinds = d.events.map((e: { kind: string }) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(['created', 'payment_assigned', 'payment_reversed', 'cancelled']));
    const deleted = d.events.find((e: { kind: string; detail: { action?: string } }) => e.kind === 'cancelled');
    expect(deleted.detail).toMatchObject({ action: 'deleted', reason: 'أُرجعت للمتجر', purchaseAmount: '6000.00', walletRefunds: [{ walletName: 'البنك', amount: '2000.00' }], removedExpenses: 1, removedTotal: '6000.00' });
    expect(d.payments).toEqual([expect.objectContaining({ amount: '2000.00', reversedAt: expect.any(String), reversalReason: 'حذف عملية الشراء: أُرجعت للمتجر' })]);
    expect(d.lines.length).toBe(3);
  });
});
