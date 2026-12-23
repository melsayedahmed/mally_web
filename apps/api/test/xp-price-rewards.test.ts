/**
 * XP for keeping prices current (migration 0089): a stock price and a gold
 * price saved each earn their daily XP once per account per day, only when a
 * price actually changed and the save succeeded; XP milestone bonuses are
 * granted once each when the total crosses them, from any source; the
 * historical backfill credits verified past days once, within the daily
 * limit, and the milestones already reached.
 *
 * Since 0144 gold prices and since 0145 listed stocks' prices are fetched automatically and both rules are switched
 * off; the machinery is kept (the rules can be switched on again), so these tests switch them on and check them the
 * same way.
 */
import { todayIn } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { backfillXpPrices } from '../src/gamification/backfill';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext;
const TODAY = () => todayIn('Africa/Cairo');
const RULES = ['daily_stock_prices', 'daily_gold_prices'];

beforeEach(async () => {
  ctx = await createTestContext();
  expect((await ctx.rawDb.query(`SELECT action, enabled FROM xp_rules WHERE action = ANY($1::text[]) ORDER BY action`, [RULES])).rows).toEqual([
    { action: 'daily_gold_prices', enabled: false },
    { action: 'daily_stock_prices', enabled: false },
  ]);
  await ctx.rawDb.query(`UPDATE xp_rules SET enabled = true WHERE action = ANY($1::text[])`, [RULES]);
});
afterEach(() => ctx.close());

const ledger = async (action?: string, userId = ctx.user.id) =>
  (
    await ctx.rawDb.query<{ action: string; xp: number; dedupe_key: string; day: string; metadata: Record<string, unknown> }>(
      'SELECT action, xp, dedupe_key, day::text AS day, metadata FROM xp_transactions WHERE user_id = $1 ORDER BY id',
      [userId],
    )
  ).rows.filter((r) => !action || r.action === action);
const totalXp = async (userId = ctx.user.id) =>
  (await ctx.rawDb.query<{ total_xp: number }>('SELECT total_xp FROM gamification_profiles WHERE user_id = $1', [userId])).rows[0]?.total_xp ?? 0;
const setTotal = async (xp: number, userId = ctx.user.id) => {
  await ctx.rawDb.query('INSERT INTO gamification_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
  await ctx.rawDb.query('UPDATE gamification_profiles SET total_xp = $2 WHERE user_id = $1', [userId, xp]);
};
const setRules = (enabled: boolean) => ctx.rawDb.query('UPDATE xp_rules SET enabled = $1 WHERE action = ANY($2)', [enabled, RULES]);
/** Stands for "before this feature": the price is saved, no rule rewards it. */
const historically = async <T>(fn: () => Promise<T>): Promise<T> => {
  await setRules(false);
  try {
    return await fn();
  } finally {
    await setRules(true);
  }
};

const gold = (karat: number, buy: string, extra: Record<string, unknown> = {}) =>
  ctx.put('/api/gold/prices', { date: TODAY(), karat, buyPricePerGram: buy, sellPricePerGram: buy, ...extra });
const stock = async (name = 'سهم') => {
  const p = await ctx.post('/api/investments/portfolios', { name: `محفظة ${name}`, initialDate: '2026-01-01' });
  expect(p.status, JSON.stringify(p.body)).toBe(201);
  const a = await ctx.post(`/api/investments/portfolios/${p.body.data.portfolio.id}/assets`, { name });
  expect(a.status, JSON.stringify(a.body)).toBe(201);
  return a.body.data.assetId as number;
};
const price = (assetId: number, value: string, extra: Record<string, unknown> = {}) =>
  ctx.put(`/api/investments/assets/${assetId}/price`, { price: value, priceDate: TODAY(), ...extra });

describe('daily price XP', () => {
  it('a stock price earns 10 XP once a day, however many stocks are updated', async () => {
    const [a, b] = [await stock('أ'), await stock('ب')];
    expect((await price(a, '10')).status).toBe(200);
    expect((await price(b, '20')).status).toBe(200);
    expect((await price(a, '11')).status).toBe(200);
    const rows = await ledger('daily_stock_prices');
    expect(rows).toEqual([expect.objectContaining({ xp: 10, dedupe_key: `daily_stock_prices:${TODAY()}`, day: TODAY() })]);
  });

  it('a gold price earns 10 XP once a day; stock and gold are independent; silver earns none', async () => {
    expect((await gold(21, '5000')).status).toBe(200);
    expect((await gold(24, '5800')).status).toBe(200);
    expect((await ctx.put('/api/gold/prices', { date: TODAY(), metal: 'silver', karat: 999, buyPricePerGram: '60', sellPricePerGram: '60' })).status).toBe(200);
    expect((await ledger('daily_gold_prices')).map((r) => r.xp)).toEqual([10]);
    expect(await ledger('daily_stock_prices')).toEqual([]);
    expect((await price(await stock(), '10')).status).toBe(200);
    expect((await ledger('daily_stock_prices')).map((r) => r.xp)).toEqual([10]);
  });

  it('a save that changes nothing earns nothing; a note alone is not a price change', async () => {
    const a = await stock();
    await historically(async () => {
      await gold(21, '5000');
      await price(a, '10');
    });
    expect((await gold(21, '5000')).status).toBe(200);
    expect((await price(a, '10')).status).toBe(200);
    expect((await price(a, '10', { note: 'ملاحظة' })).status).toBe(200);
    expect(await ledger()).toEqual([]);
    await gold(21, '5001');
    await price(a, '10.5');
    expect((await ledger()).map((r) => r.action).sort()).toEqual(RULES.slice().sort());
  });

  it('editing a saved stock price earns the day’s XP only when the price changes', async () => {
    const a = await stock();
    await historically(() => price(a, '10'));
    const id = (await ctx.rawDb.query<{ id: number }>('SELECT id FROM investment_prices WHERE asset_id = $1', [a])).rows[0]!.id;
    expect((await ctx.put(`/api/investments/prices/${id}`, { price: '10', priceDate: TODAY(), note: 'x' })).status).toBe(200);
    expect(await ledger('daily_stock_prices')).toEqual([]);
    expect((await ctx.put(`/api/investments/prices/${id}`, { price: '12', priceDate: TODAY() })).status).toBe(200);
    expect(await ledger('daily_stock_prices')).toHaveLength(1);
  });

  it('failed saves earn nothing', async () => {
    const a = await stock();
    expect((await price(a, '0')).status).toBe(400);
    expect((await price(a, '10', { priceDate: '2999-01-01' })).status).toBe(400);
    expect((await gold(21, '-5')).status).toBe(400);
    const other = await ctx.registerUser('xp.prices.b@example.com', '01055500991');
    expect((await ctx.request('PUT', `/api/investments/assets/${a}/price`, { price: '10', priceDate: TODAY() }, other.cookie)).status).toBe(404);
    expect(await ledger()).toEqual([]);
    expect(await totalXp(other.id)).toBe(0);
  });

  it('concurrent and repeated requests earn one award per category', async () => {
    const a = await stock();
    await Promise.all([gold(18, '4000'), gold(21, '5000'), gold(22, '5400'), gold(24, '5800'), price(a, '1'), price(a, '2'), price(a, '3')]);
    await Promise.all([gold(21, '5000'), gold(21, '5000')]);
    expect((await ledger()).map((r) => r.action).sort()).toEqual(RULES.slice().sort());
    expect((await ledger()).reduce((s, r) => s + r.xp, 0)).toBe(20);
  });
});

describe('account isolation', () => {
  it('another account’s price updates and backfill never reach this account; each is credited its own days', async () => {
    const other = await ctx.registerUser('xp.iso.b@example.com', '01055500881');
    expect((await ctx.request('PUT', '/api/gold/prices', { date: TODAY(), karat: 21, buyPricePerGram: '5000', sellPricePerGram: '5000' }, other.cookie)).status).toBe(200);
    expect(await ledger()).toEqual([]);
    expect((await ledger('daily_gold_prices', other.id)).map((r) => r.xp)).toEqual([10]);
    await historically(() => gold(24, '5800', { date: '2026-03-01' }));
    await ctx.rawDb.query(`UPDATE gold_price_updates SET recorded_at = '2026-03-01T10:00:00+02:00' WHERE user_id = $1`, [ctx.user.id]);
    const s = await backfillXpPrices(ctx.rawDb, { apply: true });
    expect(s.perAccount.get(ctx.user.id)).toBe(10);
    expect(s.perAccount.get(other.id)).toBeUndefined(); // its only day was already rewarded live
    expect((await ledger('daily_gold_prices', other.id)).map((r) => r.day)).toEqual([TODAY()]);
  });
});

describe('XP milestones', () => {
  it('the thresholds and increasing bonuses, then every 50,000 XP', async () => {
    const upto = (await ctx.rawDb.query<{ threshold: number; bonus: number }>('SELECT * FROM xp_milestones_upto(160000)')).rows;
    expect(upto.map((m) => m.threshold)).toEqual([1000, 2500, 5000, 10000, 25000, 50000, 100000, 150000]);
    const bonuses = upto.map((m) => m.bonus);
    expect(bonuses[0]).toBe(100);
    for (let i = 1; i < 6; i++) expect(bonuses[i]).toBeGreaterThan(bonuses[i - 1]!);
    const next = async (t: number) => (await ctx.rawDb.query<{ threshold: number }>('SELECT * FROM xp_next_milestone($1)', [t])).rows[0]?.threshold;
    expect([await next(0), await next(999), await next(1000), await next(49999), await next(50000), await next(120000)]).toEqual([1000, 1000, 2500, 50000, 100000, 150000]);
  });

  it('crossing a threshold through daily XP grants its bonus once', async () => {
    await setTotal(995);
    await gold(21, '5000');
    expect(await ledger('xp_milestone')).toEqual([expect.objectContaining({ xp: 100, dedupe_key: 'xp_milestone:1000' })]);
    expect(await totalXp()).toBe(995 + 10 + 100);
    await setTotal(900); // never goes down in the app; here it shows a threshold pays once
    await setTotal(1500);
    expect(await ledger('xp_milestone')).toHaveLength(1);
  });

  it('one jump crosses several thresholds; a bonus may cross the next one', async () => {
    await setTotal(6000);
    expect((await ledger('xp_milestone')).map((r) => r.dedupe_key)).toEqual(['xp_milestone:1000', 'xp_milestone:2500', 'xp_milestone:5000']);
    expect(await totalXp()).toBe(6600);
    await ctx.rawDb.query('UPDATE xp_milestones SET bonus = 400 WHERE threshold = 10000');
    await ctx.rawDb.query('UPDATE xp_milestones SET threshold = 6700 WHERE threshold = 10000');
    await ctx.rawDb.query('UPDATE xp_milestones SET threshold = 7000, bonus = 750 WHERE threshold = 25000');
    await setTotal(6700); // 6700 → +400 = 7100 → crosses 7000 → +750
    expect(await totalXp()).toBe(6700 + 400 + 750);
  });

  it('the summary shows the next milestone and the progress toward it', async () => {
    await setTotal(1750);
    const s = (await ctx.get('/api/gamification')).body.data;
    expect(s.milestone).toEqual(expect.objectContaining({ previous: 1000, next: 2500, bonus: 200 }));
    expect(s.milestone.progressPercent).toBe(Math.floor(((s.level.totalXp - 1000) / 1500) * 100));
  });
});

describe('historical backfill', () => {
  const back = (table: string, column: string, day: string) => ctx.rawDb.query(`UPDATE ${table} SET ${column} = $1::timestamptz WHERE user_id = $2 AND ${column}::date = $3`, [`${day}T10:00:00+02:00`, ctx.user.id, TODAY()]);

  async function history() {
    const [a, b] = [await stock('أ'), await stock('ب')];
    await historically(async () => {
      await price(a, '10', { priceDate: '2026-03-01' });
      await price(b, '20', { priceDate: '2026-03-01' });
      await back('investment_prices', 'created_at', '2026-03-01');
      await ctx.rawDb.query('UPDATE investment_prices SET updated_at = created_at WHERE user_id = $1', [ctx.user.id]);
      await price(a, '11', { priceDate: '2026-03-02' });
      await back('investment_prices', 'created_at', '2026-03-02');
      await ctx.rawDb.query('UPDATE investment_prices SET updated_at = created_at WHERE user_id = $1', [ctx.user.id]);
      await gold(21, '5000', { date: '2026-03-01' });
      await gold(24, '5800', { date: '2026-03-01' });
      await gold(21, '5050', { date: '2026-03-01' });
      await back('gold_price_updates', 'recorded_at', '2026-03-01');
    });
  }
  const rowsFor = (s: Awaited<ReturnType<typeof backfillXpPrices>>, action: string, status: string) => s.rows.find((r) => r.action === action && r.status === status);

  it('dry run reports days, records, XP and milestones and writes nothing; apply credits once per rule and day', async () => {
    await history();
    await setTotal(985);
    const before = await ledger();
    const dry = await backfillXpPrices(ctx.rawDb);
    expect(rowsFor(dry, 'daily_stock_prices', 'eligible')).toEqual(expect.objectContaining({ days: 2, records: 3, xp: 20 }));
    expect(rowsFor(dry, 'daily_gold_prices', 'eligible')).toEqual(expect.objectContaining({ days: 1, records: 3, xp: 10 }));
    expect(rowsFor(dry, 'xp_milestone', 'eligible')).toEqual(expect.objectContaining({ days: 1, xp: 100 }));
    expect(dry.perAccount.get(ctx.user.id)).toBe(130);
    expect(await ledger()).toEqual(before);
    expect(await totalXp()).toBe(985);

    const done = await backfillXpPrices(ctx.rawDb, { apply: true });
    expect(done.perAccount.get(ctx.user.id)).toBe(130);
    expect((await ledger('daily_stock_prices')).map((r) => r.day)).toEqual(['2026-03-01', '2026-03-02']);
    expect((await ledger('daily_gold_prices')).map((r) => [r.day, r.metadata.historical])).toEqual([['2026-03-01', true]]);
    expect(await ledger('xp_milestone')).toHaveLength(1);
    expect(await totalXp()).toBe(985 + 130);

    const again = await backfillXpPrices(ctx.rawDb, { apply: true });
    expect(again.perAccount.get(ctx.user.id)).toBeUndefined();
    expect(await totalXp()).toBe(985 + 130);
  });

  it('a day already rewarded live is not credited again', async () => {
    await gold(21, '5000');
    const s = await backfillXpPrices(ctx.rawDb, { apply: true });
    expect(rowsFor(s, 'daily_gold_prices', 'already_rewarded')).toEqual(expect.objectContaining({ days: 1 }));
    expect(await ledger('daily_gold_prices')).toHaveLength(1);
  });

  it('unverifiable history is reported, never credited', async () => {
    const a = await stock();
    await historically(() => price(a, '10', { priceDate: '2026-03-01' }));
    await back('investment_prices', 'created_at', '2026-03-01');
    await ctx.rawDb.query(`INSERT INTO gold_pricing (user_id, date, karat, buy_price_per_gram, sell_price_per_gram) VALUES ($1, '2025-01-05', 21, 3000, 3000)`, [ctx.user.id]);
    const s = await backfillXpPrices(ctx.rawDb, { apply: true });
    expect(rowsFor(s, 'daily_stock_prices', 'unverifiable')).toEqual(expect.objectContaining({ records: 1, xp: 0 }));
    expect(rowsFor(s, 'daily_gold_prices', 'unverifiable')).toEqual(expect.objectContaining({ records: 1, xp: 0 }));
    expect((await ledger('daily_stock_prices')).map((r) => r.day)).toEqual(['2026-03-01']);
    expect(await ledger('daily_gold_prices')).toEqual([]);
  });

  it('milestones passed before the feature are granted once; financial records stay untouched', async () => {
    await ctx.rawDb.query('ALTER TABLE gamification_profiles DISABLE TRIGGER trg_gamification_profiles_xp_milestones');
    await setTotal(3000);
    await ctx.rawDb.query('ALTER TABLE gamification_profiles ENABLE TRIGGER trg_gamification_profiles_xp_milestones');
    await history();
    const money = async () => (await ctx.rawDb.query('SELECT (SELECT count(*) FROM investment_prices)::int AS p, (SELECT count(*) FROM gold_pricing)::int AS g, (SELECT count(*) FROM gold_price_updates)::int AS u')).rows;
    const m = await money();
    const s = await backfillXpPrices(ctx.rawDb, { apply: true });
    expect((await ledger('xp_milestone')).map((r) => r.dedupe_key)).toEqual(['xp_milestone:1000', 'xp_milestone:2500']);
    expect(rowsFor(s, 'xp_milestone', 'credited')).toEqual(expect.objectContaining({ days: 2, xp: 300 }));
    expect(await totalXp()).toBe(3000 + 30 + 300);
    expect(await money()).toEqual(m);
  });

  it('two runs at once credit once; the app role cannot run it', async () => {
    await history();
    const [a, b] = await Promise.all([backfillXpPrices(ctx.rawDb, { apply: true }), backfillXpPrices(ctx.rawDb, { apply: true })]);
    expect((a.perAccount.get(ctx.user.id) ?? 0) + (b.perAccount.get(ctx.user.id) ?? 0)).toBe(30);
    expect(await totalXp()).toBe(30);
    await expect(ctx.db.query('SELECT * FROM xp_price_backfill($1, true)', [ctx.user.id])).rejects.toMatchObject({ code: '42501' });
  });
});
