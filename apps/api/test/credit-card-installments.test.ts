/**
 * Credit-card installment plans end to end: the purchase counted once on the
 * card's ledger, schedule tracking (payments allocated oldest first, partial,
 * overdue never auto-paid), duplicates, limit and outstanding reconciliation,
 * statement billing, rescheduling and early settlement without rewriting
 * history, cancellation, notices and isolation between accounts.
 */
import { type InstallmentLine, addDays } from '@pfm/shared';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cardNotifications, creditCardReminders } from '../src/services/credit-card.service';
import { type TestContext, balanceOf, count, createTestContext, createWallet, enteredOnTheirDates, testPhone } from './helpers';

let ctx: TestContext;
let bank: number;
let food: number;

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '100000.00', '2025-01-01');
  food = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
});
afterEach(() => ctx.close());

const purchaseCard = async (extra: Record<string, unknown> = {}) =>
  (await ctx.post('/api/credit-cards', { name: 'بطاقة أ', creditLimit: '50000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2025-01-01', ...extra })).body.data;
const statementCard = async (extra: Record<string, unknown> = {}) =>
  (
    await ctx.post('/api/credit-cards', {
      name: 'بطاقة ب',
      creditLimit: '80000',
      repaymentMode: 'statement',
      statementClosingDay: 20,
      dueRule: 'days_after_close',
      paymentDueDays: 15,
      openingDate: '2025-01-01',
      ...extra,
    })
  ).body.data;
const planBody = (extra: Record<string, unknown> = {}) => ({
  description: 'ثلاجة',
  amount: '6000',
  date: '2026-10-10',
  categoryId: food,
  count: 3,
  firstDueDate: '2026-11-10',
  method: 'interest_free',
  ...extra,
});
const createPlan = async (cardId: number, extra: Record<string, unknown> = {}, today = '2026-10-15') => {
  const res = await ctx.post(`/api/credit-cards/${cardId}/installments?date=${today}`, planBody(extra));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.plan;
};
const plan = async (id: number, today = '2026-10-15') => (await ctx.get(`/api/credit-cards/installments/${id}?date=${today}`)).body.data;
const card = async (id: number, today = '2026-10-15') => (await ctx.get(`/api/credit-cards/${id}?date=${today}`)).body.data;
const live = (p: { lines: InstallmentLine[] }): InstallmentLine[] => p.lines.filter((l) => !l.superseded);
const sum = (xs: string[]) => xs.reduce((a, b) => Math.round((a + Number(b)) * 100) / 100, 0);

describe('accounting', () => {
  it('the purchase is one expense on the card; installments decide when it is owed; nothing counted twice', async () => {
    const a = await purchaseCard();
    const p = await createPlan(a.id);
    expect(p).toMatchObject({ purchaseAmount: '6000.00', financed: '6000.00', totalPayable: '6000.00', remaining: '6000.00', installmentsTotal: 3, installmentsPaid: 0, status: 'active' });
    expect(live(p).map((l: { amount: string; dueDate: string; status: string }) => [l.amount, l.dueDate, l.status])).toEqual([
      ['2000.00', '2026-11-10', 'due'],
      ['2000.00', '2026-12-10', 'upcoming'],
      ['2000.00', '2027-01-10', 'upcoming'],
    ]);
    expect(await count(ctx, 'expense_transactions')).toBe(1);
    expect(await balanceOf(ctx, a.walletId)).toBe('-6000.00');
    expect(await balanceOf(ctx, bank)).toBe('100000.00');
    const budget = (await ctx.get('/api/budgets?year=2026&month=10')).body.data.lines.find((l: { categoryId: number }) => l.categoryId === food);
    expect(budget.actual).toBe('6000.00');

    const c = await card(a.id);
    // Outstanding = billed + future installments (never both the purchase and its installments).
    expect(c.figures).toMatchObject({ outstanding: '6000.00', dueTotal: '2000.00', scheduledInstallments: '4000.00', limitUsed: '6000.00', available: '44000.00', overdue: '0.00' });
    expect(c.charges[0]).toMatchObject({ amount: '6000.00', installmentPlanId: p.id, isPurchase: false });
    // The plan's expense is managed from the plan.
    expect((await ctx.patch(`/api/expenses/${c.charges[0].sourceId}`, { amount: '1' })).status).toBe(422);
    expect((await ctx.del(`/api/expenses/${c.charges[0].sourceId}`)).status).toBe(422);
    expect((await ctx.del(`/api/credit-cards/${a.id}/purchases/${c.charges[0].sourceId}`)).status).toBe(422);
  });

  it('interest and fees are separate expenses; the live schedule always equals the card ledger', async () => {
    const a = await purchaseCard();
    const p = await createPlan(a.id, { amount: '12000', downPayment: '2000', count: 12, method: 'reducing_balance', rate: '24', rateBasis: 'annual_nominal', fees: '150' });
    expect(p).toMatchObject({ downPayment: '2000.00', financed: '10000.00', totalFees: '150.00' });
    expect(Number(p.totalInterest)).toBeGreaterThan(0);
    expect(sum(live(p).map((l: { amount: string }) => l.amount))).toBe(Number(p.totalPayable));
    expect(await count(ctx, 'expense_transactions')).toBe(3);
    const costs = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'فوائد ورسوم التقسيط');
    expect(costs).toBeTruthy();
    expect(await balanceOf(ctx, a.walletId)).toBe(`-${p.totalPayable}`);
    expect(live(p)[0]).toMatchObject({ kind: 'down_payment', amount: '2000.00', dueDate: '2026-12-04' });
    expect(live(p)[1]).toMatchObject({ number: 1, fees: '150.00', interest: '200.00' });
  });

  it('preview = what is saved; the limit is enforced (block) and a "billed" plan uses only what is billed', async () => {
    const a = await purchaseCard({ creditLimit: '5000' });
    const preview = (await ctx.post(`/api/credit-cards/${a.id}/installments/preview?date=2026-10-15`, planBody())).body.data;
    expect(preview).toMatchObject({ overLimit: true, overLimitPolicy: 'block', available: '5000.00', availableAfter: '-1000.00' });
    expect(preview.preview).toMatchObject({ totalPayable: '6000.00', regularAmount: '2000.00', firstDueDate: '2026-11-10', finalDueDate: '2027-01-10' });
    expect((await ctx.post(`/api/credit-cards/${a.id}/installments?date=2026-10-15`, planBody())).status).toBe(422);
    expect(await count(ctx, 'expense_transactions')).toBe(0);
    const p = await createPlan(a.id, { limitImpact: 'billed' });
    expect(live(p).map((l: { amount: string }) => l.amount)).toEqual(['2000.00', '2000.00', '2000.00']);
    expect((await card(a.id)).figures).toMatchObject({ outstanding: '6000.00', limitUsed: '2000.00', available: '3000.00' });
  });

  it('a retried create (same requestId) returns the first plan', async () => {
    const a = await purchaseCard();
    const requestId = randomUUID();
    const first = await createPlan(a.id, { requestId });
    const again = await createPlan(a.id, { requestId });
    expect(again.id).toBe(first.id);
    expect(await count(ctx, 'expense_transactions')).toBe(1);
    expect(await count(ctx, 'credit_card_installment_plans')).toBe(1);
  });
});

describe('tracking payments', () => {
  it('pays chosen installments once; partial payments; overdue is never marked paid by its date', async () => {
    const a = await purchaseCard();
    const p = await createPlan(a.id);
    const [l1, l2] = live(p) as [InstallmentLine, InstallmentLine];
    // Overdue: nothing paid, the due date passed.
    expect(live(await plan(p.id, '2026-11-20'))[0]).toMatchObject({ status: 'overdue', paid: '0.00', remaining: '2000.00' });
    expect((await plan(p.id, '2026-11-20')).overdue).toBe('2000.00');

    const requestId = randomUUID();
    const pay = (body: Record<string, unknown>) => ctx.post(`/api/credit-cards/installments/${p.id}/pay?date=2026-10-20`, { fromWalletId: bank, date: '2026-10-20', ...body });
    const first = await pay({ lineIds: [l1.id], requestId });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const retry = await pay({ lineIds: [l1.id], requestId });
    expect(retry.body.data.transferId).toBe(first.body.data.transferId);
    expect(await balanceOf(ctx, bank)).toBe('98000.00');
    const after = first.body.data.plan;
    expect(live(after)[0]).toMatchObject({ status: 'paid', remaining: '0.00' });
    expect(after).toMatchObject({ installmentsPaid: 1, remaining: '4000.00', paidTotal: '2000.00' });
    // Paying a fully paid installment again is refused.
    expect((await pay({ lineIds: [l1.id] })).status).toBe(422);

    // Partial payment.
    expect((await pay({ amount: '500' })).status).toBe(201);
    expect(live(await plan(p.id, '2026-10-20'))[1]).toMatchObject({ id: l2.id, status: 'partial', paid: '500.00', remaining: '1500.00' });
    const c = await card(a.id, '2026-10-20');
    expect(c.figures).toMatchObject({ outstanding: '3500.00', available: '46500.00' });

    // Several at once.
    expect((await pay({ lineIds: live(await plan(p.id, '2026-10-20')).slice(1).map((l: { id: number }) => l.id) })).status).toBe(201);
    const done = await plan(p.id, '2026-10-20');
    expect(done).toMatchObject({ status: 'completed', remaining: '0.00', installmentsPaid: 3 });
    expect((await card(a.id, '2026-10-20')).figures.outstanding).toBe('0.00');
    expect(await balanceOf(ctx, bank)).toBe('94000.00');
    expect(await count(ctx, 'expense_transactions')).toBe(1);
  });

  it('card repayments are applied oldest due first — a plan line is covered after older purchases', async () => {
    const a = await purchaseCard();
    await ctx.post(`/api/credit-cards/${a.id}/purchases`, { date: '2026-09-01', amount: '300', categoryId: food });
    const p = await createPlan(a.id);
    await ctx.post(`/api/credit-cards/${a.id}/repayments`, { fromWalletId: bank, date: '2026-10-12', amount: '1000' });
    expect(live(await plan(p.id))[0]).toMatchObject({ paid: '700.00', remaining: '1300.00', status: 'partial' });
  });
});

describe('statements', () => {
  it('installments are billed on their own statements, reconciled with regular purchases; closed statements never change', async () => {
    const b = await statementCard();
    await ctx.post(`/api/credit-cards/${b.id}/purchases?date=2026-10-15`, { date: '2026-10-12', amount: '1000', categoryId: food });
    await enteredOnTheirDates(ctx);
    const p = await createPlan(b.id, { amount: '9000', firstDueDate: '2026-11-04' });
    expect(live(p).map((l: { billingDate: string; dueDate: string }) => [l.billingDate, l.dueDate])).toEqual([
      ['2026-10-20', '2026-11-04'],
      ['2026-11-20', '2026-12-05'],
      ['2026-12-20', '2027-01-04'],
    ]);
    const c = await card(b.id, '2026-10-25');
    expect(c.statements).toHaveLength(1);
    // One statement: the regular purchase + the first installment — not the whole 9000.
    expect(c.statements[0]).toMatchObject({ periodEnd: '2026-10-20', dueDate: '2026-11-04', balance: '4000.00', charges: 2 });
    const st = (await ctx.get(`/api/credit-cards/${b.id}/statements/${c.statements[0].id}?date=2026-10-25`)).body.data;
    expect(st.items.map((i: { amount: string }) => i.amount)).toEqual(['1000.00']);
    expect(st.installments).toMatchObject([{ planId: p.id, number: 1, count: 3, amount: '3000.00' }]);
    expect(sum([...st.items.map((i: { amount: string }) => i.amount), ...st.installments.map((i: { amount: string }) => i.amount)])).toBe(Number(st.balance));
    // Outstanding = statement + future installments.
    expect(c.figures).toMatchObject({ outstanding: '10000.00', dueTotal: '4000.00', scheduledInstallments: '6000.00', unbilled: '0.00' });
    const lines = live(await plan(p.id, '2026-10-25'));
    expect(lines[0]).toMatchObject({ statementId: c.statements[0].id, status: 'due', locked: true });

    // Paying the statement pays the installment billed on it.
    await ctx.post(`/api/credit-cards/${b.id}/repayments?date=2026-10-25`, { fromWalletId: bank, date: '2026-10-25', amount: '4000' });
    expect(live(await plan(p.id, '2026-10-25'))[0]).toMatchObject({ status: 'paid' });

    // Rescheduling and settlement leave the billed line and the closed statement as they were.
    expect((await ctx.post(`/api/credit-cards/installments/${p.id}/reschedule?date=2026-10-25`, { count: 4, firstDueDate: '2026-12-05', method: 'interest_free' })).status).toBe(200);
    const after = await card(b.id, '2026-10-25');
    expect(after.statements[0]).toMatchObject({ balance: '4000.00', charges: 2 });
    // A billed plan can be cancelled: its closed statement stays as printed and is credited with the billed installment.
    const cancelled = await ctx.post(`/api/credit-cards/installments/${p.id}/cancel?date=2026-10-25`, { reason: 'إرجاع' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect(cancelled.body.data).toMatchObject({ status: 'cancelled', cancelReason: 'إرجاع', canCancel: false });
    const final = await card(b.id, '2026-10-25');
    // Its live items: the regular purchase (the cancelled installment is listed as the credit).
    expect(final.statements[0]).toMatchObject({ balance: '4000.00', credited: '3000.00', charges: 1 });
    // Ledger: 1000 purchase − 4000 paid = 3000 in the card's favour.
    expect(final.figures).toMatchObject({ outstanding: '0.00', creditBalance: '3000.00', scheduledInstallments: '0.00' });
    const credited = (await ctx.get(`/api/credit-cards/${b.id}/statements/${final.statements[0].id}?date=2026-10-25`)).body.data;
    expect(credited.credits).toEqual([expect.objectContaining({ kind: 'plan_cancelled', amount: '3000.00' })]);
  });
});

describe('changes', () => {
  it('reschedule: only unbilled lines are replaced (kept as history); interest follows; ledger = live schedule', async () => {
    const a = await purchaseCard();
    const p = await createPlan(a.id, { amount: '12000', count: 6, method: 'flat_rate', rate: '1', rateBasis: 'monthly', firstDueDate: '2026-11-10' });
    expect(p.totalInterest).toBe('720.00');
    const res = await ctx.post(`/api/credit-cards/installments/${p.id}/reschedule?date=2026-10-15`, {
      count: 3,
      firstDueDate: '2026-12-10',
      method: 'interest_free',
      reason: 'اتفاق جديد مع البنك',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const r = res.body.data;
    // Line 1 (billed: owed from Oct 10) is kept; lines 2–6 replaced by 3 interest-free ones.
    expect(live(r).map((l: { number: number; amount: string }) => [l.number, l.amount])).toEqual([
      [1, '2120.00'],
      [2, '3333.33'],
      [3, '3333.33'],
      [4, '3333.34'],
    ]);
    expect(r.lines.filter((l: { superseded: boolean }) => l.superseded)).toHaveLength(5);
    expect(r).toMatchObject({ totalInterest: '120.00', totalPayable: '12120.00', count: 4 });
    expect(await balanceOf(ctx, a.walletId)).toBe('-12120.00');
    expect(r.events.map((e: { kind: string }) => e.kind)).toEqual(['rescheduled', 'created']);
    // Details only; amounts never change on edit.
    const edit = await ctx.put(`/api/credit-cards/installments/${p.id}?date=2026-10-15`, { description: 'غسالة', categoryId: food, notes: 'ملاحظة' });
    expect(edit.body.data).toMatchObject({ description: 'غسالة', notes: 'ملاحظة', totalPayable: '12120.00' });
  });

  it('early settlement: preview, interest per the agreement, a fee; optional payment at once', async () => {
    const a = await purchaseCard();
    const p = await createPlan(a.id, { amount: '12000', count: 6, method: 'flat_rate', rate: '1', rateBasis: 'monthly', earlyInterestPolicy: 'waive_unbilled', firstDueDate: '2026-11-10' });
    const body = { date: '2026-10-15', settlementFee: '100', accruedInterest: '20' };
    const quote = (await ctx.post(`/api/credit-cards/installments/${p.id}/settle/preview?date=2026-10-15`, body)).body.data;
    // Lines 2–6 (not billed yet): principal 10000, interest 600 waived, accrued 20, fee 100.
    expect(quote).toMatchObject({ lines: 5, remainingPrincipal: '10000.00', interestWaived: '600.00', interestKept: '0.00', accruedInterest: '20.00', settlementFee: '100.00', total: '10120.00', interestChange: '-580.00', policy: 'waive_unbilled' });
    const res = await ctx.post(`/api/credit-cards/installments/${p.id}/settle?date=2026-10-15`, { ...body, fromWalletId: bank, requestId: randomUUID() });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const s = res.body.data;
    expect(s.status).toBe('settled');
    expect(live(s).map((l: { kind: string; amount: string }) => [l.kind, l.amount])).toEqual([
      ['installment', '2120.00'],
      ['settlement', '10120.00'],
    ]);
    // Ledger = live schedule: 12000 + 120 (kept interest of line 1) + 20 accrued + 100 fee.
    expect(await balanceOf(ctx, a.walletId)).toBe(`${(-12240 + 10120).toFixed(2)}`);
    expect(s.totalPayable).toBe('12240.00');
    // The settlement is due on its date (before line 1's due date), so the payment covers it first.
    expect(live(s).map((l: { status: string }) => l.status)).toEqual(['due', 'paid']);
    expect((await card(a.id)).figures.outstanding).toBe('2120.00');
    expect((await ctx.post(`/api/credit-cards/installments/${p.id}/settle?date=2026-10-15`, body)).status).toBe(422);
  });

  it('cancel (not billed): expenses removed, plan and lines kept with the reason; payments stay on the card', async () => {
    const a = await purchaseCard();
    const p = await createPlan(a.id, { fees: '50' });
    await ctx.post(`/api/credit-cards/installments/${p.id}/pay?date=2026-10-15`, { fromWalletId: bank, date: '2026-10-15', amount: '1000' });
    expect((await ctx.post(`/api/credit-cards/installments/${p.id}/cancel?date=2026-10-15`, {})).status).toBe(400);
    const res = await ctx.post(`/api/credit-cards/installments/${p.id}/cancel?date=2026-10-15`, { reason: 'تم إرجاع المنتج' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'cancelled', cancelReason: 'تم إرجاع المنتج', canCancel: false });
    expect(res.body.data.lines.every((l: { status: string }) => l.status === 'cancelled')).toBe(true);
    expect(await count(ctx, 'expense_transactions')).toBe(0);
    expect((await card(a.id)).figures).toMatchObject({ outstanding: '0.00', creditBalance: '1000.00' });
    expect((await ctx.post(`/api/credit-cards/installments/${p.id}/pay?date=2026-10-15`, { fromWalletId: bank, date: '2026-10-15', amount: '1' })).status).toBe(422);
  });
});

describe('overview and notices', () => {
  it('totals, due this month, upcoming and overdue; filters; "installment paid" notice once', async () => {
    const a = await purchaseCard();
    const b = await statementCard();
    const p1 = await createPlan(a.id, { firstDueDate: '2026-10-30' });
    await createPlan(b.id, { amount: '1200', count: 12, firstDueDate: '2026-11-04' });
    const o = (await ctx.get('/api/credit-cards/installments?date=2026-10-25')).body.data;
    expect(o.totals).toMatchObject({ remaining: '7200.00', dueThisMonth: '2000.00', overdue: '0.00', activePlans: 2, monthlyCommitment: '2100.00' });
    expect(o.upcoming[0]).toMatchObject({ planId: p1.id, dueDate: '2026-10-30', amount: '2000.00' });
    const onlyB = (await ctx.get(`/api/credit-cards/installments?cardId=${b.id}&date=2026-10-25`)).body.data;
    expect(onlyB.plans).toHaveLength(1);
    expect(onlyB.upcoming.every((d: { cardId: number }) => d.cardId === b.id)).toBe(true);
    expect(onlyB.totals.remaining).toBe('7200.00');
    expect((await ctx.get('/api/credit-cards/installments?minCount=12')).body.data.plans).toHaveLength(1);
    expect((await ctx.get('/api/credit-cards/installments?dueFrom=2027-06-01&dueTo=2027-06-30')).body.data.plans).toHaveLength(1);
    expect((await ctx.get('/api/credit-cards/installments?date=2026-11-02')).body.data.totals.overdue).toBe('2000.00');

    await ctx.post(`/api/credit-cards/installments/${p1.id}/pay?date=2026-10-25`, { fromWalletId: bank, date: '2026-10-25', lineIds: [live(p1)[0]!.id] });
    const notes = await cardNotifications(ctx.db, '2026-10-25');
    expect(notes.filter((n) => n.type === 'credit_card_installment_paid').map((n) => n.title)).toEqual(['تم سداد القسط 1 من 3 — ثلاجة']);
    await creditCardReminders(ctx.rawDb, '2026-10-25');
    await creditCardReminders(ctx.rawDb, '2026-10-25');
    const { rows } = await ctx.rawDb.query<{ n: number }>("SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND type = 'credit_card_installment_paid'", [ctx.user.id]);
    expect(rows[0]!.n).toBe(1);
    // Due reminders mention the installments they include.
    const due = (await cardNotifications(ctx.db, '2026-11-01')).find((n) => n.type === 'credit_card_due' || n.type === 'credit_card_overdue');
    expect(due?.message ?? '').toContain('أقساط');
    // An installment's turn: on its due day, while unpaid — never for one already paid, never the day before.
    expect((await cardNotifications(ctx.db, '2026-10-30')).filter((n) => n.type === 'credit_card_installment_due' && n.actionUrl === `/credit-cards/installments/${p1.id}`)).toEqual([]);
    const second = live(await plan(p1.id))[1]!;
    const onDay = (d: string) => cardNotifications(ctx.db, d).then((ns) => ns.filter((n) => n.type === 'credit_card_installment_due' && n.actionUrl === `/credit-cards/installments/${p1.id}`));
    expect(await onDay(addDays(second.dueDate, -1))).toEqual([]);
    const turn = await onDay(second.dueDate);
    expect(turn.map((n) => [n.title, n.dedupeKey])).toEqual([['القسط 2 من 3 مستحق اليوم — ثلاجة', `installment-due:${second.id}:${second.dueDate}`]]);
    expect(turn[0]!.message).toContain('2,000.00');
  });
});

describe('isolation', () => {
  it('another account can’t see, pay, change or cancel someone else’s plan', async () => {
    const a = await purchaseCard();
    const p = await createPlan(a.id);
    const other = await ctx.registerUser('b.installments@example.com', testPhone());
    const as = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) => ctx.request(method, url, body, other.cookie);
    expect((await as('GET', '/api/credit-cards/installments')).body.data.plans).toEqual([]);
    expect((await as('GET', `/api/credit-cards/installments/${p.id}`)).status).toBe(404);
    expect((await as('POST', `/api/credit-cards/${a.id}/installments`, planBody())).status).toBe(404);
    expect((await as('POST', `/api/credit-cards/installments/${p.id}/pay`, { fromWalletId: bank, date: '2026-10-20', amount: '10' })).status).toBe(404);
    expect((await as('PUT', `/api/credit-cards/installments/${p.id}`, { description: 'x', categoryId: food })).status).toBe(404);
    expect((await as('POST', `/api/credit-cards/installments/${p.id}/reschedule`, { count: 2, firstDueDate: '2027-01-01', method: 'interest_free' })).status).toBe(404);
    expect((await as('POST', `/api/credit-cards/installments/${p.id}/cancel`, { reason: 'x' })).status).toBe(404);
    expect((await plan(p.id)).status).toBe('active');
    expect(await balanceOf(ctx, bank)).toBe('100000.00');
  });
});
