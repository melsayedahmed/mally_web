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

  describe('reordering items (drag ⠿)', () => {
    const items3 = [
      { name: 'الشبكة', plannedAmount: '60000', priority: 'essential', dueDate: addDays(now, 60) },
      { name: 'القاعة', plannedAmount: '40000', priority: 'important' },
      { name: 'التصوير', plannedAmount: '8000', priority: 'optional', paymentMethod: 'installment' },
    ];
    const fields = (list: any[]) => list.map(({ id, name, plannedAmount, priority, dueDate, paymentMethod, notes }) => ({ id, name, plannedAmount, priority, dueDate, paymentMethod, notes }));

    it('saves the new order, kept after reloading; only positions change — no amounts, dates, payments, duplicates or XP', async () => {
      await pro(ctx.user.id);
      const e = await ok(ctx.post('/api/life-events', simple({ initialAmount: '0', mode: 'advanced', items: items3 })));
      const [ring, hall, photo] = e.items;
      await ok(ctx.post(`/api/life-events/${e.id}/entries`, { kind: 'contribution', amount: '9000', date: now, requestId: uuid() }));
      const paid = await ok(ctx.post(`/api/life-events/${e.id}/entries`, { kind: 'payment', amount: '3000', date: now, itemId: hall.id, requestId: uuid() }));
      const xp = await ctx.rawDb.query('SELECT id, action, xp FROM xp_transactions WHERE user_id = $1 ORDER BY id', [ctx.user.id]);
      const counts = [await count(ctx, 'life_event_items'), await count(ctx, 'life_event_entries')];

      const saved = await ok(ctx.put(`/api/life-events/${e.id}/items/order`, { ids: [photo.id, ring.id, hall.id] }));
      expect(saved.items.map((i: { id: number }) => i.id)).toEqual([photo.id, ring.id, hall.id]);
      // After a reload (a new request, as after a refresh or signing in again): the same order.
      const again = await ok(ctx.get(`/api/life-events/${e.id}`));
      expect(again.items.map((i: { id: number }) => i.id)).toEqual([photo.id, ring.id, hall.id]);
      // Every item's own data, the history and the figures are as they were; nothing added; no XP.
      const byId = (list: any[]) => fields(list).sort((a, b) => a.id - b.id);
      expect(byId(again.items)).toEqual(byId(paid.items));
      expect(again.history).toEqual(paid.history);
      expect({ ...again.figures, items: [...again.figures.items].sort((a: any, b: any) => a.id - b.id) }).toEqual({ ...paid.figures, items: [...paid.figures.items].sort((a: any, b: any) => a.id - b.id) });
      expect([await count(ctx, 'life_event_items'), await count(ctx, 'life_event_entries')]).toEqual(counts);
      expect((await ctx.rawDb.query('SELECT id, action, xp FROM xp_transactions WHERE user_id = $1 ORDER BY id', [ctx.user.id])).rows).toEqual(xp.rows);

      // A new item goes last; the custom order is kept.
      const added = await ok(ctx.post(`/api/life-events/${e.id}/items`, { name: 'الفستان', plannedAmount: '5000', priority: 'important' }));
      expect(added.items.map((i: { name: string }) => i.name)).toEqual(['التصوير', 'الشبكة', 'القاعة', 'الفستان']);
    });

    it('refuses a list that is not exactly the event’s items; another account gets 404; nothing changes', async () => {
      await pro(ctx.user.id);
      const e = await ok(ctx.post('/api/life-events', simple({ initialAmount: '0', mode: 'advanced', items: items3 })));
      const other = await ok(ctx.post('/api/life-events', simple({ name: 'السيارة', template: 'car', initialAmount: '0', mode: 'advanced', items: [{ name: 'المقدم', plannedAmount: '50000', priority: 'essential' }] })));
      const [a, b, c] = e.items.map((i: { id: number }) => i.id);
      const put = (ids: unknown) => ctx.put(`/api/life-events/${e.id}/items/order`, { ids });
      await refused(put([a, b]), 422, /تغيّرت بنود المناسبة/);
      await refused(put([a, b, c, other.items[0].id]), 422, /تغيّرت بنود المناسبة/);
      await refused(put([a, b, other.items[0].id]), 422, /تغيّرت بنود المناسبة/);
      await refused(put([a, a, b]), 400);
      await refused(put([]), 400);
      await refused(put('1,2,3'), 400);

      const intruder = await ctx.registerUser('order.other@example.com', testPhone());
      await pro(intruder.id);
      expect((await ctx.request('PUT', `/api/life-events/${e.id}/items/order`, { ids: [c, b, a] }, intruder.cookie)).status).toBe(404);
      const theirs = (await ctx.request('POST', '/api/life-events', simple({ name: 'زواجي', initialAmount: '0', mode: 'advanced', items: items3 }), intruder.cookie)).body.data;
      // Their own event with my item ids: refused too.
      await refused(ctx.request('PUT', `/api/life-events/${theirs.id}/items/order`, { ids: [c, b, a] }, intruder.cookie), 422);
      expect((await ok(ctx.get(`/api/life-events/${e.id}`))).items.map((i: { id: number }) => i.id)).toEqual([a, b, c]);
    });
  });

  describe('editing a recorded entry (History → ✎)', () => {
    const rows = async (sql: string, params: unknown[] = []) => (await ctx.rawDb.query(sql, params)).rows as any[];
    const rewards = async () => ({
      xp: await rows('SELECT action, xp, dedupe_key FROM xp_transactions WHERE user_id = $1 ORDER BY id', [ctx.user.id]),
      total: await rows('SELECT total_xp FROM gamification_profiles WHERE user_id = $1', [ctx.user.id]),
      achievements: await rows('SELECT * FROM user_achievements WHERE user_id = $1 ORDER BY 1', [ctx.user.id]),
      referralRewards: await rows('SELECT * FROM referral_rewards ORDER BY 1'),
      notifications: await rows('SELECT type FROM notifications WHERE user_id = $1 ORDER BY id', [ctx.user.id]),
    });

    it('updates the same row (id, created_at kept, updated_at set, audited old → new); totals and progress follow; nothing new is created and no XP is given', async () => {
      await pro(ctx.user.id);
      const e = await ok(ctx.post('/api/life-events', simple({ initialAmount: '0', mode: 'advanced', items: [{ name: 'الشبكة', plannedAmount: '60000', priority: 'essential' }, { name: 'القاعة', plannedAmount: '60000', priority: 'important' }] })));
      const [ring, hall] = e.items;
      await ok(ctx.post(`/api/life-events/${e.id}/entries`, { kind: 'contribution', amount: '10000', date: addDays(now, -3), requestId: uuid() }));
      const paid = await ok(ctx.post(`/api/life-events/${e.id}/entries`, { kind: 'payment', amount: '2000', date: addDays(now, -2), itemId: ring.id, requestId: uuid() }));
      const entry = paid.history.find((h: { kind: string }) => h.kind === 'contribution');
      const [before] = await rows('SELECT id, created_at, updated_at FROM life_event_entries WHERE id = $1', [entry.id]);
      expect(before.updated_at).toBeNull();
      expect(paid.figures).toMatchObject({ onHand: '8000.00', paid: '2000.00' });
      const counts = { entries: await count(ctx, 'life_event_entries'), transfers: await count(ctx, 'wallet_transfers'), expenses: await count(ctx, 'expense_transactions'), income: await count(ctx, 'income_transactions') };
      const rewardsBefore = await rewards();

      const edited = await ok(ctx.put(`/api/life-events/${e.id}/entries/${entry.id}`, { amount: '30000', date: addDays(now, -1), itemId: null, notes: 'من المكافأة', eventId: e.id }));
      // The totals, progress and history are worked out again from the corrected entry.
      expect(edited.figures).toMatchObject({ onHand: '28000.00', paid: '2000.00' });
      expect(Number(edited.figures.percent)).toBeGreaterThan(Number(paid.figures.percent));
      expect(edited.history.find((h: { id: number }) => h.id === entry.id)).toMatchObject({ id: entry.id, kind: 'contribution', amount: '30000.00', date: addDays(now, -1), notes: 'من المكافأة', updatedAt: expect.any(String) });
      const overview = await ok(ctx.get('/api/life-events'));
      expect(overview.events[0].figures.onHand).toBe('28000.00');
      // The payment moves to another item of the same event.
      const payment = paid.history.find((h: { kind: string }) => h.kind === 'payment');
      const moved = await ok(ctx.put(`/api/life-events/${e.id}/entries/${payment.id}`, { amount: '2000', date: payment.date, itemId: hall.id, notes: null, eventId: e.id }));
      expect(moved.figures.items.map((i: { id: number; paid: string }) => [i.id, i.paid])).toEqual([
        [ring.id, '0.00'],
        [hall.id, '2000.00'],
      ]);

      // The same row: same id and created_at; updated_at set; old and new values in the audit log.
      const [after] = await rows('SELECT id, created_at, updated_at, amount FROM life_event_entries WHERE id = $1', [entry.id]);
      expect([after.id, new Date(after.created_at).toISOString(), after.amount]).toEqual([before.id, new Date(before.created_at).toISOString(), '30000.00']);
      expect(after.updated_at).not.toBeNull();
      const audit = await rows(`SELECT old_data->>'amount' AS old, new_data->>'amount' AS new FROM audit_log WHERE table_name = 'life_event_entries' AND row_id = $1 AND action = 'UPDATE'`, [entry.id]);
      expect(audit).toEqual([{ old: '10000.00', new: '30000.00' }]);
      // Nothing created; no XP, achievement, referral reward or notification.
      expect({ entries: await count(ctx, 'life_event_entries'), transfers: await count(ctx, 'wallet_transfers'), expenses: await count(ctx, 'expense_transactions'), income: await count(ctx, 'income_transactions') }).toEqual(counts);
      expect(await rewards()).toEqual(rewardsBefore);
      // Saving the same values again (a double submission) changes nothing more.
      const twice = await ok(ctx.put(`/api/life-events/${e.id}/entries/${entry.id}`, { amount: '30000', date: addDays(now, -1), itemId: null, notes: 'من المكافأة', eventId: e.id }));
      expect(twice.figures).toEqual(moved.figures);
      expect(await count(ctx, 'life_event_entries')).toBe(counts.entries);
    });

    it('validates: amount, date (not in the future), item only for payments and of the same event; on hand never below zero', async () => {
      await pro(ctx.user.id);
      const e = await ok(ctx.post('/api/life-events', simple({ initialAmount: '0', mode: 'advanced', items: [{ name: 'الشبكة', plannedAmount: '60000', priority: 'essential' }] })));
      const other = await ok(ctx.post('/api/life-events', simple({ name: 'السيارة', template: 'car', initialAmount: '0', mode: 'advanced', items: [{ name: 'المقدم', plannedAmount: '50000', priority: 'essential' }] })));
      await ok(ctx.post(`/api/life-events/${e.id}/entries`, { kind: 'contribution', amount: '5000', date: now, requestId: uuid() }));
      const d = await ok(ctx.post(`/api/life-events/${e.id}/entries`, { kind: 'payment', amount: '4000', date: now, requestId: uuid() }));
      const [payment, saving] = d.history;
      const put = (id: number, body: Record<string, unknown>) => ctx.put(`/api/life-events/${e.id}/entries/${id}`, { amount: '5000', date: now, itemId: null, notes: null, eventId: e.id, ...body });
      await refused(put(saving.id, { amount: '0' }), 400);
      await refused(put(saving.id, { amount: '-5' }), 400);
      await refused(put(saving.id, { date: 'غداً' }), 400);
      await refused(put(saving.id, { date: addDays(now, 1) }), 422, /المستقبل/);
      await refused(put(saving.id, { itemId: e.items[0].id }), 422, /للدفعات/);
      await refused(put(payment.id, { amount: '4000', itemId: other.items[0].id }), 404);
      // Lowering the saving below what was paid from it would leave less than nothing on hand.
      await refused(put(saving.id, { amount: '3000' }), 422, /لا يكفي/);
      const unchanged = await ok(ctx.get(`/api/life-events/${e.id}`));
      expect(unchanged.history.map((h: { amount: string }) => h.amount)).toEqual(['4000.00', '5000.00']);
      expect(unchanged.figures.onHand).toBe('1000.00');
    });

    it('moves an entry to another occasion in the same currency only; both occasions follow', async () => {
      await pro(ctx.user.id);
      const wedding = await ok(ctx.post('/api/life-events', simple({ initialAmount: '0' })));
      const car = await ok(ctx.post('/api/life-events', simple({ name: 'السيارة', template: 'car', initialAmount: '0' })));
      const trip = await ok(ctx.post('/api/life-events', simple({ name: 'رحلة', template: 'travel', initialAmount: '0', currency: 'USD', targetAmount: '3000' })));
      const d = await ok(ctx.post(`/api/life-events/${wedding.id}/entries`, { kind: 'contribution', amount: '7000', date: now, requestId: uuid() }));
      const id = d.history[0].id;
      await refused(ctx.put(`/api/life-events/${wedding.id}/entries/${id}`, { amount: '7000', date: now, itemId: null, notes: null, eventId: trip.id }), 422, /بالعملة نفسها/);
      const left = await ok(ctx.put(`/api/life-events/${wedding.id}/entries/${id}`, { amount: '7000', date: now, itemId: null, notes: null, eventId: car.id }));
      expect([left.history.length, left.figures.onHand]).toEqual([0, '0.00']);
      const joined = await ok(ctx.get(`/api/life-events/${car.id}`));
      expect(joined.history.map((h: { id: number }) => h.id)).toEqual([id]);
      expect(joined.figures.onHand).toBe('7000.00');
    });

    it('an entry that created a real transfer or expense keeps its amount, date and occasion; its item and note can change', async () => {
      await pro(ctx.user.id);
      const bank = await createWallet(ctx, 'البنك', '50000.00', '2024-01-01');
      const food = await idOf(ctx, 'expense_categories', 'أكل');
      const e = await ok(ctx.post('/api/life-events', simple({ initialAmount: '0', mode: 'advanced', items: [{ name: 'الشبكة', plannedAmount: '60000', priority: 'essential' }] })));
      const other = await ok(ctx.post('/api/life-events', simple({ name: 'السيارة', template: 'car', initialAmount: '0' })));
      const d = await ok(ctx.post(`/api/life-events/${e.id}/entries`, { kind: 'payment', amount: '1500', date: now, fromSavings: false, createTransaction: true, confirm: true, walletId: bank, categoryId: food, requestId: uuid() }));
      const x = d.history[0];
      const put = (body: Record<string, unknown>) => ctx.put(`/api/life-events/${e.id}/entries/${x.id}`, { amount: '1500', date: now, itemId: null, notes: null, eventId: e.id, ...body });
      await refused(put({ amount: '1600' }), 422, /أنشأت مصروفاً فعلياً/);
      await refused(put({ date: addDays(now, -1) }), 422, /أنشأت مصروفاً فعلياً/);
      await refused(put({ eventId: other.id }), 422, /أنشأت مصروفاً فعلياً/);
      const ok2 = await ok(put({ itemId: e.items[0].id, notes: 'دفعة الشبكة' }));
      expect(ok2.history[0]).toMatchObject({ id: x.id, amount: '1500.00', itemId: e.items[0].id, notes: 'دفعة الشبكة', expenseId: x.expenseId });
      const [expense] = await rows('SELECT amount FROM expense_transactions WHERE id = $1', [x.expenseId]);
      expect(expense.amount).toBe('1500.00');
      expect(await balanceOf(ctx, bank)).toBe('48500.00');
    });

    it('another account can neither edit nor move an entry (404, nothing changes)', async () => {
      await pro(ctx.user.id);
      const mine = await ok(ctx.post('/api/life-events', simple({ initialAmount: '0' })));
      const d = await ok(ctx.post(`/api/life-events/${mine.id}/entries`, { kind: 'contribution', amount: '1000', date: now, requestId: uuid() }));
      const entryId = d.history[0].id;
      const b = await ctx.registerUser('other.life@example.com', testPhone());
      await pro(b.id);
      const theirs = (await ctx.request('POST', '/api/life-events', simple({ name: 'زواجي', initialAmount: '0' }), b.cookie)).body.data;
      const body = { amount: '9999', date: now, itemId: null, notes: null };
      expect((await ctx.request('PUT', `/api/life-events/${mine.id}/entries/${entryId}`, { ...body, eventId: mine.id }, b.cookie)).status).toBe(404);
      expect((await ctx.request('PUT', `/api/life-events/${theirs.id}/entries/${entryId}`, { ...body, eventId: theirs.id }, b.cookie)).status).toBe(404);
      // Nor can the owner move it into the other account's event.
      expect((await ctx.put(`/api/life-events/${mine.id}/entries/${entryId}`, { ...body, eventId: theirs.id })).status).toBe(404);
      const [row] = await rows('SELECT event_id, amount, updated_at FROM life_event_entries WHERE id = $1', [entryId]);
      expect(row).toEqual({ event_id: mine.id, amount: '1000.00', updated_at: null });
    });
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
