/**
 * Credit cards end to end: independent cards, purchase / repayment
 * accounting (one expense, no cash moved by a purchase, no expense for a
 * repayment), purchase-based and statement due dates, statements kept as
 * closed, allocation, idempotency, rollbacks, status rules, reminders,
 * salary planner projections and isolation between accounts.
 */
import { todayIn } from '@pfm/shared';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cardNotifications, creditCardReminders } from '../src/services/credit-card.service';
import { type TestContext, balanceOf, count, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let bank: number;
let food: number;
const TODAY = () => todayIn('Africa/Cairo');

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '100000.00', '2025-01-01');
  food = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
});
afterEach(() => ctx.close());

const purchaseMode = (extra: Record<string, unknown> = {}) => ({ name: 'بطاقة أ', issuer: 'بنك مصر', creditLimit: '30000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2025-01-01', ...extra });
const statementMode = (extra: Record<string, unknown> = {}) => ({
  name: 'بطاقة ب',
  creditLimit: '80000',
  repaymentMode: 'statement',
  statementClosingDay: 20,
  dueRule: 'days_after_close',
  paymentDueDays: 15,
  minPaymentType: 'percent',
  minPaymentValue: '5',
  openingDate: '2025-01-01',
  ...extra,
});
const create = async (body: Record<string, unknown>) => {
  const res = await ctx.post('/api/credit-cards', body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
};
const card = async (id: number, date?: string) => (await ctx.get(`/api/credit-cards/${id}${date ? `?date=${date}` : ''}`)).body.data;
const buy = (id: number, amount: string, date: string, extra: Record<string, unknown> = {}, today?: string) =>
  ctx.post(`/api/credit-cards/${id}/purchases${today ? `?date=${today}` : ''}`, { date, amount, categoryId: food, description: 'مشتريات', ...extra });
const repay = (id: number, amount: string, date: string, extra: Record<string, unknown> = {}) => ctx.post(`/api/credit-cards/${id}/repayments`, { fromWalletId: bank, date, amount, ...extra });

describe('multiple independent cards', () => {
  it('each card has its own settings, purchases, repayments, balance and available credit', async () => {
    const a = await create(purchaseMode());
    const b = await create(statementMode());
    const c = await create(purchaseMode({ name: 'بطاقة ج', creditLimit: '15000', repaymentDays: 45, reminderDays: [7, 0] }));
    expect(new Set([a.walletId, b.walletId, c.walletId]).size).toBe(3);

    // Changing A never changes B or C.
    expect((await ctx.put(`/api/credit-cards/${a.id}`, { ...purchaseMode({ creditLimit: '35000', repaymentDays: 50 }) })).status).toBe(200);
    expect(await card(b.id)).toMatchObject({ creditLimit: '80000.00', statementClosingDay: 20, paymentDueDays: 15 });
    expect(await card(c.id)).toMatchObject({ creditLimit: '15000.00', repaymentDays: 45, reminderDays: [7, 0] });

    expect((await buy(a.id, '5000', '2026-10-01')).status).toBe(201);
    expect((await card(a.id)).figures).toMatchObject({ outstanding: '5000.00', available: '30000.00', utilizationPercent: '14.29' });
    expect((await card(b.id)).figures).toMatchObject({ outstanding: '0.00', available: '80000.00' });
    expect((await card(c.id)).figures.outstanding).toBe('0.00');

    expect((await repay(a.id, '2000', '2026-10-05')).status).toBe(201);
    expect((await card(a.id)).figures.outstanding).toBe('3000.00');
    expect((await card(b.id)).figures.outstanding).toBe('0.00');

    const overview = (await ctx.get('/api/credit-cards')).body.data;
    expect(overview.cards).toHaveLength(3);
    expect(overview.totals).toMatchObject({ limit: '130000.00', outstanding: '3000.00', available: '127000.00', cards: 3 });
  });
});

describe('accounting', () => {
  it('a purchase is one expense and moves no cash; a repayment moves cash and is not an expense', async () => {
    const a = await create(purchaseMode());
    await buy(a.id, '2000', '2026-09-10');
    expect(await balanceOf(ctx, bank)).toBe('100000.00');
    expect(await balanceOf(ctx, a.walletId)).toBe('-2000.00');
    await repay(a.id, '2000', '2026-09-20');
    expect(await balanceOf(ctx, bank)).toBe('98000.00');
    expect(await balanceOf(ctx, a.walletId)).toBe('0.00');
    expect(await count(ctx, 'expense_transactions')).toBe(1);
    const sept = (await ctx.get('/api/dashboard?year=2026&month=9')).body.data;
    expect(sept.cashflow).toMatchObject({ totalExpenses: '2000.00', totalIncome: '0.00' });
    const budget = (await ctx.get('/api/budgets?year=2026&month=9')).body.data.lines.find((l: { categoryId: number }) => l.categoryId === food);
    expect(budget.actual).toBe('2000.00');
    // The credit limit is never money owned.
    const wallets = (await ctx.get('/api/wallets')).body.data;
    expect(wallets.find((w: { id: number }) => w.id === a.walletId).balance.balance).toBe('0.00');
  });

  it('a failed purchase or repayment leaves nothing behind', async () => {
    const a = await create(purchaseMode());
    expect((await buy(a.id, '100', '2026-10-01', { categoryId: 999999 })).status).toBeGreaterThanOrEqual(400);
    expect(await count(ctx, 'expense_transactions')).toBe(0);
    expect(await count(ctx, 'credit_card_charges')).toBe(0);
    await buy(a.id, '100', '2026-10-01');
    expect((await repay(a.id, '50', '2024-01-01')).status).toBe(422); // before the bank wallet's opening date
    expect(await count(ctx, 'wallet_transfers')).toBe(0);
    expect((await card(a.id)).figures.outstanding).toBe('100.00');
  });

  it('retries never duplicate a purchase or a repayment', async () => {
    const a = await create(purchaseMode());
    const pid = randomUUID();
    const [p1, p2] = [await buy(a.id, '700', '2026-10-01', { requestId: pid }), await buy(a.id, '700', '2026-10-01', { requestId: pid })];
    expect(p1.body.data.expenseId).toBe(p2.body.data.expenseId);
    const rid = randomUUID();
    const r1 = await repay(a.id, '300', '2026-10-02', { requestId: rid });
    const r2 = await repay(a.id, '300', '2026-10-02', { requestId: rid });
    expect(r1.body.data.transferId).toBe(r2.body.data.transferId);
    expect(await count(ctx, 'expense_transactions')).toBe(1);
    expect(await count(ctx, 'wallet_transfers')).toBe(1);
    expect((await card(a.id)).figures.outstanding).toBe('400.00');
  });

  it('limits and repayment rules', async () => {
    const a = await create(purchaseMode({ creditLimit: '1000' }));
    expect((await buy(a.id, '1000.01', '2026-10-01')).status).toBe(422);
    const warn = await create(purchaseMode({ name: 'تحذير', creditLimit: '1000', overLimitPolicy: 'warn' }));
    const over = await buy(warn.id, '1200', '2026-10-01');
    expect(over.status).toBe(201);
    expect(over.body.data.overLimit).toBe(true);
    expect((await card(warn.id)).figures).toMatchObject({ available: '0.00', overLimit: '200.00', utilizationPercent: '120.00' });
    expect((await repay(warn.id, '1300', '2026-10-02')).status).toBe(422); // more than owed
    expect((await repay(warn.id, '10', '2026-10-02', { fromWalletId: warn.walletId })).status).toBe(422); // not from itself
  });
});

describe('purchase-based due dates', () => {
  it('each purchase keeps its own due date when the card’s rule changes later', async () => {
    const a = await create(purchaseMode());
    await buy(a.id, '5000', '2026-10-10');
    await ctx.put(`/api/credit-cards/${a.id}`, purchaseMode({ repaymentDays: 30, purchaseDayCounts: true }));
    await buy(a.id, '1000', '2026-10-10');
    const d = await card(a.id, '2026-10-20');
    expect(d.charges.map((c: { amount: string; dueDate: string }) => [c.amount, c.dueDate]).sort()).toEqual([
      ['1000.00', '2026-11-08'],
      ['5000.00', '2026-12-04'],
    ]);
    expect(d.figures.nextDue).toEqual({ date: '2026-11-08', amount: '1000.00' });
    // A payment goes to the earliest due first.
    await repay(a.id, '1500', '2026-10-15');
    const after = await card(a.id, '2026-10-20');
    expect(after.obligations.map((o: { dueDate: string; remaining: string; status: string }) => [o.dueDate, o.remaining, o.status])).toEqual([
      ['2026-11-08', '0.00', 'paid'],
      ['2026-12-04', '4500.00', 'partial'],
    ]);
    // Overdue once the date passes.
    expect((await card(a.id, '2026-12-05')).figures).toMatchObject({ overdue: '4500.00', status: 'overdue' });
  });
});

describe('statements', () => {
  /** Record purchases as if they had been entered on their own dates (posting = purchase date). */
  const statementCard = async () => {
    const b = await create(statementMode());
    for (const [amount, date] of [
      ['1000', '2026-09-05'],
      ['2000', '2026-09-20'],
      ['500', '2026-09-21'],
    ] as const) {
      expect((await buy(b.id, amount, date, {}, '2026-09-01')).status).toBe(201);
    }
    await ctx.rawDb.query('UPDATE credit_card_charges SET posting_date = charge_date WHERE user_id = $1', [ctx.user.id]);
    return b;
  };

  it('purchases go to the right cycle; statements are generated once with their due date and minimum', async () => {
    const b = await statementCard();
    await card(b.id, '2026-10-25');
    const d = await card(b.id, '2026-10-25');
    expect(await count(ctx, 'credit_card_statements')).toBe(2);
    expect(d.statements.map((s: Record<string, unknown>) => [s.periodStart, s.periodEnd, s.dueDate, s.balance, s.minimumPayment, s.charges, s.status])).toEqual([
      ['2026-09-21', '2026-10-20', '2026-11-04', '500.00', '25.00', 1, 'upcoming'],
      ['2026-08-21', '2026-09-20', '2026-10-05', '3000.00', '150.00', 2, 'overdue'],
    ]);
    expect(d.figures).toMatchObject({ outstanding: '3500.00', overdue: '3000.00', unbilled: '0.00' });
    const st = (await ctx.get(`/api/credit-cards/${b.id}/statements/${d.statements[1].id}?date=2026-10-25`)).body.data;
    expect(st.items.map((i: { amount: string }) => i.amount).sort()).toEqual(['1000.00', '2000.00']);
  });

  it('partial and full payments update statements oldest first; a statement is paid only when covered', async () => {
    const b = await statementCard();
    await card(b.id, '2026-10-25');
    await repay(b.id, '2900', '2026-10-01');
    let d = await card(b.id, '2026-10-03');
    expect(d.statements.find((s: { periodEnd: string }) => s.periodEnd === '2026-09-20')).toMatchObject({ paid: '2900.00', remaining: '100.00', status: 'partial' });
    await repay(b.id, '300', '2026-10-02');
    d = await card(b.id, '2026-10-03');
    expect(d.statements.map((s: { status: string; remaining: string }) => [s.status, s.remaining])).toEqual([
      ['partial', '300.00'],
      ['paid', '0.00'],
    ]);
  });

  it('closed statements keep their figures; their purchases can’t be edited (deleting one from the card credits its statement); settings apply to new cycles only', async () => {
    const b = await statementCard();
    const before = (await card(b.id, '2026-10-25')).statements;
    const locked = (await card(b.id, '2026-10-25')).charges.find((c: { amount: string }) => c.amount === '2000.00');
    expect((await ctx.patch(`/api/expenses/${locked.sourceId}`, { amount: '1' })).status).toBe(422);
    // Only the card's own «حذف عملية الشراء نهائياً» may remove it (it credits the statement); the expenses screen can't.
    expect((await ctx.del(`/api/expenses/${locked.sourceId}`)).status).toBe(422);
    await ctx.put(`/api/credit-cards/${b.id}`, statementMode({ statementClosingDay: 5, paymentDueDays: 25 }));
    const after = (await card(b.id, '2026-10-25')).statements;
    expect(after.map((s: Record<string, unknown>) => [s.periodEnd, s.dueDate, s.balance])).toEqual(before.map((s: Record<string, unknown>) => [s.periodEnd, s.dueDate, s.balance]));
    const outstanding = Number((await card(b.id, '2026-10-25')).figures.outstanding);
    expect((await ctx.del(`/api/credit-cards/${b.id}/purchases/${locked.sourceId}?date=2026-10-25`)).status).toBe(200);
    const removed = await card(b.id, '2026-10-25');
    expect(removed.statements.map((s: Record<string, unknown>) => [s.periodEnd, s.balance])).toEqual(before.map((s: Record<string, unknown>) => [s.periodEnd, s.balance]));
    expect(removed.statements.reduce((t: number, s: { credited: string }) => t + Number(s.credited), 0)).toBe(2000);
    expect(Number(removed.figures.outstanding)).toBe(outstanding - 2000);
    expect(removed.charges.some((c: { sourceId: number }) => c.sourceId === locked.sourceId)).toBe(false);
    expect((await ctx.del(`/api/credit-cards/${b.id}/purchases/${locked.sourceId}?date=2026-10-25`)).status).toBe(404);
    // An unbilled purchase can be removed (expense and charge go together).
    await buy(b.id, '40', '2026-10-24', {}, '2026-10-25');
    const open = (await card(b.id, '2026-10-25')).charges.find((c: { amount: string }) => c.amount === '40.00');
    expect(open.locked).toBe(false);
    expect((await ctx.del(`/api/credit-cards/${b.id}/purchases/${open.sourceId}?date=2026-10-25`)).status).toBe(200);
    expect((await card(b.id, '2026-10-25')).figures.unbilled).toBe('0.00');
  });

  it('two cards never share statements', async () => {
    const b = await statementCard();
    const other = await create(statementMode({ name: 'بطاقة د' }));
    await card(b.id, '2026-10-25');
    await card(other.id, '2026-10-25');
    expect((await card(other.id, '2026-10-25')).statements).toEqual([]);
  });
});

describe('status', () => {
  it('disabled: no purchases, repayments still work; archive only when nothing is owed; repayment mode fixed while owing', async () => {
    const a = await create(purchaseMode());
    await buy(a.id, '500', '2026-10-01');
    expect((await ctx.put(`/api/credit-cards/${a.id}`, statementMode({ name: 'بطاقة أ' }))).status).toBe(422);
    expect((await ctx.post(`/api/credit-cards/${a.id}/status`, { status: 'archived' })).status).toBe(422);
    expect((await ctx.post(`/api/credit-cards/${a.id}/status`, { status: 'disabled' })).status).toBe(200);
    expect((await buy(a.id, '10', '2026-10-02')).status).toBe(422);
    expect((await repay(a.id, '500', '2026-10-03')).status).toBe(201);
    expect((await ctx.post(`/api/credit-cards/${a.id}/status`, { status: 'archived' })).status).toBe(200);
    expect((await ctx.get('/api/wallets')).body.data.find((w: { id: number }) => w.id === a.walletId).status).toBe('archived');
    expect((await ctx.del(`/api/credit-cards/${a.id}`)).body.data).toEqual({ mode: 'keep_history', status: 'archived' }); // history kept
    // The card's wallet is managed from the card.
    const b = await create(purchaseMode({ name: 'بطاقة جديدة' }));
    expect((await ctx.patch(`/api/wallets/${b.walletId}`, { status: 'inactive' })).status).toBe(422);
    expect((await ctx.del(`/api/credit-cards/${b.id}`)).body.data).toEqual({ mode: 'remove', status: null });
    expect((await ctx.get('/api/wallets')).body.data.some((w: { id: number }) => w.id === b.walletId)).toBe(false);
  });
});

describe('reminders', () => {
  it('per-card stages before and after the due date, each once; utilization thresholds', async () => {
    const a = await create(purchaseMode({ repaymentDays: 3, creditLimit: '1000', reminderDays: [3, -1] }));
    await buy(a.id, '900', TODAY());
    const notes = await cardNotifications(ctx.db, TODAY());
    expect(notes.map((n) => n.type).sort()).toEqual(['credit_card_due', 'credit_card_utilization']);
    expect(notes.find((n) => n.type === 'credit_card_utilization')!.title).toContain('85%');
    await creditCardReminders(ctx.rawDb, TODAY());
    await creditCardReminders(ctx.rawDb, TODAY());
    const { rows } = await ctx.rawDb.query<{ n: number }>("SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND type LIKE 'credit_card%'", [ctx.user.id]);
    expect(rows[0]!.n).toBe(2);
  });
});

describe('salary planner', () => {
  it('card payments appear between paydays as projections; nothing is deducted until a repayment is recorded', async () => {
    await ctx.put('/api/salary/schedule', { frequency: 'monthly', anchorDate: '2025-01-01', amountSource: 'per_payment', slots: [{ day: 1, amount: '20000' }] });
    const a = await create(purchaseMode({ repaymentDays: 20 }));
    await buy(a.id, '3000', '2026-10-01');
    const plan = (await ctx.get('/api/salary/plan?year=2026&month=10&date=2026-10-02')).body.data;
    const line = plan.payments[0].obligations.find((o: { source: string }) => o.source === 'credit_card');
    expect(line).toMatchObject({ name: 'بطاقة بطاقة أ', dueDate: '2026-10-21', amount: '3000.00', status: 'planned', cardId: a.id });
    expect(await balanceOf(ctx, bank)).toBe('100000.00');
  });
});

describe('isolation', () => {
  it('another account can’t see, buy on, repay or attach a wallet to someone else’s card', async () => {
    const a = await create(purchaseMode());
    await buy(a.id, '500', '2026-10-01');
    const b = await ctx.registerUser('b.cards@example.com', testPhone());
    const as = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => ctx.request(method, url, body, b.cookie);
    expect((await as('GET', '/api/credit-cards')).body.data.cards).toEqual([]);
    expect((await as('GET', `/api/credit-cards/${a.id}`)).status).toBe(404);
    expect((await as('POST', `/api/credit-cards/${a.id}/purchases`, { date: '2026-10-01', amount: '1', categoryId: food })).status).toBe(404);
    expect((await as('POST', `/api/credit-cards/${a.id}/repayments`, { fromWalletId: bank, date: '2026-10-01', amount: '1' })).status).toBe(404);
    expect((await as('PUT', `/api/credit-cards/${a.id}`, purchaseMode())).status).toBe(404);
    const own = (await as('POST', '/api/credit-cards', purchaseMode({ name: 'بطاقتي' }))).body.data;
    await as('POST', `/api/credit-cards/${own.id}/purchases`, { date: '2026-10-01', amount: '100', categoryId: (await as('GET', '/api/categories')).body.data[0].id });
    // A's bank wallet can't pay B's card.
    expect((await as('POST', `/api/credit-cards/${own.id}/repayments`, { fromWalletId: bank, date: '2026-10-02', amount: '50' })).status).toBe(422);
    expect((await card(a.id)).figures.outstanding).toBe('500.00');
    expect(await balanceOf(ctx, bank)).toBe('100000.00');
  });
});
