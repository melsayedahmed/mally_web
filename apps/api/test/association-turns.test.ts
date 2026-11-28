/**
 * Collection turns through the API: one turn per share, collected one at a
 * time (one slot's pot each), each booked as income of what was received; checked
 * choices; one user's turns out of another's reach; all-or-nothing writes;
 * older associations carried over.
 */
import { addMonths, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import { generateReminders } from '../src/services/reminders.service';
import { type TestContext, balanceOf, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let cash: number;
const TODAY = today();
/** Started two months ago: today is month 3. */
const START = addMonths(TODAY, -2);

beforeEach(async () => {
  ctx = await createTestContext();
  cash = await createWallet(ctx, 'Cash', '50000.00', '2025-01-01');
});
afterEach(() => ctx.close());

const create = (extra: Record<string, unknown> = {}) =>
  ctx.post('/api/associations', { name: 'جمعية', startDate: START, installmentsCount: 10, shareAmount: '1000', ...extra });
const collect = (id: number, turnId: number, extra: Record<string, unknown> = {}) =>
  ctx.post(`/api/associations/${id}/turns/${turnId}/collect`, { date: TODAY, walletId: cash, ...extra });
type Turn = { id: number; label: string; periodNumber: number; amount: string; status: string; remainingAmount: string };
const summary = (turns: Turn[]) => turns.map((t) => [t.label, t.periodNumber, t.amount, t.status]);

describe('one turn per share', () => {
  it('1 share → 1 turn: pays 1,000 a period, collects 10,000 once', async () => {
    const { body } = await create({ collectionTurns: [3] });
    expect(body.data).toMatchObject({
      shares: '1',
      installmentAmount: '1000.00',
      turnsRequired: 1,
      totalShares: 10,
      poolPerPeriod: '10000.00',
      turnAmount: '10000.00',
      collectionAmount: '10000.00',
      myTurnNumber: 3,
    });
    expect(summary(body.data.turns)).toEqual([['الحصة الأولى', 3, '10000.00', 'current']]);
    expect(body.data.action).toMatchObject({ kind: 'collect', amount: '10000.00' });
  });

  it('2 shares → 2 turns (months 3 and 7): pays 2,000 a period; 10,000 per turn; 20,000 in all', async () => {
    const { body } = await create({ shares: 2, collectionTurns: [3, 7] });
    expect(body.data).toMatchObject({ installmentAmount: '2000.00', turnsRequired: 2, turnAmount: '10000.00', collectionAmount: '20000.00' });
    expect(summary(body.data.turns)).toEqual([
      ['الحصة الأولى', 3, '10000.00', 'current'],
      ['الحصة الثانية', 7, '10000.00', 'upcoming'],
    ]);
    // Today is month 3: collect ONE share — 10,000, never 20,000.
    expect(body.data.action).toMatchObject({ kind: 'collect', amount: '10000.00', number: 3, turnId: body.data.turns[0].id });
    const timeline = body.data.timeline.filter((p: { isTurn: boolean }) => p.isTurn);
    expect(timeline.map((p: { number: number; turn: { label: string; amount: string } }) => [p.number, p.turn.label, p.turn.amount])).toEqual([
      [3, 'الحصة الأولى', '10000.00'],
      [7, 'الحصة الثانية', '10000.00'],
    ]);
  });

  it('3 shares → 3 turns: 3,000 a period; each turn 10,000; 30,000 in all', async () => {
    const { body } = await create({ shares: 3, collectionTurns: [1, 5, 9] });
    expect(body.data).toMatchObject({ installmentAmount: '3000.00', turnsRequired: 3, collectionAmount: '30000.00' });
    expect(body.data.turns.map((t: Turn) => [t.label, t.periodNumber, t.amount])).toEqual([
      ['الحصة الأولى', 1, '10000.00'],
      ['الحصة الثانية', 5, '10000.00'],
      ['الحصة الثالثة', 9, '10000.00'],
    ]);
  });

  it('1.5 shares → a whole turn and a half turn (half the pot)', async () => {
    const { body } = await create({ shares: '1.5', collectionTurns: [2, 8] });
    expect(body.data.turns.map((t: Turn) => [t.label, t.amount])).toEqual([
      ['الحصة الأولى', '10000.00'],
      ['الحصة الثانية (نصف حصة)', '5000.00'],
    ]);
    expect(body.data.collectionAmount).toBe('15000.00');
  });

  it('rejects duplicate, missing, extra and out-of-range turns, and more shares than slots', async () => {
    for (const extra of [
      { shares: 2, collectionTurns: [3, 3] },
      { shares: 2, collectionTurns: [3] },
      { shares: 1, collectionTurns: [3, 7] },
      { shares: 2, collectionTurns: [0, 7] },
      { shares: 2, collectionTurns: [3, 11] },
      { shares: 11, collectionTurns: [] },
      { shares: '1.25', collectionTurns: [3, 7] },
      { shares: 2, myTurnNumber: 3 }, // one legacy turn for two shares
    ]) {
      const res = await create(extra);
      expect(res.status, JSON.stringify(extra)).toBe(400);
    }
    // Not chosen yet is fine.
    expect((await create({ shares: 2 })).body.data.turns).toEqual([]);
  });
});

describe('collecting turn by turn', () => {
  it('first turn collected → «تم الاستلام», the second stays upcoming; then the second; then everything is collected', async () => {
    const { body } = await create({ shares: 2, collectionTurns: [3, 7] });
    const [first, second] = body.data.turns as Turn[];
    const before = await balanceOf(ctx, cash);

    const one = await collect(body.data.id, first!.id);
    expect(one.status).toBe(201);
    expect(summary(one.body.data.turns)).toEqual([
      ['الحصة الأولى', 3, '10000.00', 'collected'],
      ['الحصة الثانية', 7, '10000.00', 'upcoming'],
    ]);
    expect(one.body.data).toMatchObject({ receivedAmount: '10000.00', remainingToReceive: '10000.00' });
    expect(one.body.data.action).toMatchObject({ kind: 'pay', amount: '2000.00' }); // back to paying the installment
    expect(one.body.data.payouts).toMatchObject([{ amount: '10000.00', turnId: first!.id }]);
    expect(Number(await balanceOf(ctx, cash)) - Number(before)).toBe(10000);

    // The same turn cannot be collected twice.
    expect((await collect(body.data.id, first!.id)).status).toBe(422);

    const two = await collect(body.data.id, second!.id);
    expect(two.status).toBe(201);
    expect(two.body.data.turns.map((t: Turn) => t.status)).toEqual(['collected', 'collected']);
    expect(two.body.data).toMatchObject({ receivedAmount: '20000.00', remainingToReceive: '0.00' });
    expect(Number(await balanceOf(ctx, cash)) - Number(before)).toBe(20000);

    // Each collection is one income record of what was received; the association keeps going until its installments are paid.
    expect((await ctx.rawDb.query<{ amount: string }>('SELECT amount::text FROM income_transactions ORDER BY id')).rows.map((r) => r.amount)).toEqual(['10000.00', '10000.00']);
    expect(two.body.data.status).toBe('active');
  });

  it('deleting a turn’s payout reopens that turn; turns cannot be changed while something is collected', async () => {
    const { body } = await create({ shares: 2, collectionTurns: [3, 7] });
    const collected = await collect(body.data.id, body.data.turns[0].id);
    expect((await ctx.patch(`/api/associations/${body.data.id}`, { collectionTurns: [4, 7] })).status).toBe(422);
    expect((await ctx.patch(`/api/associations/${body.data.id}`, { shares: 3, collectionTurns: [3, 7, 9] })).status).toBe(422);
    const payoutId = collected.body.data.payouts[0].id;
    const reopened = await ctx.del(`/api/associations/${body.data.id}/payouts/${payoutId}`);
    expect(reopened.body.data.turns[0].status).toBe('current');
    const moved = await ctx.patch(`/api/associations/${body.data.id}`, { collectionTurns: [4, 7] });
    expect(moved.status).toBe(200);
    expect(moved.body.data.turns.map((t: Turn) => t.periodNumber)).toEqual([4, 7]);
    expect(moved.body.data.myTurnNumber).toBe(4);
  });

  it('all or nothing: a collection into an unusable wallet records nothing', async () => {
    const { body } = await create({ collectionTurns: [3] });
    await ctx.rawDb.query(`UPDATE wallets SET status = 'inactive' WHERE id = $1`, [cash]);
    expect((await collect(body.data.id, body.data.turns[0].id)).status).toBeGreaterThanOrEqual(400);
    expect((await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM association_payouts')).rows[0]!.n).toBe(0);
  });

  it('shares and turns change together before anything is collected', async () => {
    const { body } = await create({ shares: 1, collectionTurns: [3] });
    expect((await ctx.patch(`/api/associations/${body.data.id}`, { shares: 2 })).status).toBe(422); // the second turn is missing
    const res = await ctx.patch(`/api/associations/${body.data.id}`, { shares: 2, collectionTurns: [3, 8] });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ installmentAmount: '2000.00', turnsRequired: 2 });
    expect((await ctx.patch(`/api/associations/${body.data.id}`, { name: 'اسم جديد' })).status).toBe(200);
  });
});

describe('isolation', () => {
  it('another user cannot see, collect or change someone’s turns', async () => {
    const { body } = await create({ shares: 2, collectionTurns: [3, 7] });
    const turnId = body.data.turns[0].id;
    const b = await ctx.registerUser('b.turns@example.com', testPhone());
    const asB = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) => ctx.request(method, url, payload, b.cookie);
    const bWallet = (await asB('POST', '/api/wallets', { name: 'B', type: 'cash', openingBalance: '100.00', openingDate: '2025-01-01' })).body.data.id;

    expect((await asB('GET', `/api/associations/${body.data.id}`)).status).toBe(404);
    expect((await asB('POST', `/api/associations/${body.data.id}/turns/${turnId}/collect`, { date: TODAY, walletId: bWallet })).status).toBe(404);
    expect((await asB('PATCH', `/api/associations/${body.data.id}`, { collectionTurns: [1, 2] })).status).toBe(404);
    // B's own association cannot borrow A's turn either.
    const own = await asB('POST', '/api/associations', { name: 'ب', startDate: START, installmentsCount: 10, shareAmount: '100', collectionTurns: [3] });
    expect((await asB('POST', `/api/associations/${own.body.data.id}/turns/${turnId}/collect`, { date: TODAY, walletId: bWallet })).status).toBe(404);
    // Through the database too: B's scope sees none of A's turns.
    const seen = await ctx.rawDb.transaction(async (tx) => {
      await tx.query(`SELECT set_config('app.user_id', $1, true)`, [String(b.id)]);
      await tx.exec('SET LOCAL ROLE pfm_app');
      return (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM association_turns')).rows[0]!.n;
    });
    expect(seen).toBe(1); // only B's own turn
    expect((await ctx.get(`/api/associations/${body.data.id}`)).body.data.turns.map((t: Turn) => t.status)).toEqual(['current', 'upcoming']);
  });
});

describe('existing associations', () => {
  it('a payout recorded without a turn (as before) counts for the first open turn', async () => {
    const { body } = await create({ collectionTurns: [3] });
    await ctx.post(`/api/associations/${body.data.id}/payouts`, { date: TODAY, walletId: cash, amount: '10000.00' });
    const res = await ctx.get(`/api/associations/${body.data.id}`);
    expect(res.body.data.turns[0]).toMatchObject({ status: 'collected', receivedAmount: '10000.00' });
    expect(res.body.data.action.kind).toBe('pay');
  });

  it('the migration turns each existing my_turn_number into a first turn and changes nothing else', async () => {
    const db = await openDatabase();
    try {
      await runMigrations(
        db,
        migrations.filter((m) => m.id < '0026'),
      );
      const user = (await db.query<{ id: number }>(`INSERT INTO users (email) VALUES ('legacy@example.com') RETURNING id`)).rows[0]!.id;
      const insert = (name: string, turn: number | null) =>
        db.query(
          `INSERT INTO associations (user_id, name, installments_count, installment_amount, start_date, my_turn_number) VALUES ($1, $2, 10, 2000, '2026-01-31', $3)`,
          [user, name, turn],
        );
      await insert('مع دور', 5);
      await insert('بدون دور', null);
      const before = (await db.query('SELECT * FROM associations ORDER BY id')).rows;
      await runMigrations(db);
      // Every existing column unchanged; later migrations only add columns (0105's month days and 0119's half turns stay empty).
      const after = (await db.query<Record<string, unknown>>('SELECT * FROM associations ORDER BY id')).rows;
      expect(after.map(({ month_day_1, month_day_2, half_turns, ...rest }) => (expect([month_day_1, month_day_2, half_turns]).toEqual([null, null, null]), rest))).toEqual(before);
      const turns = (
        await db.query<{ turn_number: number; period_number: number; weight: string }>(
          `SELECT turn_number, period_number, weight::float8::text AS weight FROM association_turns`,
        )
      ).rows;
      expect(turns).toEqual([{ turn_number: 1, period_number: 5, weight: '1' }]);
    } finally {
      await db.close();
    }
  });
});

describe('reminders', () => {
  it('each share’s turn is announced separately', async () => {
    await create({ name: 'الحصتين', shares: 2, startDate: '2026-10-01', collectionTurns: [1, 2] });
    await generateReminders(ctx.rawDb, '2026-09-30' as never, ctx.user.id);
    await generateReminders(ctx.rawDb, '2026-10-30' as never, ctx.user.id);
    const messages = (await ctx.rawDb.query<{ message: string }>(`SELECT message FROM notifications WHERE type = 'association_turn' ORDER BY id`)).rows.map(
      (r) => r.message,
    );
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain('الحصة الأولى');
    expect(messages[1]).toContain('الحصة الثانية');
  });
});
