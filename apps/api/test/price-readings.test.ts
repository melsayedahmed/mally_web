/**
 * Several manual price readings of a stock on one day (migration 0100): kept as separate records,
 * an exact duplicate time refused, the latest reading values the holding, history in time order,
 * daily indicators and the chart on one price per day, XP once a day, isolation. Illustrative data
 * only (TST* symbols, round numbers).
 */
import { addDays, currentTime, today } from '@pfm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext;
afterEach(() => ctx?.close());

const d = (days: number) => addDays(today(), -days);

async function setup() {
  ctx = await createTestContext();
  const res = await ctx.post('/api/investments/portfolios', { name: 'محفظة القراءات', initialDate: d(200), initialCapital: '20000' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.portfolio.id as number;
}
const asset = async (p: number, symbol: string) => {
  const res = await ctx.post(`/api/investments/portfolios/${p}/assets`, { name: `سهم ${symbol}`, symbol });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.assetId as number;
};
const buy = async (p: number, a: number, quantity = '100') => {
  const res = await ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: d(120), assetId: a, quantity, unitPrice: '50' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
};
const reading = (a: number, price: string, priceDate: string, priceTime?: string | null) => ctx.put(`/api/investments/assets/${a}/price`, { price, priceDate, ...(priceTime === undefined ? {} : { priceTime }) });
const ok = async (res: Promise<{ status: number; body: any }>) => {
  const r = await res;
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r;
};
const detail = async (p: number) => (await ctx.get(`/api/investments/portfolios/${p}`)).body.data;
const holding = async (p: number, a: number) => (await detail(p)).holdings.find((h: any) => h.asset.id === a);
const stored = async () => (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_prices')).rows[0]!.n;

/** Every recorded price of a portfolio, newest first (the paged list; the detail carries only each stock's latest). */
const listed = async (p: number) => (await ctx.get(`/api/investments/portfolios/${p}/prices?pageSize=100`)).body.data.items;

describe('several readings on one day', () => {
  it('keeps each reading, lists them newest first by time, and values the holding at the latest', async () => {
    const p = await setup();
    const a = await asset(p, 'TSTR');
    await buy(p, a);
    // Entered out of order: the 14:00 reading is still the latest.
    await ok(reading(a, '82.50', d(1), '10:00'));
    await ok(reading(a, '82.85', d(1), '14:00'));
    await ok(reading(a, '83.10', d(1), '12:30'));
    const det = await detail(p);
    expect((await listed(p)).map((x: any) => `${x.priceDate} ${x.priceTime} ${x.price}`)).toEqual([`${d(1)} 14:00 82.8500`, `${d(1)} 12:30 83.1000`, `${d(1)} 10:00 82.5000`]);
    const h = det.holdings.find((x: any) => x.asset.id === a);
    expect(h.price).toMatchObject({ price: '82.8500', date: d(1), source: 'manual', time: '14:00' });
    expect(h.marketValue).toBe('8285.00');
    expect(h.manualPrice).toMatchObject({ priceTime: '14:00' });
  });

  it('a later day beats any time of an earlier day; an untimed day still works as before', async () => {
    const p = await setup();
    const a = await asset(p, 'TSTL');
    await buy(p, a);
    await ok(reading(a, '90', d(3), '15:00'));
    await ok(reading(a, '80', d(2)));
    expect((await holding(p, a)).marketValue).toBe('8000.00');
    // Saving the untimed day's price again replaces it (the previous behaviour), not a second record.
    await ok(reading(a, '81', d(2), ''));
    expect(await stored()).toBe(2);
    expect((await holding(p, a)).marketValue).toBe('8100.00');
  });

  it('refuses an exact duplicate time, a reading at or after the close beside a close (and a close beside one), a future time and a malformed time; nothing is written', async () => {
    const p = await setup();
    const a = await asset(p, 'TSTD');
    await ok(reading(a, '10', d(1), '10:00'));
    await ok(reading(a, '11', d(1), '15:00'));
    await ok(reading(a, '11', d(2)));
    const before = await stored();

    const dup = await reading(a, '10.5', d(1), '10:00');
    expect(dup.status).toBe(409);
    expect(dup.body.error.fields.priceTime).toBeTruthy();
    // d(1) has a reading at 15:00, after the official close: a close (14:30) beside it would not be the day's last price.
    const closeBesideLate = await reading(a, '10', d(1), null);
    expect(closeBesideLate.status).toBe(409);
    expect(closeBesideLate.body.error.fields.priceTime).toBeTruthy();
    // d(2) has a close: readings at or after 14:30 are refused (the close's own timestamp, or later).
    expect((await reading(a, '11', d(2), '14:30')).status).toBe(409);
    expect((await reading(a, '11', d(2), '14:45')).status).toBe(409);
    expect((await reading(a, '10', d(1), '25:00')).status).toBe(400);
    expect((await reading(a, '10', d(1), '10:00:60')).status).toBe(400);
    if (currentTime() < '23:59') expect((await reading(a, '10', today(), '23:59')).status).toBe(422);
    expect(await stored()).toBe(before);
  });

  it('an edit can move a reading to a free time but not onto another reading', async () => {
    const p = await setup();
    const a = await asset(p, 'TSTE');
    await buy(p, a);
    await ok(reading(a, '10', d(1), '10:00'));
    await ok(reading(a, '12', d(1), '12:00'));
    const [late, early] = (await listed(p));
    const clash = await ctx.put(`/api/investments/prices/${early.id}`, { price: '10', priceDate: d(1), priceTime: '12:00' });
    expect(clash.status).toBe(409);
    await ok(ctx.put(`/api/investments/prices/${early.id}`, { price: '10', priceDate: d(1), priceTime: '13:00' }));
    // The moved reading is now the latest of the day.
    expect((await holding(p, a)).price).toMatchObject({ price: '10.0000', time: '13:00' });
    expect((await listed(p)).map((x: any) => x.id)).toEqual([early.id, late.id]);
    // The audit history records the time change.
    const history = (await ctx.get(`/api/investments/prices/${early.id}/history`)).body.data;
    expect(history[0].oldData.price_time).toMatch(/^10:00/);
  });
});

describe('daily consumers see one price per day', () => {
  it('the chart has one point per day (its last reading), and indicators match the same days without the extra readings', async () => {
    const p = await setup();
    const withReadings = await asset(p, 'TSTI');
    const dailyOnly = await asset(p, 'TSTJ');
    await buy(p, withReadings);
    await buy(p, dailyOnly);
    for (let i = 40; i >= 2; i--) {
      const close = (50 + 5 * Math.sin(i / 4) + i / 10).toFixed(2);
      await ok(reading(withReadings, close, d(i)));
      await ok(reading(dailyOnly, close, d(i)));
    }
    // The last day: three intraday readings, the last of which equals the other stock's single price.
    await ok(reading(withReadings, '70', d(1), '10:00'));
    await ok(reading(withReadings, '40', d(1), '12:00'));
    await ok(reading(withReadings, '56', d(1), '14:00'));
    await ok(reading(dailyOnly, '56', d(1)));

    const chart = (await ctx.get(`/api/investments/assets/${withReadings}/price-history`)).body.data;
    expect(chart.points).toHaveLength(40);
    expect(chart.points.at(-1)).toMatchObject({ date: d(1), price: '56.0000' });
    expect(new Set(chart.points.map((x: any) => x.date)).size).toBe(40);

    const a = (await ctx.get(`/api/investments/assets/${withReadings}/intelligence`)).body.data;
    const b = (await ctx.get(`/api/investments/assets/${dailyOnly}/intelligence`)).body.data;
    expect(a.observations).toBe(40);
    expect(a.lastClose).toBe('56.0000');
    expect(a.indicators).toEqual(b.indicators);
    expect(a.lastDate).toBe(b.lastDate);
  });
});

describe('XP, sources and isolation', () => {
  it('several readings earn the daily stock-price XP once, as before (with the rule switched on: off since 0145)', async () => {
    const p = await setup();
    await ctx.rawDb.query(`UPDATE xp_rules SET enabled = true WHERE action = 'daily_stock_prices'`);
    const a = await asset(p, 'TSTX');
    for (const t of ['09:00', '10:00', '11:00', '12:00']) await ok(reading(a, '10', d(1), t));
    const rows = (await ctx.rawDb.query<{ xp: number }>("SELECT xp FROM xp_transactions WHERE user_id = $1 AND action = 'daily_stock_prices'", [ctx.user.id])).rows;
    expect(rows.map((r) => r.xp)).toEqual([10]);
  });

  it('manual readings stay in their own table: Strategy Lab imported prices are untouched', async () => {
    const p = await setup();
    const a = await asset(p, 'TSTS');
    await ok(reading(a, '10', d(1), '10:00'));
    await ok(reading(a, '11', d(1), '11:00'));
    expect((await ctx.get('/api/strategy-lab/instruments')).body.data).toEqual([]);
    expect((await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM imported_price_bars')).rows[0]!.n).toBe(0);
  });

  it("another account can't read, add or change readings of my stock; the same date and time on its own stock is fine", async () => {
    const p = await setup();
    const a = await asset(p, 'TSTO');
    await ok(reading(a, '10', d(1), '10:00'));
    const mine = (await listed(p))[0];
    const other = await ctx.registerUser('price.readings.b@example.com', '01055500992');
    const as = (method: Parameters<typeof ctx.request>[0], path: string, body?: unknown) => ctx.request(method, path, body, other.cookie);
    expect((await as('PUT', `/api/investments/assets/${a}/price`, { price: '1', priceDate: d(1), priceTime: '11:00' })).status).toBe(404);
    expect((await as('PUT', `/api/investments/prices/${mine.id}`, { price: '1', priceDate: d(1), priceTime: '10:00' })).status).toBe(404);
    expect((await as('GET', `/api/investments/portfolios/${p}`)).status).toBe(404);
    const theirs = await as('POST', '/api/investments/portfolios', { name: 'محفظة أخرى', initialDate: d(30) });
    const theirAsset = (await as('POST', `/api/investments/portfolios/${theirs.body.data.portfolio.id}/assets`, { name: 'سهم', symbol: 'TSTO' })).body.data.assetId;
    expect((await as('PUT', `/api/investments/assets/${theirAsset}/price`, { price: '20', priceDate: d(1), priceTime: '10:00' })).status).toBe(200);
    expect((await listed(p))).toHaveLength(1);
  });
});
