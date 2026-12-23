/**
 * Automatic EGX prices (0145): TradingView's scanner first (every listed stock, then the indices), stockanalysis.com
 * page by page when it doesn't answer. During the session a reading at the moment the figures show (15 minutes
 * late), only for held stocks and the indices; after it, or for an earlier day, that day's close with its bar — kept
 * once while unchanged. Each account gets the readings of the stocks it holds as its own prices (marked automatic,
 * valued like a provider's) and the index values; from the first automatic day on, those prices are not typed, and
 * an automatic price is neither edited nor removed. After a fetch the job copies them to every holder at once and
 * checks their alerts. Illustrative data only (TST* fillers, round numbers).
 */
import { addDays, currentTime, today } from '@pfm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import {
  backfillStockHistory,
  readArabicNames,
  readListing,
  readScanner,
  readStockAnalysis,
  readStockAnalysisHistory,
  refreshStockPrices,
  slotOf,
  stockAnalysisSource,
  STOCK_SOURCES,
  type Fetcher,
} from '../src/market-data/stock-prices';
import { NO_MARKET_DATA } from '../src/market-data/provider';
import { syncAllHolders } from '../src/services/stock-auto-prices.service';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext;
afterEach(async () => {
  await ctx?.close();
  // A test without a database of its own must not close the previous one again.
  ctx = undefined as unknown as TestContext;
});

const day = today();
const d = (days: number) => addDays(day, -days);
/** Midnight UTC of a day, in seconds: how the scanner dates a bar. */
const barTime = (date: string) => Date.parse(`${date}T00:00:00Z`) / 1000;
/** Cairo moments of today: during the session (11:00 or 12:00 Cairo, summer time or not) and after it. */
const duringSession = new Date(`${day}T09:00:00Z`);
const afterSession = new Date(`${day}T14:30:00Z`);
const shownAt = (now: Date) => {
  const [h, m] = currentTime(now).split(':').map(Number);
  const t = h! * 60 + m! - 15;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};

type Bar = [close: number, open: number | null, high: number | null, low: number | null, volume: number | null, date: string];
/** Names and classification the fake source gives (Arabic only for some, as the real one). */
const NAMES: Record<string, [en: string, ar: string | null, sector: string, industry: string]> = {
  COMI: ['Commercial International Bank', 'البنك التجاري الدولي', 'Finance', 'Regional Banks'],
  HRHO: ['EFG Holding', null, 'Finance', 'Investment Banks/Brokers'],
};
const named = (name: string) => NAMES[name] ?? [`${name} Co.`, null, 'Process Industries', 'Steel'];
/**
 * A scanner answer: the given stocks plus 120 fillers (a believable market) with their names and classification; the
 * indices when asked for tickers; the Arabic names when asked in Arabic.
 */
function scanner(stocks: Record<string, Bar>, indices: Record<string, Bar> = {}, fillers = 120): Fetcher {
  return async (url, init) => {
    if (!url.includes('scanner.tradingview.com')) throw new Error('fetch failed');
    const body = JSON.parse(init!.body!) as { symbols?: { tickers: string[] }; options?: { lang?: string } };
    const row = (name: string, [c, o, h, l, v, date]: Bar, currency: string | null) => {
      const [en, , sector, industry] = named(name);
      return { s: `EGX:${name}`, d: [name, c, o, h, l, v, barTime(date), currency, en, sector, industry] };
    };
    if (body.symbols) return JSON.stringify({ totalCount: 0, data: Object.entries(indices).map(([k, b]) => row(k, b, null)) });
    const listed = [...Object.entries(stocks).map(([k, b]) => row(k, b, 'EGP')), row('USDX', [1, 1, 1, 1, 1, d(1)], 'USD'), ...Array.from({ length: fillers }, (_, i) => row(`TST${String(i).padStart(3, '0')}`, [10, 10, 10, 10, 1000, d(1)], 'EGP'))];
    if (body.options?.lang === 'ar') return JSON.stringify({ totalCount: 0, data: listed.map((r) => ({ s: r.s, d: [r.d[0], named(r.d[0] as string)[1] ?? r.d[8]] })) });
    return JSON.stringify({ totalCount: 0, data: listed });
  };
}
/** A stockanalysis.com history page: [day, open, high, low, close, volume] rows, newest first, as its flat value list. */
function saHistory(rows: [string, number, number, number, number, number][]): string {
  const data: unknown[] = [null];
  const put = (v: unknown) => (data.push(v), data.length - 1);
  const cols = ['t', 'o', 'h', 'l', 'c', 'v'];
  const columns = cols.map((_, i) => put(rows.map((r) => put(r[i]))));
  const table = put({ cols: put(cols.map(put)), v: put(columns) });
  data[0] = { data: table };
  return JSON.stringify({ type: 'data', nodes: [{ type: 'data', data: [{ session: 1 }] }, { type: 'data', data }] });
}
/** A stockanalysis.com page's data for a quote. */
const saPage = (exchange: string, p: number, o: number, h: number, l: number, v: number, td: string) =>
  JSON.stringify({
    type: 'data',
    nodes: [
      { type: 'data', data: [{ session: 1 }, null] },
      { type: 'data', data: [{ info: 1 }, { symbol: 2, exchange_code: 3, quote: 4 }, 'COMI', exchange, { p: 5, o: 6, h: 7, l: 8, v: 9, td: 10, ms: 11 }, p, o, h, l, v, td, 'closed'] },
    ],
  });

async function portfolio(name = 'محفظة الأسعار التلقائية') {
  const res = await ctx.post('/api/investments/portfolios', { name, initialDate: d(200), initialCapital: '50000' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.portfolio.id as number;
}
async function holdingOf(p: number, symbol: string, assetType?: string) {
  const res = await ctx.post(`/api/investments/portfolios/${p}/assets`, { name: `سهم ${symbol}`, symbol, ...(assetType ? { assetType } : {}) });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const a = res.body.data.assetId as number;
  const buy = await ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '100' });
  expect(buy.status, JSON.stringify(buy.body)).toBe(201);
  return a;
}
const detail = async (p: number) => (await ctx.get(`/api/investments/portfolios/${p}`)).body.data;
const listed = async (p: number) => (await ctx.get(`/api/investments/portfolios/${p}/prices?pageSize=100`)).body.data.items as { assetId: number; priceDate: string; priceTime: string | null; price: string; entryMethod: string; autoSource: string | null; open: string | null; volume: string | null; id: number }[];
const quotes = async () => (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM stock_quotes')).rows[0]!.n;

describe('reading the sources', () => {
  it('scanner rows: EGP stocks by ticker, the indices by the app’s id, a bar kept only when it fits its price', () => {
    const stocks = readScanner(
      JSON.stringify({
        data: [
          { d: ['COMI', 127.99, 126.49, 128.51, 125.65, 3942478, barTime('2026-12-22'), 'EGP'] },
          { d: ['ODD', 10, 12, 11, 9, 100, barTime('2026-12-22'), 'EGP'] },
          { d: ['USDX', 1, 1, 1, 1, 1, barTime('2026-12-22'), 'USD'] },
          { d: ['BAD', 0, 1, 1, 1, 1, barTime('2026-12-22'), 'EGP'] },
          { d: ['bad symbol!', 1, 1, 1, 1, 1, barTime('2026-12-22'), 'EGP'] },
        ],
      }),
      'stock',
    );
    expect([...stocks.keys()]).toEqual(['COMI', 'ODD']);
    expect(stocks.get('COMI')).toEqual({ date: '2026-12-22', price: '127.9900', open: '126.4900', high: '128.5100', low: '125.6500', volume: '3942478' });
    // Open above high: the bar doesn't fit, only the price is kept.
    expect(stocks.get('ODD')).toMatchObject({ price: '10.0000', open: null, high: null, low: null, volume: '100' });
    const indices = readScanner(JSON.stringify({ data: [{ d: ['EGX30', 50609.3, 50409.3, 50675.4, 50364, 154135000, barTime('2026-12-22'), null] }, { d: ['UNKNOWN', 1, 1, 1, 1, 1, barTime('2026-12-22'), null] }] }), 'index');
    expect([...indices]).toEqual([['EGX30', { date: '2026-12-22', price: '50609.3000', open: '50409.3000', high: '50675.4000', low: '50364.0000', volume: null }]]);
    expect(() => readScanner('<html>blocked</html>', 'stock')).toThrow();
  });

  it('a stockanalysis.com page: its quote and trading day, only for an EGX listing', () => {
    expect(readStockAnalysis(saPage('EGX', 127.99, 126.49, 128.51, 125.65, 3942478, '2026-12-22'))).toEqual({ date: '2026-12-22', price: '127.9900', open: '126.4900', high: '128.5100', low: '125.6500', volume: '3942478' });
    expect(readStockAnalysis(saPage('NASDAQ', 1, 1, 1, 1, 1, '2026-12-22'))).toBeNull();
    expect(readStockAnalysis(JSON.stringify({ nodes: [] }))).toBeNull();
  });

  it('where figures go: a reading during the session (15 minutes late), the close after it or of an earlier day, nothing before the open', () => {
    expect(slotOf('2026-12-22', '2026-12-22', '09:40')).toBeNull();
    expect(slotOf('2026-12-22', '2026-12-22', '10:10')).toBeNull();
    expect(slotOf('2026-12-22', '2026-12-22', '10:15')).toEqual({ reading: '10:00' });
    expect(slotOf('2026-12-22', '2026-12-22', '14:44')).toEqual({ reading: '14:29' });
    expect(slotOf('2026-12-22', '2026-12-22', '14:45')).toBe('close');
    expect(slotOf('2026-12-21', '2026-12-22', '11:00')).toBe('close');
    expect(slotOf('2026-12-23', '2026-12-22', '11:00')).toBeNull();
    expect(slotOf('2024-01-01', '2026-12-22', '11:00')).toBeNull();
  });

  it('TradingView down: stockanalysis.com page by page for the held stocks; nothing answers: nothing kept', async () => {
    ctx = await createTestContext();
    const p = await portfolio();
    await holdingOf(p, 'COMI');
    await holdingOf(p, 'AZG', 'fund');
    const pages: Fetcher = async (url) => {
      if (url.includes('/quote/egx/COMI/')) return saPage('EGX', 128, 126, 129, 125, 1000, d(1));
      throw new Error('HTTP 404');
    };
    const res = await refreshStockPrices(ctx.rawDb, { fetcher: pages, sources: [STOCK_SOURCES[0]!, stockAnalysisSource(0)], now: duringSession });
    expect(res.tried).toEqual([
      { source: 'TradingView', error: 'HTTP 404' },
      { source: 'StockAnalysis', error: null },
    ]);
    expect(res).toMatchObject({ source: 'StockAnalysis', read: { stocks: 1, indices: 0 }, kept: { readings: 0, closes: 1 } });
    const none = await refreshStockPrices(ctx.rawDb, { fetcher: async () => '{}', sources: [STOCK_SOURCES[0]!, stockAnalysisSource(0)], now: duringSession });
    expect(none.source).toBeNull();
    expect(await quotes()).toBe(1);
  });

  it('the internal job needs the scheduler’s secret', async () => {
    ctx = await createTestContext();
    expect((await ctx.app.inject({ method: 'GET', url: '/api/internal/stock-prices' })).statusCode).toBe(404);
  });
});

describe('a fetch and an account’s prices', () => {
  it('readings of held stocks and indices during the session, closes after it — kept once — and copied to the account', async () => {
    ctx = await createTestContext();
    const p = await portfolio();
    const comi = await holdingOf(p, 'COMI');
    // Typed before the automatic prices: a close two days ago (kept as it is), and today's (replaced by the automatic close).
    expect((await ctx.put(`/api/investments/assets/${comi}/price`, { price: '120', priceDate: d(2) })).status).toBe(200);
    expect((await ctx.put(`/api/investments/assets/${comi}/price`, { price: '125', priceDate: day })).status).toBe(200);

    const fetch1 = scanner({ COMI: [126.49, 125, 127, 124.5, 900000, d(1)], HRHO: [24.9, 24.9, 25, 24.8, 1000, d(1)] }, { EGX30: [50400, 50000, 50500, 49900, null, d(1)] });
    const first = await refreshStockPrices(ctx.rawDb, { fetcher: fetch1, now: duringSession });
    // Yesterday's figures are closes for every listed stock (+ the index); no reading yet.
    expect(first).toMatchObject({ source: 'TradingView', read: { stocks: 122, indices: 1 }, kept: { readings: 0, closes: 123 } });
    // Read again unchanged: nothing new.
    expect((await refreshStockPrices(ctx.rawDb, { fetcher: fetch1, now: duringSession })).kept).toEqual({ readings: 0, closes: 0 });

    const session = scanner({ COMI: [127.5, null, null, null, null, day], HRHO: [25.1, null, null, null, null, day] }, { EGX30: [50550, null, null, null, null, day] });
    const during = await refreshStockPrices(ctx.rawDb, { fetcher: session, now: duringSession });
    // A reading of every stock of the day (HRHO too, which nobody holds: the market page shows it) and of the index.
    expect(during.kept).toEqual({ readings: 3, closes: 0 });
    const closing = scanner({ COMI: [127.99, 126.49, 128.51, 125.65, 3942478, day] }, { EGX30: [50609.3, 50409.3, 50675.4, 50364, null, day] });
    expect((await refreshStockPrices(ctx.rawDb, { fetcher: closing, now: afterSession })).kept).toEqual({ readings: 0, closes: 2 });

    // The account's copy, the first time it reads its prices.
    const items = await listed(p);
    expect(items.map((x) => [x.priceDate, x.priceTime, x.price, x.entryMethod, x.autoSource])).toEqual([
      [day, null, '127.9900', 'auto', 'TradingView'],
      [day, shownAt(duringSession), '127.5000', 'auto', 'TradingView'],
      [d(1), null, '126.4900', 'auto', 'TradingView'],
      [d(2), null, '120.0000', 'single', null],
    ]);
    expect(items[0]).toMatchObject({ open: '126.4900', volume: '3942478' });
    const h = (await detail(p)).holdings.find((x: any) => x.asset.id === comi);
    expect(h.price).toMatchObject({ price: '127.9900', date: day, source: 'provider', dataType: 'end_of_day', provider: 'TradingView' });
    expect(h.marketValue).toBe('12799.00');
    expect(h.asset.autoPrices).toMatchObject({ source: 'TradingView', since: d(1) });

    // Read again: nothing doubled. A corrected close (read later with other figures) replaces the day's price.
    const before = (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_prices')).rows[0]!.n;
    await listed(p);
    expect((await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_prices')).rows[0]!.n).toBe(before);
    await refreshStockPrices(ctx.rawDb, { fetcher: scanner({ COMI: [128.2, 126.49, 128.51, 125.65, 3950000, day] }), now: afterSession });
    expect((await listed(p))[0]).toMatchObject({ priceDate: day, priceTime: null, price: '128.2000', volume: '3950000' });

    // The indices: the day values and the reading, copied the first time they are read.
    const auto = await ctx.get('/api/investments/indices/auto');
    expect(auto.body.data).toEqual([expect.objectContaining({ id: 'EGX30', source: 'TradingView', since: d(1) })]);
    const intraday = (await ctx.get('/api/investments/indices/EGX30/intraday?days=5')).body.data as { sessions: { date: string; close: string | null; readings: { time: string; price: string }[] }[] };
    const today_ = intraday.sessions.find((s) => s.date === day)!;
    expect(Number(today_.close)).toBe(50609.3);
    expect(today_.readings.map((r) => [r.time, Number(r.price)])).toContainEqual([shownAt(duringSession), 50550]);
    expect(Number(intraday.sessions.find((s) => s.date === d(1))!.close)).toBe(50400);
  });

  it('from the first automatic day on, a covered stock or index takes no typed price; earlier days and other stocks still do', async () => {
    ctx = await createTestContext();
    const p = await portfolio();
    const comi = await holdingOf(p, 'COMI');
    const fund = await holdingOf(p, 'AZG', 'fund');
    await refreshStockPrices(ctx.rawDb, { fetcher: scanner({ COMI: [126.49, 125, 127, 124.5, 900000, d(1)] }, { EGX30: [50400, null, null, null, null, d(1)] }), now: duringSession });
    await listed(p);

    const refused = await ctx.put(`/api/investments/assets/${comi}/price`, { price: '130', priceDate: day });
    expect(refused.status).not.toBe(200);
    expect(JSON.stringify(refused.body)).toContain('تلقائياً');
    expect((await ctx.put(`/api/investments/assets/${comi}/price`, { price: '119', priceDate: d(3) })).status).toBe(200);
    expect((await ctx.put(`/api/investments/assets/${fund}/price`, { price: '15', priceDate: day })).status).toBe(200);

    // An automatic price is not edited or removed.
    const auto = (await listed(p)).find((x) => x.entryMethod === 'auto')!;
    expect((await ctx.put(`/api/investments/prices/${auto.id}`, { price: '1', priceDate: d(1) })).status).not.toBe(200);
    expect((await ctx.del(`/api/investments/prices/${auto.id}`)).status).not.toBe(200);

    // The bulk screen: the covered stock's row is refused (and the whole save with it), an earlier day is fine.
    const bulk = await ctx.post('/api/investments/prices/bulk?dryRun=true', { method: 'bulk', rows: [{ symbol: 'COMI', date: day, price: '131' }, { symbol: 'COMI', date: d(5), price: '118' }] });
    expect(bulk.status, JSON.stringify(bulk.body)).toBe(200);
    expect(bulk.body.data.issues.map((i: { index: number }) => i.index)).toEqual([0]);

    // The sheet shows the stock as automatic.
    const sheet = (await ctx.get('/api/investments/prices/bulk-sheet')).body.data as { symbol: string; autoPrices: unknown }[];
    expect(sheet.find((r) => r.symbol === 'COMI')!.autoPrices).toMatchObject({ source: 'TradingView' });
    expect(sheet.find((r) => r.symbol === 'AZG')!.autoPrices).toBeNull();

    // Indices: EGX30 arrives automatically, EGX30 total return is still typed.
    expect((await ctx.put('/api/investments/indices/EGX30/closes', { date: day, close: '50000' })).status).not.toBe(200);
    expect((await ctx.put('/api/investments/indices/EGX30TR/closes', { date: day, close: '20000' })).status).toBe(200);
    const idx = await ctx.post('/api/investments/benchmarks/closes/bulk?dryRun=true', { method: 'bulk', rows: [{ benchmark: 'EGX30', date: day, close: '50000' }, { benchmark: 'EGX30', date: d(9), close: '49000' }] });
    expect(idx.body.data.issues.map((i: { index: number }) => i.index)).toEqual([0]);

    // No XP for typed stock prices any more.
    expect((await ctx.rawDb.query(`SELECT 1 FROM xp_transactions WHERE action = 'daily_stock_prices'`)).rows).toHaveLength(0);
  });

  it('after a fetch the job copies the prices to every holder and checks their alerts; each account has its own copy', async () => {
    ctx = await createTestContext();
    const p = await portfolio();
    const comi = await holdingOf(p, 'COMI');
    const alert = await ctx.post('/api/investments/alerts', { assetId: comi, condition: 'price_above', targetPrice: '127' });
    expect(alert.status, JSON.stringify(alert.body)).toBe(201);
    const other = await ctx.registerUser('stock.b@example.com', '01055500003');
    const theirs = await ctx.request('POST', '/api/investments/portfolios', { name: 'محفظة ب', initialDate: d(200), initialCapital: '10000' }, other.cookie);
    const asset = await ctx.request('POST', `/api/investments/portfolios/${theirs.body.data.portfolio.id}/assets`, { name: 'سي آي بي', symbol: 'COMI' }, other.cookie);
    expect(asset.status).toBe(201);

    await refreshStockPrices(ctx.rawDb, { fetcher: scanner({ COMI: [127.5, null, null, null, null, day] }), now: duringSession });
    const sync = await syncAllHolders(ctx.rawDb, NO_MARKET_DATA, day);
    expect(sync).toMatchObject({ accounts: 2, stocks: 2, failed: 0 });
    expect(sync.notices).toBeGreaterThanOrEqual(1);
    const n = await ctx.db.query<{ message: string }>(`SELECT message FROM notifications WHERE type = 'investment_price_alert'`);
    expect(n.rows).toHaveLength(1);
    expect(n.rows[0]!.message).toContain('TRADINGVIEW');
    // Each account holds its own copy; a second run copies nothing new.
    expect((await ctx.rawDb.query<{ n: number }>(`SELECT count(DISTINCT user_id)::int AS n FROM investment_prices WHERE entry_method = 'auto'`)).rows[0]!.n).toBe(2);
    expect((await syncAllHolders(ctx.rawDb, NO_MARKET_DATA, day)).stocks).toBe(0);
  });
});

describe('every listed stock in the system (0146)', () => {
  it('reads names, classification and Arabic names; a history page oldest first, one bar a day', () => {
    const body = JSON.stringify({ data: [{ d: ['COMI', 1, 1, 1, 1, 1, barTime(d(1)), 'EGP', 'Commercial International Bank', 'Finance', 'Regional Banks'] }, { d: ['USDX', 1, 1, 1, 1, 1, barTime(d(1)), 'USD', 'X', null, null] }] });
    expect([...readListing(body)]).toEqual([['COMI', { nameEn: 'Commercial International Bank', sector: 'Finance', industry: 'Regional Banks' }]]);
    expect([...readArabicNames(JSON.stringify({ data: [{ d: ['COMI', 'البنك التجاري الدولي'] }, { d: ['HRHO', 'EFG Holding'] }] }))]).toEqual([['COMI', 'البنك التجاري الدولي']]);
    const bars = readStockAnalysisHistory(saHistory([[d(1), 126, 129, 125, 128, 1000.0000001], [d(2), 120, 127, 119, 126, 2000], [d(2), 1, 1, 1, 1, 1], [d(3), 121, 122, 120, 0, 5]]));
    // d(2) twice: left out; d(3) has no usable close.
    expect(bars).toEqual([{ date: d(1), price: '128.0000', open: '126.0000', high: '129.0000', low: '125.0000', volume: '1000' }]);
  });

  it('the list is kept once a day from the source: names, Arabic names, sector, industry; a delisted stock stays inactive; an admin’s name stays', async () => {
    ctx = await createTestContext();
    const first = await refreshStockPrices(ctx.rawDb, { fetcher: scanner({ COMI: [128, null, null, null, null, d(1)], HRHO: [25, null, null, null, null, d(1)] }), now: duringSession });
    expect(first.list).toEqual({ stocks: 122, added: 122, delisted: 0, arabicNames: 1 });
    const comi = (await ctx.rawDb.query('SELECT name_en, name_ar, sector, industry, provider, active FROM market_securities WHERE symbol = $1', ['COMI'])).rows[0];
    expect(comi).toEqual({ name_en: 'Commercial International Bank', name_ar: 'البنك التجاري الدولي', sector: 'Finance', industry: 'Regional Banks', provider: 'tradingview', active: true });
    // The same day: not again.
    expect((await refreshStockPrices(ctx.rawDb, { fetcher: scanner({ COMI: [128, null, null, null, null, d(1)] }), now: duringSession })).list).toBeNull();
    // The next day: HRHO is no longer listed, and an admin had corrected COMI's Arabic name.
    await ctx.rawDb.query(`UPDATE market_securities SET verified_at = verified_at - interval '2 days'`);
    await ctx.rawDb.query(`UPDATE market_securities SET name_ar = 'سي آي بي', admin_edited_at = now() WHERE symbol = 'COMI'`);
    const next = await refreshStockPrices(ctx.rawDb, { fetcher: scanner({ COMI: [129, null, null, null, null, day] }), now: afterSession });
    expect(next.list).toMatchObject({ stocks: 121, added: 0, delisted: 1 });
    expect((await ctx.rawDb.query(`SELECT symbol, active, name_ar FROM market_securities WHERE symbol IN ('COMI', 'HRHO') ORDER BY symbol`)).rows).toEqual([
      { symbol: 'COMI', active: true, name_ar: 'سي آي بي' },
      { symbol: 'HRHO', active: false, name_ar: null },
    ]);
    // Adding a stock finds the list (by symbol or Arabic name).
    const found = await ctx.get(`/api/investments/securities?q=${encodeURIComponent('سي آي')}`);
    expect(found.body.data.results.map((r: { symbol: string; sector: string }) => [r.symbol, r.sector])).toEqual([['COMI', 'Finance']]);
  });

  it('six months of history: only missing days, marked as history; copied only to a stock without prices of its own; the automatic start stays the live one', async () => {
    ctx = await createTestContext();
    const p = await portfolio();
    const comi = await holdingOf(p, 'COMI');
    const hrho = await holdingOf(p, 'HRHO');
    expect((await ctx.put(`/api/investments/assets/${comi}/price`, { price: '110', priceDate: d(9) })).status).toBe(200);
    await refreshStockPrices(ctx.rawDb, { fetcher: scanner({ COMI: [128, 126, 129, 125, 1000, d(1)], HRHO: [25, 24, 26, 24, 500, d(1)] }), now: duringSession });
    const pages: Fetcher = async (url) => {
      if (url.includes('/quote/egx/COMI/history/')) return saHistory([[d(1), 1, 1, 1, 1, 1], [d(2), 120, 127, 119, 126, 2000], [d(3), 118, 121, 117, 120, 3000]]);
      if (url.includes('/quote/egx/HRHO/history/')) return saHistory([[d(2), 23, 24.5, 22.5, 24, 700], [d(3), 22, 23.5, 21.5, 23, 600]]);
      throw new Error(url.includes('/TST0') ? 'HTTP 404' : 'fetch failed');
    };
    const h = await backfillStockHistory(ctx.rawDb, { fetcher: pages, limit: 5, pauseMs: 0 });
    // The held ones first; a filler not listed there (404) counts as read.
    expect(h).toMatchObject({ stocks: 5, days: 4, failed: 0, remaining: 117 });
    const kept = await ctx.rawDb.query<{ symbol: string; market_date: string; backfill: boolean; price: string }>(
      `SELECT symbol, market_date::text, backfill, price::text FROM stock_quotes WHERE symbol IN ('COMI', 'HRHO') ORDER BY symbol, market_date`,
    );
    // d(1) already had its live close: the history page's d(1) is not kept.
    expect(kept.rows.map((r) => [r.symbol, r.market_date, r.backfill, r.price])).toEqual([
      ['COMI', d(3), true, '120.0000'],
      ['COMI', d(2), true, '126.0000'],
      ['COMI', d(1), false, '128.0000'],
      ['HRHO', d(3), true, '23.0000'],
      ['HRHO', d(2), true, '24.0000'],
      ['HRHO', d(1), false, '25.0000'],
    ]);
    // Read once: a second pass asks for the next stocks only.
    expect((await backfillStockHistory(ctx.rawDb, { fetcher: async () => { throw new Error('HTTP 404'); }, limit: 1000, pauseMs: 0 })).remaining).toBe(0);

    const items = await listed(p);
    const of = (a: number) => items.filter((x) => x.assetId === a).map((x) => [x.priceDate, x.price, x.entryMethod]);
    // HRHO had no price of its own: its history arrives. COMI has one: only its live closes.
    expect(of(hrho)).toEqual([
      [d(1), '25.0000', 'auto'],
      [d(2), '24.0000', 'auto'],
      [d(3), '23.0000', 'auto'],
    ]);
    expect(of(comi)).toEqual([
      [d(1), '128.0000', 'auto'],
      [d(9), '110.0000', 'single'],
    ]);
    const det = await detail(p);
    expect(det.holdings.find((x: any) => x.asset.id === hrho).asset.autoPrices).toMatchObject({ since: d(1) });
  });

  it('the market page: every listed stock with its latest price, the close before and the change; the account’s own stocks marked; the indices', async () => {
    ctx = await createTestContext();
    const p = await portfolio();
    await holdingOf(p, 'COMI');
    await refreshStockPrices(ctx.rawDb, { fetcher: scanner({ COMI: [125, 124, 126, 123, 900, d(1)], HRHO: [25, 24, 26, 24, 500, d(1)] }, { EGX30: [50000, null, null, null, null, d(1)] }), now: duringSession });
    await backfillStockHistory(ctx.rawDb, { fetcher: async (url) => (url.includes('/HRHO/') ? saHistory([[d(2), 26, 27, 25, 26, 100]]) : Promise.reject(new Error('HTTP 404'))), limit: 1000, pauseMs: 0 });
    await refreshStockPrices(ctx.rawDb, { fetcher: scanner({ COMI: [127.5, null, null, null, null, day] }, { EGX30: [50500, null, null, null, null, day] }), now: duringSession });

    const m = (await ctx.get('/api/investments/market-today')).body.data;
    expect(m).toMatchObject({ source: 'TradingView', delayMinutes: 15 });
    expect(m.stocks).toHaveLength(122);
    const comi = m.stocks.find((s: { symbol: string }) => s.symbol === 'COMI');
    expect(comi).toMatchObject({ nameAr: 'البنك التجاري الدولي', sector: 'Finance', industry: 'Regional Banks', price: '127.5000', previousClose: '125.0000', change: '2.5000', changePercent: '2.00', date: day, time: shownAt(duringSession), held: true });
    // HRHO hasn't traded today: its last close, against the close before it (from its history).
    expect(m.stocks.find((s: { symbol: string }) => s.symbol === 'HRHO')).toMatchObject({ price: '25.0000', previousClose: '26.0000', changePercent: '-3.85', date: d(1), time: null, open: '24.0000', volume: '500', held: false });
    expect(m.indices).toEqual([expect.objectContaining({ id: 'EGX30', name: 'EGX 30', price: '50500.0000', previousClose: '50000.0000', changePercent: '1.00' })]);
  });
});
