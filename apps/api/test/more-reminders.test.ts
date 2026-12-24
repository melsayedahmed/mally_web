/**
 * The reminders added on 2026-12-22: money owed (loans you gave, simple debts), freelance payments, recurring
 * expenses before they are charged, the zakat hawl, asset installments, payday, life events (goals) and streaks
 * that end tonight — each once (dedupe), only while something is left, and never for another account. And the evening
 * reminder on a day without a recorded expense.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addDays, addHijriYears, today, translateText } from '@pfm/shared';
import { NO_MARKET_DATA } from '../src/market-data/provider';
import { plannedReminders } from '../src/services/planned-reminders.service';
import { processAllDue } from '../src/services/recurring.service';
import { dailyExpenseReminders, generateReminders, streakReminders } from '../src/services/reminders.service';
import { TEST_CRON_SECRET, type TestContext, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
let cash: number;
beforeEach(async () => {
  ctx = await createTestContext();
  cash = (await ok(ctx.post('/api/wallets', { name: 'محفظة التذكيرات', type: 'bank', openingBalance: '100000', openingDate: '2025-01-01' }))).id;
});
afterEach(async () => {
  await ctx.close();
});

async function ok<T = any>(p: Promise<{ status: number; body: any }>, status?: number): Promise<T> {
  const res = await p;
  if (status !== undefined) expect(res.status, JSON.stringify(res.body)).toBe(status);
  else expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body.data as T;
}

const pro = (userId: number) => ctx.rawDb.query(`INSERT INTO user_plans (user_id, source, starts_at, ends_at) VALUES ($1, 'admin', now() - interval '1 day', now() + interval '30 days')`, [userId]);

const notices = async (type: string, userId = ctx.user.id) =>
  (await ctx.rawDb.query<{ type: string; title: string; message: string; action_url: string; dedupe_key: string; metadata: Record<string, unknown> }>(
    'SELECT type, title, message, action_url, dedupe_key, metadata FROM notifications WHERE user_id = $1 AND type = $2 ORDER BY id',
    [userId, type],
  )).rows;

describe('money owed', () => {
  it('a loan you gave: 3 days before, on the day, and once when late; what is left; nothing once settled', async () => {
    const loan = await ok(ctx.post('/api/loans', { date: '2026-10-01', borrowerName: 'أحمد', walletId: cash, principal: '2000', dueDate: '2026-11-10' }));
    await ok(ctx.post(`/api/loans/${loan.id}/repayments`, { date: '2026-10-15', amount: '500', walletId: cash }));
    await generateReminders(ctx.rawDb, '2026-11-06'); // 4 days: too early
    expect(await notices('loan_due')).toHaveLength(0);
    await generateReminders(ctx.rawDb, '2026-11-07');
    await generateReminders(ctx.rawDb, '2026-11-08'); // same stage: not again
    const soon = await notices('loan_due');
    expect(soon).toHaveLength(1);
    expect(soon[0]!.message).toContain('أحمد');
    expect(soon[0]!.message).toContain('1,500');
    expect(soon[0]!.action_url).toBe('/loans');
    await generateReminders(ctx.rawDb, '2026-11-10');
    expect(await notices('loan_due')).toHaveLength(2);
    await generateReminders(ctx.rawDb, '2026-11-12');
    await generateReminders(ctx.rawDb, '2026-11-14');
    expect(await notices('loan_overdue')).toHaveLength(1);
    // Settled: nothing more, even for a later window.
    await ok(ctx.post(`/api/loans/${loan.id}/repayments`, { date: '2026-11-15', amount: '1500', walletId: cash }));
    await ctx.rawDb.query('DELETE FROM notifications WHERE user_id = $1', [ctx.user.id]);
    await generateReminders(ctx.rawDb, '2026-11-12');
    expect(await notices('loan_overdue')).toHaveLength(0);
  });

  it('a simple debt with a due date is reminded; one without a date never is', async () => {
    await ok(ctx.post('/api/debts', { date: '2026-10-01', lenderName: 'محمد', walletId: cash, principal: '3000', dueDate: '2026-11-20' }));
    await ok(ctx.post('/api/debts', { date: '2026-10-01', lenderName: 'بلا موعد', walletId: cash, principal: '100' }));
    await generateReminders(ctx.rawDb, '2026-11-19');
    const due = await notices('debt_due');
    expect(due).toHaveLength(1);
    expect(due[0]!.message).toContain('محمد');
    expect(due[0]!.message).toContain('غداً');
    expect(due[0]!.action_url).toBe('/debts');
  });
});

describe('freelance payments', () => {
  it('an expected payment: before it, and once when late; a received one is never reminded', async () => {
    const client = await ok(ctx.post('/api/freelance/clients', { name: 'شركة النيل' }));
    const project = await ok(ctx.post('/api/freelance/projects', { clientId: client.id, name: 'موقع', agreedAmount: '20000', startDate: '2026-09-01' }));
    const withOne = await ok(ctx.post(`/api/freelance/projects/${project.id}/obligations`, { description: 'الدفعة الأولى', amount: '5000', dueDate: '2026-10-20' }));
    const first = withOne.obligations.at(-1).id;
    const withTwo = await ok(ctx.post(`/api/freelance/projects/${project.id}/obligations`, { description: 'الدفعة الثانية', amount: '5000', dueDate: '2026-10-20' }));
    const second = withTwo.obligations.at(-1).id;
    await ok(ctx.post(`/api/freelance/projects/${project.id}/receipts`, { obligationId: second, amount: '5000', date: '2026-10-10', method: 'wallet', walletId: cash, incomeSourceId: (await ctx.get('/api/income-sources')).body.data[0].id, requestId: crypto.randomUUID() }));
    await generateReminders(ctx.rawDb, '2026-10-18');
    const due = await notices('freelance_payment_due');
    expect(due.map((n) => n.metadata.obligationId)).toEqual([first]);
    expect(due[0]!.action_url).toBe(`/freelance/projects/${project.id}`);
    await generateReminders(ctx.rawDb, '2026-10-22');
    await generateReminders(ctx.rawDb, '2026-10-23');
    expect(await notices('freelance_payment_overdue')).toHaveLength(1);
  });
});

describe('recurring expenses before they are charged', () => {
  it('1–3 days before the next date, once per date; incomes and paused rules are left out', async () => {
    const food = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
    const rule = await ok(ctx.post('/api/recurring-transactions', { kind: 'expense', name: 'نتفليكس', amount: '250', walletId: cash, categoryId: food, frequency: 'monthly', startDate: '2027-02-15', autoCreate: true }));
    await ok(ctx.post('/api/recurring-transactions', { kind: 'expense', name: 'جيم', amount: '600', walletId: cash, categoryId: food, frequency: 'monthly', startDate: '2027-02-15', autoCreate: false }));
    await ctx.rawDb.query(`UPDATE recurring_transactions SET status = 'paused' WHERE name = 'جيم'`);
    await generateReminders(ctx.rawDb, '2027-02-11'); // 4 days
    expect(await notices('recurring_upcoming')).toHaveLength(0);
    await generateReminders(ctx.rawDb, '2027-02-12');
    await generateReminders(ctx.rawDb, '2027-02-14');
    const up = await notices('recurring_upcoming');
    expect(up).toHaveLength(1);
    expect(up[0]!.title).toContain('نتفليكس');
    expect(up[0]!.message).toContain('تلقائياً');
    expect(up[0]!.action_url).toBe(`/recurring-transactions?id=${rule.id}`);
  });
});

describe('zakat hawl', () => {
  it('a week before the Hijri year completes, and on the day; each once', async () => {
    const start = '2026-01-10';
    await ok(ctx.put('/api/zakat/settings', { hawlStartDate: start }));
    const completes = addHijriYears(start, 1);
    await generateReminders(ctx.rawDb, addDays(completes, -8));
    expect(await notices('zakat_hawl_soon')).toHaveLength(0);
    await generateReminders(ctx.rawDb, addDays(completes, -6));
    await generateReminders(ctx.rawDb, addDays(completes, -3));
    expect(await notices('zakat_hawl_soon')).toHaveLength(1);
    await generateReminders(ctx.rawDb, completes);
    await generateReminders(ctx.rawDb, addDays(completes, 1));
    const done = await notices('zakat_hawl_completed');
    expect(done).toHaveLength(1);
    expect(done[0]!.action_url).toBe('/zakat');
    // The next year's hawl is reminded too.
    const next = addHijriYears(start, 2);
    await generateReminders(ctx.rawDb, next);
    expect(await notices('zakat_hawl_completed')).toHaveLength(2);
  });
});

describe('planned reminders (in each account’s own scope)', () => {
  it('an asset installment: what is left, before it and once when late; a paid one never', async () => {
    const asset = (await ok(ctx.post('/api/assets', { category: 'real_estate', subtype: 'apartment', name: 'شقة التجمع', currentValue: '3000000', purchasePrice: '3000000', purchaseDate: '2025-01-10' }))).asset;
    await ok(ctx.post(`/api/assets/${asset.id}/plan/lines`, { kind: 'installment', amount: '40000', timing: { mode: 'date', dueDate: '2027-03-01' } }));
    await ok(ctx.post(`/api/assets/${asset.id}/plan/lines`, { kind: 'installment', amount: '10000', timing: { mode: 'date', dueDate: '2027-03-02' } }));
    await ctx.rawDb.query('DELETE FROM notifications WHERE user_id = $1', [ctx.user.id]);
    await plannedReminders(ctx.rawDb, NO_MARKET_DATA, '2027-02-22'); // 7 and 8 days
    let due = await notices('asset_installment_due');
    expect(due).toHaveLength(1);
    expect(due[0]!.title).toContain('شقة التجمع');
    expect(due[0]!.message).toContain('40,000');
    expect(due[0]!.action_url).toBe(`/assets/${asset.id}`);
    await plannedReminders(ctx.rawDb, NO_MARKET_DATA, '2027-02-23');
    expect(await notices('asset_installment_due')).toHaveLength(2); // the second line's week
    await plannedReminders(ctx.rawDb, NO_MARKET_DATA, '2027-03-01');
    due = await notices('asset_installment_due');
    expect(due.filter((n) => n.dedupe_key.includes(':today:'))).toHaveLength(1);
    await plannedReminders(ctx.rawDb, NO_MARKET_DATA, '2027-03-04');
    await plannedReminders(ctx.rawDb, NO_MARKET_DATA, '2027-03-05');
    expect(await notices('asset_installment_overdue')).toHaveLength(2);
  });

  it('payday: on the day while nothing was received, and the day after', async () => {
    await ok(ctx.put('/api/salary/schedule', { frequency: 'monthly', anchorDate: '2025-01-01', amountSource: 'per_payment', slots: [{ day: 25, amount: '20000' }] }));
    await plannedReminders(ctx.rawDb, NO_MARKET_DATA, '2027-03-24');
    expect(await notices('payday_today')).toHaveLength(0);
    await plannedReminders(ctx.rawDb, NO_MARKET_DATA, '2027-03-25');
    await plannedReminders(ctx.rawDb, NO_MARKET_DATA, '2027-03-25');
    const day = await notices('payday_today');
    expect(day).toHaveLength(1);
    expect(day[0]!.message).toContain('20,000');
    expect(day[0]!.action_url).toBe('/payday');
    await plannedReminders(ctx.rawDb, NO_MARKET_DATA, '2027-03-26');
    expect(await notices('payday_missed')).toHaveLength(1);
  });

  it('a life event: a month before its date while not reached; half way once; another account sees none', async () => {
    const now = today();
    const target = addDays(now, 60);
    await pro(ctx.user.id);
    const event = await ok(ctx.post('/api/life-events', { name: 'رحلة', template: 'travel', mode: 'simple', targetAmount: '10000', currency: 'EGP', targetDate: target, initialAmount: '6000' }));
    await plannedReminders(ctx.rawDb, NO_MARKET_DATA, now);
    const half = await notices('goal_halfway');
    expect(half).toHaveLength(1);
    expect(half[0]!.message).toContain('60٪');
    expect(half[0]!.action_url).toBe(`/life-events?event=${event.id}`);
    await plannedReminders(ctx.rawDb, NO_MARKET_DATA, addDays(target, -28));
    await plannedReminders(ctx.rawDb, NO_MARKET_DATA, addDays(target, -26));
    expect(await notices('goal_deadline')).toHaveLength(1);
    expect(await notices('goal_halfway')).toHaveLength(1);
    const other = await ctx.registerUser('other-reminders@example.com', testPhone());
    expect(await notices('goal_halfway', other.id)).toHaveLength(0);
    // Pro ended: the plan stays, its reminders stop.
    await ctx.rawDb.query('DELETE FROM user_plans WHERE user_id = $1', [ctx.user.id]);
    await ctx.rawDb.query('DELETE FROM notifications WHERE user_id = $1', [ctx.user.id]);
    await plannedReminders(ctx.rawDb, NO_MARKET_DATA, addDays(target, -27));
    expect(await notices('goal_halfway')).toHaveLength(0);
    expect(await notices('goal_deadline')).toHaveLength(0);
  });
});

describe('streaks that end tonight', () => {
  it('3+ days, last active yesterday, nothing today: once a day; the evening job sends it', async () => {
    const day = today();
    await ctx.rawDb.query('INSERT INTO gamification_profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [ctx.user.id]);
    await ctx.rawDb.query('UPDATE gamification_profiles SET streak_current = 5, streak_best = 5, streak_started = $2::date, streak_last_day = $3::date WHERE user_id = $1', [ctx.user.id, addDays(day, -5), addDays(day, -1)]);
    const res = await ctx.app.inject({ method: 'GET', url: '/api/internal/evening-jobs', headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } });
    expect(res.statusCode, res.body).toBe(200);
    expect(JSON.parse(res.body).data.streaks).toMatchObject({ created: 1 });
    expect((await streakReminders(ctx.rawDb, day)).created).toBe(0);
    const n = await notices('streak_at_risk');
    expect(n).toHaveLength(1);
    expect(n[0]!.title).toContain('5');
    expect(n[0]!.action_url).toBe('/progress/streak');
    // Active today, or a short streak: nothing.
    await ctx.rawDb.query('UPDATE gamification_profiles SET streak_last_day = $2::date WHERE user_id = $1', [ctx.user.id, day]);
    expect((await streakReminders(ctx.rawDb, addDays(day, 0))).considered).toBe(0);
    await ctx.rawDb.query('UPDATE gamification_profiles SET streak_current = 2, streak_last_day = $2::date WHERE user_id = $1', [ctx.user.id, addDays(day, -1)]);
    expect((await streakReminders(ctx.rawDb, addDays(day, 1))).considered).toBe(0);
  });

  it('the evening job is refused without the cron secret', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/internal/evening-jobs' });
    expect(res.statusCode).toBe(404);
  });
});

describe('an evening with no expense recorded that day', () => {
  const day = today();
  const evening = async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/internal/evening-jobs', headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } });
    expect(res.statusCode, res.body).toBe(200);
    return JSON.parse(res.body).data as { streaks: { created: number }; expenses: { created: number; considered: number } };
  };
  const considered = async () => (await dailyExpenseReminders(ctx.rawDb, day, ctx.user.id)).considered;
  const spend = async (date: string) =>
    ok<{ id: number }>(ctx.post('/api/expenses', { date, amount: '50', walletId: cash, categoryId: (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id }));
  const recordedDaysAgo = (id: number, days: number) => ctx.rawDb.query(`UPDATE expense_transactions SET created_at = now() - make_interval(days => $2) WHERE id = $1`, [id, days]);
  const prefs = async (change: Record<string, boolean>) => ok(ctx.put('/api/notifications/preferences', { ...(await ok(ctx.get('/api/notifications/preferences'))), channels: undefined, ...change }));

  beforeEach(async () => {
    // The account has been here a while (one that joined today is left alone).
    await ctx.rawDb.query(`UPDATE users SET created_at = now() - interval '40 days' WHERE id = $1`, [ctx.user.id]);
  });

  it('one reminder an evening, saying when it last recorded one; the next evening’s replaces it', async () => {
    expect((await evening()).expenses.created).toBe(1);
    expect((await evening()).expenses.created).toBe(0);
    const first = await notices('expense_reminder');
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ title: 'امتى آخر مرة راجعت فيها مصروفك؟', message: 'لسه ما سجّلتش أي مصروف. ابدأ بمصاريف النهارده.', action_url: '/expenses' });

    const { id } = await spend(addDays(day, -10));
    await recordedDaysAgo(id, 3);
    expect((await dailyExpenseReminders(ctx.rawDb, addDays(day, 1))).created).toBe(1);
    const next = await notices('expense_reminder');
    expect(next).toHaveLength(1);
    // When it was recorded, not the date written on it.
    expect(next[0]!.message).toBe(`آخر مصروف سجّلته كان من 4 أيام (${addDays(day, -3)}). سجّل مصاريف النهارده قبل ما تنساها.`);
    await recordedDaysAgo(id, 1);
    expect((await dailyExpenseReminders(ctx.rawDb, day)).created).toBe(1);
    expect((await notices('expense_reminder')).map((n) => n.message)).toEqual(['آخر مصروف سجّلته كان امبارح. سجّل مصاريف النهارده قبل ما تنساها.']);
  });

  it('reads well in Arabic and in English, however long ago it was', async () => {
    const { id } = await spend(addDays(day, -60));
    const said = async (days: number) => {
      await recordedDaysAgo(id, days);
      await ctx.rawDb.query('DELETE FROM notifications WHERE user_id = $1', [ctx.user.id]);
      await dailyExpenseReminders(ctx.rawDb, day, ctx.user.id);
      const [notice] = await notices('expense_reminder');
      expect(translateText(notice!.title, 'en')).toBe('When did you last go over your spending?');
      return [notice!.message, translateText(notice!.message, 'en')];
    };
    const ar = (since: string, days: number) => `آخر مصروف سجّلته كان من ${since} (${addDays(day, -days)}). سجّل مصاريف النهارده قبل ما تنساها.`;
    const en = (since: string, days: number) => `You last recorded an expense ${since} ago (${addDays(day, -days)}). Add today’s before you forget them.`;
    expect(await said(2)).toEqual([ar('يومين', 2), en('two days', 2)]);
    expect(await said(5)).toEqual([ar('5 أيام', 5), en('5 days', 5)]);
    expect(await said(24)).toEqual([ar('24 يوم', 24), en('24 days', 24)]);
  });

  it('what the app records by itself is not the account recording; an expense recorded today is, whatever its date', async () => {
    const food = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
    await ok(ctx.post('/api/recurring-transactions', { kind: 'expense', name: 'نتفليكس', amount: '250', walletId: cash, categoryId: food, frequency: 'monthly', startDate: day, autoCreate: true }));
    await processAllDue(ctx.rawDb, day, (_id, err) => { throw err; });
    const second = (await ok(ctx.post('/api/wallets', { name: 'محفظة تانية', type: 'bank', openingBalance: '0', openingDate: '2025-01-01' }))).id;
    const transfer = await ok<{ id: number }>(ctx.post('/api/transfers', { date: day, amount: '100', fromWalletId: cash, toWalletId: second }));
    await ctx.rawDb.query(`INSERT INTO expense_transactions (user_id, date, amount, wallet_id, category_id, description, transfer_id) VALUES ($1, $2::date, 5, $3, $4, 'رسوم تحويل', $5)`, [ctx.user.id, day, cash, food, transfer.id]);
    const recorded = (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM expense_transactions WHERE user_id = $1', [ctx.user.id])).rows[0]!.n;
    expect(recorded).toBe(2);
    expect(await considered()).toBe(1);
    await spend(addDays(day, -2));
    expect(await considered()).toBe(0);
  });

  it('its own switch, whatever the financial reminders’; not on the day of joining, nor to a suspended account', async () => {
    const joined = await ctx.registerUser('joined-today@example.com', testPhone());
    await prefs({ inAppExpenseReminder: false });
    expect((await evening()).expenses).toEqual({ created: 0, considered: 0 });
    await prefs({ inAppFinancial: false, inAppExpenseReminder: true });
    expect((await evening()).expenses.created).toBe(1);
    expect(await notices('expense_reminder', joined.id)).toHaveLength(0);
    await ctx.rawDb.query(`UPDATE users SET status = 'suspended' WHERE id = $1`, [ctx.user.id]);
    expect((await dailyExpenseReminders(ctx.rawDb, addDays(day, 1), ctx.user.id)).considered).toBe(0);
  });

  it('a streak that ends tonight: that notice alone; with the streak notices off, this one', async () => {
    await ctx.rawDb.query('INSERT INTO gamification_profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [ctx.user.id]);
    await ctx.rawDb.query('UPDATE gamification_profiles SET streak_current = 5, streak_best = 5, streak_started = $2::date, streak_last_day = $3::date WHERE user_id = $1', [ctx.user.id, addDays(day, -5), addDays(day, -1)]);
    const both = await evening();
    expect([both.streaks.created, both.expenses.created]).toEqual([1, 0]);
    await ctx.rawDb.query('DELETE FROM notifications WHERE user_id = $1', [ctx.user.id]);
    await prefs({ inAppProgress: false });
    const only = await evening();
    expect([only.streaks.created, only.expenses.created]).toEqual([0, 1]);
  });
});
