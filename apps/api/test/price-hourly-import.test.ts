/**
 * Bulk import of hourly prices: rows with an optional time beside days' closes. An untimed price is the official close
 * (14:30 Cairo) and the day's last price; a reading typed at 14:30 is saved as that close; duplicate timestamps are
 * refused (in the file and against what is stored), re-importing is idempotent, accuracy warnings do not block, and
 * a large import saves in one transaction. Illustrative data only (TST* symbols, round numbers).
 */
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
const portfolio = async () => (await ok(ctx.post('/api/investments/portfolios', { name: 'محفظة الساعة', initialDate: '2026-01-01', initialCapital: '500000' }), 201)).portfolio.id as number;
const asset = async (p: number, symbol: string) => (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { name: `سهم ${symbol}`, symbol }), 201)).assetId as number;
const buy = (p: number, a: number) => ok(ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: '2026-02-01', assetId: a, quantity: '100', unitPrice: '10' }), 201);
const bulk = (rows: unknown[], dryRun = false) => ok(ctx.post(`/api/investments/prices/bulk${dryRun ? '?dryRun=true' : ''}`, { method: 'csv', rows }));
const stored = async (a: number) =>
  (
    await ctx.rawDb.query<{ d: string; tm: string | null; price: string }>(
      "SELECT price_date::text AS d, to_char(price_time, 'HH24:MI') AS tm, price::text FROM investment_prices WHERE asset_id = $1 ORDER BY price_date, coalesce(price_time, '14:30'::time), id",
      [a],
    )
  ).rows.map((r) => `${r.d} ${r.tm ?? 'close'} ${Number(r.price)}`);

describe('hourly prices in bulk', () => {
  it('saves readings and closes of the same day; the close is the day’s last price and values the holding', async () => {
    const p = await portfolio();
    const a = await asset(p, 'TSTH');
    await buy(p, a);
    const rows = [
      { symbol: 'TSTH', date: '2026-11-18', time: '10:00', price: '10.10' },
      { symbol: 'TSTH', date: '2026-11-18', time: '13:00', price: '10.30' },
      { symbol: 'TSTH', date: '2026-11-18', price: '10.20', high: '10.40', low: '10.00' },
      // Typed at the official close: saved as the day's close.
      { symbol: 'TSTH', date: '2026-11-19', time: '14:30', price: '10.50' },
      { symbol: 'TSTH', date: '2026-11-19', time: '11:00', price: '10.40' },
    ];
    const pre = await bulk(rows, true);
    expect(pre).toMatchObject({ dryRun: true, records: 5, readings: 3, closes: 2, created: 5, issues: [], warnings: [] });
    expect(await stored(a)).toEqual([]);
    const done = await bulk(rows);
    expect(done).toMatchObject({ dryRun: false, created: 5, updated: 0, unchanged: 0 });
    expect(await stored(a)).toEqual(['2026-11-18 10:00 10.1', '2026-11-18 13:00 10.3', '2026-11-18 close 10.2', '2026-11-19 11:00 10.4', '2026-11-19 close 10.5']);
    const d = await ok(ctx.get(`/api/investments/portfolios/${p}`));
    const h = d.holdings.find((x: any) => x.asset.id === a);
    expect(h.price).toMatchObject({ price: '10.5000', date: '2026-11-19', time: null });
    // The daily series takes each day's close, not its last reading.
    const series = await ok(ctx.get(`/api/investments/assets/${a}/adjusted-prices`));
    expect(series.points.map((x: any) => [x.date, x.raw])).toEqual([
      ['2026-11-18', '10.2'],
      ['2026-11-19', '10.5'],
    ]);
  });

  it('re-importing is idempotent; a changed reading is replaced; duplicate timestamps in the file are refused', async () => {
    const p = await portfolio();
    const a = await asset(p, 'TSTI');
    await buy(p, a);
    const rows = [
      { symbol: 'TSTI', date: '2026-11-18', time: '10:00', price: '10.10' },
      { symbol: 'TSTI', date: '2026-11-18', price: '10.20' },
    ];
    await bulk(rows);
    expect(await bulk(rows)).toMatchObject({ created: 0, updated: 0, unchanged: 2 });
    expect(await bulk([{ ...rows[0], price: '10.15' }])).toMatchObject({ created: 0, updated: 1, unchanged: 0 });
    expect(await stored(a)).toEqual(['2026-11-18 10:00 10.15', '2026-11-18 close 10.2']);

    const dup = await bulk([
      { symbol: 'TSTI', date: '2026-11-20', time: '11:00', price: '10' },
      { symbol: 'TSTI', date: '2026-11-20', time: '11:00', price: '10.01' },
      { symbol: 'TSTI', date: '2026-11-20', price: '10' },
      { symbol: 'TSTI', date: '2026-11-20', time: '14:30', price: '10.02' },
    ]);
    expect(dup.dryRun).toBe(true);
    expect(dup.issues.map((i: any) => i.index)).toEqual([1, 3]);
    expect(dup.issues[0].message).toMatch(/مكرر/);
    expect(await stored(a)).toEqual(['2026-11-18 10:00 10.15', '2026-11-18 close 10.2']);
  });

  it('refuses a reading after the close of a day that has one (in the file or stored), and a future time', async () => {
    const p = await portfolio();
    const a = await asset(p, 'TSTJ');
    await buy(p, a);
    await bulk([{ symbol: 'TSTJ', date: '2026-11-18', price: '10' }]);
    const late = await bulk([
      { symbol: 'TSTJ', date: '2026-11-18', time: '14:45', price: '10' },
      { symbol: 'TSTJ', date: '2026-11-19', time: '15:00', price: '10' },
      { symbol: 'TSTJ', date: '2026-11-19', price: '10' },
      // A reading after 14:30 on a day without a close is kept (as before).
      { symbol: 'TSTJ', date: '2026-11-20', time: '15:00', price: '10' },
    ]);
    expect(late.issues.map((i: any) => i.index)).toEqual([0, 1]);
    expect(late.issues[0].message).toMatch(/14:30/);
    // A time later than now today is in the future.
    const future = await ctx.post('/api/investments/prices/bulk', { rows: [{ symbol: 'TSTJ', date: '2099-01-01', time: '10:00', price: '10' }] });
    expect(future.body.data.issues[0].message).toMatch(/المستقبل/);
    expect(await stored(a)).toEqual(['2026-11-18 close 10']);
  });

  it('warns (without refusing) on a move beyond the daily limit and on a reading outside the day’s range', async () => {
    const p = await portfolio();
    const a = await asset(p, 'TSTK');
    await buy(p, a);
    const res = await bulk([
      { symbol: 'TSTK', date: '2026-11-17', price: '10', high: '10.5', low: '9.5' },
      { symbol: 'TSTK', date: '2026-11-18', time: '11:00', price: '13' },
      { symbol: 'TSTK', date: '2026-11-17', time: '11:00', price: '11' },
    ]);
    expect(res.dryRun).toBe(false);
    expect(res.warnings.map((w: any) => w.index)).toEqual([1, 2]);
    expect(res.warnings[0].message).toMatch(/30\.0%/);
    expect(res.warnings[1].message).toMatch(/خارج مدى اليوم/);
  });

  it('reading OHLCV on a reading with a time is refused; a malformed time is refused', async () => {
    const p = await portfolio();
    await asset(p, 'TSTL');
    const res = await bulk([
      { symbol: 'TSTL', date: '2026-11-18', time: '11:00', price: '10', high: '11' },
      { symbol: 'TSTL', date: '2026-11-18', time: '25:00', price: '10' },
    ]);
    expect(res.issues.map((i: any) => i.index)).toEqual([0, 1]);
  });

  it('saves a large import (three months of hourly readings for 10 stocks) in one go', async () => {
    const p = await portfolio();
    const symbols = Array.from({ length: 10 }, (_, i) => `TSTX${i}`);
    for (const s of symbols) await asset(p, s);
    const days: string[] = [];
    for (let d = new Date('2026-08-02T00:00:00Z'); days.length < 65; d = new Date(d.getTime() + 86_400_000)) {
      if (d.getUTCDay() === 5 || d.getUTCDay() === 6) continue; // EGX trades Sunday to Thursday
      days.push(d.toISOString().slice(0, 10));
    }
    const rows = symbols.flatMap((symbol, k) =>
      days.flatMap((date, j) => [
        ...['10:00', '11:00', '12:00', '13:00', '14:00'].map((time, h) => ({ symbol, date, time, price: (10 + k + j * 0.01 + h * 0.001).toFixed(3) })),
        { symbol, date, price: (10 + k + j * 0.01 + 0.005).toFixed(3) },
      ]),
    );
    expect(rows.length).toBe(3900);
    const started = Date.now();
    const res = await bulk(rows);
    expect(res).toMatchObject({ dryRun: false, records: 3900, readings: 3250, closes: 650, created: 3900, issues: [] });
    expect(Date.now() - started).toBeLessThan(60_000);
    expect((await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_prices')).rows[0]!.n).toBe(3900);
  }, 120_000);
});

describe('hourly chart data', () => {
  it('returns the last three months by session, in Cairo time, with the close as 14:30; another account gets 404', async () => {
    const p = await portfolio();
    const a = await asset(p, 'TSTC');
    await buy(p, a);
    await bulk([
      { symbol: 'TSTC', date: '2026-11-19', time: '10:00', price: '10.00' },
      { symbol: 'TSTC', date: '2026-11-19', time: '12:30', price: '10.20' },
      { symbol: 'TSTC', date: '2026-11-19', price: '10.10' },
      { symbol: 'TSTC', date: '2026-11-20', price: '10.30' },
    ]);
    const d = await ok(ctx.get(`/api/investments/assets/${a}/intraday?days=92`));
    expect(d).toMatchObject({ timezone: 'Africa/Cairo', closeTime: '14:30', intradayDays: 1, closeOnlyDays: 1, actions: [] });
    expect(d.sessions.map((s: any) => [s.date, s.readings.map((r: any) => r.time), s.close])).toEqual([
      ['2026-11-19', ['10:00', '12:30', '14:30'], '10.1'],
      ['2026-11-20', ['14:30'], '10.3'],
    ]);
    // Older than the window: left out.
    expect((await ok(ctx.get(`/api/investments/assets/${a}/intraday?days=1`))).sessions.length).toBeLessThanOrEqual(1);
    expect((await ctx.get(`/api/investments/assets/${a}/intraday?days=400`)).status).toBe(400);
    const other = await ctx.registerUser('intraday-other@example.com', '01099990088');
    expect((await ctx.request('GET', `/api/investments/assets/${a}/intraday`, undefined, other.cookie)).status).toBe(404);
  });
});
