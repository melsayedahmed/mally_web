/**
 * EGX30 and EGX70 EWI history (the index charts of the stock market page):
 * each index kept apart, oldest first, trading days only; a stored close is
 * never rewritten (a repeat confirms it, another value is recorded beside
 * it); provider failures and bad rows store nothing; the indices never touch
 * a portfolio, holding, transaction or wallet. Index values here are
 * illustrative test numbers from a mock provider, not real market data.
 */
import { PRICE_HISTORY_DAYS, addDays, today } from '@pfm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import { eodhdProvider } from '../src/market-data/eodhd';
import { type MarketData, MarketDataError, type MarketDataProvider, type ProviderIndexClose } from '../src/market-data/provider';
import { refreshBenchmarks, refreshMarketData } from '../src/market-data/refresh';
import { type TestContext, createTestContext, createWallet, openTestDatabase } from './helpers';

let ctx: TestContext;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined as unknown as TestContext;
});

type Feed = Record<string, ProviderIndexClose[] | (() => never) | unknown>;
function mockMarket(feed: Feed, symbols: Partial<Record<'EGX30' | 'EGX70EWI', string>> = { EGX30: 'EGX30.MOCK', EGX70EWI: 'EGX70EWI.MOCK' }): MarketData {
  const provider: MarketDataProvider = {
    id: 'mock',
    name: 'Mock provider (tests)',
    dataType: 'end_of_day',
    listSecurities: async () => [{ symbol: 'TSTP', nameEn: 'Test Listed Co (mock)', nameAr: null, isin: null, currency: 'EGP' }],
    latestQuotes: async () => ({ quotes: [], missing: [] }),
    history: async () => [],
    indexHistory: async (symbol) => {
      const f = feed[symbol];
      return (typeof f === 'function' ? f() : f) as ProviderIndexClose[];
    },
  };
  const benchmarks = Object.entries(symbols).map(([id, symbol]) => ({ id: id as 'EGX30' | 'EGX70EWI', symbol: symbol! }));
  return { state: 'active', provider, providerId: 'mock', providerName: provider.name, dataType: 'end_of_day', benchmarks };
}

type History = {
  status: { id: string; state: string; provider: string | null; last: { date: string; close: string } | null; retrievedAt: string | null };
  unit: string;
  points: { date: string; close: string; open: string | null; high: string | null; low: string | null; dataType: string; retrievedAt: string; checkedAt: string | null; verification: string; conflictClose: string | null }[];
};
const history = async (id: string) => {
  const res = await ctx.get(`/api/investments/indices/${id}/history`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data as History;
};
const rows = async () => (await ctx.rawDb.query<{ benchmark: string; date: string; close: string }>('SELECT benchmark, market_date::text AS date, close FROM market_benchmark_closes ORDER BY benchmark, market_date')).rows;
const AS_OF = '2026-10-15';
const c = (date: string, close: string, ohlc?: [string, string, string]): ProviderIndexClose => ({ date, close, ...(ohlc ? { open: ohlc[0], high: ohlc[1], low: ohlc[2] } : {}) });

describe('index history: storage and reading', () => {
  it('EGX30 and EGX70 EWI are stored and read apart, oldest first, trading days only (weekends and holidays are not filled)', async () => {
    // Thu 8th, (Fri/Sat closed), Sun 11th, Mon 12th; the 6th (a holiday) is simply absent. Given out of order.
    const market = mockMarket({
      'EGX30.MOCK': [c('2026-10-12', '41250.5'), c('2026-10-05', '40100'), c('2026-10-08', '40890.25'), c('2026-10-11', '41010')],
      'EGX70EWI.MOCK': [c('2026-10-11', '11800.75'), c('2026-10-12', '11640')],
    });
    ctx = await createTestContext({ marketData: market });
    expect(await refreshBenchmarks(ctx.rawDb, market, AS_OF)).toMatchObject({ status: 'ok', stored: 6, confirmed: 0, conflicts: 0, rejected: 0 });

    const egx30 = await history('EGX30');
    expect(egx30.unit).toBe('points');
    expect(egx30.status).toMatchObject({ id: 'EGX30', state: 'active', provider: 'mock', last: { date: '2026-10-12', close: '41250.5000' } });
    expect(egx30.points.map((p) => [p.date, p.close])).toEqual([
      ['2026-10-05', '40100.0000'],
      ['2026-10-08', '40890.2500'],
      ['2026-10-11', '41010.0000'],
      ['2026-10-12', '41250.5000'],
    ]);
    const egx70 = await history('egx70ewi'); // case-insensitive
    expect(egx70.status).toMatchObject({ id: 'EGX70EWI', state: 'active' });
    expect(egx70.points.map((p) => [p.date, p.close])).toEqual([
      ['2026-10-11', '11800.7500'],
      ['2026-10-12', '11640.0000'],
    ]);
    // Dates are the trading day as reported (no timezone shift); timestamps are ISO-8601 UTC.
    expect(egx30.points[0]).toMatchObject({ dataType: 'end_of_day', verification: 'unverified', checkedAt: null, conflictClose: null, open: null });
    expect(egx30.points[0]!.retrievedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it('the first fetch of an index asks for five years (the longest chart period) plus a month; later ones only the recent days', async () => {
    const asked: [string, string, string][] = [];
    const market = mockMarket({ 'EGX30.MOCK': [c('2026-10-12', '41250.5')], 'EGX70EWI.MOCK': [] });
    const real = market.provider!.indexHistory!;
    market.provider!.indexHistory = async (symbol, from, to) => (asked.push([symbol, from, to]), real(symbol, from, to));
    ctx = await createTestContext({ marketData: market });
    await refreshBenchmarks(ctx.rawDb, market, AS_OF);
    expect(asked).toEqual([
      ['EGX30.MOCK', addDays(AS_OF, -PRICE_HISTORY_DAYS), AS_OF],
      ['EGX70EWI.MOCK', addDays(AS_OF, -PRICE_HISTORY_DAYS), AS_OF],
    ]);
    asked.length = 0;
    await refreshBenchmarks(ctx.rawDb, market, AS_OF);
    // EGX30 has a stored close: a week before it. EGX70 EWI still has none: five years again.
    expect(asked).toEqual([
      ['EGX30.MOCK', '2026-10-05', AS_OF],
      ['EGX70EWI.MOCK', addDays(AS_OF, -PRICE_HISTORY_DAYS), AS_OF],
    ]);
  });

  it('open / high / low are kept only when the provider gives all three consistently', async () => {
    const market = mockMarket({
      'EGX30.MOCK': [c('2026-10-11', '41000', ['40800', '41100', '40750']), c('2026-10-12', '41200', ['41000', '41100', '40900']) /* close above high */, c('2026-10-13', '41300')],
    }, { EGX30: 'EGX30.MOCK' });
    ctx = await createTestContext({ marketData: market });
    await refreshBenchmarks(ctx.rawDb, market, AS_OF);
    expect((await history('EGX30')).points.map((p) => [p.date, p.open, p.high, p.low])).toEqual([
      ['2026-10-11', '40800.0000', '41100.0000', '40750.0000'],
      ['2026-10-12', null, null, null],
      ['2026-10-13', null, null, null],
    ]);
  });

  it('invalid rows are rejected, not stored: bad dates, zero / negative / non-numeric closes, future days, a day reported twice', async () => {
    const market = mockMarket({
      'EGX30.MOCK': [
        c('2026-10-11', '41000'),
        { date: '2026-02-30', close: '41000' },
        { date: '12/10/2026', close: '41000' },
        c('2026-10-12', '0'),
        c('2026-10-13', '-5'),
        { date: '2026-10-14', close: 'abc' },
        { date: '2026-10-09', close: null },
        c('2026-10-20', '41500'), // after "today"
        c('2026-10-07', '40000'),
        c('2026-10-07', '40100'), // the same day twice: ambiguous
      ],
    }, { EGX30: 'EGX30.MOCK' });
    ctx = await createTestContext({ marketData: market });
    expect(await refreshBenchmarks(ctx.rawDb, market, AS_OF)).toMatchObject({ status: 'ok', stored: 1, rejected: 9 });
    expect(await rows()).toEqual([{ benchmark: 'EGX30', date: '2026-10-11', close: '41000.0000' }]);
    const run = (await ctx.rawDb.query<{ detail: string; counts: Record<string, number> }>(`SELECT detail, counts FROM market_data_runs WHERE kind = 'benchmarks'`)).rows[0]!;
    expect(run.counts).toMatchObject({ stored: 1, rejected: 9 });
    expect(run.detail).toContain('9 صف مرفوض');
  });
});

describe('index history: no overwrite, no duplicates', () => {
  it('a repeat confirms a stored close; another value is recorded beside it and the first one is kept', async () => {
    const feed: Feed = { 'EGX30.MOCK': [c('2026-10-11', '41000'), c('2026-10-12', '41200')] };
    const market = mockMarket(feed, { EGX30: 'EGX30.MOCK' });
    ctx = await createTestContext({ marketData: market });
    await refreshBenchmarks(ctx.rawDb, market, AS_OF);
    const first = (await history('EGX30')).points;

    // The next run re-reads the last week: same 11th, a revised 12th (with open/high/low now), a new 13th.
    feed['EGX30.MOCK'] = [c('2026-10-11', '41000.0000', ['40900', '41050', '40880']), c('2026-10-12', '41180'), c('2026-10-13', '41350')];
    expect(await refreshBenchmarks(ctx.rawDb, market, AS_OF)).toMatchObject({ status: 'ok', stored: 1, confirmed: 1, conflicts: 1 });
    const after = (await history('EGX30')).points;
    expect(after.map((p) => [p.date, p.close, p.verification, p.conflictClose])).toEqual([
      ['2026-10-11', '41000.0000', 'confirmed', null],
      ['2026-10-12', '41200.0000', 'conflict', '41180.0000'],
      ['2026-10-13', '41350.0000', 'unverified', null],
    ]);
    // Missing open/high/low may be filled in on a matching repeat; the first retrieval time never changes.
    expect(after[0]).toMatchObject({ open: '40900.0000', high: '41050.0000', low: '40880.0000' });
    expect(after.slice(0, 2).map((p) => p.retrievedAt)).toEqual(first.map((p) => p.retrievedAt));
    expect(after[0]!.checkedAt).toMatch(/Z$/);
    // One row per index and day, however often it is refreshed.
    await refreshBenchmarks(ctx.rawDb, market, AS_OF);
    expect((await rows()).length).toBe(3);
    const run = (await ctx.rawDb.query<{ detail: string }>(`SELECT detail FROM market_data_runs WHERE kind = 'benchmarks' ORDER BY id LIMIT 1 OFFSET 1`)).rows[0]!;
    expect(run.detail).toContain('احتُفظ بالقيمة الأولى');
  });

  it('the database itself refuses to change a stored close or its day, and refuses a second row for the same day', async () => {
    const market = mockMarket({ 'EGX30.MOCK': [c('2026-10-11', '41000', ['40800', '41100', '40750'])] }, { EGX30: 'EGX30.MOCK' });
    ctx = await createTestContext({ marketData: market });
    await refreshBenchmarks(ctx.rawDb, market, AS_OF);
    await expect(ctx.rawDb.query(`UPDATE market_benchmark_closes SET close = 1`)).rejects.toThrow(/kept as first recorded/);
    await expect(ctx.rawDb.query(`UPDATE market_benchmark_closes SET market_date = '2026-10-10'`)).rejects.toThrow(/kept as first recorded/);
    await expect(ctx.rawDb.query(`UPDATE market_benchmark_closes SET high = 42000`)).rejects.toThrow(/kept as first recorded/);
    await expect(ctx.rawDb.query(`INSERT INTO market_benchmark_closes (benchmark, provider, data_type, close, market_date) VALUES ('EGX30', 'mock', 'end_of_day', 1, '2026-10-11')`)).rejects.toThrow();
    // The app role can only read market data.
    const grants = await ctx.rawDb.query<{ p: string }>(`SELECT privilege_type AS p FROM information_schema.role_table_grants WHERE grantee = 'pfm_app' AND table_name = 'market_benchmark_closes'`);
    expect(grants.rows.map((g) => g.p)).toEqual(['SELECT']);
  });
});

describe('index history: provider failures and states', () => {
  it('a failing provider stores nothing and keeps what was stored; one index failing is a partial run', async () => {
    const feed: Feed = { 'EGX30.MOCK': [c('2026-10-11', '41000')], 'EGX70EWI.MOCK': [c('2026-10-11', '11800')] };
    const market = mockMarket(feed);
    ctx = await createTestContext({ marketData: market });
    await refreshBenchmarks(ctx.rawDb, market, AS_OF);
    const before = await rows();

    feed['EGX70EWI.MOCK'] = () => {
      throw new MarketDataError('unavailable', 'تعذر الاتصال بمزود الأسعار');
    };
    feed['EGX30.MOCK'] = [c('2026-10-12', '41200')];
    expect(await refreshBenchmarks(ctx.rawDb, market, AS_OF)).toMatchObject({ status: 'partial', stored: 1, error: 'unavailable: تعذر الاتصال بمزود الأسعار' });
    feed['EGX30.MOCK'] = { error: 'not an array' }; // an invalid response
    expect(await refreshBenchmarks(ctx.rawDb, market, AS_OF)).toMatchObject({ status: 'failed', stored: 0 });
    expect(await rows()).toEqual([...before.slice(0, 1), { benchmark: 'EGX30', date: '2026-10-12', close: '41200.0000' }, ...before.slice(1)]);
    const runs = (await ctx.rawDb.query<{ status: string }>(`SELECT status FROM market_data_runs WHERE kind = 'benchmarks' ORDER BY id`)).rows.map((r) => r.status);
    expect(runs).toEqual(['ok', 'partial', 'failed']);
    // Stored closes are still served.
    expect((await history('EGX70EWI')).points.map((p) => p.close)).toEqual(['11800.0000']);
  });

  it('explains an empty chart: no provider, unlicensed provider, no symbol for the index, no closes yet; unknown index or signed out is refused', async () => {
    ctx = await createTestContext();
    expect(await history('EGX30')).toMatchObject({ status: { state: 'not_configured', last: null }, points: [] });
    expect(await history('EGX70EWI')).toMatchObject({ status: { state: 'not_configured' }, points: [] });
    expect((await ctx.get('/api/investments/indices/EGX100/history')).status).toBe(400);
    expect((await ctx.request('GET', '/api/investments/indices/EGX30/history')).status).toBe(401);
    await ctx.close();

    const pending = { ...mockMarket({}), state: 'pending_license' as const, provider: null };
    ctx = await createTestContext({ marketData: pending });
    expect((await history('EGX30')).status.state).toBe('pending_license');
    await ctx.close();

    // Closes stored earlier stay hidden while the provider is not active (licence), and EGX70 without a symbol says so.
    const market = mockMarket({ 'EGX30.MOCK': [c('2026-10-11', '41000')] }, { EGX30: 'EGX30.MOCK' });
    ctx = await createTestContext({ marketData: market });
    expect((await history('EGX30')).status.state).toBe('no_data');
    await refreshMarketData(ctx.rawDb, market, true);
    expect((await history('EGX30')).points).toHaveLength(1);
    expect(await history('EGX70EWI')).toMatchObject({ status: { state: 'no_symbol' }, points: [] });
  });
});

describe('index history: separation from money', () => {
  it('refreshing and reading the indices changes no portfolio, holding, transaction or wallet', async () => {
    const market = mockMarket({ 'EGX30.MOCK': [c('2026-10-11', '41000')], 'EGX70EWI.MOCK': [c('2026-10-11', '11800')] });
    ctx = await createTestContext({ marketData: market });
    const wallet = await createWallet(ctx, 'البنك', '100000', '2026-01-01');
    const pf = (await ctx.post('/api/investments/portfolios', { name: 'محفظة اختبار', initialCapital: '50000', initialDate: '2026-01-02' })).body.data.portfolio.id;
    const a = (await ctx.post(`/api/investments/portfolios/${pf}/assets`, { name: 'سهم اختبار', symbol: 'TSTQ' })).body.data.assetId;
    expect((await ctx.post(`/api/investments/portfolios/${pf}/transactions`, { type: 'buy', tradeDate: '2026-02-01', assetId: a, quantity: '100', unitPrice: '40' })).status).toBe(201);
    const snap = async () => ({
      // Everything but the market status (whose last-run time a refresh is expected to change).
      portfolio: (({ market: _market, ...rest }) => rest)((await ctx.get(`/api/investments/portfolios/${pf}`)).body.data),
      overview: (await ctx.get('/api/investments')).body.data.totals,
      transactions: (await ctx.rawDb.query('SELECT * FROM investment_transactions ORDER BY id')).rows,
      assets: (await ctx.rawDb.query('SELECT * FROM investment_assets ORDER BY id')).rows,
      wallet: (await ctx.get(`/api/wallets/${wallet}`)).body.data.balance,
    });
    const before = await snap();
    await refreshBenchmarks(ctx.rawDb, market, AS_OF);
    await history('EGX30');
    await history('EGX70EWI');
    expect(await snap()).toEqual(before);
  });
});

describe('index values you enter yourself', () => {
  type Manual = { date: string; close: string; updatedAt: string; updates: { action: string; close: string | null; recordedAt: string }[] };
  const put = (id: string, body: Record<string, unknown>) => ctx.put(`/api/investments/indices/${id}/closes`, body);

  it('enter, correct and remove a day; each index apart, oldest first; every change is kept', async () => {
    ctx = await createTestContext();
    expect((await put('EGX30', { date: '2026-10-12', close: '41250.5' })).status).toBe(200);
    expect((await put('EGX30', { date: '2026-10-08', close: '40890' })).status).toBe(200);
    expect((await put('egx70ewi', { date: '2026-10-12', close: '11640.1234' })).status).toBe(200);
    // A correction of the 12th, a repeat of the same figure (nothing recorded), then another correction.
    await put('EGX30', { date: '2026-10-12', close: '41300' });
    const same = await put('EGX30', { date: '2026-10-12', close: '41300.0000' });
    expect(same.status).toBe(200);
    const res = await put('EGX30', { date: '2026-10-12', close: '41290.75' });
    const h = res.body.data as History & { manual: Manual[] };
    // Without a provider the status says so, and only your values exist.
    expect(h.status.state).toBe('not_configured');
    expect(h.points).toEqual([]);
    expect(h.manual.map((m) => [m.date, m.close])).toEqual([
      ['2026-10-08', '40890.0000'],
      ['2026-10-12', '41290.7500'],
    ]);
    expect(h.manual[1]!.updates.map((u) => [u.action, u.close])).toEqual([
      ['set', '41250.5000'],
      ['set', '41300.0000'],
      ['set', '41290.7500'],
    ]);
    expect(h.manual[1]!.updatedAt).toMatch(/Z$/);
    expect(((await history('EGX70EWI')) as History & { manual: Manual[] }).manual.map((m) => [m.date, m.close])).toEqual([['2026-10-12', '11640.1234']]);

    const removed = await ctx.del('/api/investments/indices/EGX30/closes/2026-10-08');
    expect(removed.status).toBe(200);
    expect((removed.body.data.manual as Manual[]).map((m) => m.date)).toEqual(['2026-10-12']);
    expect((await ctx.del('/api/investments/indices/EGX30/closes/2026-10-08')).status).toBe(404);
    // The removal and the value before it stay in the history table.
    const log = await ctx.rawDb.query<{ action: string; close: string | null }>(`SELECT action, close FROM market_index_manual_updates WHERE market_date = '2026-10-08' ORDER BY id`);
    expect(log.rows).toEqual([
      { action: 'set', close: '40890.0000' },
      { action: 'remove', close: null },
    ]);
  });

  it('validation: a positive value up to 4 decimals, a real date not in the future, a known index', async () => {
    ctx = await createTestContext();
    for (const close of ['0', '-5', 'abc', '1.12345', '', null]) expect((await put('EGX30', { date: '2026-10-12', close })).status, String(close)).toBe(400);
    for (const date of ['2026-02-30', '12/10/2026', '']) expect((await put('EGX30', { date, close: '41000' })).status, date).toBe(400);
    expect((await put('EGX30', { date: addDays(today(), 3), close: '41000' })).status).toBe(422);
    expect((await put('EGX100', { date: '2026-10-12', close: '41000' })).status).toBe(400);
    expect((await ctx.del('/api/investments/indices/EGX30/closes/not-a-date')).status).toBe(400);
    expect((await ctx.request('PUT', '/api/investments/indices/EGX30/closes', { date: '2026-10-12', close: '41000' }, '')).status).toBe(401);
    expect(await ctx.rawDb.query('SELECT 1 FROM market_index_manual_closes')).toMatchObject({ rows: [] });
  });

  it('each account sees and edits only its own values; the history table is append-only', async () => {
    ctx = await createTestContext();
    await put('EGX30', { date: '2026-10-12', close: '41000' });
    const other = await ctx.registerUser('index.b@example.com', '01055500003');
    expect((await ctx.request('GET', '/api/investments/indices/EGX30/history', undefined, other.cookie)).body.data.manual).toEqual([]);
    expect((await ctx.request('DELETE', '/api/investments/indices/EGX30/closes/2026-10-12', undefined, other.cookie)).status).toBe(404);
    await ctx.request('PUT', '/api/investments/indices/EGX30/closes', { date: '2026-10-12', close: '99999' }, other.cookie);
    expect(((await history('EGX30')) as History & { manual: Manual[] }).manual.map((m) => m.close)).toEqual(['41000.0000']);
    const grants = await ctx.rawDb.query<{ p: string }>(`SELECT privilege_type AS p FROM information_schema.role_table_grants WHERE grantee = 'pfm_app' AND table_name = 'market_index_manual_updates' ORDER BY 1`);
    expect(grants.rows.map((g) => g.p)).toEqual(['INSERT', 'SELECT']);
  });

  it("kept apart from the provider's closes, and from money", async () => {
    const market = mockMarket({ 'EGX30.MOCK': [c('2026-10-11', '41000')] }, { EGX30: 'EGX30.MOCK' });
    ctx = await createTestContext({ marketData: market });
    await refreshBenchmarks(ctx.rawDb, market, AS_OF);
    const wallet = await createWallet(ctx, 'البنك', '100000', '2026-01-01');
    const before = { wallet: (await ctx.get(`/api/wallets/${wallet}`)).body.data.balance, totals: (await ctx.get('/api/investments')).body.data.totals };
    await put('EGX30', { date: '2026-10-11', close: '45000' });
    const h = (await history('EGX30')) as History & { manual: Manual[] };
    expect(h.points.map((p) => p.close)).toEqual(['41000.0000']);
    expect(h.manual.map((m) => m.close)).toEqual(['45000.0000']);
    expect((await rows())[0]!.close).toBe('41000.0000');
    expect({ wallet: (await ctx.get(`/api/wallets/${wallet}`)).body.data.balance, totals: (await ctx.get('/api/investments')).body.data.totals }).toEqual(before);
  });
});

describe('EODHD adapter: index rows', () => {
  const respond = (body: unknown) => ({ fetchImpl: (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch, retries: 0 });
  const config = { provider: 'eodhd' as const, apiKey: 'test-key', licenseConfirmed: true };

  it('reads open / high / low / close, oldest first; drops bad rows and days reported twice', async () => {
    const p = eodhdProvider(config, respond([
      { date: '2026-10-12', open: 41000, high: 41300, low: 40950, close: 41250.5, adjusted_close: 41250.5, volume: 1 },
      { date: '2026-10-11', open: '40900', high: '41050', low: '40880', close: '41000' },
      { date: '2026-10-08', open: 40500, high: 40400, low: 40300, close: 40350 }, // high below open: no range
      { date: '2026-10-07', close: 0 },
      { date: '2026-10-06', close: 40000 },
      { date: '2026-10-06', close: 40001 },
      { date: 'bad', close: 1 },
    ]));
    expect(await p.indexHistory!('EGX30.INDX', '2026-10-01', '2026-10-15')).toEqual([
      { date: '2026-10-08', close: '40350.0000' },
      { date: '2026-10-11', close: '41000.0000', open: '40900.0000', high: '41050.0000', low: '40880.0000' },
      { date: '2026-10-12', close: '41250.5000', open: '41000.0000', high: '41300.0000', low: '40950.0000' },
    ]);
  });

  it('an invalid response or an error status is a provider error, never data', async () => {
    await expect(eodhdProvider(config, respond({ message: 'no' })).indexHistory!('EGX30.INDX', '2026-10-01', '2026-10-15')).rejects.toMatchObject({ kind: 'bad_response' });
    const denied = { fetchImpl: (async () => new Response('{}', { status: 403 })) as typeof fetch, retries: 0 };
    await expect(eodhdProvider(config, denied).indexHistory!('EGX70EWI.INDX', '2026-10-01', '2026-10-15')).rejects.toMatchObject({ kind: 'auth' });
    await expect(eodhdProvider(config, respond([])).indexHistory!('bad symbol!', '2026-10-01', '2026-10-15')).rejects.toMatchObject({ kind: 'not_found' });
  });
});

describe('migration 0059_market_index_observations', () => {
  it('keeps every stored close as it was, marked unverified, without open / high / low', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, migrations.filter((m) => m.id < '0059'));
    await db.query(`INSERT INTO market_benchmark_closes (benchmark, provider, data_type, close, market_date, retrieved_at) VALUES ('EGX30', 'eodhd', 'end_of_day', 41000.5, '2026-10-11', '2026-10-11T16:00:00Z')`);
    const before = (await db.query('SELECT id, benchmark, provider, data_type, close, currency, market_date, retrieved_at FROM market_benchmark_closes')).rows;
    expect((await runMigrations(db)).applied).toEqual(['0059_market_index_observations', '0060_market_index_manual_closes', '0061_cloud_portfolio_cash', '0062_installment_line_control', '0063_installment_external_payments', '0064_certificate_return_receipt_method', '0065_freelance', '0066_xp_coverage', '0067_budget_threshold_alerts', '0068_account_currency_language', '0069_installment_loans', '0070_debt_payment_wallet_impact', '0071_device_tokens', '0072_card_statement_credits', '0073_credit_card_appearance', '0074_credit_card_deletion', '0075_wallet_order', '0076_silver', '0077_app_updates', '0078_app_releases', '0079_app_update_languages', '0080_billing', '0081_platform_wealth_silver', '0082_billing_period_fees', '0083_billing_telegram_url', '0084_billing_revenue_baseline', '0085_referrals', '0086_admin_support', '0087_assets', '0088_referral_paid_ladder', '0089_xp_price_rewards', '0090_multi_currency', '0091_conversion_settings', '0092_mcp', '0093_association_collection_income', '0094_financial_goals', '0095_life_events', '0096_life_event_entry_edits', '0097_market_news_integrity', '0098_price_history', '0099_strategy_lab', '0100_price_reading_time', '0101_investment_decisions', '0102_transaction_tags', '0103_user_avatars', '0104_request_ids_and_definer_search_path', '0105_association_twice_a_month', '0106_monitoring', '0107_market_data', '0108_reference_rates', '0109_fundamentals_calendar', '0110_trade_reviews', '0111_dividends_settlement_alerts', '0112_public_avatars', '0113_salary_postponements', '0114_asset_payment_plans', '0115_timeshare_years', '0116_investment_prices_asset_date', '0117_investment_price_request_ids', '0118_gamification_lock_order', '0119_association_half_turns', '0120_freelance_client_delete', '0121_login_known_devices', '0122_security_log_key', '0123_audit_log_integrity', '0124_runtime_role', '0125_mfa', '0126_security_log_key_default', '0127_calendar_tasks', '0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
    expect((await db.query('SELECT id, benchmark, provider, data_type, close, currency, market_date, retrieved_at FROM market_benchmark_closes')).rows).toEqual(before);
    expect((await db.query('SELECT open, high, low, verification, checked_at, conflict_close FROM market_benchmark_closes')).rows).toEqual([{ open: null, high: null, low: null, verification: 'unverified', checked_at: null, conflict_close: null }]);
    await db.close();
  });
});
