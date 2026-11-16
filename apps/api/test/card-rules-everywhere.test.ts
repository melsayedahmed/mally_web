/**
 * SEC-11 (AUD-02a/b): money out of a card's wallet from any screen follows the card's own rules,
 * as a purchase on the card page does — a paused card takes no new spending, and a "block" card
 * can't go over its limit. Money into the card (a repayment) is always accepted; a "warn" card
 * may go over; re-activating a paused card allows spending again.
 */
import { today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, createWallet, idOf } from './helpers';

let ctx: TestContext;
let cash: number;
let food: number;
const D = today();

beforeEach(async () => {
  ctx = await createTestContext();
  cash = await createWallet(ctx, 'Cash', '50000.00', '2026-01-01');
  food = await idOf(ctx, 'expense_categories', 'أكل');
});
afterEach(() => ctx.close());

async function card(extra: Record<string, unknown> = {}) {
  const res = await ctx.post('/api/credit-cards', { name: 'بطاقة', creditLimit: '1000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2026-01-01', ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data as { id: number; walletId: number };
}
const expense = (walletId: number, amount: string) => ctx.post('/api/expenses', { date: D, amount, walletId, categoryId: food });
const withdraw = (walletId: number, amount: string) => ctx.post('/api/transfers', { date: D, amount, fromWalletId: walletId, toWalletId: cash });
const gold = (walletId: number, amount: string) => ctx.post('/api/gold', { date: D, weightGrams: '1', purchasePrice: amount, walletId });
const lend = (walletId: number, amount: string) => ctx.post('/api/loans', { date: D, borrowerName: 'أحمد', walletId, principal: amount });

describe('over-limit policy "block" applies on every screen', () => {
  it('expenses, transfers out, gold purchases and loans are refused above the available limit', async () => {
    const c = await card();
    expect((await expense(c.walletId, '600')).status).toBe(201);
    for (const res of [await expense(c.walletId, '500'), await withdraw(c.walletId, '500'), await gold(c.walletId, '500'), await lend(c.walletId, '500')]) {
      expect(res.status, JSON.stringify(res.body)).toBe(422);
      expect(res.body.error.message).toContain('الحد المتاح');
    }
    // Within what is left: accepted.
    expect((await expense(c.walletId, '400')).status).toBe(201);
  });

  it('editing an expense to a larger amount is checked; the same amount is not', async () => {
    const c = await card();
    const e = (await expense(c.walletId, '900')).body.data;
    expect((await ctx.patch(`/api/expenses/${e.id}`, { amount: '1200' })).status).toBe(422);
    expect((await ctx.patch(`/api/expenses/${e.id}`, { amount: '1000' })).status).toBe(200);
    expect((await ctx.patch(`/api/expenses/${e.id}`, { description: 'وصف' })).status).toBe(200);
  });

  it('a "warn" card may go over its limit', async () => {
    const c = await card({ overLimitPolicy: 'warn' });
    expect((await expense(c.walletId, '1500')).status).toBe(201);
  });
});

describe('a paused card takes no new spending from any screen', () => {
  it('refuses outflows, accepts repayments, and spends again once re-activated', async () => {
    const c = await card();
    expect((await expense(c.walletId, '100')).status).toBe(201);
    expect((await ctx.post(`/api/credit-cards/${c.id}/status`, { status: 'disabled' })).status).toBe(200);
    for (const res of [await expense(c.walletId, '10'), await withdraw(c.walletId, '10'), await gold(c.walletId, '10'), await lend(c.walletId, '10')]) {
      expect(res.status, JSON.stringify(res.body)).toBe(422);
      expect(res.body.error.message).toContain('موقوفة');
    }
    // Paying the card back is money in: always accepted.
    expect((await ctx.post('/api/transfers', { date: D, amount: '50', fromWalletId: cash, toWalletId: c.walletId })).status).toBe(201);
    expect((await ctx.post(`/api/credit-cards/${c.id}/status`, { status: 'active' })).status).toBe(200);
    expect((await expense(c.walletId, '10')).status).toBe(201);
  });
});
