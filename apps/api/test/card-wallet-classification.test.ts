/**
 * One rule for "is this a card": a wallet is a credit card's ledger only when a credit card record is linked to
 * it — never because its type is "card". Regression for P1·S1: a wallet kept as type "card" with no credit card
 * (here opening −20.00, balance 180.00) was counted in the net position
 * but left out of the cash-flow forecast and the low-balance alerts, refused as a funding source with a "credit
 * card" message, and never checked for funds. It is an ordinary wallet everywhere now; a real credit card keeps
 * every card rule (excluded from the forecast, its own limit instead of a balance check, no savings on it).
 */
import { today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet, idOf, insertLegacyCardWallet } from './helpers';

let ctx: TestContext;
let bank: number;
let legacy: number;
let card: { id: number; walletId: number };
const T = today();

async function ok<R = any>(p: Promise<{ status: number; body: any }>): Promise<R> {
  const res = await p;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data as R;
}
async function refused(p: Promise<{ status: number; body: any }>, message: RegExp) {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(422);
  expect(res.body.error.message).toMatch(message);
}

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '50000.00', '2026-01-01');
  // The legacy shape: type "card", no credit card, a negative opening balance (kept from before S3's rule).
  legacy = await insertLegacyCardWallet(ctx, 'بطاقة قديمة', '-20.00');
  const salary = await idOf(ctx, 'income_sources', 'مرتب');
  await ok(ctx.post('/api/income', { date: '2026-01-02', amount: '200.00', walletId: legacy, incomeSourceId: salary }));
  card = await ok(ctx.post('/api/credit-cards', { name: 'فيزا', creditLimit: '10000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2026-01-01' }));
  const food = await idOf(ctx, 'expense_categories', 'أكل');
  await ok(ctx.post('/api/expenses', { date: T, amount: '500.00', walletId: card.walletId, categoryId: food }));
});
afterEach(async () => ctx.close());

describe('a wallet of type "card" without a credit card is an ordinary wallet', () => {
  it('keeps its own figures: opening −20.00, balance 180.00 — nothing is rewritten', async () => {
    expect(await balanceOf(ctx, legacy)).toBe('180.00');
    const w = (await ok<{ id: number; type: string; openingBalance: string; isCreditCard: boolean }[]>(ctx.get('/api/wallets'))).find((x) => x.id === legacy)!;
    expect(w).toMatchObject({ type: 'card', openingBalance: '-20.00', isCreditCard: false });
  });

  it('forecast: starts from every wallet the net position counts (the legacy "card" wallet included, the credit card not)', async () => {
    const f = await ok<{ startBalance: string; wallets: { walletId: number; balance: string }[] }>(ctx.get('/api/insights/forecast'));
    const ids = f.wallets.map((w) => w.walletId);
    expect(ids).toContain(legacy);
    expect(ids).toContain(bank);
    expect(ids).not.toContain(card.walletId);
    expect(f.wallets.find((w) => w.walletId === legacy)!.balance).toBe('180.00');
    // The forecast's start is the same money the net position counts as wallets.
    const report = await ok<{ money: { totalWalletBalance: string; creditCardDebt: string } }>(
      ctx.get(`/api/reports/monthly?year=${T.slice(0, 4)}&month=${Number(T.slice(5, 7))}`),
    );
    const owned = (await ok<{ isCreditCard: boolean; currency: string; balance: { balance: string } }[]>(ctx.get('/api/wallets')))
      .filter((w) => !w.isCreditCard && w.currency === 'EGP')
      .reduce((s, w) => s + Number(w.balance.balance), 0);
    expect(f.startBalance).toBe(owned.toFixed(2));
    expect(f.startBalance).toBe(report.money.totalWalletBalance);
    expect(report.money.creditCardDebt).toBe('500.00');
  });

  it('low-balance alert (the user’s limit 1,000): raised for the legacy "card" wallet (180), never for the credit card', async () => {
    await ok(ctx.put('/api/insights/alert-settings', { lowBalanceEnabled: true, lowBalanceThreshold: '1000.00' }));
    const alerts = (await ok<{ alerts: { kind: string; params: { walletId: number } }[] }>(ctx.get('/api/insights/alerts'))).alerts;
    const low = alerts.filter((a) => a.kind === 'low_balance').map((a) => a.params.walletId);
    expect(low).toContain(legacy);
    expect(low).not.toContain(card.walletId);
    expect(low).not.toContain(bank);
  });

  it('funds checks: money leaving it must be there (as for any wallet), while the credit card keeps its own limit', async () => {
    // More than its 180.00: refused like any wallet (before, a "card" type skipped the check).
    await refused(ctx.post('/api/gold', { date: T, karat: 24, weightGrams: '1', purchasePrice: '1000', walletId: legacy }), /لا يكفي/);
    await ok(ctx.post('/api/gold', { date: T, karat: 24, weightGrams: '0.01', purchasePrice: '100', walletId: legacy }));
    expect(await balanceOf(ctx, legacy)).toBe('80.00');
    // The credit card is recognised by its link: its credit line, not a balance (its balance is already −500).
    await ok(ctx.post('/api/gold', { date: T, karat: 24, weightGrams: '0.1', purchasePrice: '1000', walletId: card.walletId }));
    expect(await balanceOf(ctx, card.walletId)).toBe('-1500.00');
  });

  it('life events: may hold an event’s savings; a credit card may not', async () => {
    await ctx.rawDb.query(`INSERT INTO user_plans (user_id, source, starts_at, ends_at) VALUES ($1, 'admin', now() - interval '1 day', now() + interval '30 days')`, [ctx.user.id]);
    const event = { name: 'الزواج', template: 'marriage', targetAmount: '120000', currency: 'EGP', targetDate: `${Number(T.slice(0, 4)) + 1}-12-01`, initialAmount: '0' };
    await ok(ctx.post('/api/life-events', { ...event, walletId: legacy }));
    await refused(ctx.post('/api/life-events', { ...event, name: 'السفر', walletId: card.walletId }), /بطاقة ائتمان/);
  });
});
