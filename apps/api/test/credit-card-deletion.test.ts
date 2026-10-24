/**
 * Deleting a credit card:
 * - a card with no records is removed with its wallet;
 * - a card with history (purchases, payments, statements, installment plans)
 *   leaves the card list but keeps every record: expenses, transfers,
 *   statements and schedules are untouched, so balances, the dashboard and
 *   reports don't move;
 * - while it still owes, the debt keeps counting (totals, calendar, salary
 *   plan, reminders) and can be paid; nothing new can be spent on it from any
 *   screen;
 * - one deletion only (a repeat is refused), edits refused until restored,
 *   restore brings it back as it was, and another account can do none of it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cardNotifications } from '../src/services/credit-card.service';
import { type TestContext, balanceOf, count, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let bank: number;
let food: number;

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '100000.00', '2025-01-01');
  food = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
});
afterEach(() => ctx.close());

const TODAY = '2026-10-25';
const purchaseMode = (extra: Record<string, unknown> = {}) => ({ name: 'بطاقة أ', issuer: 'بنك مصر', creditLimit: '30000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2025-01-01', ...extra });
const statementMode = (extra: Record<string, unknown> = {}) => ({
  name: 'بطاقة ب',
  creditLimit: '80000',
  repaymentMode: 'statement',
  statementClosingDay: 20,
  dueRule: 'days_after_close',
  paymentDueDays: 15,
  openingDate: '2025-01-01',
  ...extra,
});
const create = async (body: Record<string, unknown>) => {
  const res = await ctx.post('/api/credit-cards', body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
};
const card = async (id: number) => (await ctx.get(`/api/credit-cards/${id}?date=${TODAY}`)).body.data;
const overview = async () => (await ctx.get(`/api/credit-cards?date=${TODAY}`)).body.data;
const buy = (id: number, amount: string, date: string) => ctx.post(`/api/credit-cards/${id}/purchases?date=${TODAY}`, { date, amount, categoryId: food, description: 'مشتريات' });
const repay = (id: number, amount: string, date: string) => ctx.post(`/api/credit-cards/${id}/repayments?date=${TODAY}`, { fromWalletId: bank, date, amount });
const preview = (id: number) => ctx.get(`/api/credit-cards/${id}/delete-preview?date=${TODAY}`);
const remove = (id: number) => ctx.del(`/api/credit-cards/${id}?date=${TODAY}`);
const plan = async (cardId: number) => {
  const res = await ctx.post(`/api/credit-cards/${cardId}/installments?date=${TODAY}`, {
    description: 'ثلاجة',
    amount: '6000',
    date: '2026-10-10',
    categoryId: food,
    count: 3,
    firstDueDate: '2026-11-10',
    method: 'interest_free',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
};
/** Everything a deletion must leave exactly as it was. */
const ledger = async (walletId: number) => ({
  expenses: await count(ctx, 'expense_transactions'),
  transfers: await count(ctx, 'wallet_transfers'),
  statements: await count(ctx, 'credit_card_statements'),
  plans: await count(ctx, 'credit_card_installment_plans'),
  lines: await count(ctx, 'credit_card_installments'),
  bank: await balanceOf(ctx, bank),
  cardWallet: await balanceOf(ctx, walletId),
  dashboard: (await ctx.get('/api/dashboard?year=2026&month=10')).body.data.kpis,
  monthly: (await ctx.get('/api/reports/monthly?year=2026&month=10')).status === 200 ? (await ctx.get('/api/reports/monthly?year=2026&month=10')).body.data.totals : null,
});

describe('a card without any record', () => {
  it('is removed for good, with its wallet', async () => {
    const a = await create(purchaseMode());
    expect((await preview(a.id)).body.data).toMatchObject({ mode: 'remove', hasBalance: false, purchases: 0, payments: 0, statements: 0, activePlans: 0 });
    const res = await remove(a.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toEqual({ mode: 'remove', status: null });
    expect((await ctx.get(`/api/credit-cards/${a.id}`)).status).toBe(404);
    expect((await ctx.get('/api/wallets')).body.data.some((w: { id: number }) => w.id === a.walletId)).toBe(false);
    expect((await remove(a.id)).status).toBe(404);
  });
});

describe('a card with history and nothing owed', () => {
  it('leaves the card list, is archived with its wallet, and keeps every purchase, payment and figure', async () => {
    const a = await create(purchaseMode());
    expect((await buy(a.id, '1500', '2026-10-01')).status).toBe(201);
    expect((await repay(a.id, '1500', '2026-10-05')).status).toBe(201);
    const before = await ledger(a.walletId);
    const detailBefore = await card(a.id);

    expect((await preview(a.id)).body.data).toMatchObject({ mode: 'keep_history', hasBalance: false, outstanding: '0.00', purchases: 1, payments: 1 });
    const res = await remove(a.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toEqual({ mode: 'keep_history', status: 'archived' });

    expect(await ledger(a.walletId)).toEqual(before);
    const o = await overview();
    expect(o.cards).toEqual([]);
    expect(o.deletedCards.map((c: { id: number }) => c.id)).toEqual([a.id]);
    expect(o.totals).toMatchObject({ limit: '0.00', outstanding: '0.00', cards: 0 });
    // Still readable: same purchases and payments, marked deleted.
    const after = await card(a.id);
    expect(after.deletedAt).not.toBeNull();
    expect(after.status).toBe('archived');
    expect(after.charges).toEqual(detailBefore.charges);
    expect(after.credits).toEqual(detailBefore.credits);
    expect((await ctx.get('/api/wallets')).body.data.find((w: { id: number }) => w.id === a.walletId).status).toBe('archived');
  });
});

describe('a card that still owes (purchases, installments, closed statements, payments)', () => {
  it('keeps the debt counted and payable everywhere, changes no record, and takes no new spending', async () => {
    await ctx.put('/api/salary/schedule', { frequency: 'monthly', anchorDate: '2025-01-01', amountSource: 'per_payment', slots: [{ day: 1, amount: '20000' }] });
    const b = await create(statementMode());
    expect((await buy(b.id, '4000', '2026-09-10')).status).toBe(201);
    expect((await buy(b.id, '1000', '2026-10-01')).status).toBe(201);
    await plan(b.id);
    expect((await repay(b.id, '1000', '2026-10-05')).status).toBe(201);
    const detail = await card(b.id);
    expect(detail.statements.length).toBeGreaterThan(0);
    const owed = detail.figures.outstanding;
    expect(Number(owed)).toBeGreaterThan(0);
    const before = await ledger(b.walletId);
    const totalsBefore = (await overview()).totals;
    const calendarBefore = (await overview()).calendar;

    const p = (await preview(b.id)).body.data;
    expect(p).toMatchObject({ mode: 'keep_history', hasBalance: true, outstanding: owed, activePlans: 1, payments: 1 });
    expect(p.purchases).toBeGreaterThanOrEqual(3);
    expect(p.statements).toBe(detail.statements.length);
    expect(Number(p.scheduledInstallments)).toBeGreaterThan(0);

    const res = await remove(b.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toEqual({ mode: 'keep_history', status: 'disabled' });

    // No record changed: same expenses, transfers, statements, schedules, balances, dashboard and report.
    expect(await ledger(b.walletId)).toEqual(before);
    const o = await overview();
    expect(o.cards).toEqual([]);
    expect(o.deletedCards[0]).toMatchObject({ id: b.id, status: 'disabled' });
    expect(o.deletedCards[0].figures.outstanding).toBe(owed);
    // The debt still counts; its limit no longer offers credit.
    expect(o.totals).toMatchObject({ outstanding: totalsBefore.outstanding, dueNow: totalsBefore.dueNow, overdue: totalsBefore.overdue, limit: '0.00', available: '0.00', cards: 0 });
    expect(o.calendar).toEqual(calendarBefore);
    // The card's wallet stays active, so the dashboard keeps the debt in the wallet total.
    expect((await ctx.get('/api/wallets')).body.data.find((w: { id: number }) => w.id === b.walletId).status).toBe('active');
    // Salary plan still sets money aside for it.
    const salary = (await ctx.get('/api/salary/plan?year=2026&month=11&date=2026-10-25')).body.data;
    expect(JSON.stringify(salary)).toContain(`"cardId":${b.id}`);
    // Due reminders continue; no utilization nudges for a deleted card.
    const notes = await cardNotifications(ctx.db, '2026-11-08');
    expect(notes.some((n) => n.type === 'credit_card_utilization' && n.metadata?.cardId === b.id)).toBe(false);

    // Nothing new on it — from the card or any other screen.
    expect((await buy(b.id, '10', '2026-10-25')).status).toBe(422);
    expect((await ctx.post(`/api/credit-cards/${b.id}/installments?date=${TODAY}`, { description: 'x', amount: '600', date: '2026-10-25', categoryId: food, count: 3, firstDueDate: '2026-11-25', method: 'interest_free' })).status).toBe(422);
    const elsewhere = await ctx.post('/api/expenses', { date: '2026-10-25', amount: '10', walletId: b.walletId, categoryId: food });
    expect(elsewhere.status).toBe(422);
    expect(elsewhere.body.error.message).toContain('محذوفة');
    expect((await ctx.post('/api/transfers', { fromWalletId: b.walletId, toWalletId: bank, date: '2026-10-25', amount: '10' })).status).toBe(422);
    expect((await ctx.put(`/api/credit-cards/${b.id}`, statementMode({ creditLimit: '90000' }))).status).toBe(422);
    expect((await ctx.post(`/api/credit-cards/${b.id}/status`, { status: 'active' })).status).toBe(422);

    // …but it can still be paid, from the card page or as a transfer into it.
    expect((await repay(b.id, '500', '2026-10-25')).status).toBe(201);
    expect((await ctx.post('/api/transfers', { fromWalletId: bank, toWalletId: b.walletId, date: '2026-10-25', amount: '100' })).status).toBe(201);
    expect((await card(b.id)).figures.outstanding).toBe((Number(owed) - 600).toFixed(2));
    // Its installment plan stays reachable.
    const plans = (await ctx.get(`/api/credit-cards/installments?cardId=${b.id}`)).body.data.plans;
    expect(plans).toHaveLength(1);
    expect((await ctx.get(`/api/credit-cards/installments/${plans[0].id}?date=${TODAY}`)).status).toBe(200);
  });
});

describe('one deletion, restore, and other accounts', () => {
  it('a repeat or simultaneous delete is refused once; restore brings the card back unchanged', async () => {
    const a = await create(purchaseMode());
    await buy(a.id, '700', '2026-10-01');
    const [r1, r2] = await Promise.all([remove(a.id), remove(a.id)]);
    expect([r1.status, r2.status].sort()).toEqual([200, 422]);
    expect((await remove(a.id)).body.error.message).toContain('محذوفة بالفعل');
    expect((await preview(a.id)).status).toBe(422);

    const restored = await ctx.post(`/api/credit-cards/${a.id}/restore?date=${TODAY}`, {});
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    expect(restored.body.data).toMatchObject({ id: a.id, status: 'active', deletedAt: null });
    expect(restored.body.data.figures.outstanding).toBe('700.00');
    expect((await overview()).cards.map((c: { id: number }) => c.id)).toEqual([a.id]);
    expect((await buy(a.id, '10', '2026-10-25')).status).toBe(201);
    expect((await ctx.post(`/api/credit-cards/${a.id}/restore`, {})).status).toBe(422);
  });

  it('another account can’t preview, delete or restore someone else’s card', async () => {
    const a = await create(purchaseMode());
    await buy(a.id, '500', '2026-10-01');
    const other = await ctx.registerUser('b.delete@example.com', testPhone());
    const as = (method: 'GET' | 'POST' | 'DELETE', url: string) => ctx.request(method, url, method === 'POST' ? {} : undefined, other.cookie);
    expect((await as('GET', `/api/credit-cards/${a.id}/delete-preview`)).status).toBe(404);
    expect((await as('DELETE', `/api/credit-cards/${a.id}`)).status).toBe(404);
    expect((await as('POST', `/api/credit-cards/${a.id}/restore`)).status).toBe(404);
    expect((await card(a.id))).toMatchObject({ deletedAt: null, status: 'active' });
    expect((await card(a.id)).figures.outstanding).toBe('500.00');
  });
});
