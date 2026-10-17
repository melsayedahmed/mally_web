/**
 * Installments and the card's limit: the purchase's principal uses the limit;
 * interest and administrative fees are owed (in the schedule and the
 * outstanding balance) but never use it. Example from the spec: limit 10,000,
 * purchase 4,000 repaid as 9,000 → used 4,000, available 6,000, owed 9,000.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, count, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let bank: number;
let food: number;
beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '100000.00', '2025-01-01');
  food = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
});
afterEach(() => ctx.close());

const TODAY = '2026-10-15';
const CARDS = {
  purchase_days: { repaymentMode: 'purchase_days', repaymentDays: 55 },
  statement: { repaymentMode: 'statement', statementClosingDay: 20, dueRule: 'days_after_close', paymentDueDays: 15 },
} as const;
const newCard = async (mode: keyof typeof CARDS, extra: Record<string, unknown> = {}) =>
  (await ctx.post('/api/credit-cards', { name: `بطاقة ${mode}`, creditLimit: '10000', openingDate: '2025-01-01', ...CARDS[mode], ...extra })).body.data;
/** 4,000 repaid as 9,000: 4,500 financing charge + 500 administrative fees over 10 months. */
const EXPENSIVE = { description: 'جهاز', amount: '4000', date: '2026-10-10', count: 10, firstDueDate: '2026-11-10', method: 'fixed_charge', financeCharge: '4500', fees: '500' };
const plan = async (cardId: number, body: Record<string, unknown> = EXPENSIVE, today = TODAY) => {
  const res = await ctx.post(`/api/credit-cards/${cardId}/installments?date=${today}`, { categoryId: food, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.plan;
};
const figures = async (id: number, today = TODAY) => (await ctx.get(`/api/credit-cards/${id}?date=${today}`)).body.data.figures;

describe('limit = principal; obligation = principal + interest + fees', () => {
  for (const mode of ['purchase_days', 'statement'] as const) {
    it(`${mode}: 10,000 limit, 4,000 purchase repaid as 9,000 → used 4,000, available 6,000, owed 9,000`, async () => {
      const c = await newCard(mode);
      const p = await plan(c.id);
      expect(p).toMatchObject({ purchaseAmount: '4000.00', totalInterest: '4500.00', totalFees: '500.00', totalPayable: '9000.00', remaining: '9000.00' });
      expect(await figures(c.id)).toMatchObject({ limit: '10000.00', limitUsed: '4000.00', available: '6000.00', outstanding: '9000.00', utilizationPercent: '40.00' });
      // The schedule keeps every interest and fee; the purchase is one expense, its costs their own.
      expect(p.lines.reduce((s: number, l: { amount: string }) => s + Number(l.amount), 0)).toBe(9000);
      expect(await count(ctx, 'expense_transactions')).toBe(3);
      // The card list shows the same figures as the card page.
      const list = (await ctx.get(`/api/credit-cards?date=${TODAY}`)).body.data;
      const listed = (Array.isArray(list) ? list : list.cards).find((x: { id: number }) => x.id === c.id);
      expect(listed.figures).toMatchObject({ limitUsed: '4000.00', available: '6000.00', outstanding: '9000.00' });
    });
  }

  it('no interest: used = owed = 4,000', async () => {
    const c = await newCard('statement');
    await plan(c.id, { ...EXPENSIVE, method: 'interest_free', financeCharge: undefined, fees: undefined });
    expect(await figures(c.id)).toMatchObject({ limitUsed: '4000.00', available: '6000.00', outstanding: '4000.00' });
  });

  it('several plans on one card add their principals only', async () => {
    const c = await newCard('statement');
    await plan(c.id);
    await plan(c.id, { description: 'هاتف', amount: '2000', date: '2026-10-11', count: 4, firstDueDate: '2026-11-10', method: 'interest_free' });
    expect(await figures(c.id)).toMatchObject({ limitUsed: '6000.00', available: '4000.00', outstanding: '11000.00' });
  });

  it('a plan is allowed when its principal fits, even if the total repayment exceeds the available credit; one whose principal does not is refused', async () => {
    const c = await newCard('statement', { creditLimit: '5000' });
    const preview = (await ctx.post(`/api/credit-cards/${c.id}/installments/preview?date=${TODAY}`, { categoryId: food, ...EXPENSIVE })).body.data;
    expect(preview).toMatchObject({ overLimit: false, available: '5000.00', availableAfter: '1000.00' });
    await plan(c.id);
    expect(await figures(c.id)).toMatchObject({ limitUsed: '4000.00', available: '1000.00', outstanding: '9000.00' });
    const over = await ctx.post(`/api/credit-cards/${c.id}/installments?date=${TODAY}`, { categoryId: food, ...EXPENSIVE, description: 'آخر', amount: '1500', date: '2026-10-12' });
    expect(over.status).toBe(422);
    expect(await count(ctx, 'expense_transactions')).toBe(3);
  });
});

describe('payments, partial payments, reversals and cancellation', () => {
  it('a payment covers interest and fees first; only principal paid frees the limit; the obligation always falls by the payment', async () => {
    const c = await newCard('purchase_days');
    const p = await plan(c.id);
    expect(p.lines[0]).toMatchObject({ principal: '400.00', interest: '450.00', fees: '500.00', amount: '1350.00' });
    const pay = (amount: string) => ctx.post(`/api/credit-cards/installments/${p.id}/pay?date=${TODAY}`, { fromWalletId: bank, date: TODAY, amount });
    // Partial: 500 pays interest and fees of the first installment, no principal yet.
    const r1 = await pay('500');
    expect(r1.status, JSON.stringify(r1.body)).toBe(201);
    expect(await figures(c.id)).toMatchObject({ outstanding: '8500.00', limitUsed: '4000.00', available: '6000.00' });
    // The rest of it: its 400 of principal is paid → 400 of limit back.
    expect((await pay('850')).status).toBe(201);
    expect(await figures(c.id)).toMatchObject({ outstanding: '7650.00', limitUsed: '3600.00', available: '6400.00' });

    // Reversing a repayment (deleting its transfer) puts the obligation and the limit use back.
    const { rows } = await ctx.rawDb.query<{ id: number }>(`SELECT id FROM wallet_transfers WHERE amount = 850 ORDER BY id DESC LIMIT 1`);
    const del = await ctx.del(`/api/transfers/${rows[0]!.id}`);
    expect([200, 204]).toContain(del.status);
    expect(await figures(c.id)).toMatchObject({ outstanding: '8500.00', limitUsed: '4000.00', available: '6000.00' });
  });

  it('cancelling a plan (a refund of the purchase) frees its limit and removes its obligation — no duplicate records', async () => {
    const c = await newCard('statement');
    const p = await plan(c.id);
    const res = await ctx.post(`/api/credit-cards/installments/${p.id}/cancel?date=${TODAY}`, { reason: 'تم إرجاع الجهاز' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await figures(c.id)).toMatchObject({ limitUsed: '0.00', available: '10000.00', outstanding: '0.00' });
    expect(await count(ctx, 'expense_transactions')).toBe(0);
    expect(await count(ctx, 'credit_card_installment_plans')).toBe(1);
  });
});
