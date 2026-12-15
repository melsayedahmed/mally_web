/**
 * Readings to the second (migration 0137): a stock's reading may carry seconds ("11:02:37") in the single-price form,
 * in bulk and in a pasted table; zero seconds keep the "HH:MM" form every existing reading has. Indices get readings
 * during the session too: saved beside the day's value, returned by session for the day replay, refused after the
 * close, at a future time or twice at one time, removable per day, and private to their account.
 * Illustrative data only (TST* symbols, round numbers).
 */
import { addDays, readPriceTable, readTableTime, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

const ok = async (p: Promise<{ status: number; body: any }>, status = 200) => {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data;
};
// Inside the chart's three-month window whenever the suite runs.
const day = addDays(today(), -3);
const prev = addDays(today(), -4);

const stock = async (symbol: string) => {
  const p = (await ok(ctx.post('/api/investments/portfolios', { name: 'محفظة الثواني', initialDate: '2026-01-01', initialCapital: '500000' }), 201)).portfolio.id as number;
  const a = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { name: `سهم ${symbol}`, symbol }), 201)).assetId as number;
  await ok(ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: '2026-02-01', assetId: a, quantity: '100', unitPrice: '10' }), 201);
  return a;
};

describe('stock readings to the second', () => {
  it('bulk and single readings keep their seconds; zero seconds stay HH:MM; the chart orders them to the second', async () => {
    const a = await stock('TSTS');
    const res = await ok(
      ctx.post('/api/investments/prices/bulk', {
        method: 'paste',
        rows: [
          { symbol: 'TSTS', date: day, time: '10:00:45', price: '10.20' },
          { symbol: 'TSTS', date: day, time: '10:00:15', price: '10.10' },
          { symbol: 'TSTS', date: day, time: '10:01:00', price: '10.30' },
          { symbol: 'TSTS', date: day, price: '10.25' },
        ],
      }),
    );
    expect(res).toMatchObject({ dryRun: false, created: 4, issues: [] });
    await ok(ctx.put(`/api/investments/assets/${a}/price`, { price: '10.40', priceDate: day, priceTime: '11:02:37' }));
    const d = await ok(ctx.get(`/api/investments/assets/${a}/intraday?days=10`));
    expect(d.sessions.map((s: any) => [s.date, s.readings.map((r: any) => `${r.time} ${r.price}`)])).toEqual([
      [day, ['10:00:15 10.1', '10:00:45 10.2', '10:01 10.3', '11:02:37 10.4', '14:30 10.25']],
    ]);
    expect(d.sessions[0].hourly.map((h: any) => [h.hour, h.count])).toEqual([
      ['10:00', 3],
      ['11:00', 1],
      ['14:00', 1],
    ]);
    // The same second again in one save is refused; a bad time says the format.
    const dup = await ok(
      ctx.post('/api/investments/prices/bulk?dryRun=true', {
        rows: [
          { symbol: 'TSTS', date: prev, time: '10:00:15', price: '10' },
          { symbol: 'TSTS', date: prev, time: '10:00:15', price: '10.1' },
        ],
      }),
    );
    expect(dup.issues).toHaveLength(1);
    const bad = await ctx.put(`/api/investments/assets/${a}/price`, { price: '10', priceDate: day, priceTime: '11:02:60' });
    expect(bad.status).toBe(400);
  });

  it('a pasted table keeps seconds; the Thndr reading of times is unchanged (seconds only when zero)', () => {
    expect(readTableTime('10:00:15')).toBeNull();
    expect(readTableTime('10:00:15', { seconds: true })).toBe('10:00:15');
    expect(readTableTime('10:00:00', { seconds: true })).toBe('10:00');
    expect(readTableTime('2:05:09 PM', { seconds: true })).toBe('14:05:09');
    const t = readPriceTable('symbol\tdate\ttime\tclose\nTSTS\t2026-12-01\t10:00:15\t10.1\nTSTS\t2026-12-01 11:30:05\t\t10.2', { kind: 'stocks' });
    expect(t.rows.map((r) => [r.time, r.errors])).toEqual([
      ['10:00:15', []],
      ['11:30:05', []],
    ]);
    const idx = readPriceTable('benchmark\tdate\ttime\tclose\nEGX30\t2026-12-01\t10:00:15\t40000', { kind: 'index' });
    expect(idx.rows.map((r) => [r.benchmark, r.time, r.errors])).toEqual([['EGX30', '10:00:15', []]]);
  });
});

describe('index readings during the session', () => {
  const bulk = (rows: unknown[], dryRun = false) => ok(ctx.post(`/api/investments/benchmarks/closes/bulk${dryRun ? '?dryRun=true' : ''}`, { method: 'paste', rows }));

  it('saves readings beside the day value and returns them by session; 14:30 is the day value', async () => {
    const res = await bulk([
      { benchmark: 'EGX30', date: prev, close: '39800' },
      { benchmark: 'EGX30', date: day, time: '10:00:05', close: '39850.5' },
      { benchmark: 'EGX30', date: day, time: '10:00:35', close: '39870' },
      { benchmark: 'EGX30', date: day, time: '12:15', close: '40010' },
      { benchmark: 'EGX30', date: day, time: '14:30', close: '40100' },
    ]);
    expect(res).toMatchObject({ dryRun: false, updated: 5, unchanged: 0, issues: [] });
    const d = await ok(ctx.get('/api/investments/indices/EGX30/intraday?days=10'));
    expect(d).toMatchObject({ benchmark: 'EGX30', timezone: 'Africa/Cairo', openTime: '10:00', closeTime: '14:30', intradayDays: 1, closeOnlyDays: 1 });
    expect(d.sessions.map((s: any) => [s.date, s.readings.map((r: any) => `${r.time} ${r.price}`), s.close])).toEqual([
      [prev, ['14:30 39800'], '39800'],
      [day, ['10:00:05 39850.5', '10:00:35 39870', '12:15 40010', '14:30 40100'], '40100'],
    ]);
    // The day value is also the index's manual close, as before (its history keeps the change).
    const h = await ok(ctx.get('/api/investments/indices/EGX30/history'));
    expect(h.manual.map((m: any) => m.date)).toEqual([prev, day]);
    // Saved again unchanged: nothing changes; a changed reading replaces the one at that time.
    expect(await bulk([{ benchmark: 'EGX30', date: day, time: '10:00:05', close: '39850.5' }])).toMatchObject({ updated: 0, unchanged: 1 });
    expect(await bulk([{ benchmark: 'EGX30', date: day, time: '10:00:05', close: '39851' }])).toMatchObject({ updated: 1 });
    const n = await ctx.db.query<{ n: number }>('SELECT count(*)::int AS n FROM market_index_readings');
    expect(n.rows[0]!.n).toBe(3);
  });

  it('refuses a reading after the close, at a future time, or twice at one time (all or nothing)', async () => {
    const res = await bulk(
      [
        { benchmark: 'EGX30', date: day, time: '14:31', close: '40000' },
        { benchmark: 'EGX30', date: today(), time: '23:59:59', close: '40000' },
        { benchmark: 'EGX30', date: day, time: '11:00:01', close: '40000' },
        { benchmark: 'EGX30', date: day, time: '11:00:01', close: '40001' },
        { benchmark: 'EGX30', date: day, time: '11:00:02', close: '40002' },
      ],
      false,
    );
    expect(res.issues.map((i: any) => i.index)).toEqual([0, 1, 3]);
    const n = await ctx.db.query<{ n: number }>('SELECT count(*)::int AS n FROM market_index_readings');
    expect(n.rows[0]!.n).toBe(0);
  });

  it('removes one day’s readings (the day value stays); another account sees none of them', async () => {
    await bulk([
      { benchmark: 'EGX70EWI', date: day, time: '10:30:10', close: '9000' },
      { benchmark: 'EGX70EWI', date: day, close: '9100' },
    ]);
    const other = await ctx.registerUser('index-readings-other@example.com', '01099990087');
    const seen = await ctx.request('GET', '/api/investments/indices/EGX70EWI/intraday', undefined, other.cookie);
    expect(seen.status).toBe(200);
    expect(seen.body.data.sessions).toEqual([]);
    expect((await ctx.request('DELETE', `/api/investments/indices/EGX70EWI/readings/${day}`, undefined, other.cookie)).status).toBe(404);

    expect(await ok(ctx.del(`/api/investments/indices/EGX70EWI/readings/${day}`))).toEqual({ removed: 1 });
    const d = await ok(ctx.get('/api/investments/indices/EGX70EWI/intraday'));
    expect(d.sessions.map((s: any) => [s.date, s.closeOnly])).toEqual([[day, true]]);
    expect((await ctx.del(`/api/investments/indices/EGX70EWI/readings/${day}`)).status).toBe(404);
    expect((await ctx.get('/api/investments/indices/NOPE/intraday')).status).toBe(400);
  });
});
