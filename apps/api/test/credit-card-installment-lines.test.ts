/**
 * One installment at a time: pay a chosen installment (even out of order),
 * refuse paying it twice, mark it unpaid (its payment reversed with the
 * card's own reversal, history kept), correct a payment (date, amount,
 * source), assign an existing payment, renumber — with the wallet, the
 * card's debt and its available credit consistent after each step, failed
 * steps changing nothing, and accounts kept apart. Illustrative amounts.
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

async function setup(mode: 'purchase_days' | 'statement' = 'purchase_days') {
  const card = (
    await ctx.post(
      '/api/credit-cards',
      mode === 'purchase_days'
        ? { name: 'بطاقة', creditLimit: '50000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2025-01-01' }
        : { name: 'بطاقة كشف', creditLimit: '50000', repaymentMode: 'statement', statementClosingDay: 20, dueRule: 'days_after_close', paymentDueDays: 15, openingDate: '2025-01-01' },
    )
  ).body.data;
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
  return { cardId: card.id as number, planId: res.body.data.plan.id as number };
}
const plan = async (id: number) => (await ctx.get(`/api/credit-cards/installments/${id}?date=${T}`)).body.data;
const lines = async (id: number): Promise<InstallmentLine[]> => (await plan(id)).lines.filter((l: InstallmentLine) => !l.superseded);
const figures = async (cardId: number) => (await ctx.get(`/api/credit-cards/${cardId}?date=${T}`)).body.data.figures;
const line = (id: number, action: string, body: Record<string, unknown> = {}) => ctx.post(`/api/credit-cards/installment-lines/${id}/${action}?date=${T}`, body);
const state = async (cardId: number, planId: number) => ({
  lines: (await lines(planId)).map((l) => [l.number, l.paid, l.remaining]),
  figures: (({ outstanding, available }) => ({ outstanding, available }))(await figures(cardId)),
  bank: await balanceOf(ctx, bank),
  cash: await balanceOf(ctx, cash),
  transfers: (await ctx.rawDb.query('SELECT count(*)::int AS n FROM wallet_transfers')).rows[0],
});

describe('paying one installment', () => {
  it('pays the chosen installment — even the 3rd before the 1st — once; card, wallet and limit move exactly once', async () => {
    const { cardId, planId } = await setup();
    const [, , third] = await lines(planId);
    const res = await line(third!.id, 'pay', { fromWalletId: bank, date: '2026-10-10' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((await lines(planId)).map((l) => [l.number, l.paid, l.remaining])).toEqual([
      [1, '0.00', '2000.00'],
      [2, '0.00', '2000.00'],
      [3, '2000.00', '0.00'],
    ]);
    expect(await balanceOf(ctx, bank)).toBe('98000.00');
    expect(await figures(cardId)).toMatchObject({ outstanding: '4000.00', available: '46000.00' });
    expect((await lines(planId))[2]!.payments).toEqual([expect.objectContaining({ amount: '2000.00', fromWalletId: bank, date: '2026-10-10' })]);
    // Twice: refused, nothing moves.
    const before = await state(cardId, planId);
    const again = await line(third!.id, 'pay', { fromWalletId: bank, date: '2026-10-11' });
    expect(again.status).toBe(409);
    expect(again.body.error.rule).toBe('DUPLICATE');
    expect(await state(cardId, planId)).toEqual(before);
  });

  it('a general card payment still goes oldest due first; a partial payment of a line; amount above the line refused', async () => {
    const { cardId, planId } = await setup();
    const [first, second] = await lines(planId);
    expect((await ctx.post(`/api/credit-cards/${cardId}/repayments?date=${T}`, { fromWalletId: bank, date: '2026-10-05', amount: '2000' })).status).toBe(201);
    expect((await lines(planId))[0]).toMatchObject({ paid: '2000.00', remaining: '0.00', payments: [] });
    expect((await line(second!.id, 'pay', { fromWalletId: cash, date: '2026-10-06', amount: '500' })).status).toBe(201);
    expect((await lines(planId))[1]).toMatchObject({ paid: '500.00', remaining: '1500.00' });
    const over = await line(second!.id, 'pay', { fromWalletId: cash, date: '2026-10-06', amount: '1500.01' });
    expect(over.status).toBe(422);
    expect((await line(first!.id, 'pay', { fromWalletId: bank, date: '2026-10-06' })).status).toBe(409);
    expect(await figures(cardId)).toMatchObject({ outstanding: '3500.00' });
  });

  it('a retried request pays once', async () => {
    const { cardId, planId } = await setup();
    const [first] = await lines(planId);
    const body = { fromWalletId: bank, date: '2026-10-10', requestId: randomUUID() };
    expect((await line(first!.id, 'pay', body)).status).toBe(201);
    expect((await line(first!.id, 'pay', body)).status).toBe(201);
    expect(await balanceOf(ctx, bank)).toBe('98000.00');
    expect(await figures(cardId)).toMatchObject({ outstanding: '4000.00' });
  });
});

describe('marking unpaid and correcting', () => {
  it('unpaid: its payment is reversed once — wallet, debt and credit restored; the payment stays in history with the reason', async () => {
    const { cardId, planId } = await setup();
    const [, second] = await lines(planId);
    const before = await state(cardId, planId);
    await line(second!.id, 'pay', { fromWalletId: bank, date: '2026-10-10' });
    const res = await line(second!.id, 'unpay', { reason: 'سُجّل بالخطأ' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const after = await state(cardId, planId);
    expect({ ...after, transfers: undefined }).toEqual({ ...before, transfers: undefined });
    const p = await plan(planId);
    expect(p.payments).toEqual([expect.objectContaining({ amount: '2000.00', reversalReason: 'سُجّل بالخطأ', lineId: null })]);
    expect(p.events.map((e: { kind: string }) => e.kind)).toEqual(expect.arrayContaining(['payment_assigned', 'payment_reversed']));
    // Not paid any more: unpaying again is refused.
    expect((await line(second!.id, 'unpay', { reason: 'مرة أخرى' })).status).toBe(422);
    expect((await line(second!.id, 'unpay', {})).status).toBe(400);
  });

  it('a line paid by a general payment cannot be unpaid blindly; assigning that payment first makes it possible', async () => {
    const { cardId, planId } = await setup();
    const [first, second] = await lines(planId);
    const pay = await ctx.post(`/api/credit-cards/${cardId}/repayments?date=${T}`, { fromWalletId: bank, date: '2026-10-05', amount: '2000' });
    const refused = await line(first!.id, 'unpay', { reason: 'تجربة' });
    expect(refused.status).toBe(422);
    expect(refused.body.error.rule).toBe('LINKED_RECORD');
    // Assign the general payment to installment 2: it now pays 2, and 1 is unpaid again — no money moved.
    const transferId = pay.body.data.transferId;
    expect((await line(second!.id, 'assign', { transferId })).status).toBe(200);
    expect((await lines(planId)).map((l) => [l.number, l.paid])).toEqual([
      [1, '0.00'],
      [2, '2000.00'],
      [3, '0.00'],
    ]);
    expect(await balanceOf(ctx, bank)).toBe('98000.00');
    // A payment larger than what is left of an installment cannot be assigned to it.
    const big = await ctx.post(`/api/credit-cards/${cardId}/repayments?date=${T}`, { fromWalletId: bank, date: '2026-10-06', amount: '2500' });
    expect((await line(first!.id, 'assign', { transferId: big.body.data.transferId })).status).toBe(422);
    expect((await line(second!.id, 'unpay', { reason: 'تجربة' })).status).toBe(200);
    expect(await balanceOf(ctx, bank)).toBe('97500.00');
  });

  it('correcting a payment: new date, amount and source in one step; refused corrections change nothing', async () => {
    const { cardId, planId } = await setup();
    const [first] = await lines(planId);
    await line(first!.id, 'pay', { fromWalletId: bank, date: '2026-10-10' });
    const t = (await lines(planId))[0]!.payments[0]!.id;
    const fix = await ctx.post(`/api/credit-cards/installment-lines/${first!.id}/payments/${t}/correct?date=${T}`, { reason: 'من الكاش وليس البنك', fromWalletId: cash, date: '2026-10-12', amount: '1500' });
    expect(fix.status, JSON.stringify(fix.body)).toBe(200);
    expect((await lines(planId))[0]).toMatchObject({ paid: '1500.00', remaining: '500.00', payments: [expect.objectContaining({ fromWalletId: cash, date: '2026-10-12', amount: '1500.00' })] });
    expect([await balanceOf(ctx, bank), await balanceOf(ctx, cash)]).toEqual(['100000.00', '3500.00']);
    expect(await figures(cardId)).toMatchObject({ outstanding: '4500.00', available: '45500.00' });
    // Above the installment, or more than the source holds: refused, the first correction stands.
    const before = await state(cardId, planId);
    const t2 = (await lines(planId))[0]!.payments[0]!.id;
    expect((await ctx.post(`/api/credit-cards/installment-lines/${first!.id}/payments/${t2}/correct?date=${T}`, { reason: 'x', fromWalletId: cash, date: '2026-10-12', amount: '2000.01' })).status).toBe(422);
    // The old payment is reversed before the new one fails (unknown wallet): the whole step rolls back.
    expect((await ctx.post(`/api/credit-cards/installment-lines/${first!.id}/payments/${t2}/correct?date=${T}`, { reason: 'x', fromWalletId: 999999, date: '2026-10-12', amount: '1500' })).status).toBeGreaterThanOrEqual(400);
    expect((await ctx.rawDb.query('SELECT count(*)::int AS n FROM credit_card_repayment_reversals')).rows[0]).toEqual({ n: 1 });
    expect(await state(cardId, planId)).toEqual(before);
    // A payment of another line is not this line's.
    expect((await ctx.post(`/api/credit-cards/installment-lines/${(await lines(planId))[1]!.id}/payments/${t2}/correct?date=${T}`, { reason: 'x', fromWalletId: cash, date: '2026-10-12', amount: '100' })).status).toBe(404);
  });
});

describe('installment numbers', () => {
  it('renumber: a free or held number (swapped), within the plan; due dates, amounts and payments stay', async () => {
    const { planId } = await setup();
    const [first, , third] = await lines(planId);
    await line(first!.id, 'pay', { fromWalletId: bank, date: '2026-10-10' });
    const res = await ctx.put(`/api/credit-cards/installment-lines/${first!.id}/number?date=${T}`, { number: 3 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const after = (await lines(planId)).sort((a, b) => a.id - b.id);
    expect(after.map((l) => [l.id, l.number, l.dueDate, l.amount, l.paid])).toEqual([
      [first!.id, 3, first!.dueDate, '2000.00', '2000.00'],
      [after[1]!.id, 2, after[1]!.dueDate, '2000.00', '0.00'],
      [third!.id, 1, third!.dueDate, '2000.00', '0.00'],
    ]);
    for (const n of [0, 4, 1.5, -1]) expect((await ctx.put(`/api/credit-cards/installment-lines/${first!.id}/number?date=${T}`, { number: n })).status, String(n)).toBeGreaterThanOrEqual(400);
    expect((await plan(planId)).events.some((e: { kind: string }) => e.kind === 'renumbered')).toBe(true);
    // Numbers stay unique per plan.
    const { rows } = await ctx.rawDb.query<{ n: number }>(`SELECT count(DISTINCT number)::int AS n FROM credit_card_installments WHERE plan_id = $1 AND status = 'scheduled'`, [planId]);
    expect(rows[0]!.n).toBe(3);
  });
});

describe('statement cards, rollback, isolation', () => {
  it('statement card: paying a billed installment directly reduces that statement; figures reconcile', async () => {
    const { cardId, planId } = await setup('statement');
    const ls = await lines(planId);
    const target = ls[1]!;
    expect((await line(target.id, 'pay', { fromWalletId: bank, date: '2026-10-10' })).status).toBe(201);
    expect((await lines(planId)).find((l) => l.id === target.id)).toMatchObject({ paid: '2000.00', remaining: '0.00' });
    expect(await figures(cardId)).toMatchObject({ outstanding: '4000.00' });
    const total = (await lines(planId)).reduce((s, l) => s + Number(l.remaining), 0);
    expect(total).toBe(4000);
  });

  it('a failed payment (unknown wallet, or the card itself) leaves nothing behind', async () => {
    const { cardId, planId } = await setup();
    const before = await state(cardId, planId);
    const first = (await lines(planId))[0]!.id;
    expect((await line(first, 'pay', { fromWalletId: 999999, date: '2026-10-10' })).status).toBeGreaterThanOrEqual(400);
    const cardWallet = (await ctx.get(`/api/credit-cards/${cardId}?date=${T}`)).body.data.walletId;
    expect((await line(first, 'pay', { fromWalletId: cardWallet, date: '2026-10-10' })).status).toBe(422);
    expect(await state(cardId, planId)).toEqual(before);
    expect((await ctx.rawDb.query('SELECT count(*)::int AS n FROM credit_card_installment_payments')).rows[0]).toEqual({ n: 0 });
  });

  it('another account cannot see, pay, unpay or renumber these installments', async () => {
    const { planId } = await setup();
    const [first] = await lines(planId);
    const other = await ctx.registerUser('lines.b@example.com', '01055500006');
    const theirWallet = (await ctx.request('POST', '/api/wallets', { name: 'محفظتهم', type: 'cash', openingBalance: '9000', openingDate: '2025-01-01' }, other.cookie)).body.data.id;
    expect((await ctx.request('POST', `/api/credit-cards/installment-lines/${first!.id}/pay?date=${T}`, { fromWalletId: theirWallet, date: '2026-10-10' }, other.cookie)).status).toBe(404);
    expect((await ctx.request('POST', `/api/credit-cards/installment-lines/${first!.id}/unpay?date=${T}`, { reason: 'x' }, other.cookie)).status).toBe(404);
    expect((await ctx.request('PUT', `/api/credit-cards/installment-lines/${first!.id}/number?date=${T}`, { number: 2 }, other.cookie)).status).toBe(404);
    expect((await lines(planId)).map((l) => [l.number, l.paid])).toEqual([
      [1, '0.00'],
      [2, '0.00'],
      [3, '0.00'],
    ]);
  });
});
