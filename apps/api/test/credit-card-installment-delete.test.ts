/**
 * «حذف عملية الشراء نهائياً»: deleting an installment purchase reverses every
 * financial effect it has — its expenses (purchase, interest, fees) leave the
 * card, each payment tied to it is reversed once by its own method (money
 * back to its wallet; a payment made without a wallet touches no wallet),
 * closed statements that billed it keep their printed figures and are
 * credited — and then deletes the plan, its schedule and its history
 * (audit_log keeps the rows). General card payments are not the purchase's:
 * they stay on the card. Refused with nothing changed when a payment's own
 * reversal is refused. Illustrative amounts.
 */
import type { InstallmentLine } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet, enteredOnTheirDates } from './helpers';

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
/** The plan and every row of it are gone. */
const gone = async (id: number) => {
  expect((await ctx.get(`/api/credit-cards/installments/${id}?date=${T}`)).status).toBe(404);
  expect(await n(`SELECT count(*)::int AS n FROM credit_card_installment_plans WHERE id = ${id}`)).toBe(0);
  expect(await n(`SELECT count(*)::int AS n FROM credit_card_installments WHERE plan_id = ${id}`)).toBe(0);
  expect(await n(`SELECT count(*)::int AS n FROM credit_card_installment_events WHERE plan_id = ${id}`)).toBe(0);
};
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
    expect(res.body.data).toEqual({ deleted: true, planId: id, cardId: c, creditedTotal: '0.00' });
    expect(await state(c)).toEqual(before);
    await gone(id);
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
    expect(await n('SELECT count(*)::int AS n FROM credit_card_installment_payments')).toBe(0);
    expect(await n(`SELECT count(*)::int AS n FROM wallet_movements WHERE kind = 'card_external_payment'`)).toBe(0);
    await gone(id);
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

describe('payments that are not the purchase’s own, and closed statements', () => {
  it('an installment reached by a general card payment: the purchase is deleted, the payment stays on the card', async () => {
    const c = await card();
    const id = await plan(c);
    const rep = await ctx.post(`/api/credit-cards/${c}/repayments?date=${T}`, { fromWalletId: bank, date: '2026-10-05', amount: '2000' });
    expect(rep.status).toBe(201);
    const transfers = await n('SELECT count(*)::int AS n FROM wallet_transfers');
    const p = await preview(id);
    expect(p).toMatchObject({ canDelete: true, blockers: [], pooledPaid: '2000.00', reversals: [], walletRefunds: [] });
    expect((await del(id)).status).toBe(200);
    await gone(id);
    // The payment was made to the card, not to this purchase: it stays, and the card now holds it as credit.
    expect(await n('SELECT count(*)::int AS n FROM wallet_transfers')).toBe(transfers);
    expect(await balanceOf(ctx, bank)).toBe('98000.00');
    expect(await figures(c)).toMatchObject({ outstanding: '0.00', creditBalance: '2000.00', available: '50000.00' });
  });

  it('installments on closed statements: the statements stay as printed and are credited; the card is back to before', async () => {
    const c = await card('statement');
    const before = await state(c);
    const id = await plan(c);
    const cardOf = async () => (await ctx.get(`/api/credit-cards/${c}?date=${T}`)).body.data;
    const printed = (await cardOf()).statements.map((s: { id: number; balance: string }) => [s.id, s.balance]);
    expect(printed.length).toBeGreaterThan(0);
    const billed = (await lines(id)).filter((l) => l.statementId !== null);
    expect(billed.length).toBeGreaterThan(0);
    const p = await preview(id);
    expect(p.canDelete).toBe(true);
    expect(p.statementCredits.reduce((t: number, x: { amount: string }) => t + Number(x.amount), 0)).toBe(billed.reduce((t, l) => t + Number(l.amount), 0));
    const res = await del(id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(Number(res.body.data.creditedTotal)).toBe(billed.reduce((t, l) => t + Number(l.amount), 0));
    expect(await state(c)).toEqual(before);
    await gone(id);
    const after = await cardOf();
    // Printed balances never change; each credited statement owes nothing more.
    expect(after.statements.map((s: { id: number; balance: string }) => [s.id, s.balance])).toEqual(printed);
    for (const s of after.statements) expect(Number(s.credited)).toBe(Number(s.balance));
    const st = (await ctx.get(`/api/credit-cards/${c}/statements/${after.statements[0].id}?date=${T}`)).body.data;
    expect(st.credits).toEqual([expect.objectContaining({ kind: 'purchase_deleted', amount: after.statements[0].balance, description: expect.stringContaining('ثلاجة') })]);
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

  it("a payment whose own reversal is refused blocks the deletion, and nothing changes", async () => {
    const c = await card();
    const id = await plan(c);
    // Paid from another card whose statement is closed: that card's reversal refuses it.
    const payer = (
      await ctx.post('/api/credit-cards', { name: 'بطاقة الدفع', creditLimit: '20000', repaymentMode: 'statement', statementClosingDay: 20, dueRule: 'days_after_close', paymentDueDays: 15, openingDate: '2025-01-01' })
    ).body.data;
    expect((await line((await lines(id))[0]!.id, 'pay', { method: 'wallet', fromWalletId: payer.walletId, date: '2026-09-10' })).status).toBe(201);
    await enteredOnTheirDates(ctx);
    await ctx.get(`/api/credit-cards/${payer.id}?date=${T}`); // closes the paying card's statement of 20 September
    const before = await state(c);
    const p = await preview(id);
    expect(p.canDelete).toBe(false);
    expect(p.blockers.join(' ')).toContain('كشف حساب مغلق');
    const res = await del(id);
    expect(res.status).toBe(422);
    expect(res.body.error.rule).toBe('LINKED_RECORD');
    expect(await state(c)).toEqual(before);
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
    expect([a.status, b.status].sort()).toEqual([200, 404]);
    const again = await del(id);
    expect(again.status).toBe(404);
    expect(await state(c)).toEqual(before);
    expect(await n('SELECT count(*)::int AS n FROM credit_card_repayment_reversals')).toBe(1);
    expect((await ctx.get(`/api/credit-cards/installments/${id}/delete-preview?date=${T}`)).status).toBe(404);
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

  it('history: the plan is deleted; the card keeps the payment reversal with the reason and audit_log keeps the rows; the reason is required', async () => {
    const c = await card();
    const id = await plan(c);
    await line((await lines(id))[0]!.id, 'pay', { method: 'wallet', fromWalletId: bank, date: '2026-10-05' });
    expect((await ctx.post(`/api/credit-cards/installments/${id}/delete?date=${T}`, { reason: '' })).status).toBe(400);
    expect((await detail(id)).status).toBe('active');
    expect((await del(id, 'أُرجعت للمتجر')).status).toBe(200);
    await gone(id);
    expect((await ctx.get(`/api/credit-cards/${c}?date=${T}`)).body.data.reversedPayments).toEqual([
      expect.objectContaining({ amount: '2000.00', reason: 'حذف عملية الشراء: أُرجعت للمتجر' }),
    ]);
    expect(await n(`SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'credit_card_installment_plans' AND action = 'DELETE'`)).toBe(1);
    expect(await n(`SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'credit_card_installments' AND action = 'DELETE'`)).toBe(3);
  });
});
