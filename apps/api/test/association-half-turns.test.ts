/**
 * Half turns («دورين، كل دور نص فرد»): a share held as two half turns pays one share's installment and collects
 * half the pot in each of two periods. Through the API: create, collect, edit the split, refusals, and older
 * associations (no split stored) unchanged.
 */
import { addMonths, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet } from './helpers';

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
type Turn = { id: number; periodNumber: number; weight: string; amount: string; status: string };
const shape = (turns: Turn[]) => turns.map((t) => [t.periodNumber, t.weight, t.amount, t.status]);

describe('one share as two half turns', () => {
  it('pays 1,000 a period, collects 5,000 in month 3 and 5,000 in month 8 (10,000 in all)', async () => {
    const res = await create({ shares: 1, halfTurns: 2, collectionTurns: [3, 8] });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      shares: '1',
      halfTurns: 2,
      installmentAmount: '1000.00',
      turnsRequired: 2,
      collectionAmount: '10000.00',
      myTurnNumber: 3,
    });
    expect(shape(res.body.data.turns)).toEqual([
      [3, '0.5', '5000.00', 'current'],
      [8, '0.5', '5000.00', 'upcoming'],
    ]);
    expect(res.body.data.action).toMatchObject({ kind: 'collect', amount: '5000.00', turnId: res.body.data.turns[0].id });

    // Collecting today's half turn books 5,000 — never the whole pot.
    const before = await balanceOf(ctx, cash);
    const got = await ctx.post(`/api/associations/${res.body.data.id}/turns/${res.body.data.turns[0].id}/collect`, { date: TODAY, walletId: cash });
    expect(got.status).toBe(201);
    expect(Number(await balanceOf(ctx, cash)) - Number(before)).toBe(5000);
    const after = (await ctx.get(`/api/associations/${res.body.data.id}`)).body.data;
    expect(shape(after.turns)).toEqual([
      [3, '0.5', '5000.00', 'collected'],
      [8, '0.5', '5000.00', 'upcoming'],
    ]);
  });

  it('2 shares as one whole turn and two half turns', async () => {
    const { body } = await create({ shares: 2, halfTurns: 2, collectionTurns: [2, 5, 9] });
    expect(body.data).toMatchObject({ installmentAmount: '2000.00', halfTurns: 2, turnsRequired: 3, collectionAmount: '20000.00' });
    expect(body.data.turns.map((t: Turn) => [t.weight, t.amount])).toEqual([
      ['1', '10000.00'],
      ['0.5', '5000.00'],
      ['0.5', '5000.00'],
    ]);
  });

  it('the default split stays null and behaves as before', async () => {
    const { body } = await create({ shares: 1, halfTurns: 0, collectionTurns: [3] });
    expect(body.data).toMatchObject({ halfTurns: null, turnsRequired: 1 });
    const plain = (await create({ shares: 1.5, collectionTurns: [3, 6] })).body.data;
    expect(plain).toMatchObject({ halfTurns: null, turnsRequired: 2 });
    expect(plain.turns.map((t: Turn) => t.weight)).toEqual(['1', '0.5']);
  });

  it('refuses a split that does not fit, or turns that do not match it', async () => {
    expect((await create({ shares: 1, halfTurns: 1 })).status).toBe(400);
    expect((await create({ shares: 1, halfTurns: 4 })).status).toBe(400);
    expect((await create({ shares: 1, halfTurns: 2, collectionTurns: [3] })).status).toBe(400);
    expect((await create({ shares: 1, halfTurns: 2, collectionTurns: [3, 3] })).status).toBe(400);
    // The database refuses it too, whatever the client.
    const { body } = await create({ shares: 1, collectionTurns: [3] });
    await expect(ctx.rawDb.query('UPDATE associations SET half_turns = 1 WHERE id = $1', [body.data.id])).rejects.toThrow(/chk_associations_half_turns/);
    await expect(ctx.rawDb.query('UPDATE associations SET half_turns = 4 WHERE id = $1', [body.data.id])).rejects.toThrow(/chk_associations_half_turns/);
  });
});

describe('editing the split', () => {
  it('a whole turn becomes two half turns (turns given with it), and back', async () => {
    const { body } = await create({ shares: 1, collectionTurns: [3] });
    const id = body.data.id;
    // Two half turns need two periods.
    expect((await ctx.patch(`/api/associations/${id}`, { halfTurns: 2 })).status).toBe(422);
    const split = await ctx.patch(`/api/associations/${id}`, { halfTurns: 2, collectionTurns: [3, 9] });
    expect(split.status).toBe(200);
    expect(split.body.data).toMatchObject({ halfTurns: 2, installmentAmount: '1000.00', collectionAmount: '10000.00' });
    expect(shape(split.body.data.turns)).toEqual([
      [3, '0.5', '5000.00', 'current'],
      [9, '0.5', '5000.00', 'upcoming'],
    ]);
    // A name edit keeps the split.
    expect((await ctx.patch(`/api/associations/${id}`, { name: 'جمعية العائلة' })).body.data).toMatchObject({ halfTurns: 2, turnsRequired: 2 });
    const back = await ctx.patch(`/api/associations/${id}`, { halfTurns: null, collectionTurns: [3] });
    expect(back.status).toBe(200);
    expect(back.body.data).toMatchObject({ halfTurns: null, turnsRequired: 1 });
    expect(shape(back.body.data.turns)).toEqual([[3, '1', '10000.00', 'current']]);
  });

  it('a split that no longer fits new shares falls back to the default', async () => {
    const { body } = await create({ shares: 1, halfTurns: 2, collectionTurns: [3, 8] });
    const res = await ctx.patch(`/api/associations/${body.data.id}`, { shares: 1.5, collectionTurns: [3, 8] });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ halfTurns: null, turnsRequired: 2, installmentAmount: '1500.00' });
    expect(res.body.data.turns.map((t: Turn) => t.weight)).toEqual(['1', '0.5']);
  });

  it('refuses changing the split after a collection', async () => {
    const { body } = await create({ shares: 1, halfTurns: 2, collectionTurns: [3, 8] });
    await ctx.post(`/api/associations/${body.data.id}/turns/${body.data.turns[0].id}/collect`, { date: TODAY, walletId: cash });
    const res = await ctx.patch(`/api/associations/${body.data.id}`, { halfTurns: null, collectionTurns: [3] });
    expect(res.status).toBe(422);
    // Nothing changed: the split and its turns are as they were.
    const now = (await ctx.get(`/api/associations/${body.data.id}`)).body.data;
    expect(now).toMatchObject({ halfTurns: 2, turnsRequired: 2 });
  });
});
