/**
 * «تسجيل السداد بدون التأثير على المحفظة»: an installment recorded as paid
 * without any wallet of the app. The installment and the card's debt are
 * paid (the card's own ledger), no money wallet moves, no transfer / income /
 * expense is created to simulate it; it is listed as its own method, can't be
 * paid twice, is reversed with history kept, and stays in its owner's
 * account. Wallet-funded payments keep working as before. Illustrative amounts.
 */
import type { InstallmentLine } from '@pfm/shared';
import { randomUUID } from 'node:crypto';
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

async function setup() {
  const card = (await ctx.post('/api/credit-cards', { name: 'بطاقة', creditLimit: '50000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2025-01-01' })).body.data;
  const res = await ctx.post(`/api/credit-cards/${card.id}/installments?date=${T}`, {
    description: 'ثلاجة',
    amount: '6000',
    date: '2026-09-01',
    categoryId: food,
    count: 3,
    firstDueDate: '2026-10-01',
    method: 'interest_free',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { cardId: card.id as number, cardWallet: card.walletId as number, planId: res.body.data.plan.id as number };
}
const plan = async (id: number) => (await ctx.get(`/api/credit-cards/installments/${id}?date=${T}`)).body.data;
const lines = async (id: number): Promise<InstallmentLine[]> => (await plan(id)).lines.filter((l: InstallmentLine) => !l.superseded);
const figures = async (cardId: number) => (await ctx.get(`/api/credit-cards/${cardId}?date=${T}`)).body.data.figures;
const line = (id: number, action: string, body: Record<string, unknown> = {}) => ctx.post(`/api/credit-cards/installment-lines/${id}/${action}?date=${T}`, body);
const count = async (table: string) => ((await ctx.rawDb.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]!.n);
/** Everything a payment could touch: lines, card figures, every money wallet, and the records that move money. */
const state = async (cardId: number, planId: number) => ({
  lines: (await lines(planId)).map((l) => [l.number, l.paid, l.remaining]),
  figures: (({ outstanding, available }) => ({ outstanding, available }))(await figures(cardId)),
  bank: await balanceOf(ctx, bank),
  cash: await balanceOf(ctx, cash),
  transfers: await count('wallet_transfers'),
  incomes: await count('income_transactions'),
  expenses: await count('expense_transactions'),
  payments: (await ctx.rawDb.query('SELECT method, amount, reversed_at IS NOT NULL AS reversed FROM credit_card_installment_payments ORDER BY id')).rows,
});

describe('paying without a wallet', () => {
  it('a wallet-funded payment still deducts the wallet once and is listed as a wallet payment', async () => {
    const { cardId, planId } = await setup();
    const [first] = await lines(planId);
    const res = await line(first!.id, 'pay', { method: 'wallet', fromWalletId: bank, date: '2026-10-10' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await balanceOf(ctx, bank)).toBe('98000.00');
    expect(await figures(cardId)).toMatchObject({ outstanding: '4000.00', available: '46000.00' });
    expect((await lines(planId))[0]!.payments).toEqual([expect.objectContaining({ method: 'wallet', fromWalletId: bank, amount: '2000.00', transferId: expect.any(Number) })]);
    // An older client (no method): a wallet payment, as before.
    expect((await line((await lines(planId))[1]!.id, 'pay', { fromWalletId: cash, date: '2026-10-10', amount: '500' })).status).toBe(201);
    expect(await balanceOf(ctx, cash)).toBe('4500.00');
  });

  it('marks the installment paid and lowers the card debt — no wallet changes, no transfer / income / expense created', async () => {
    const { cardId, cardWallet, planId } = await setup();
    const before = await state(cardId, planId);
    const cardBalance = await balanceOf(ctx, cardWallet);
    const [, second] = await lines(planId);
    const res = await line(second!.id, 'pay', { method: 'external', date: '2026-10-09', notes: 'من حساب خارج التطبيق' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const after = await state(cardId, planId);
    expect(after.lines).toEqual([
      [1, '0.00', '2000.00'],
      [2, '2000.00', '0.00'],
      [3, '0.00', '2000.00'],
    ]);
    // The card owes 2,000 less, exactly once.
    expect(after.figures).toEqual({ outstanding: '4000.00', available: '46000.00' });
    expect(before.figures).toEqual({ outstanding: '6000.00', available: '44000.00' });
    expect(await balanceOf(ctx, cardWallet)).toBe((Number(cardBalance) + 2000).toFixed(2));
    // No money wallet, and no record that moves money.
    expect([after.bank, after.cash]).toEqual([before.bank, before.cash]);
    expect([after.transfers, after.incomes, after.expenses]).toEqual([before.transfers, before.incomes, before.expenses]);
    // The only movement is the card's own, of its own kind.
    const moves = (await ctx.rawDb.query<{ kind: string; wallet_id: number; amount: string }>(`SELECT kind, wallet_id, amount FROM wallet_movements WHERE kind = 'card_external_payment'`)).rows;
    expect(moves).toEqual([{ kind: 'card_external_payment', wallet_id: cardWallet, amount: '2000.00' }]);
    // The installment shows how it was paid.
    expect((await lines(planId))[1]!.payments).toEqual([
      { id: expect.any(Number), method: 'external', transferId: null, date: '2026-10-09', amount: '2000.00', fromWalletId: null, fromWalletName: null, notes: 'من حساب خارج التطبيق' },
    ]);
    expect((await lines(planId))[1]!.status).toBe('paid');
  });

  it('cannot be paid twice: a second payment is refused, a retried request returns the first', async () => {
    const { cardId, planId } = await setup();
    const [first] = await lines(planId);
    const requestId = randomUUID();
    expect((await line(first!.id, 'pay', { method: 'external', date: '2026-10-09', requestId })).status).toBe(201);
    const once = await state(cardId, planId);
    const retry = await line(first!.id, 'pay', { method: 'external', date: '2026-10-09', requestId });
    expect(retry.status).toBe(201);
    expect(await state(cardId, planId)).toEqual(once);
    const twice = await line(first!.id, 'pay', { method: 'external', date: '2026-10-10' });
    expect(twice.status).toBe(409);
    expect(twice.body.error.rule).toBe('DUPLICATE');
    // Nor from a wallet once it is paid.
    expect((await line(first!.id, 'pay', { method: 'wallet', fromWalletId: bank, date: '2026-10-10' })).status).toBe(409);
    expect(await state(cardId, planId)).toEqual(once);
    expect(once.payments).toEqual([{ method: 'external', amount: '2000.00', reversed: false }]);
  });

  it('payment history and the plan history name the method; the card page lists it, not as a wallet repayment', async () => {
    const { cardId, planId } = await setup();
    const [first, second] = await lines(planId);
    await line(first!.id, 'pay', { method: 'external', date: '2026-10-09' });
    await line(second!.id, 'pay', { method: 'wallet', fromWalletId: bank, date: '2026-10-10' });
    const p = await plan(planId);
    expect(p.payments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: 'external', transferId: null, paymentId: expect.any(Number), fromWalletName: null, amount: '2000.00', lineId: first!.id, reversedAt: null }),
        expect.objectContaining({ method: 'wallet', transferId: expect.any(Number), fromWalletName: 'البنك', amount: '2000.00', lineId: second!.id }),
      ]),
    );
    const paid = p.events.filter((e: { kind: string; detail: { action?: string } }) => e.kind === 'payment_assigned' && e.detail.action === 'paid');
    expect(paid.map((e: { detail: { method: string } }) => e.detail.method).sort()).toEqual(['external', 'wallet']);
    const credits = (await ctx.get(`/api/credit-cards/${cardId}?date=${T}`)).body.data.credits;
    expect(credits).toEqual(
      expect.arrayContaining([expect.objectContaining({ movementKind: 'card_external_payment', isRepayment: false, canReverse: false, fromWalletName: null, amount: '2000.00' })]),
    );
  });
});

describe('validation, reversal and correction', () => {
  it('the method is enforced: a wallet needs one, no-wallet refuses one; refused requests change nothing', async () => {
    const { cardId, planId } = await setup();
    const [first] = await lines(planId);
    const before = await state(cardId, planId);
    const noWallet = await line(first!.id, 'pay', { method: 'wallet', date: '2026-10-09' });
    expect(noWallet.status).toBe(400);
    expect(noWallet.body.error.fields).toHaveProperty('fromWalletId');
    expect((await line(first!.id, 'pay', { method: 'external', fromWalletId: bank, date: '2026-10-09' })).status).toBe(400);
    expect((await line(first!.id, 'pay', { method: 'cash', date: '2026-10-09' })).status).toBe(400);
    // More than the installment, or before the card opened: refused.
    expect((await line(first!.id, 'pay', { method: 'external', date: '2026-10-09', amount: '2000.01' })).status).toBe(422);
    expect((await line(first!.id, 'pay', { method: 'external', date: '2024-12-31' })).status).toBe(422);
    expect(await state(cardId, planId)).toEqual(before);
  });

  it('marking unpaid reverses it once: the card owes it again, wallets untouched, the record kept with the reason', async () => {
    const { cardId, planId } = await setup();
    const before = await state(cardId, planId);
    const [first] = await lines(planId);
    await line(first!.id, 'pay', { method: 'external', date: '2026-10-09' });
    const res = await line(first!.id, 'unpay', { reason: 'سجلته بالخطأ' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const after = await state(cardId, planId);
    expect({ ...after, payments: [] }).toEqual({ ...before, payments: [] });
    expect(after.payments).toEqual([{ method: 'external', amount: '2000.00', reversed: true }]);
    expect((await ctx.rawDb.query('SELECT reversal_reason FROM credit_card_installment_payments')).rows).toEqual([{ reversal_reason: 'سجلته بالخطأ' }]);
    expect((await plan(planId)).payments).toEqual([expect.objectContaining({ method: 'external', reversedAt: expect.any(String), reversalReason: 'سجلته بالخطأ', lineId: null })]);
    // Again: nothing left to reverse.
    expect((await line(first!.id, 'unpay', { reason: 'x' })).status).toBe(422);
    // A reversed record is history: the database refuses to restore it.
    await expect(ctx.rawDb.query('UPDATE credit_card_installment_payments SET reversed_at = NULL, reversal_reason = NULL')).rejects.toThrow();
    expect(await state(cardId, planId)).toEqual(after);
  });

  it('a mixed installment: unpaid reverses the wallet part (money back once) and the no-wallet part', async () => {
    const { cardId, planId } = await setup();
    const before = await state(cardId, planId);
    const [first] = await lines(planId);
    await line(first!.id, 'pay', { method: 'wallet', fromWalletId: bank, date: '2026-10-09', amount: '500' });
    await line(first!.id, 'pay', { method: 'external', date: '2026-10-10' });
    expect((await lines(planId))[0]).toMatchObject({ paid: '2000.00', remaining: '0.00' });
    expect(await balanceOf(ctx, bank)).toBe('99500.00');
    expect((await line(first!.id, 'unpay', { reason: 'إعادة' })).status).toBe(200);
    const after = await state(cardId, planId);
    expect([after.lines, after.figures, after.bank, after.cash]).toEqual([before.lines, before.figures, before.bank, before.cash]);
    expect(await count('credit_card_repayment_reversals')).toBe(1);
  });

  it('correcting switches the method either way in one step; a failed correction rolls back completely', async () => {
    const { cardId, planId } = await setup();
    const [first] = await lines(planId);
    await line(first!.id, 'pay', { method: 'external', date: '2026-10-09' });
    const ext = (await lines(planId))[0]!.payments[0]!;
    // Failed (unknown wallet): the no-wallet payment is not reversed.
    const kept = await state(cardId, planId);
    const bad = await ctx.post(`/api/credit-cards/installment-lines/${first!.id}/payments/${ext.id}/correct?date=${T}`, { reason: 'x', method: 'wallet', fromWalletId: 999999, date: '2026-10-09', amount: '2000' });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(await state(cardId, planId)).toEqual(kept);
    // No-wallet → from the cash wallet.
    const toWallet = await ctx.post(`/api/credit-cards/installment-lines/${first!.id}/payments/${ext.id}/correct?date=${T}`, { reason: 'دُفع من الكاش', method: 'wallet', fromWalletId: cash, date: '2026-10-09', amount: '2000' });
    expect(toWallet.status, JSON.stringify(toWallet.body)).toBe(200);
    expect(await balanceOf(ctx, cash)).toBe('3000.00');
    expect(await figures(cardId)).toMatchObject({ outstanding: '4000.00' });
    const w = (await lines(planId))[0]!.payments;
    expect(w).toEqual([expect.objectContaining({ method: 'wallet', fromWalletId: cash, amount: '2000.00' })]);
    // From the wallet → no-wallet: the cash gets its money back once.
    const toExternal = await ctx.post(`/api/credit-cards/installment-lines/${first!.id}/payments/${w[0]!.id}/correct?date=${T}`, { reason: 'لم يُدفع من الكاش', method: 'external', date: '2026-10-11', amount: '1500' });
    expect(toExternal.status, JSON.stringify(toExternal.body)).toBe(200);
    expect(await balanceOf(ctx, cash)).toBe('5000.00');
    expect((await lines(planId))[0]).toMatchObject({ paid: '1500.00', remaining: '500.00', payments: [expect.objectContaining({ method: 'external', amount: '1500.00', date: '2026-10-11' })] });
    expect(await figures(cardId)).toMatchObject({ outstanding: '4500.00' });
    expect(await count('wallet_transfers')).toBe(0);
    expect((await ctx.rawDb.query('SELECT method, amount, reversed_at IS NOT NULL AS reversed FROM credit_card_installment_payments WHERE method = $1 ORDER BY id', ['external'])).rows).toEqual([
      { method: 'external', amount: '2000.00', reversed: true },
      { method: 'external', amount: '1500.00', reversed: false },
    ]);
  });

  it('existing flows keep working alongside: a general card payment and the card page reversal', async () => {
    const { cardId, planId } = await setup();
    const [first] = await lines(planId);
    await line(first!.id, 'pay', { method: 'external', date: '2026-10-09' });
    // A general repayment goes to the oldest due installment still owed (the 2nd).
    const rep = await ctx.post(`/api/credit-cards/${cardId}/repayments?date=${T}`, { fromWalletId: bank, date: '2026-10-10', amount: '2000' });
    expect(rep.status, JSON.stringify(rep.body)).toBe(201);
    expect((await lines(planId)).map((l) => l.paid)).toEqual(['2000.00', '2000.00', '0.00']);
    expect(await figures(cardId)).toMatchObject({ outstanding: '2000.00' });
    const rev = await ctx.post(`/api/credit-cards/${cardId}/repayments/${rep.body.data.transferId}/reverse?date=${T}`, { reason: 'خطأ' });
    expect(rev.status, JSON.stringify(rev.body)).toBe(200);
    expect(await balanceOf(ctx, bank)).toBe('100000.00');
    expect((await lines(planId)).map((l) => l.paid)).toEqual(['2000.00', '0.00', '0.00']);
  });
});

describe('isolation', () => {
  it('another account cannot pay, unpay, correct or see these payments', async () => {
    const { planId } = await setup();
    const [first] = await lines(planId);
    await line(first!.id, 'pay', { method: 'external', date: '2026-10-09' });
    const paymentId = (await lines(planId))[0]!.payments[0]!.id;
    const other = await ctx.registerUser('ext.b@example.com', '01055500007');
    const as = (method: Parameters<typeof ctx.request>[0], url: string, body?: unknown) => ctx.request(method, url, body, other.cookie);
    expect((await as('POST', `/api/credit-cards/installment-lines/${first!.id}/pay?date=${T}`, { method: 'external', date: '2026-10-09' })).status).toBe(404);
    expect((await as('POST', `/api/credit-cards/installment-lines/${first!.id}/unpay?date=${T}`, { reason: 'x' })).status).toBe(404);
    expect((await as('POST', `/api/credit-cards/installment-lines/${first!.id}/payments/${paymentId}/correct?date=${T}`, { reason: 'x', method: 'external', date: '2026-10-09', amount: '1' })).status).toBe(404);
    expect((await as('GET', `/api/credit-cards/installments/${planId}?date=${T}`)).status).toBe(404);
    // Their own ledger has nothing of it.
    const theirCards = (await as('GET', `/api/credit-cards?date=${T}`)).body.data;
    expect(JSON.stringify(theirCards)).not.toContain('ثلاجة');
    expect((await lines(planId))[0]).toMatchObject({ paid: '2000.00', payments: [expect.objectContaining({ method: 'external' })] });
  });
});
