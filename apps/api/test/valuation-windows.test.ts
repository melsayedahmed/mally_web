/**
 * Portfolio detail and investments dashboard from recent prices only (performance): every figure, series
 * point, day change and period return must equal the ones computed from the whole price history. Old
 * ('all') and new paths run on the same database state and are compared field by field; the detail's
 * price list is paged and still holds every price; charts keep their history. Synthetic data only
 * (TST* symbols, generated prices).
 */
import { addDays, today } from '@pfm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { MarketData, MarketDataProvider, ProviderQuote } from '../src/market-data/provider';
import { NO_MARKET_DATA } from '../src/market-data/provider';
import { refreshMarketData } from '../src/market-data/refresh';
import { dashboard } from '../src/services/investment-insights.service';
import { getPortfolioDetail, withComputedMemo } from '../src/services/investments.service';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext | undefined;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined;
});

const d = (days: number) => addDays(today(), -days);
const ok = async (res: Promise<{ status: number; body: any }>) => {
  const r = await res;
  expect([200, 201], JSON.stringify(r.body)).toContain(r.status);
  return r.body.data;
};
const c = () => ctx!;
const portfolio = async (name: string, initialDays: number, extra: Record<string, unknown> = {}) =>
  (await ok(c().post('/api/investments/portfolios', { name, initialDate: d(initialDays), initialCapital: '2000000', ...extra }))).portfolio.id as number;
const asset = async (p: number, symbol: string, extra: Record<string, unknown> = {}) => (await ok(c().post(`/api/investments/portfolios/${p}/assets`, { name: `سهم ${symbol}`, symbol, ...extra }))).assetId as number;
const tx = (p: number, body: Record<string, unknown>) => ok(c().post(`/api/investments/portfolios/${p}/transactions`, body));

/** Irregular daily prices for `days` days back (some days skipped per stock), straight into the table. */
async function history(assetIds: number[], fromDays: number, toDays: number) {
  await c().rawDb.query(
    `INSERT INTO investment_prices (user_id, asset_id, price, price_date, entry_method)
     SELECT $1, a, 20 + ((a * 13 + g * 7) % 31) + (g % 4) * 0.25, CURRENT_DATE - g, 'bulk'
       FROM unnest($2::int[]) a, generate_series($3::int, $4::int) g
      WHERE (g + a) % 3 <> 0`,
    [c().user.id, assetIds, toDays, fromDays],
  );
}

/** Old (whole history) and new detail of every portfolio, and the dashboard: equal, except the price list. */
async function expectSame(market: MarketData = NO_MARKET_DATA) {
  const ids = (await c().rawDb.query<{ id: number }>('SELECT id FROM investment_portfolios ORDER BY id')).rows.map((r) => r.id);
  let windowed = 0;
  for (const id of ids) {
    const old = await getPortfolioDetail(c().db, market, id, today(), 'all');
    const fresh = await getPortfolioDetail(c().db, market, id, today());
    const { prices: _oldLatest, ...oldRest } = old;
    // The old detail listed every price, newest first (by day, the reading's time, entry order).
    const oldPrices = (
      await c().rawDb.query<{ id: number; assetId: number }>(
        "SELECT p.id, p.asset_id AS \"assetId\" FROM investment_prices p JOIN investment_assets a ON a.id = p.asset_id WHERE a.portfolio_id = $1 ORDER BY p.price_date DESC, to_char(p.price_time, 'HH24:MI') DESC NULLS LAST, p.id DESC",
        [id],
      )
    ).rows;
    const { prices, ...rest } = fresh;
    expect(rest).toEqual({ ...oldRest });
    // The detail carries each stock's latest price: the first of each stock in the old (newest-first) list.
    const latest = new Map<number, (typeof oldPrices)[number]>();
    for (const p of oldPrices) if (!latest.has(p.assetId)) latest.set(p.assetId, p);
    expect(new Set(prices.map((p) => p.id))).toEqual(new Set([...latest.values()].map((p) => p.id)));
    expect(fresh.priceCount).toBe(oldPrices.length);
    if (oldPrices.length > prices.length) windowed++;
    // The paged list holds every price, in the old order.
    const all: number[] = [];
    for (let page = 1; all.length < fresh.priceCount; page++) all.push(...(await ok(c().get(`/api/investments/portfolios/${id}/prices?page=${page}&pageSize=100`))).items.map((p: { id: number }) => p.id));
    expect(all).toEqual(oldPrices.map((p) => p.id));
  }
  expect(await dashboard(c().db, market, today())).toEqual(await dashboard(c().db, market, today(), 'all'));
  // Through the API too (the route also records an interaction; the figures are the same).
  expect((await ok(c().get('/api/investments/dashboard'))).performance).toEqual((await dashboard(c().db, market, today(), 'all')).performance);
  return windowed;
}

describe('detail and dashboard from recent prices equal them from the whole history', () => {
  it('long, young and statement-valued portfolios; timed readings, sales, deposits, dividends, bonus shares, stocks without recent or any prices', async () => {
    ctx = await createTestContext();
    // A long portfolio valued by holdings: 600 days of irregular prices (more than the windows).
    const big = await portfolio('محفظة طويلة', 700);
    const a = [] as number[];
    for (let i = 0; i < 6; i++) a.push(await asset(big, `TSTW${i}`, { assetType: i === 4 ? 'fund' : i === 5 ? 'etf' : 'stock' }));
    for (const x of a.slice(0, 5)) await tx(big, { type: 'buy', tradeDate: d(650), assetId: x, quantity: '100', unitPrice: '25' });
    await history(a.slice(0, 4), 600, 2);
    // Only old prices (its latest is long before every window), and one held with no price at all.
    await history([a[4]!], 600, 500);
    // Flows and events inside and around the windows.
    await tx(big, { type: 'sell', tradeDate: d(120), assetId: a[1], quantity: '40', unitPrice: '30' });
    await tx(big, { type: 'buy', tradeDate: d(45), assetId: a[2], quantity: '20', unitPrice: '28' });
    await tx(big, { type: 'deposit', tradeDate: d(200), amount: '50000' });
    await tx(big, { type: 'withdrawal', tradeDate: d(20), amount: '10000' });
    await tx(big, { type: 'dividend', tradeDate: d(90), assetId: a[0], amount: '400', taxes: '40' });
    await ok(c().post('/api/investments/corporate-actions', { action: { actionType: 'bonus', assetId: a[0], exDate: d(32), effectiveDate: d(30), ratioNew: '1', ratioBase: '5', eligibleQuantity: '100' }, apply: true }));
    await ok(c().post('/api/investments/corporate-actions', { action: { actionType: 'bonus', assetId: a[3], exDate: d(402), effectiveDate: d(400), ratioNew: '1', ratioBase: '10', eligibleQuantity: '100' }, apply: true }));
    // Timed readings on recent days (on days without an untimed price), and the latest price deleted.
    const free = (await c().rawDb.query<{ d: string }>(`SELECT (CURRENT_DATE - g)::text AS d FROM generate_series(3, 30) g WHERE NOT EXISTS (SELECT 1 FROM investment_prices WHERE asset_id = $1 AND price_date = CURRENT_DATE - g) LIMIT 2`, [a[2]])).rows.map((r) => r.d);
    for (const [i, day] of free.entries()) {
      await ok(c().put(`/api/investments/assets/${a[2]}/price`, { price: String(40 + i), priceDate: day, priceTime: '10:30' }));
      await ok(c().put(`/api/investments/assets/${a[2]}/price`, { price: String(41 + i), priceDate: day, priceTime: '13:45' }));
    }
    const newest = (await ok(c().get(`/api/investments/portfolios/${big}/prices?assetId=${a[3]}&pageSize=1`))).items[0];
    await ok(c().del(`/api/investments/prices/${newest.id}`));

    // A young portfolio (fewer price days than any window: the whole history is used).
    const young = await portfolio('محفظة حديثة', 60);
    const y1 = await asset(young, 'TSTY');
    await tx(young, { type: 'buy', tradeDate: d(50), assetId: y1, quantity: '10', unitPrice: '15' });
    await history([y1], 50, 1);

    // A portfolio valued by statements, with a long price history of its own.
    const statements = await portfolio('محفظة بكشوف', 700, { valuationMode: 'manual' });
    const s1 = await asset(statements, 'TSTS');
    await tx(statements, { type: 'buy', tradeDate: d(600), assetId: s1, quantity: '10', unitPrice: '100' });
    await history([s1], 600, 1);
    for (const n of [500, 300, 100, 10]) await ok(c().put(`/api/investments/portfolios/${statements}/valuations`, { valuationDate: d(n), value: String(1000 + n) }));

    const windowed = await expectSame();
    // Not trivial: the long portfolios really were read from a window.
    expect(windowed).toBeGreaterThanOrEqual(2);
    const det = await ok(c().get(`/api/investments/portfolios/${big}`));
    expect(det.performance).toHaveLength(240);
    expect(det.prices.length).toBeLessThanOrEqual(6);
  });

  it('one long portfolio alone (every period starting point and "since inception" come from its own window), and one that started inside the year', async () => {
    ctx = await createTestContext();
    const p = await portfolio('محفظة وحيدة', 700);
    const ids = [await asset(p, 'TSTA1'), await asset(p, 'TSTA2')];
    for (const x of ids) await tx(p, { type: 'buy', tradeDate: d(650), assetId: x, quantity: '30', unitPrice: '20' });
    await history(ids, 650, 1);
    await expectSame();
    const dash = await dashboard(c().db, NO_MARKET_DATA, today());
    expect(dash.performance.find((x) => x.period === '1y')).toMatchObject({ available: true, startsAtInception: false });
    // A second portfolio that began 200 days ago: its year starts at inception, the combined one does not.
    const late = await portfolio('محفظة متأخرة', 200);
    const l1 = await asset(late, 'TSTA3');
    await tx(late, { type: 'buy', tradeDate: d(190), assetId: l1, quantity: '5', unitPrice: '40' });
    await history([l1], 190, 1);
    await expectSame();
  });

  it('a stock valued by provider quotes beside its own long price history', async () => {
    const quotes = new Map<string, ProviderQuote>();
    const provider: MarketDataProvider = {
      id: 'mock',
      name: 'Mock provider (tests)',
      dataType: 'end_of_day',
      listSecurities: async () => [{ symbol: 'TSTP', nameEn: 'Test Listed Co (mock)', nameAr: null, isin: null, currency: 'EGP' }],
      latestQuotes: async (symbols) => ({ quotes: symbols.map((s) => quotes.get(s)).filter((q): q is ProviderQuote => Boolean(q)), missing: [] }),
      history: async () => [],
    };
    const market: MarketData = { state: 'active', provider, providerId: 'mock', providerName: provider.name, dataType: 'end_of_day' };
    ctx = await createTestContext({ marketData: market });
    const p = await portfolio('محفظة المزود', 700);
    await refreshMarketData(c().rawDb, market);
    const security = (await ok(c().get('/api/investments/securities?q=TSTP'))).results[0];
    const quoted = (await ok(c().post(`/api/investments/portfolios/${p}/assets`, { securityId: security.id, priceSource: 'provider' }))).assetId as number;
    const own = await asset(p, 'TSTN');
    for (const x of [quoted, own]) await tx(p, { type: 'buy', tradeDate: d(600), assetId: x, quantity: '50', unitPrice: '20' });
    await history([quoted, own], 600, 3);
    for (const n of [3, 2, 1]) {
      quotes.set('TSTP', { symbol: 'TSTP', price: String(30 + n), currency: 'EGP', marketDate: d(n), marketTime: null, metadata: {} });
      await refreshMarketData(c().rawDb, market);
    }
    expect(await expectSame(market)).toBe(1);
  });
});

describe('charts and price lists keep their history', () => {
  it('the chart and indicators still see prices older than the detail window; the list pages through all, one stock or all', async () => {
    ctx = await createTestContext();
    const p = await portfolio('محفظة الرسوم', 700);
    const a1 = await asset(p, 'TSTH');
    const a2 = await asset(p, 'TSTI');
    for (const x of [a1, a2]) await tx(p, { type: 'buy', tradeDate: d(650), assetId: x, quantity: '10', unitPrice: '20' });
    await history([a1, a2], 600, 1);
    const total = (await c().rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_prices')).rows[0]!.n;
    const chart = await ok(c().get(`/api/investments/assets/${a1}/price-history`));
    expect(chart.points.at(0).date < d(500)).toBe(true);
    const technical = await ok(c().get(`/api/investments/assets/${a1}/technical`));
    expect(JSON.stringify(technical).length).toBeGreaterThan(1000);
    const one = await ok(c().get(`/api/investments/portfolios/${p}/prices?assetId=${a1}&page=2&pageSize=10`));
    expect(one.items).toHaveLength(10);
    expect(one.items.every((x: { assetId: number }) => x.assetId === a1)).toBe(true);
    expect(one.total + (await ok(c().get(`/api/investments/portfolios/${p}/prices?assetId=${a2}&pageSize=1`))).total).toBe(total);
    // Another portfolio's stock, an unknown portfolio and bad pages are refused.
    const other = await portfolio('أخرى', 10);
    expect((await c().get(`/api/investments/portfolios/${other}/prices?assetId=${a1}`)).status).toBe(404);
    expect((await c().get('/api/investments/portfolios/999999/prices')).status).toBe(404);
    expect((await c().get(`/api/investments/portfolios/${p}/prices?pageSize=500`)).status).toBe(400);
  });
});

describe('price rows read and computations per request', () => {
  it('the detail and the dashboard read only recent prices, and each portfolio once', async () => {
    ctx = await createTestContext();
    const p = await portfolio('محفظة القراءة', 700);
    const ids = [] as number[];
    for (let i = 0; i < 4; i++) ids.push(await asset(p, `TSTR${i}`));
    for (const x of ids) await tx(p, { type: 'buy', tradeDate: d(650), assetId: x, quantity: '10', unitPrice: '20' });
    await history(ids, 600, 1);
    const total = (await c().rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_prices')).rows[0]!.n;
    // Count the rows of every statement that reads prices (all connections of the test database).
    // Both connections: the API's (requests) and the test's own (c().db); one and the same on PGlite.
    const dbs = [...new Set([c().appDb, c().rawDb])] as any[];
    const seen = { rows: 0, loads: 0 };
    const count = (sql: string, rows: unknown[]) => {
      if (!/FROM investment_prices/.test(sql) || !/^\s*SELECT/i.test(sql) || /count\(\*\)|DISTINCT price_date/.test(sql)) return;
      seen.rows += rows.length;
      seen.loads++;
    };
    const tx0s = dbs.map((raw) => raw.transaction.bind(raw));
    dbs.forEach((raw, i) => (raw.transaction = (fn: any) =>
      tx0s[i]((t: any) =>
        fn(
          new Proxy(t, {
            get: (target, k) =>
              k === 'query'
                ? async (sql: string, params?: unknown[]) => {
                    const r = await target.query(sql, params);
                    count(sql, r.rows);
                    return r;
                  }
                : typeof target[k] === 'function'
                  ? target[k].bind(target)
                  : target[k],
          }),
        ),
      )));
    const measure = async (url: string) => {
      seen.rows = 0;
      seen.loads = 0;
      await ok(c().get(url));
      return { ...seen };
    };
    const detail = await measure(`/api/investments/portfolios/${p}`);
    expect(detail.loads).toBe(1);
    expect(detail.rows).toBeLessThan(total / 2);
    const dash = await measure('/api/investments/dashboard');
    expect(dash.loads).toBe(1);
    expect(dash.rows).toBeLessThan(total);
    // Within one scope a portfolio is computed once, whatever each part asks for.
    seen.loads = 0;
    await withComputedMemo(async () => {
      await getPortfolioDetail(c().db, NO_MARKET_DATA, p, today(), 'all');
      await getPortfolioDetail(c().db, NO_MARKET_DATA, p, today());
    });
    expect(seen.loads).toBe(1); // the whole history, then reused (it gives the same figures)
    dbs.forEach((raw, i) => (raw.transaction = tx0s[i]));
  });
});
