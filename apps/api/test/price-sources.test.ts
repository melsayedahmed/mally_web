/**
 * The admin's «مصادر الأسعار» (0147): every automatic fetch records each source it tries (a failure counts in a
 * row, a success clears it and both times stay), the admin page lists every feed's sources in the order they are
 * tried with where today's prices came from, the check tries every source once — backups included — and keeps no
 * price, and only an administrator sees any of it. Fake answers only: nothing here reaches the network.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { FX_SOURCES, refreshFxRates } from '../src/market-data/fx-rates';
import { checkAllSources } from '../src/market-data/price-sources';
import { refreshStockPrices } from '../src/market-data/stock-prices';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined as unknown as TestContext;
});

async function asAdmin() {
  ctx = await createTestContext();
  await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
}

const RATES = { EGP: 50, EUR: 0.9, GBP: 0.8, SAR: 3.75, AED: 3.67, QAR: 3.64 };
const lower = Object.fromEntries(Object.entries(RATES).map(([k, v]) => [k.toLowerCase(), v]));
const urlOf = Object.fromEntries(FX_SOURCES.map((s) => [s.url, s.name]));
/** Answers by source name: a string is thrown as that error, anything else is the answer. */
const fx = (byName: Record<string, unknown>) => async (url: string) => {
  const body = byName[urlOf[url]!];
  if (body === undefined) throw new Error('fetch failed');
  if (typeof body === 'string') throw new Error(body);
  return body;
};
const ok = { 'currency-api (jsDelivr)': { usd: lower } };

interface Row {
  source: string;
  ok: boolean;
  error: string | null;
  by_check: boolean;
  failures_in_row: number;
  last_ok_at: string | null;
  last_failed_at: string | null;
}
const rows = async (feed: string) =>
  (await ctx.rawDb.query<Row>(`SELECT source, ok, error, by_check, failures_in_row, last_ok_at, last_failed_at FROM price_source_checks WHERE feed = $1 ORDER BY source`, [feed])).rows;
const get = async (url: string) => {
  const res = await ctx.get(url);
  expect(res.status, url).toBe(200);
  return res.body.data;
};

describe('every fetch records the sources it tried', () => {
  it('a failure counts in a row, a success clears it; the backups after the one used are not tried', async () => {
    await asAdmin();
    await refreshFxRates(ctx.rawDb, { fetcher: fx({ 'open.er-api.com': 'HTTP 503', ...ok }), date: '2026-12-21' });
    let fxRows = await rows('fx');
    expect(fxRows.map((r) => [r.source, r.ok, r.error, r.failures_in_row])).toEqual([
      ['currency-api (jsDelivr)', true, null, 0],
      ['open.er-api.com', false, 'HTTP 503', 1],
    ]);

    await refreshFxRates(ctx.rawDb, { fetcher: fx({ 'open.er-api.com': 'The operation was aborted due to timeout', ...ok }), date: '2026-12-22' });
    fxRows = await rows('fx');
    const main = fxRows.find((r) => r.source === 'open.er-api.com')!;
    expect([main.error, main.failures_in_row, main.last_ok_at, main.by_check]).toEqual(['The operation was aborted due to timeout', 2, null, false]);

    await refreshFxRates(ctx.rawDb, { fetcher: fx({ 'open.er-api.com': { result: 'success', rates: RATES } }), date: '2026-12-23' });
    const back = (await rows('fx')).find((r) => r.source === 'open.er-api.com')!;
    expect([back.ok, back.error, back.failures_in_row]).toEqual([true, null, 0]);
    // Both times stay: when it last worked and when it last failed.
    expect(back.last_ok_at).not.toBeNull();
    expect(back.last_failed_at).not.toBeNull();
  });

  it('stocks: every source and the indices get the reason when nothing answers', async () => {
    await asAdmin();
    await refreshStockPrices(ctx.rawDb, { fetcher: async () => { throw new Error('HTTP 403'); } });
    expect((await rows('stocks')).map((r) => [r.source, r.error])).toEqual([
      ['StockAnalysis', 'no prices'],
      ['TradingView', 'HTTP 403'],
    ]);
    expect((await rows('indices')).map((r) => [r.source, r.error])).toEqual([['TradingView', 'HTTP 403']]);
    // No list, no history were attempted: nothing recorded for them.
    expect(await rows('stock_names')).toEqual([]);
    expect(await rows('stock_history')).toEqual([]);
  });
});

describe('the admin page', () => {
  it('admins only: another account gets 403, no session 401', async () => {
    await asAdmin();
    const user = await ctx.registerUser('plain.sources@example.com', '01055502222');
    for (const [method, url] of [['GET', '/api/admin/market/price-sources'], ['POST', '/api/admin/market/price-sources/check']] as const) {
      expect((await ctx.request(method, url, method === 'POST' ? {} : undefined, user.cookie)).status, url).toBe(403);
      expect((await ctx.request(method, url, method === 'POST' ? {} : undefined, '')).status, url).toBe(401);
    }
    expect(await rows('fx')).toEqual([]);
  });

  it('lists every feed with its sources in order, never tried before the first fetch, then the source in use', async () => {
    await asAdmin();
    const before = await get('/api/admin/market/price-sources');
    expect(before.feeds.map((f: { feed: string }) => f.feed)).toEqual(['gold', 'silver', 'world', 'stocks', 'indices', 'stock_names', 'stock_history', 'fx']);
    const gold = before.feeds.find((f: { feed: string }) => f.feed === 'gold');
    expect(gold.sources.map((s: { source: string; order: number }) => [s.order, s.source])).toEqual([
      [1, 'isagha.com'],
      [2, 'edahabapp.com'],
      [3, 'goldbullioneg.com'],
      [4, 'gold-price-today.com'],
    ]);
    expect(gold.sources[0]).toMatchObject({ url: 'https://market.isagha.com/prices', triedAt: null, ok: null, error: null, failuresInRow: 0 });
    expect(gold.inUse).toBeNull();
    const stocks = before.feeds.find((f: { feed: string }) => f.feed === 'stocks');
    expect(stocks.sources.map((s: { source: string }) => s.source)).toEqual(['TradingView', 'StockAnalysis']);

    await refreshFxRates(ctx.rawDb, { fetcher: fx({ 'open.er-api.com': 'HTTP 503', ...ok }), date: '2026-12-23' });
    const after = (await get('/api/admin/market/price-sources')).feeds.find((f: { feed: string }) => f.feed === 'fx');
    expect(after.inUse).toBe('currency-api (jsDelivr)');
    expect(after.updatedAt).not.toBeNull();
    expect(after.sources.map((s: { source: string; ok: boolean | null; error: string | null }) => [s.source, s.ok, s.error])).toEqual([
      ['open.er-api.com', false, 'HTTP 503'],
      ['currency-api (jsDelivr)', true, null],
      ['currency-api (pages.dev)', null, null],
      ['floatrates.com', null, null],
      ['coinbase.com', null, null],
    ]);
  });
});

describe('the check', () => {
  it('tries every source once, backups included, records them as the check and keeps no price', async () => {
    await asAdmin();
    const tried = await checkAllSources(ctx.rawDb, {
      json: fx({ 'floatrates.com': Object.fromEntries(Object.entries(lower).map(([k, v]) => [k, { rate: v }])) }),
      page: async () => {
        throw new Error('The operation was aborted due to timeout');
      },
      stock: async () => {
        throw new Error('HTTP 403');
      },
    });
    // 5 rate services, 4 gold + 2 silver sites, 2 world prices, 2 stock sources, the indices, the names, the history.
    expect(tried).toHaveLength(18);
    expect((await rows('fx')).filter((r) => r.ok).map((r) => r.source)).toEqual(['floatrates.com']);
    expect((await rows('gold')).map((r) => [r.source, r.error, r.by_check])).toEqual([
      ['edahabapp.com', 'The operation was aborted due to timeout', true],
      ['gold-price-today.com', 'The operation was aborted due to timeout', true],
      ['goldbullioneg.com', 'The operation was aborted due to timeout', true],
      ['isagha.com', 'The operation was aborted due to timeout', true],
    ]);
    expect((await rows('stocks')).map((r) => [r.source, r.error])).toEqual([
      ['StockAnalysis', 'HTTP 403'],
      ['TradingView', 'HTTP 403'],
    ]);
    for (const feed of ['indices', 'stock_names', 'stock_history', 'world', 'silver']) expect((await rows(feed)).length, feed).toBeGreaterThan(0);
    for (const table of ['fx_rates', 'metal_prices', 'stock_quotes']) {
      expect((await ctx.rawDb.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]!.n, table).toBe(0);
    }
    const page = (await get('/api/admin/market/price-sources')).feeds.find((f: { feed: string }) => f.feed === 'fx');
    expect(page.inUse).toBeNull();
    expect(page.sources.find((s: { source: string }) => s.source === 'floatrates.com')).toMatchObject({ ok: true, byCheck: true });
  });
});
