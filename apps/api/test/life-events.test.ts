/**
 * Life Events Planner (Financial Lab, Pro), end to end through the API:
 * - Pro only, on the server: a Free account is refused every route, and an
 *   account whose Pro ended keeps its plans untouched;
 * - simple events (target, starting amount, monthly saving needed) and
 *   advanced ones (cost items with priority and dates, the budget, planned /
 *   saved / paid kept apart), several active at once;
 * - funding plans: cash, installments, postponement; a source in another
 *   currency needs the user's rate and is converted with it only;
 * - capacity from the actual history, conflicts between events, overlaps;
 * - what actually happened: recorded only (no wallet moves), or with the real
 *   transfer / expense only after confirming — linked, never posted twice,
 *   all or nothing, undone with it;
 * - each account sees and touches only its own; the retired savings goals
 *   stay in the database exactly as they were, with no route left to them.
 */
import { addDays, addMonths, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, count, createTestContext, createWallet, idOf, testPhone } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

const now = today();
const pro = (userId: number) => ctx.rawDb.query(`INSERT INTO user_plans (user_id, source, starts_at, ends_at) VALUES ($1, 'admin', now() - interval '1 day', now() + interval '30 days')`, [userId]);
const lapse = (userId: number) => ctx.rawDb.query(`UPDATE user_plans SET starts_at = now() - interval '60 days', ends_at = now() - interval '30 days' WHERE user_id = $1`, [userId]);

async function ok<T = any>(p: Promise<{ status: number; body: any }>): Promise<T> {
  const res = await p;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data as T;
}
async function refused(p: Promise<{ status: number; body: any }>, status: number, message?: RegExp) {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  if (message) expect(res.body.error.message).toMatch(message);
  return res.body;
}
/** 304 days ahead: exactly 10 average months (ceil(304 ÷ 30.4375) = 10). */
const TEN_MONTHS = addDays(now, 304);
const uuid = () => crypto.randomUUID();

const simple = (over: Record<string, unknown> = {}) => ({ name: 'الزواج', template: 'marriage', targetAmount: '120000', currency: 'EGP', targetDate: TEN_MONTHS, initialAmount: '20000', ...over });

describe('life events planner', () => {
  it('is Pro only on the server — and keeps the plans of an account whose Pro ended', async () => {
    await refused(ctx.get('/api/life-events'), 422, /Pro/);
    await refused(ctx.post('/api/life-events', simple()), 422, /Pro/);
    expect(await count(ctx, 'life_events')).toBe(0);

    await pro(ctx.user.id);
    const event = await ok(ctx.post('/api/life-events', simple()));
    expect((await ok(ctx.get('/api/life-events'))).events).toHaveLength(1);

    await lapse(ctx.user.id);
    await refused(ctx.get('/api/life-events'), 422, /Pro/);
    await refused(ctx.get(`/api/life-events/${event.id}`), 422, /Pro/);
    await refused(ctx.post(`/api/life-events/${event.id}/entries`, { kind: 'contribution', amount: '100', date: now, requestId: uuid() }), 422, /Pro/);
    expect(await count(ctx, 'life_events')).toBe(1);

    await pro(ctx.user.id);
    expect((await ok(ctx.get(`/api/life-events/${event.id}`))).name).toBe('الزواج');
  });

  it('plans a simple event: the remaining amount and the monthly saving that reaches it on time', async () => {
    await pro(ctx.user.id);
    const e = await ok(ctx.post('/api/life-events', simple()));
    expect(e).toMatchObject({ mode: 'simple', status: 'active', currency: 'EGP', targetAmount: '120000.00', initialAmount: '20000.00' });
    expect(e.figures).toMatchObject({ plannedCost: '120000.00', projectedCost: '120000.00', setAside: '20000.00', onHand: '20000.00', remaining: '100000.00', monthsLeft: 10, requiredMonthly: '10000.00', percent: '16.67' });

    // Inflation is an assumption: 12% a year makes the unpaid part dearer by the date — and the monthly need with it.
    const inflated = await ok(ctx.put(`/api/life-events/${e.id}`, { ...simple(), inflationRate: '12' }));
    expect(Number(inflated.figures.projectedCost)).toBeGreaterThan(120000);
    expect(Number(inflated.figures.inflationImpact)).toBeCloseTo(Number(inflated.figures.projectedCost) - 120000, 2);
    expect(Number(inflated.figures.requiredMonthly)).toBeGreaterThan(10000);

    // A later date lowers the monthly need (304 + 304 days = 20 months).
    const later = await ok(ctx.put(`/api/life-events/${e.id}`, { ...simple(), targetDate: addDays(now, 608) }));
    expect(later.figures).toMatchObject({ monthsLeft: 20, requiredMonthly: '5000.00' });

    await refused(ctx.post('/api/life-events', simple({ targetAmount: '0' })), 400);
    await refused(ctx.post('/api/life-events', simple({ template: 'party' })), 400);
  });

  it('plans an advanced event: cost items with priority and dates, planned / saved / paid apart, over budget', async () => {
    await pro(ctx.user.id);
    const e = await ok(
      ctx.post('/api/life-events', {
        ...simple({ name: 'تأثيث الشقة', template: 'home_furnishing', mode: 'advanced', targetAmount: '45000', initialAmount: '10000' }),
        items: [
          { name: 'الأجهزة الكهربائية', plannedAmount: '30000', priority: 'essential', dueDate: addDays(now, 60), paymentMethod: 'installment' },
          { name: 'المفروشات', plannedAmount: '20000', priority: 'optional', dueDate: addDays(now, 200) },
        ],
      }),
    );
    const [appliances, linen] = e.items;
    expect(e.items.map((i: any) => [i.name, i.plannedAmount, i.priority, i.paymentMethod])).toEqual([
      ['الأجهزة الكهربائية', '30000.00', 'essential', 'installment'],
      ['المفروشات', '20000.00', 'optional', 'cash'],
    ]);
    // Σ items is the cost; it is 5,000 over the 45,000 budget. The 10,000 on hand goes to the essential item first.
    expect(e.figures).toMatchObject({ plannedCost: '50000.00', overBudget: '5000.00', remaining: '40000.00' });
    expect(e.figures.items).toEqual([
      expect.objectContaining({ id: appliances.id, allocated: '10000.00', state: 'upcoming', paid: '0.00' }),
      expect.objectContaining({ id: linen.id, allocated: '0.00', state: 'planned' }),
    ]);

    // An actual payment on an item, made from elsewhere (not the money set aside): recorded only.
    const paid = await ok(ctx.post(`/api/life-events/${e.id}/entries`, { kind: 'payment', amount: '5000', date: now, itemId: linen.id, fromSavings: false, requestId: uuid() }));
    expect(paid.figures).toMatchObject({ paid: '5000.00', setAside: '10000.00', onHand: '10000.00', covered: '15000.00', remaining: '35000.00' });
    expect(paid.figures.items.find((i: any) => i.id === linen.id)).toMatchObject({ paid: '5000.00', unpaid: '15000.00', state: 'partial' });
    expect(paid.history[0]).toMatchObject({ kind: 'payment', itemName: 'المفروشات', transferId: null, expenseId: null });

    // Items: added, edited, and kept while they have payments.
    const more = await ok(ctx.post(`/api/life-events/${e.id}/items`, { name: 'أدوات المطبخ', plannedAmount: '4000', priority: 'important' }));
    expect(more.items).toHaveLength(3);
    const kitchen = more.items[2];
    expect(more.figures.items.find((i: any) => i.id === kitchen.id).dueDate).toBe(TEN_MONTHS);
    const edited = await ok(ctx.put(`/api/life-events/${e.id}/items/${kitchen.id}`, { name: 'أدوات المطبخ', plannedAmount: '6000', priority: 'important' }));
    expect(edited.figures.plannedCost).toBe('56000.00');
    await refused(ctx.del(`/api/life-events/${e.id}/items/${linen.id}`), 422, /دفعات/);
    expect((await ok(ctx.del(`/api/life-events/${e.id}/items/${kitchen.id}`))).items).toHaveLength(2);
  });

  it('compares funding plans: cash, down payment and installments, postponement — a source in USD only with the user’s rate', async () => {
    await pro(ctx.user.id);
    const e = await ok(ctx.post('/api/life-events', simple({ name: 'سيارة', template: 'car', targetAmount: '300000', initialAmount: '60000' })));
    const monthly = { kind: 'monthly_income', amount: '10000', currency: 'EGP', frequency: 'monthly', startDate: addDays(now, 1) };

    const cash = await ok(ctx.post(`/api/life-events/${e.id}/plans`, { name: 'كاش', strategy: 'cash', sources: [monthly] }));
    const p1 = cash.plans[0];
    // 60,000 on hand + 10 monthly 10,000 = 160,000 by the date: 140,000 short.
    expect(p1).toMatchObject({ active: true, strategy: 'cash' });
    expect(p1.simulation).toMatchObject({ costAtTarget: '300000.00', cashNeeded: '300000.00', fundsByTarget: '160000.00', shortfall: '140000.00', feasible: false, extraMonthlyNeeded: '14000.00' });
    expect(cash.activePlan).toMatchObject({ shortfall: '140000.00' });

    // A dollar bonus with no rate is refused — never assumed.
    await refused(
      ctx.post(`/api/life-events/${e.id}/plans`, { name: 'مكافأة', strategy: 'cash', sources: [monthly, { kind: 'bonus', amount: '2000', currency: 'USD', frequency: 'once', startDate: addDays(now, 30) }] }),
      422,
      /سعر الصرف/,
    );
    const withUsd = await ok(
      ctx.post(`/api/life-events/${e.id}/plans`, { name: 'مكافأة', strategy: 'cash', sources: [monthly, { kind: 'bonus', amount: '2000', currency: 'USD', rate: '50', frequency: 'once', startDate: addDays(now, 30) }] }),
    );
    const p2 = withUsd.plans[1];
    expect(p2.active).toBe(false);
    expect(p2.sources[1]).toMatchObject({ currency: 'USD', rate: '50.000000', amount: '2000.00' });
    expect(p2.simulation.fundsByTarget).toBe('260000.00');

    // Down payment and 24 installments at 10% flat a year: due now only the down payment; the rest after the date.
    const inst = await ok(ctx.post(`/api/life-events/${e.id}/plans`, { name: 'تقسيط', strategy: 'installment', downPayment: '100000', installmentMonths: 24, financingRate: '10', sources: [monthly] }));
    expect(inst.plans[2].simulation).toMatchObject({ cashNeeded: '100000.00', financingCost: '40000.00', totalCost: '340000.00', monthlyAfterTarget: '10000.00', installmentEnds: addMonths(TEN_MONTHS, 24), feasible: true });

    // Postponed 6 months: six more months of saving.
    const later = await ok(ctx.post(`/api/life-events/${e.id}/plans`, { name: 'تأجيل', strategy: 'postpone', postponeMonths: 6, sources: [monthly] }));
    expect(later.plans[3].simulation).toMatchObject({ targetDate: addMonths(TEN_MONTHS, 6), fundsByTarget: '220000.00' });

    // Choosing another plan; editing one; deleting one. None of it moved any money.
    const active = await ok(ctx.post(`/api/life-events/${e.id}/plans/${inst.plans[2].id}/activate`, {}));
    expect(active.plans.filter((p: any) => p.active).map((p: any) => p.id)).toEqual([inst.plans[2].id]);
    expect(active.activePlanId).toBe(inst.plans[2].id);
    const renamed = await ok(ctx.put(`/api/life-events/${e.id}/plans/${p1.id}`, { name: 'كاش فقط', strategy: 'cash', sources: [] }));
    expect(renamed.plans[0]).toMatchObject({ name: 'كاش فقط', sources: [] });
    expect((await ok(ctx.del(`/api/life-events/${e.id}/plans/${p2.id}`))).plans).toHaveLength(3);
    await refused(ctx.post(`/api/life-events/${e.id}/plans`, { name: 'تقسيط', strategy: 'installment', sources: [] }), 400);
    expect(await count(ctx, 'wallet_transfers')).toBe(0);
    expect(await count(ctx, 'expense_transactions')).toBe(0);
  });

  it('records what actually happened — a real transaction only after confirming, linked, never twice, all or nothing', async () => {
    await pro(ctx.user.id);
    const bank = await createWallet(ctx, 'البنك', '50000.00', '2024-01-01');
    const box = await createWallet(ctx, 'حساب الفرح', '0.00', '2024-01-01');
    const usd = (await ok(ctx.post('/api/wallets', { name: 'دولار', type: 'bank', openingBalance: '100', openingDate: '2024-01-01', currency: 'USD' }))).id;
    const food = await idOf(ctx, 'expense_categories', 'أكل');
    const e = await ok(ctx.post('/api/life-events', simple({ initialAmount: '0', walletId: box })));
    const entry = (body: Record<string, unknown>) => ctx.post(`/api/life-events/${e.id}/entries`, { date: now, requestId: uuid(), ...body });

    // Recorded only: no wallet moves.
    await ok(entry({ kind: 'contribution', amount: '1000' }));
    expect([await balanceOf(ctx, bank), await balanceOf(ctx, box)]).toEqual(['50000.00', '0.00']);
    expect(await count(ctx, 'wallet_transfers')).toBe(0);

    // A real transfer needs the confirmation.
    await refused(entry({ kind: 'contribution', amount: '5000', walletId: bank, createTransaction: true }), 400);
    const requestId = uuid();
    const body = { kind: 'contribution', amount: '5000', walletId: bank, createTransaction: true, confirm: true, requestId };
    const saved = await ok(entry(body));
    expect(saved.history[0]).toMatchObject({ kind: 'contribution', amount: '5000.00', walletName: 'البنك', transferId: expect.any(Number) });
    expect([await balanceOf(ctx, bank), await balanceOf(ctx, box)]).toEqual(['45000.00', '5000.00']);
    // The same submission again: nothing more.
    const again = await ok(entry(body));
    expect(again.history).toHaveLength(2);
    expect(await count(ctx, 'wallet_transfers')).toBe(1);
    expect(await balanceOf(ctx, bank)).toBe('45000.00');

    // Never across currencies without a rate; never from the event's own wallet.
    await refused(entry({ kind: 'contribution', amount: '10', walletId: usd, createTransaction: true, confirm: true }), 422, /عملتين/);
    await refused(entry({ kind: 'contribution', amount: '10', walletId: box, createTransaction: true, confirm: true }), 422);

    // A payment from the money set aside is paid from the event's wallet, as a real expense once confirmed.
    await refused(entry({ kind: 'payment', amount: '2000', walletId: bank, categoryId: food, createTransaction: true, confirm: true }), 422, /محفظتها/);
    const payment = await ok(entry({ kind: 'payment', amount: '2000', walletId: box, categoryId: food, createTransaction: true, confirm: true, notes: 'عربون القاعة' }));
    expect(payment.history[0]).toMatchObject({ kind: 'payment', expenseId: expect.any(Number), walletName: 'حساب الفرح' });
    expect(payment.figures).toMatchObject({ setAside: '6000.00', paid: '2000.00', onHand: '4000.00' });
    expect(await balanceOf(ctx, box)).toBe('3000.00');
    const expense = (await ctx.rawDb.query<{ amount: string; description: string }>('SELECT amount, description FROM expense_transactions')).rows;
    expect(expense).toEqual([{ amount: '2000.00', description: 'الزواج' }]);
    // Its money is the entry's: changed only from the planner; its text may change on its own page.
    const expenseId = payment.history[0].expenseId;
    await refused(ctx.patch(`/api/expenses/${expenseId}`, { amount: '2500' }), 422, /مخطط المناسبات/);
    await refused(ctx.patch(`/api/transfers/${saved.history[0].transferId}`, { amount: '9000' }), 422, /مخطط المناسبات/);
    expect((await ctx.patch(`/api/expenses/${expenseId}`, { notes: 'عربون القاعة — مدفوع' })).status).toBe(200);
    expect(await balanceOf(ctx, box)).toBe('3000.00');

    // All or nothing: the wallet holds 3,000 — a 3,500 payment records neither the expense nor the entry.
    const before = [await count(ctx, 'life_event_entries'), await count(ctx, 'expense_transactions')];
    await refused(entry({ kind: 'payment', amount: '3500', walletId: box, categoryId: food, createTransaction: true, confirm: true }), 422, /لا يكفي/);
    expect([await count(ctx, 'life_event_entries'), await count(ctx, 'expense_transactions')]).toEqual(before);
    // Never more out of the savings than is on hand; never a date to come.
    await refused(entry({ kind: 'withdrawal', amount: '4000.01' }), 422, /أكبر/);
    await refused(entry({ kind: 'contribution', amount: '10', date: addDays(now, 1) }), 422, /المستقبل/);

    // Undo: deleting the entry deletes its expense, and the wallet is back.
    await ok(ctx.del(`/api/life-events/${e.id}/entries/${payment.history[0].id}`));
    expect(await count(ctx, 'expense_transactions')).toBe(0);
    expect(await balanceOf(ctx, box)).toBe('5000.00');
    // Deleting the transfer on the Transfers page takes its entry with it: the event never claims money no wallet got.
    expect((await ctx.del(`/api/transfers/${saved.history[0].transferId}`)).status).toBeLessThan(300);
    const after = await ok(ctx.get(`/api/life-events/${e.id}`));
    expect(after.history.map((h: any) => h.amount)).toEqual(['1000.00']);
    expect([await balanceOf(ctx, bank), await balanceOf(ctx, box)]).toEqual(['50000.00', '0.00']);
  });

  it('shares each currency’s actual capacity between several events by priority, and flags conflicts and overlaps', async () => {
    await pro(ctx.user.id);
    const bank = await createWallet(ctx, 'البنك', '30000.00', '2024-01-01');
    const salary = await idOf(ctx, 'income_sources', 'مرتب');
    const food = await idOf(ctx, 'expense_categories', 'أكل');
    // Three complete months: 20,000 in, 12,000 out each — 8,000 a month to save.
    const first = `${now.slice(0, 7)}-01`;
    for (const m of [-3, -2, -1]) {
      await ok(ctx.post('/api/income', { date: addDays(addMonths(first, m), 4), amount: '20000', walletId: bank, incomeSourceId: salary }));
      await ok(ctx.post('/api/expenses', { date: addDays(addMonths(first, m), 9), amount: '12000', walletId: bank, categoryId: food }));
    }
    const car = await ok(ctx.post('/api/life-events', simple({ name: 'سيارة', template: 'car', targetAmount: '60000', initialAmount: '0', priority: 'high' })));
    const trip = await ok(ctx.post('/api/life-events', simple({ name: 'رحلة', template: 'travel', targetAmount: '50000', initialAmount: '0', priority: 'medium', targetDate: addDays(now, 300) })));
    const usdTrip = await ok(ctx.post('/api/life-events', simple({ name: 'دبي', template: 'travel', targetAmount: '3000', currency: 'USD', initialAmount: '0' })));

    const o = await ok(ctx.get('/api/life-events'));
    expect(o.events).toHaveLength(3);
    expect(o.cashflow.find((c: any) => c.currency === 'EGP')).toMatchObject({ averageIncome: '20000.00', averageExpenses: '12000.00', months: 3 });
    // Never added across currencies.
    expect(o.totals.map((t: any) => [t.currency, t.plannedCost])).toEqual([
      ['EGP', '110000.00'],
      ['USD', '3000.00'],
    ]);
    const egp = o.capacity.find((c: any) => c.currency === 'EGP');
    // The car (high) needs 6,000 and gets it; the trip needs 5,000 (50,000 ÷ 10 months) and gets the 2,000 left.
    expect(egp).toMatchObject({ monthlyCapacity: '8000.00', requiredTotal: '11000.00', freeAfterEvents: '-3000.00', conflict: true });
    expect(egp.allocations).toEqual([
      expect.objectContaining({ eventId: car.id, required: '6000.00', allocated: '6000.00', gap: '0.00' }),
      expect.objectContaining({ eventId: trip.id, required: '5000.00', allocated: '2000.00', gap: '3000.00', postponeMonthsSuggested: 15 }),
    ]);
    expect(o.recommendations).toContainEqual(expect.objectContaining({ kind: 'gap', eventId: trip.id, amount: '3000.00', months: 15 }));
    // No USD history: said so, not guessed.
    expect(o.capacity.find((c: any) => c.currency === 'USD')).toMatchObject({ monthlyCapacity: null, conflict: false });
    expect(o.recommendations).toContainEqual(expect.objectContaining({ kind: 'no_history', currency: 'USD' }));
    expect(o.overlaps).toContainEqual({ a: car.id, b: trip.id, days: 4 });
    expect(o.holdings.find((h: any) => h.currency === 'EGP')).toMatchObject({ liquid: '54000.00' });

    // A paused event leaves the share to the others.
    await ok(ctx.post(`/api/life-events/${car.id}/status`, { action: 'pause' }));
    const paused = await ok(ctx.get('/api/life-events'));
    expect(paused.capacity.find((c: any) => c.currency === 'EGP')).toMatchObject({ requiredTotal: '5000.00', conflict: false });
    expect(usdTrip.figures.requiredMonthly).toBe('300.00');
  });

  it('edits, pauses, completes and cancels an event, keeping its history', async () => {
    await pro(ctx.user.id);
    const e = await ok(ctx.post('/api/life-events', simple()));
    await ok(ctx.post(`/api/life-events/${e.id}/entries`, { kind: 'contribution', amount: '500', date: now, requestId: uuid() }));
    const paused = await ok(ctx.post(`/api/life-events/${e.id}/status`, { action: 'pause' }));
    expect(paused).toMatchObject({ status: 'paused' });
    expect(paused.figures.requiredMonthly).toBeNull();
    await refused(ctx.post(`/api/life-events/${e.id}/entries`, { kind: 'contribution', amount: '1', date: now, requestId: uuid() }), 422, /متوقفة/);
    await refused(ctx.post(`/api/life-events/${e.id}/status`, { action: 'pause' }), 422);
    expect(await ok(ctx.post(`/api/life-events/${e.id}/status`, { action: 'complete' }))).toMatchObject({ status: 'completed', completedOn: now });
    const cancelled = await ok(ctx.post(`/api/life-events/${e.id}/status`, { action: 'reopen' })).then(() => ok(ctx.post(`/api/life-events/${e.id}/status`, { action: 'cancel' })));
    expect(cancelled).toMatchObject({ status: 'cancelled', cancelledOn: now, completedOn: null });
    expect(cancelled.history).toHaveLength(1);
    // With history it is cancelled, not deleted; the currency stays.
    await refused(ctx.del(`/api/life-events/${e.id}`), 422, /ألغِها/);
    await refused(ctx.put(`/api/life-events/${e.id}`, simple({ currency: 'USD' })), 422, /عملة/);
    const empty = await ok(ctx.post('/api/life-events', simple({ name: 'تجربة' })));
    expect((await ctx.del(`/api/life-events/${empty.id}`)).status).toBe(204);
  });

  it('keeps each account to its own events, wallets and plans', async () => {
    await pro(ctx.user.id);
    const bank = await createWallet(ctx, 'البنك', '1000.00', '2024-01-01');
    const mine = await ok(ctx.post('/api/life-events', simple({ walletId: bank, initialAmount: '0' })));
    const other = await ctx.registerUser('life-other@example.com', testPhone());
    await pro(other.id);
    const as = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => ctx.request(method, url, body, other.cookie);

    expect((await as('GET', '/api/life-events')).body.data.events).toEqual([]);
    await refused(as('GET', `/api/life-events/${mine.id}`), 404);
    await refused(as('PUT', `/api/life-events/${mine.id}`, simple()), 404);
    await refused(as('POST', `/api/life-events/${mine.id}/entries`, { kind: 'contribution', amount: '10', date: now, requestId: uuid() }), 404);
    await refused(as('POST', `/api/life-events/${mine.id}/plans`, { name: 'x', strategy: 'cash' }), 404);
    await refused(as('DELETE', `/api/life-events/${mine.id}`), 404);
    // My wallet is not theirs to link.
    await refused(as('POST', '/api/life-events', simple({ walletId: bank })), 422);
    expect((await ok(ctx.get(`/api/life-events/${mine.id}`))).name).toBe('الزواج');
  });

  it('retires savings goals: no route left, every goal row and its history kept exactly as it was', async () => {
    await pro(ctx.user.id);
    const bank = await createWallet(ctx, 'البنك', '10000.00', '2024-01-01');
    // A goal and its history from before (as the old feature wrote them).
    const goal = await ctx.rawDb.query<{ id: number }>(
      `INSERT INTO financial_goals (user_id, name, target_amount, currency, target_date, wallet_id) VALUES ($1, 'صندوق الطوارئ', 60000, 'EGP', $2, $3) RETURNING id`,
      [ctx.user.id, addDays(now, 200), bank],
    );
    await ctx.rawDb.query(`INSERT INTO financial_goal_entries (user_id, goal_id, kind, amount, date, request_id) VALUES ($1, $2, 'contribution', 1500, $3, $4)`, [ctx.user.id, goal.rows[0]!.id, now, uuid()]);
    const snapshot = async () =>
      (await ctx.rawDb.query(`SELECT to_jsonb(g) AS goal, (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM financial_goal_entries x WHERE x.goal_id = g.id) AS entries FROM financial_goals g ORDER BY g.id`)).rows;
    const before = await snapshot();

    for (const url of ['/api/goals', `/api/goals/${goal.rows[0]!.id}`]) expect((await ctx.get(url)).status).toBe(404);
    expect((await ctx.post('/api/goals', { name: 'x', targetAmount: '1', currency: 'EGP' })).status).toBe(404);
    // Nothing of them in the calendar or the planner.
    const cal = await ok(ctx.get(`/api/calendar?from=${now}&to=${addDays(now, 90)}`));
    expect(cal.events.some((e: any) => String(e.url).startsWith('/goals'))).toBe(false);

    // Working in the planner and the rest of the app leaves them untouched.
    const e = await ok(ctx.post('/api/life-events', simple({ walletId: null })));
    await ok(ctx.post(`/api/life-events/${e.id}/entries`, { kind: 'contribution', amount: '100', date: now, requestId: uuid() }));
    expect((await ok(ctx.get('/api/life-events'))).events.map((x: any) => x.name)).toEqual(['الزواج']);
    expect(await snapshot()).toEqual(before);
    expect(before).toHaveLength(1);
  });
});
