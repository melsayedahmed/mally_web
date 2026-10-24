/**
 * Correcting installment purchases after the fact:
 * - a plan entered for an older purchase (its first installments already on
 *   closed statements) can be cancelled: the statements stay as printed and are
 *   credited, so the card's figures follow the removed expenses;
 * - one unpaid, unbilled installment's due date can be moved (billing date by
 *   the card's rule, never into a closed period); paid / billed ones can't;
 * - «التراجع عن تسجيل المقدم»: the down payment's own payments are reversed
 *   once, the down payment returns to the financed amount carried by the
 *   unbilled installments, the interest expense follows; a closed statement
 *   that billed it is credited. The purchase amount never changes.
 * Every case reconciles the card: outstanding = card expenses − payments.
 * Illustrative amounts.
 */
import type { InstallmentLine } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let bank: number;
let food: number;
const T = '2026-10-15';

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '100000.00', '2025-01-01');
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
    description: 'تلفزيون',
    amount: '6000',
    date: '2026-10-10',
    categoryId: food,
    count: 3,
    firstDueDate: '2026-11-01',
    method: 'interest_free',
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.plan.id as number;
}
const detail = async (id: number) => (await ctx.get(`/api/credit-cards/installments/${id}?date=${T}`)).body.data;
const lines = async (id: number): Promise<InstallmentLine[]> => (await detail(id)).lines.filter((l: InstallmentLine) => !l.superseded);
const cardOf = async (id: number) => (await ctx.get(`/api/credit-cards/${id}?date=${T}`)).body.data;
const n = async (sql: string) => (await ctx.rawDb.query<{ n: number }>(sql)).rows[0]!.n;
const sum = (xs: string[]) => xs.reduce((t, x) => t + Number(x), 0);
/** The card's ledger: outstanding = expenses on it − payments to it (credit balance when negative). */
async function reconciles(cardId: number) {
  const c = await cardOf(cardId);
  const { rows } = await ctx.rawDb.query<{ out: string; inn: string }>(
    `SELECT coalesce((SELECT sum(amount) FROM wallet_movements WHERE wallet_id = $1 AND kind IN ('expense', 'transfer_out')), 0)::text AS out,
            coalesce((SELECT sum(amount) FROM wallet_movements WHERE wallet_id = $1 AND kind IN ('transfer_in', 'card_external_payment', 'income')), 0)::text AS inn`,
    [c.walletId],
  );
  const owed = Number(rows[0]!.out) - Number(rows[0]!.inn);
  expect(Number(c.figures.outstanding) - Number(c.figures.creditBalance)).toBeCloseTo(owed, 2);
  return c;
}

describe('cancelling a plan entered for an older purchase', () => {
  it('installments already on closed statements: cancel is offered and works; the statements are credited, not rewritten', async () => {
    const c = await card('statement');
    const id = await plan(c, { date: '2026-05-01', firstDueDate: '2026-06-04', count: 12, amount: '12000' });
    const d = await detail(id);
    const billed = d.lines.filter((l: InstallmentLine) => l.statementId !== null);
    expect(billed.length).toBeGreaterThanOrEqual(4);
    expect(d).toMatchObject({ canCancel: true, cancelBlockedReason: null });
    const printed = (await cardOf(c)).statements.map((s: { id: number; balance: string }) => [s.id, s.balance]);
    const res = await ctx.post(`/api/credit-cards/installments/${id}/cancel?date=${T}`, { reason: 'أُلغي الشراء' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'cancelled', canCancel: false, cancelBlockedReason: 'الخطة ملغاة بالفعل.' });
    const after = await reconciles(c);
    expect(after.statements.map((s: { id: number; balance: string }) => [s.id, s.balance])).toEqual(printed);
    expect(sum(after.statements.map((s: { credited: string }) => s.credited))).toBe(sum(billed.map((l: InstallmentLine) => l.amount)));
    expect(after.figures).toMatchObject({ outstanding: '0.00', available: '50000.00' });
    // Repeating it changes nothing.
    expect((await ctx.post(`/api/credit-cards/installments/${id}/cancel?date=${T}`, { reason: 'مرة أخرى' })).status).toBe(422);
    expect(await n('SELECT count(*)::int AS n FROM credit_card_statement_credits')).toBe(new Set(billed.map((l: InstallmentLine) => l.statementId)).size);
  });

  it('a settled plan explains why there is nothing to cancel', async () => {
    const c = await card();
    const id = await plan(c);
    expect((await ctx.post(`/api/credit-cards/installments/${id}/settle?date=${T}`, { date: T })).status).toBe(200);
    expect(await detail(id)).toMatchObject({ canCancel: false, cancelBlockedReason: expect.stringContaining('سُددت الخطة مبكراً') });
  });

  it("another account can't cancel it", async () => {
    const c = await card('statement');
    const id = await plan(c, { date: '2026-05-01', firstDueDate: '2026-06-04' });
    const other = await ctx.registerUser('corr.b@example.com', testPhone());
    expect((await ctx.request('POST', `/api/credit-cards/installments/${id}/cancel?date=${T}`, { reason: 'x' }, other.cookie)).status).toBe(404);
    expect((await detail(id)).status).toBe('active');
  });
});

describe('moving one installment’s due date', () => {
  const move = (lineId: number, dueDate: string, cookie?: string) =>
    cookie
      ? ctx.request('PUT', `/api/credit-cards/installment-lines/${lineId}/due-date?date=${T}`, { dueDate }, cookie)
      : ctx.put(`/api/credit-cards/installment-lines/${lineId}/due-date?date=${T}`, { dueDate });

  it('an unpaid unbilled installment moves; the others, paid history, the card total and reminders follow the schedule', async () => {
    const c = await card();
    const id = await plan(c);
    const [first, second, third] = await lines(id);
    // The first is billed already (its billing date, a month before it is due, has passed): locked.
    expect([first, second, third].map((l) => l!.dueDateEditable)).toEqual([false, true, true]);
    const before = await cardOf(c);
    const res = await move(second!.id, '2027-01-15');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const moved = res.body.data.lines.find((l: InstallmentLine) => l.id === second!.id);
    expect(moved).toMatchObject({ dueDate: '2027-01-15', billingDate: '2026-12-15', amount: second!.amount });
    expect(res.body.data.lines.find((l: InstallmentLine) => l.id === third!.id)).toMatchObject({ dueDate: third!.dueDate });
    expect(res.body.data.events[0]).toMatchObject({ kind: 'edited', detail: { action: 'due_date_changed', lineId: second!.id, before: { dueDate: '2026-12-01' }, after: { dueDate: '2027-01-15' } } });
    const after = await reconciles(c);
    expect(after.figures.outstanding).toBe(before.figures.outstanding);
    expect(after.obligations.some((o: { dueDate: string }) => o.dueDate === '2027-01-15')).toBe(true);
    // The same date again is a no-op (no second event).
    expect((await move(second!.id, '2027-01-15')).status).toBe(200);
    expect((await detail(id)).events.filter((e: { detail: { action?: string } }) => e.detail.action === 'due_date_changed')).toHaveLength(1);
  });

  it('refused: a paid installment, a date not after today, another account; paid history keeps its dates', async () => {
    const c = await card();
    const id = await plan(c);
    const [first, second] = await lines(id);
    expect((await ctx.post(`/api/credit-cards/installment-lines/${first!.id}/pay?date=${T}`, { method: 'wallet', fromWalletId: bank, date: '2026-10-14' })).status).toBe(201);
    const paid = (await lines(id))[0]!;
    expect(paid.dueDateEditable).toBe(false);
    const r1 = await move(first!.id, '2027-02-01');
    expect(r1.status).toBe(422);
    expect(r1.body.error.message).toContain('عليه سداد');
    expect((await lines(id))[0]!).toMatchObject({ dueDate: paid.dueDate, payments: [expect.objectContaining({ date: '2026-10-14' })] });
    expect((await move(second!.id, T)).status).toBe(422);
    expect((await move(second!.id, 'not-a-date')).status).toBe(400);
    const other = await ctx.registerUser('due.b@example.com', testPhone());
    expect((await move(second!.id, '2027-03-01', other.cookie)).status).toBe(404);
    expect((await lines(id))[1]!.dueDate).toBe(second!.dueDate);
  });

  it('statement card: a billed installment is refused; an unbilled one moves to the statement of its new date', async () => {
    const c = await card('statement');
    const id = await plan(c, { date: '2026-08-01', firstDueDate: '2026-09-04', count: 6 });
    const ls = await lines(id);
    const billed = ls.find((l) => l.statementId !== null)!;
    const open = ls.find((l) => l.dueDateEditable)!;
    expect(billed.dueDateEditable).toBe(false);
    expect((await move(billed.id, '2027-05-04')).status).toBe(422);
    const res = await move(open.id, '2027-05-04');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.lines.find((l: InstallmentLine) => l.id === open.id)).toMatchObject({ billingDate: '2027-04-20', dueDate: '2027-05-05' });
    await reconciles(c);
  });
});

describe('undoing a recorded down payment', () => {
  const preview = async (id: number) => (await ctx.get(`/api/credit-cards/installments/${id}/down-payment-undo?date=${T}`)).body.data;
  const undo = (id: number, reason = 'المقدم دُفع نقداً') => ctx.post(`/api/credit-cards/installments/${id}/down-payment-undo?date=${T}`, { reason });

  it('paid from a wallet: the money goes back once, the down payment joins the financed amount, the card reconciles', async () => {
    const c = await card();
    const id = await plan(c, { downPayment: '1500', firstDueDate: '2026-12-01' });
    const dp = (await lines(id)).find((l) => l.kind === 'down_payment')!;
    expect((await ctx.post(`/api/credit-cards/installment-lines/${dp.id}/pay?date=${T}`, { method: 'wallet', fromWalletId: bank, date: '2026-10-12' })).status).toBe(201);
    expect(await balanceOf(ctx, bank)).toBe('98500.00');
    expect(await detail(id)).toMatchObject({ canUndoDownPayment: true, downPayment: '1500.00', financed: '4500.00' });
    const p = await preview(id);
    expect(p).toMatchObject({ canUndo: true, blockers: [], downPayment: '1500.00', openInstallments: 3, regularBefore: '1500.00', regularAfter: '2000.00', statementCredits: [] });
    expect(p.reversals).toEqual([expect.objectContaining({ method: 'wallet', amount: '1500.00', fromWalletName: 'البنك' })]);
    const res = await undo(id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ downPayment: '0.00', financed: '6000.00', purchaseAmount: '6000.00', canUndoDownPayment: false, paidTotal: '0.00', remaining: '6000.00' });
    const live = res.body.data.lines.filter((l: InstallmentLine) => !l.superseded);
    expect(live.every((l: InstallmentLine) => l.kind === 'installment')).toBe(true);
    expect(sum(live.map((l: InstallmentLine) => l.principal))).toBe(6000);
    expect(live.map((l: InstallmentLine) => l.amount)).toEqual(['2000.00', '2000.00', '2000.00']);
    expect(await balanceOf(ctx, bank)).toBe('100000.00');
    const after = await reconciles(c);
    expect(after.figures.outstanding).toBe('6000.00');
    expect(after.reversedPayments).toEqual([expect.objectContaining({ amount: '1500.00', reason: 'التراجع عن تسجيل المقدم: المقدم دُفع نقداً' })]);
    // Once only: a repeat finds no down payment and changes nothing.
    const again = await undo(id);
    expect(again.status).toBe(422);
    expect(await n('SELECT count(*)::int AS n FROM credit_card_repayment_reversals')).toBe(1);
    expect(await balanceOf(ctx, bank)).toBe('100000.00');
  });

  it('with interest: the interest expense follows the new schedule (principal + down payment)', async () => {
    const c = await card();
    const id = await plan(c, { downPayment: '1000', method: 'flat_rate', rate: '1', rateBasis: 'monthly', firstDueDate: '2026-12-01' });
    const p = await preview(id);
    // 1,000 more financed at 1% a month over the 3 remaining installments: 30 more interest.
    expect(Number(p.interestAfter) - Number(p.interestBefore)).toBeCloseTo(30, 2);
    expect((await undo(id)).status).toBe(200);
    const d = await detail(id);
    const interestExpense = await ctx.rawDb.query<{ amount: string }>(`SELECT e.amount FROM expense_transactions e JOIN credit_card_installment_plans p ON p.interest_expense_id = e.id WHERE p.id = ${id}`);
    expect(interestExpense.rows[0]!.amount).toBe(d.totalInterest);
    expect(d.totalInterest).toBe(p.interestAfter);
    await reconciles(c);
  });

  it('billed on a closed statement: that statement is credited (printed balance kept); the debt stays the purchase amount', async () => {
    const c = await card('statement');
    const id = await plan(c, { date: '2026-09-01', downPayment: '1000', firstDueDate: '2026-12-05' });
    const dp = (await lines(id)).find((l) => l.kind === 'down_payment')!;
    expect(dp.statementId).not.toBeNull();
    const printed = (await cardOf(c)).statements.map((s: { id: number; balance: string }) => [s.id, s.balance]);
    const p = await preview(id);
    expect(p.statementCredits).toEqual([expect.objectContaining({ statementId: dp.statementId, amount: '1000.00' })]);
    expect((await undo(id)).status).toBe(200);
    const after = await reconciles(c);
    expect(after.statements.map((s: { id: number; balance: string }) => [s.id, s.balance])).toEqual(printed);
    expect(after.statements.find((s: { id: number }) => s.id === dp.statementId)).toMatchObject({ credited: '1000.00' });
    expect(after.figures.outstanding).toBe('6000.00');
  });

  it('refused when there is no down payment or nothing unbilled to carry it; another account gets 404; a failure rolls back', async () => {
    const c = await card();
    const none = await plan(c);
    expect((await preview(none)).blockers).toContain('لا توجد دفعة مقدمة مسجلة على هذه الخطة');
    expect((await undo(none)).status).toBe(422);
    const id = await plan(c, { downPayment: '1500', description: 'غسالة', firstDueDate: '2026-12-01' });
    const other = await ctx.registerUser('dp.b@example.com', testPhone());
    expect((await ctx.request('POST', `/api/credit-cards/installments/${id}/down-payment-undo?date=${T}`, { reason: 'x' }, other.cookie)).status).toBe(404);
    expect((await ctx.post(`/api/credit-cards/installments/${id}/down-payment-undo?date=${T}`, { reason: '' })).status).toBe(400);
    // A failure part-way (the new lines refused underneath) leaves everything as it was.
    const before = { d: await detail(id), card: (await cardOf(c)).figures };
    await ctx.rawDb.query(`CREATE FUNCTION qa_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused for the test'; END $$`);
    await ctx.rawDb.query(`CREATE TRIGGER qa_refuse BEFORE INSERT ON credit_card_installments FOR EACH ROW EXECUTE FUNCTION qa_refuse()`);
    expect((await undo(id)).status).toBeGreaterThanOrEqual(400);
    await ctx.rawDb.query('DROP TRIGGER qa_refuse ON credit_card_installments');
    const after = await detail(id);
    expect([after.downPayment, after.lines.map((l: InstallmentLine) => [l.id, l.status, l.amount])]).toEqual([before.d.downPayment, before.d.lines.map((l: InstallmentLine) => [l.id, l.status, l.amount])]);
    expect((await cardOf(c)).figures).toEqual(before.card);
  });
});
