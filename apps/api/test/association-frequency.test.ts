/**
 * Association frequency through the API: weekly / biweekly / monthly
 * associations with shares, older associations unchanged, today's period and
 * the main action, several installments in a month, edit rules and reminders.
 */
import { addDays, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateReminders } from '../src/services/reminders.service';
import { type TestContext, balanceOf, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let cash: number;
const TODAY = today();

beforeEach(async () => {
  ctx = await createTestContext();
  cash = await createWallet(ctx, 'Cash', '50000.00', '2026-01-01');
});
afterEach(() => ctx.close());

const create = (extra: Record<string, unknown> = {}) =>
  ctx.post('/api/associations', { name: 'جمعية', startDate: '2026-10-01', installmentsCount: 10, shareAmount: '1000', ...extra });
const pay = (id: number, date: string) => ctx.post(`/api/associations/${id}/payments`, { date, walletId: cash });

describe('creating associations of every frequency', () => {
  it.each([
    ['monthly', '2027-07-01'],
    ['biweekly', '2027-02-04'],
    ['weekly', '2026-12-03'],
  ] as const)('%s: 10 periods × 1,000 = 10,000; end date %s', async (frequency, endDate) => {
    const res = await create({ frequency, myTurnNumber: 6 });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      frequency,
      installmentsCount: 10,
      shares: '1',
      shareAmount: '1000.00',
      installmentAmount: '1000.00',
      totalAmount: '10000.00',
      collectionAmount: '10000.00',
      endDate,
    });
    expect(res.body.data.timeline).toHaveLength(10);
  });

  it('1.5 shares of 1,000 every two weeks: 1,500 per period; a whole turn (10,000) and a half turn (5,000) = 15,000', async () => {
    const { body } = await create({ frequency: 'biweekly', shares: 1.5, collectionTurns: [6, 9] });
    expect(body.data).toMatchObject({ shares: '1.5', installmentAmount: '1500.00', collectionAmount: '15000.00', payoutDate: '2026-12-10', turnsRequired: 2 });
    expect(body.data.turns.map((t: { label: string; amount: string }) => [t.label, t.amount])).toEqual([
      ['الحصة الأولى', '10000.00'],
      ['الحصة الثانية (نصف حصة)', '5000.00'],
    ]);
    expect(body.data.timeline[5]).toMatchObject({ number: 6, label: 'الفترة 6', start: '2026-12-10', end: '2026-12-23', isTurn: true });
  });

  it('rejects invalid combinations', async () => {
    for (const extra of [
      { frequency: 'daily' },
      { shares: 0 },
      { myTurnNumber: 11 },
      { myTurnNumber: 0 },
      { shareAmount: '-5' },
      { installmentsCount: 0 },
      { shares: '1.5', shareAmount: '0.01' },
    ]) {
      expect((await create(extra)).status).toBe(400);
    }
  });
});

describe('older associations keep working unchanged', () => {
  it('an association without frequency or shares reads as monthly, one share, same figures', async () => {
    const { body } = await ctx.post('/api/associations', {
      name: 'قديمة',
      installmentAmount: '2000',
      installmentsCount: 10,
      startDate: '2026-01-31',
      currentInstallment: 3,
    });
    // As stored before this change: no per-share amount.
    await ctx.rawDb.query('UPDATE associations SET share_amount = NULL WHERE id = $1', [body.data.id]);
    const res = await ctx.get(`/api/associations/${body.data.id}`);
    expect(res.body.data).toMatchObject({
      frequency: 'monthly',
      shares: '1',
      shareAmount: '2000.00',
      installmentAmount: '2000.00',
      totalAmount: '20000.00',
      paidAmount: '6000.00',
      endDate: '2026-10-31',
    });
    // Editing only the name leaves amounts alone.
    expect((await ctx.patch(`/api/associations/${body.data.id}`, { name: 'قديمة 2' })).body.data).toMatchObject({
      name: 'قديمة 2',
      installmentAmount: '2000.00',
    });
    // Saving the form as it is (shares and contribution unchanged) works even with recorded payments.
    expect((await pay(body.data.id, '2026-04-30')).status).toBe(201);
    const saved = await ctx.patch(`/api/associations/${body.data.id}`, { frequency: 'monthly', shares: '1', shareAmount: '2000.00' });
    expect(saved.status).toBe(200);
  });
});

describe('payments, obligations and today’s period', () => {
  it('a weekly association records each installment as an expense and owes several installments a month', async () => {
    const { body } = await create({ frequency: 'weekly', shares: '2', shareAmount: '500' });
    const id = body.data.id;
    expect((await pay(id, '2026-10-01')).body.data).toMatchObject({ currentInstallment: 1, paidAmount: '1000.00' });
    expect((await pay(id, '2026-10-08')).body.data).toMatchObject({ currentInstallment: 2, paidAmount: '2000.00' });
    expect(await balanceOf(ctx, cash)).toBe('48000.00');

    const obligations = (await ctx.get('/api/associations/obligations?year=2026&month=10')).body.data;
    expect(obligations.items.map((o: { installmentNumber: number; dueDate: string; paid: boolean }) => [o.installmentNumber, o.dueDate, o.paid])).toEqual([
      [1, '2026-10-01', true],
      [2, '2026-10-08', true],
      [3, '2026-10-15', false],
      [4, '2026-10-22', false],
      [5, '2026-10-29', false],
    ]);
    expect(obligations).toMatchObject({ total: '5000.00', paid: '2000.00', unpaid: '3000.00' });
  });

  it('today’s period and the main action come from the date and the frequency', async () => {
    // Started two weeks ago → today is week 3; the turn is week 3 → «استلام الجمعية».
    const start = addDays(TODAY, -14);
    const turnNow = await create({ frequency: 'weekly', startDate: start, myTurnNumber: 3, currentInstallment: 2 });
    expect(turnNow.body.data.currentPeriod).toEqual({ state: 'active', number: 3 });
    expect(turnNow.body.data.action).toMatchObject({ kind: 'collect', amount: '10000.00', number: 3, turnId: turnNow.body.data.turns[0].id });

    const notTurn = await create({ frequency: 'weekly', startDate: start, myTurnNumber: 7, currentInstallment: 2 });
    expect(notTurn.body.data.action).toEqual({ kind: 'pay', amount: '1000.00', number: 3, turnId: null });

    const biweekly = await create({ frequency: 'biweekly', startDate: start, myTurnNumber: 2 });
    expect(biweekly.body.data.currentPeriod.number).toBe(2);
    expect(biweekly.body.data.action.kind).toBe('collect');

    const upcoming = await create({ startDate: addDays(TODAY, 3) });
    expect(upcoming.body.data.currentPeriod).toEqual({ state: 'upcoming', number: null });
    expect(upcoming.body.data.action).toMatchObject({ kind: 'pay', number: 1 });
  });
});

describe('edit rules', () => {
  it('frequency, shares and contribution are fixed once installments are recorded; before that they recompute everything', async () => {
    const { body } = await create({ frequency: 'monthly', myTurnNumber: 4 });
    const id = body.data.id;
    const changed = await ctx.patch(`/api/associations/${id}`, { frequency: 'weekly', shares: '1.5', collectionTurns: [4, 5] });
    expect(changed.status).toBe(200);
    expect(changed.body.data).toMatchObject({ frequency: 'weekly', installmentAmount: '1500.00', endDate: '2026-12-03', payoutDate: '2026-10-22' });

    await pay(id, '2026-10-01');
    for (const patch of [{ frequency: 'monthly' }, { shares: '2' }, { shareAmount: '900' }]) {
      const res = await ctx.patch(`/api/associations/${id}`, patch);
      expect(res.status).toBe(422);
    }
    // The turn must stay within the periods.
    expect((await ctx.patch(`/api/associations/${id}`, { myTurnNumber: 11 })).status).toBe(422);
  });
});

describe('reminders follow the frequency', () => {
  it('lead time per frequency (monthly 3 days, biweekly 2, weekly 1), missed installments, the turn, once only', async () => {
    const weekly = (await create({ name: 'أسبوعية', frequency: 'weekly', startDate: '2026-10-01', myTurnNumber: 2 })).body.data.id;
    await create({ name: 'كل أسبوعين', frequency: 'biweekly', startDate: '2026-10-03' });
    await create({ name: 'شهرية', frequency: 'monthly', startDate: '2026-10-04' });
    await pay(weekly, '2026-10-01');

    const run = (date: string) => generateReminders(ctx.rawDb, date as never, ctx.user.id);
    const reminders = async () =>
      (await ctx.rawDb.query<{ type: string; message: string }>(`SELECT type, message FROM notifications WHERE type LIKE 'association%' ORDER BY id`)).rows;

    await run('2026-09-30'); // nothing within its lead time yet (weekly: 8 days, biweekly: 3, monthly: 4)
    expect(await reminders()).toEqual([]);

    await run('2026-10-01'); // biweekly in 2 days, monthly in 3 days
    expect(
      (await reminders()).map((n) => [n.type, n.message.includes('كل أسبوعين') ? 'biweekly' : n.message.includes('شهرية') ? 'monthly' : 'weekly']),
    ).toEqual([
      ['association_due', 'biweekly'],
      ['association_due', 'monthly'],
    ]);

    await run('2026-10-07'); // weekly installment 2 (its turn) is tomorrow; the other two were missed
    const after = await reminders();
    const weeklyDue = after.find((n) => n.type === 'association_due' && n.message.includes('أسبوعية'));
    expect(weeklyDue?.message).toContain('الأسبوع 2');
    expect(weeklyDue?.message).toContain('غداً');
    expect(after.filter((n) => n.type === 'association_turn').map((n) => n.message)).toEqual([expect.stringContaining('أسبوعية')]);
    expect(after.filter((n) => n.type === 'association_overdue')).toHaveLength(2);

    await run('2026-10-07'); // same day again: nothing new
    expect(await reminders()).toHaveLength(after.length);
  });
});
