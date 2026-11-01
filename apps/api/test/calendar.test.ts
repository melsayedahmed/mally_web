/**
 * The financial calendar:
 * - recurring transactions on their own schedule (a recorded occurrence is
 *   listed once, as done — never again as scheduled), associations,
 *   certificates, debts, loans and life events (Pro), each with its amount, currency,
 *   wallet and a link to the record;
 * - statuses from the date (overdue / today / soon / scheduled / done), and
 *   overdue events before the range listed apart;
 * - totals per currency (EGP and USD never added together), income and
 *   expenses apart from neutral moves;
 * - filters by type, wallet and status; one event per record and date;
 * - the range is checked; another account sees nothing.
 */
import { type CalendarResponse, addDays, addMonths, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, createWallet, idOf, testPhone } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

async function ok<T = any>(p: Promise<{ status: number; body: any }>): Promise<T> {
  const res = await p;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data as T;
}
const now = today();
const end = addDays(now, 59);
const calendar = (params = '', from = now, to = end) => ok<CalendarResponse>(ctx.get(`/api/calendar?from=${from}&to=${to}${params}`));

async function scenario() {
  const bank = await createWallet(ctx, 'البنك', '200000', '2024-01-01');
  const usd = (await ok<{ id: number }>(ctx.post('/api/wallets', { name: 'دولار', type: 'bank', openingBalance: '1000', openingDate: '2026-01-01', currency: 'USD' }))).id;
  const food = await idOf(ctx, 'expense_categories', 'أكل');
  const salary = await idOf(ctx, 'income_sources', 'مرتب');
  const rent = await ok(ctx.post('/api/recurring-transactions', { kind: 'expense', name: 'إيجار الشقة', amount: '5000', walletId: bank, categoryId: food, frequency: 'monthly', startDate: addDays(now, 5), autoCreate: false }));
  const subscription = await ok(ctx.post('/api/recurring-transactions', { kind: 'expense', name: 'اشتراك سحابي', amount: '20', walletId: usd, categoryId: food, frequency: 'monthly', startDate: addDays(now, 3), autoCreate: false }));
  // Starts today: recorded right away (the occurrence exists) — must not also be listed as scheduled.
  const pay = await ok(ctx.post('/api/recurring-transactions', { kind: 'income', name: 'مرتب', amount: '15000', walletId: bank, incomeSourceId: salary, frequency: 'monthly', startDate: now }));
  await ok(ctx.post('/api/associations', { name: 'جمعية الشغل', installmentAmount: '1000', installmentsCount: 10, startDate: now, myTurnNumber: 2, defaultWalletId: bank }));
  await ok(ctx.post('/api/certificates', { certificateNumber: 'CD-55', bankName: 'بنك مصر', principal: '100000', annualRatePercent: '24', maturityDate: addDays(now, 20), durationYears: 1, payoutFrequency: 'at_maturity', walletId: bank }));
  const loan = await ok(ctx.post('/api/loans', { date: addDays(now, -40), borrowerName: 'سامي', walletId: bank, principal: '700', dueDate: addDays(now, -10) }));
  const debt = await ok(ctx.post('/api/debts', { date: addDays(now, -5), lenderName: 'عمي', principal: '3000', walletId: bank, dueDate: addDays(now, 20) }));
  // A life event (Pro): its target date, and a cost item still to pay on its own date.
  await ctx.rawDb.query(`INSERT INTO user_plans (user_id, source, starts_at, ends_at) VALUES ($1, 'admin', now() - interval '1 day', now() + interval '30 days')`, [ctx.user.id]);
  const event = await ok(
    ctx.post('/api/life-events', { name: 'سيارة', template: 'car', mode: 'advanced', targetAmount: '90000', currency: 'EGP', targetDate: addDays(now, 40), items: [{ name: 'مقدم السيارة', plannedAmount: '30000', dueDate: addDays(now, 25) }] }),
  );
  return { bank, usd, rent, subscription, pay, loan, debt, event };
}

describe('financial calendar', () => {
  it('lists every scheduled event with its amount, currency, wallet, status and record', async () => {
    const s = await scenario();
    const cal = await calendar();
    const keys = cal.events.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);

    const rent = cal.events.filter((e) => e.source === 'recurring_expense' && e.name === 'إيجار الشقة');
    expect(rent.map((e) => e.date)).toEqual([addDays(now, 5), addMonths(addDays(now, 5), 1)]);
    expect(rent[0]).toMatchObject({ type: 'recurring', flow: 'expense', amount: '5000.00', currency: 'EGP', walletId: s.bank, walletName: 'البنك', status: 'soon', url: `/recurring-transactions?id=${s.rent.id}` });
    expect(rent[1]!.status).toBe('scheduled');

    // Recorded today: once, as done.
    const pay = cal.events.filter((e) => e.source === 'recurring_income' && e.date === now);
    expect(pay).toHaveLength(1);
    expect(pay[0]).toMatchObject({ status: 'done', flow: 'income', amount: '15000.00' });

    const association = cal.events.filter((e) => e.type === 'associations');
    expect(association.find((e) => e.source === 'association_payment' && e.date === now)).toMatchObject({ number: 1, count: 10, amount: '1000.00', status: 'today', flow: 'expense' });
    expect(association.find((e) => e.source === 'association_collection')).toMatchObject({ number: 2, amount: '10000.00', flow: 'income' });

    expect(cal.events.find((e) => e.source === 'certificate_maturity')).toMatchObject({ date: addDays(now, 20), amount: '100000.00', flow: 'neutral', url: expect.stringMatching(/^\/certificates\?certificate=\d+$/) });
    expect(cal.events.some((e) => e.source === 'certificate_return' && e.flow === 'income')).toBe(true);
    expect(cal.events.find((e) => e.source === 'debt_due')).toMatchObject({ date: addDays(now, 20), amount: '3000.00', flow: 'expense', url: `/debts?id=${s.debt.id}` });
    expect(cal.events.find((e) => e.source === 'life_event_target')).toMatchObject({ date: addDays(now, 40), amount: '90000.00', flow: 'neutral', url: `/life-events?event=${s.event.id}` });
    // A planned payment is shown, but as planned only: never an expected expense.
    expect(cal.events.find((e) => e.source === 'life_event_payment')).toMatchObject({ date: addDays(now, 25), name: 'سيارة — مقدم السيارة', amount: '30000.00', flow: 'neutral', type: 'life_events' });

    // Overdue before the range is listed apart, not lost.
    expect(cal.overdueBefore).toEqual([expect.objectContaining({ source: 'loan_due', date: addDays(now, -10), status: 'overdue', amount: '700.00', url: `/loans?id=${s.loan.id}` })]);
  });

  it('totals per currency — EGP and USD never added together — and leaves neutral moves out', async () => {
    await scenario();
    const cal = await calendar();
    const usd = cal.summary.find((x) => x.currency === 'USD')!;
    expect(usd).toMatchObject({ currency: 'USD', expense: '40.00', income: '0.00' });
    const egp = cal.summary.find((x) => x.currency === 'EGP')!;
    const egpExpense = cal.events.filter((e) => e.currency === 'EGP' && e.flow === 'expense' && e.amount).reduce((t, e) => t + Number(e.amount), 0);
    expect(Number(egp.expense)).toBeCloseTo(egpExpense, 2);
    // The certificate's principal coming back and the life event's planned amounts are neither income nor expense.
    const egpIncome = cal.events.filter((e) => e.currency === 'EGP' && e.flow === 'income' && e.amount).reduce((t, e) => t + Number(e.amount), 0);
    expect(Number(egp.income)).toBeCloseTo(egpIncome, 2);
    expect(Number(egp.income)).toBeLessThan(100000);
    // What is left excludes what is done (today's salary is recorded).
    expect(Number(egp.incomeLeft)).toBeCloseTo(Number(egp.income) - 15000, 2);
  });

  it('filters by type, wallet and status', async () => {
    const s = await scenario();
    const certs = await calendar('&types=certificates');
    expect(certs.events.length).toBeGreaterThan(0);
    expect(certs.events.every((e) => e.type === 'certificates')).toBe(true);
    expect(certs.overdueBefore).toEqual([]);

    const usd = await calendar(`&walletId=${s.usd}`);
    expect(usd.events.map((e) => e.name)).toEqual(['اشتراك سحابي', 'اشتراك سحابي']);
    expect(usd.summary.map((x) => x.currency)).toEqual(['USD']);

    const done = await calendar('&status=done');
    expect(done.events.every((e) => e.status === 'done')).toBe(true);
    const upcoming = await calendar('&status=upcoming');
    expect(upcoming.events.every((e) => ['today', 'soon', 'scheduled'].includes(e.status))).toBe(true);
    const overdue = await calendar('&status=overdue', addDays(now, -30), now);
    expect(overdue.events.map((e) => e.source)).toEqual(['loan_due']);
  });

  it('marks what is paid as done: a paid association installment and a repaid loan', async () => {
    const s = await scenario();
    const association = (await ok<any[]>(ctx.get('/api/associations')))[0];
    await ok(ctx.post(`/api/associations/${association.id}/payments`, { date: now, amount: '1000', walletId: s.bank }));
    await ok(ctx.post(`/api/loans/${s.loan.id}/repayments`, { date: now, amount: '700', walletId: s.bank }));
    const cal = await calendar('', addDays(now, -30), end);
    expect(cal.events.find((e) => e.source === 'association_payment' && e.date === now)!.status).toBe('done');
    expect(cal.events.find((e) => e.source === 'loan_due')!.status).toBe('done');
  });

  it('lists an installment loan once per installment — never again as a debt due on its last date', async () => {
    const bank = await createWallet(ctx, 'البنك', '50000', '2024-01-01');
    const loan = await ok(
      ctx.post('/api/debts', { date: now, lenderName: 'بنك التعمير', principal: '3000', walletId: bank, debtType: 'installment', loan: { firstDueDate: addDays(now, 10), frequency: 'monthly', count: 3, interestMethod: 'fixed_amount', interestAmount: '300', fees: '60' } }),
    );
    const cal = await calendar('', now, addDays(now, 99));
    const lines = cal.events.filter((e) => e.source === 'debt_installment');
    expect(lines.map((e) => [e.date, e.number, e.count])).toEqual([
      [addDays(now, 10), 1, 3],
      [addMonths(addDays(now, 10), 1), 2, 3],
      [addMonths(addDays(now, 10), 2), 3, 3],
    ]);
    expect(lines[0]).toMatchObject({ amount: '1160.00', flow: 'expense', url: `/debts?id=${loan.id}` });
    expect(cal.events.filter((e) => e.source === 'debt_due')).toEqual([]);
  });

  it('shows life events only while the account is Pro (the plans themselves stay)', async () => {
    await scenario();
    expect((await calendar('&types=life_events')).events).toHaveLength(2);
    await ctx.rawDb.query(`UPDATE user_plans SET starts_at = now() - interval '60 days', ends_at = now() - interval '30 days' WHERE user_id = $1`, [ctx.user.id]);
    expect((await calendar()).events.some((e) => e.type === 'life_events')).toBe(false);
    expect((await ctx.rawDb.query('SELECT count(*)::int AS n FROM life_events')).rows[0]).toEqual({ n: 1 });
  });

  it('checks the range and keeps each account’s calendar to itself', async () => {
    await scenario();
    expect((await ctx.get(`/api/calendar?from=${now}&to=${addDays(now, -1)}`)).status).toBe(400);
    expect((await ctx.get(`/api/calendar?from=${now}&to=${addDays(now, 120)}`)).status).toBe(400);
    expect((await ctx.get(`/api/calendar?from=${now}&to=${end}&types=bogus`)).status).toBe(400);
    const other = await ctx.registerUser('calendar-other@example.com', testPhone());
    const theirs = await ctx.request('GET', `/api/calendar?from=${now}&to=${end}`, undefined, other.cookie);
    expect(theirs.status).toBe(200);
    expect(theirs.body.data.events).toEqual([]);
  });
});
