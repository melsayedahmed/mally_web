/**
 * Market data: the provider-neutral layer, the EODHD adapter (mocked HTTP —
 * no live API, no quota) and the scheduled refresh. Provenance is kept,
 * failures keep the last valid quote, invalid or missing prices are never
 * stored as zero, keys never appear in errors or logs, and a refresh never
 * changes transactions, holdings or wallets.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { eodhdProvider } from '../src/market-data/eodhd';
import { type MarketData, MarketDataError, type MarketDataProvider, type ProviderQuote, getJson, marketDataConfigFrom, marketDataFrom } from '../src/market-data/provider';
import { refreshMarketData } from '../src/market-data/refresh';
import { TEST_CRON_SECRET, type TestContext, balanceOf, createTestContext, createWallet } from './helpers';

const KEY = 'test-key-SECRET-123';
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

describe('configuration', () => {
  it('no provider → manual only; a provider needs a key; display needs an explicit license confirmation', () => {
    const problems: string[] = [];
    expect(marketDataConfigFrom({}, problems)).toBeNull();
    expect(marketDataConfigFrom({ MARKET_DATA_PROVIDER: 'scraper' }, problems)).toBeNull();
    expect(marketDataConfigFrom({ MARKET_DATA_PROVIDER: 'eodhd' }, problems)).toBeNull();
    expect(problems).toEqual([expect.stringContaining('MARKET_DATA_PROVIDER must be one of'), expect.stringContaining('MARKET_DATA_API_KEY is not set')]);
    expect(problems.join(' ')).not.toContain(KEY);

    const pending = marketDataConfigFrom({ MARKET_DATA_PROVIDER: 'eodhd', MARKET_DATA_API_KEY: KEY }, []);
    const create = vi.fn((c) => eodhdProvider(c));
    const md = marketDataFrom(pending, create);
    expect(md).toMatchObject({ state: 'pending_license', provider: null, providerId: 'eodhd', dataType: 'end_of_day' });
    const active = marketDataFrom(marketDataConfigFrom({ MARKET_DATA_PROVIDER: 'eodhd', MARKET_DATA_API_KEY: KEY, MARKET_DATA_LICENSE_CONFIRMED: 'true' }, []), create);
    expect(active.state).toBe('active');
    expect(active.provider).not.toBeNull();
  });
});

describe('HTTP with retries', () => {
  it('backs off on 429 / 5xx and network errors, never retries auth errors, never leaks the URL or key', async () => {
    const sleep = vi.fn(async () => undefined);
    const flaky = vi.fn().mockRejectedValueOnce(new Error(`connect failed https://x/?api_token=${KEY}`)).mockResolvedValueOnce(json(503, {})).mockResolvedValueOnce(json(429, {}, { 'retry-after': '2' })).mockResolvedValueOnce(json(200, [1]));
    expect(await getJson(`https://x/?api_token=${KEY}`, { fetchImpl: flaky, sleep })).toEqual([1]);
    expect(flaky).toHaveBeenCalledTimes(4);
    expect(sleep.mock.calls.map((c) => (c as unknown as [number])[0])).toEqual([1000, 2000, 2000]);

    const denied = vi.fn().mockResolvedValue(json(401, { error: `bad key ${KEY}` }));
    const err = await getJson(`https://x/?api_token=${KEY}`, { fetchImpl: denied, sleep }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MarketDataError);
    expect((err as MarketDataError).kind).toBe('auth');
    expect(denied).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(err) + String(err) + (err as Error).message).not.toContain(KEY);

    const down = vi.fn().mockResolvedValue(json(500, {}));
    const e2 = (await getJson('https://x', { fetchImpl: down, sleep, retries: 2 }).catch((e: unknown) => e)) as MarketDataError;
    expect(e2.kind).toBe('unavailable');
    expect(down).toHaveBeenCalledTimes(3);
  });
});

describe('EODHD adapter (mocked responses)', () => {
  const provider = (fetchImpl: typeof fetch) => eodhdProvider({ provider: 'eodhd', apiKey: KEY, licenseConfirmed: true, baseUrl: 'https://mock.local/api' }, { fetchImpl, sleep: async () => undefined });

  it('symbol list: EGP common stocks only, symbols cleaned, invalid rows skipped', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      json(200, [
        { Code: 'COMI', Name: 'Commercial International Bank', Country: 'Egypt', Exchange: 'EGX', Currency: 'EGP', Type: 'Common Stock', Isin: 'EGS60121C018' },
        { Code: 'ETF1', Name: 'Some ETF', Currency: 'EGP', Type: 'ETF' },
        { Code: 'USDX', Name: 'Dollar line', Currency: 'USD', Type: 'Common Stock' },
        { Code: 'bad code!', Name: 'x', Currency: 'EGP', Type: 'Common Stock' },
        { Name: 'no code' },
      ]),
    );
    const list = await provider(fetchImpl).listSecurities();
    expect(list).toEqual([{ symbol: 'COMI', nameEn: 'Commercial International Bank', nameAr: null, isin: 'EGS60121C018', currency: 'EGP' }]);
    const url = String(fetchImpl.mock.calls[0]![0]);
    expect(url).toContain('/exchange-symbol-list/EGX?');
    expect(url).toContain('fmt=json');
  });

  it('latest quotes: end-of-day close with its market date; zero, negative or malformed closes are missing, never zero', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      json(200, [
        { code: 'COMI', exchange_short_name: 'EGX', date: '2026-10-08', close: 80.15, volume: 1200 },
        { code: 'HRHO', date: '2026-10-08', close: 0 },
        { code: 'TMGH', date: '2026-10-08', close: 'n/a' },
        { code: 'OTHER', date: '2026-10-08', close: 5 },
      ]),
    );
    const { quotes, missing } = await provider(fetchImpl).latestQuotes(['COMI', 'HRHO', 'TMGH', 'ABUK']);
    expect(quotes).toEqual([{ symbol: 'COMI', price: '80.1500', currency: 'EGP', marketDate: '2026-10-08', marketTime: null, metadata: { volume: 1200 } }]);
    expect(missing.sort()).toEqual(['ABUK', 'HRHO', 'TMGH']);
    expect(String(fetchImpl.mock.calls[0]![0])).toContain('symbols=COMI.EGX%2CHRHO.EGX%2CTMGH.EGX%2CABUK.EGX');
  });

  it('history: oldest first, invalid rows dropped; malformed responses are reported, not guessed', async () => {
    const p = provider(vi.fn().mockResolvedValue(json(200, [{ date: '2026-10-02', close: 11 }, { date: '2026-10-01', close: 10.5 }, { date: 'x', close: 3 }])));
    expect((await p.history('comi', '2026-10-01', '2026-10-05')).map((q) => [q.marketDate, q.price])).toEqual([
      ['2026-10-01', '10.5000'],
      ['2026-10-02', '11.0000'],
    ]);
    const broken = provider(vi.fn().mockResolvedValue(json(200, { message: 'oops' })));
    await expect(broken.latestQuotes(['COMI'])).rejects.toMatchObject({ kind: 'bad_response' });
  });
});

// ---------------------------------------------------------------- refresh with a mock provider

let ctx: TestContext;
afterEach(async () => ctx?.close());

function mockProvider() {
  const state = { quotes: new Map<string, ProviderQuote>(), fail: false, calls: 0 };
  const provider: MarketDataProvider = {
    id: 'mock',
    name: 'Mock provider (tests)',
    dataType: 'end_of_day',
    listSecurities: async () => [
      { symbol: 'COMI', nameEn: 'Commercial International Bank', nameAr: null, isin: null, currency: 'EGP' },
      { symbol: 'ABUK', nameEn: 'Abou Kir Fertilizers', nameAr: null, isin: null, currency: 'EGP' },
    ],
    latestQuotes: async (symbols) => {
      state.calls++;
      if (state.fail) throw new MarketDataError('unavailable', 'مزود الأسعار غير متاح حالياً (503)');
      const quotes = symbols.map((s) => state.quotes.get(s)).filter((q): q is ProviderQuote => Boolean(q));
      return { quotes, missing: symbols.filter((s) => !state.quotes.has(s)) };
    },
    history: async () => [],
  };
  const market: MarketData = { state: 'active', provider, providerId: 'mock', providerName: provider.name, dataType: 'end_of_day' };
  return { state, market };
}
const q = (symbol: string, price: string, marketDate: string): ProviderQuote => ({ symbol, price, currency: 'EGP', marketDate, marketTime: null, metadata: {} });

describe('scheduled refresh', () => {
  it('stores provider quotes with provenance; a failure keeps the last valid quote; nothing financial changes', async () => {
    const mock = mockProvider();
    ctx = await createTestContext({ marketData: mock.market });
    const bank = await createWallet(ctx, 'البنك', '10000.00', '2025-01-01');

    // Symbols come from the provider list (verified), never typed in.
    expect((await refreshMarketData(ctx.rawDb, mock.market)).symbols).toMatchObject({ status: 'ok', count: 2 });
    const search = (await ctx.get('/api/investments/securities?q=comi')).body.data;
    expect(search.market).toMatchObject({ state: 'active', provider: 'mock', dataType: 'end_of_day', securities: 2 });
    expect(search.results.map((s: { symbol: string }) => s.symbol)).toEqual(['COMI']);
    const security = search.results[0];

    const p = (await ctx.post('/api/investments/portfolios', { name: 'محفظة', initialDate: '2026-01-01', initialCapital: '10000', fundingMode: 'linked', initialWalletId: bank })).body.data;
    const add = await ctx.post(`/api/investments/portfolios/${p.portfolio.id}/assets`, { name: '', securityId: security.id, priceSource: 'provider', symbol: 'WRONG' });
    expect(add.status, JSON.stringify(add.body)).toBe(201);
    const assetId = add.body.data.assetId;
    expect(add.body.data.portfolio.assets[0]).toMatchObject({ symbol: 'COMI', name: 'Commercial International Bank', priceSource: 'provider' });
    await ctx.post(`/api/investments/portfolios/${p.portfolio.id}/transactions`, { type: 'buy', tradeDate: '2026-02-01', assetId, quantity: '100', unitPrice: '70' });
    // A manual price exists too; the holding's source (provider) decides which one values it.
    await ctx.put(`/api/investments/assets/${assetId}/price`, { price: '60', priceDate: '2026-09-01' });
    const snapshot = async () => ({ bank: await balanceOf(ctx, bank), txs: (await ctx.get(`/api/investments/portfolios/${p.portfolio.id}`)).body.data.transactions });
    const before = await snapshot();
    expect(before.bank).toBe('0.00');

    // Until a quote exists, the manual price is used (and labelled as manual).
    let h = (await ctx.get(`/api/investments/portfolios/${p.portfolio.id}`)).body.data.holdings[0];
    expect(h.price).toMatchObject({ source: 'manual', price: '60.0000' });

    mock.state.quotes.set('COMI', q('COMI', '80.1500', '2026-10-08'));
    const run = await ctx.request('GET', '/api/internal/daily-jobs', undefined, undefined);
    expect(run.status).toBe(404); // the cron secret is required
    const daily = await ctx.app.inject({ method: 'GET', url: '/api/internal/daily-jobs', headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } });
    expect(daily.json().data.market.quotes).toMatchObject({ status: 'ok', stored: 1, missing: 0 });

    h = (await ctx.get(`/api/investments/portfolios/${p.portfolio.id}`)).body.data.holdings[0];
    expect(h.price).toMatchObject({ price: '80.1500', date: '2026-10-08', source: 'provider', dataType: 'end_of_day', provider: 'mock' });
    expect(h.price.retrievedAt).toBeTruthy();
    expect(h.providerQuote).toMatchObject({ symbol: 'COMI', marketDate: '2026-10-08', dataType: 'end_of_day' });
    expect(h).toMatchObject({ marketValue: '8015.00', unrealized: '1015.00' });

    // Provider down: the last valid quote stays, the failure is recorded (no key), nothing else changes.
    mock.state.fail = true;
    const failed = await refreshMarketData(ctx.rawDb, mock.market);
    expect(failed.quotes).toMatchObject({ status: 'failed', stored: 0 });
    h = (await ctx.get(`/api/investments/portfolios/${p.portfolio.id}`)).body.data.holdings[0];
    expect(h.price).toMatchObject({ price: '80.1500', source: 'provider' });
    const status = (await ctx.get('/api/investments/market')).body.data;
    expect(status.lastRun).toMatchObject({ kind: 'quotes', status: 'failed' });
    expect(status.lastRun.detail).toContain('unavailable');

    // A symbol the provider has no price for is reported missing, never priced at zero.
    mock.state.fail = false;
    mock.state.quotes.clear();
    expect((await refreshMarketData(ctx.rawDb, mock.market)).quotes).toMatchObject({ status: 'partial', stored: 0, missing: 1 });
    h = (await ctx.get(`/api/investments/portfolios/${p.portfolio.id}`)).body.data.holdings[0];
    expect(h.price.price).toBe('80.1500');

    expect(await snapshot()).toEqual(before);
    // The app role cannot write market data.
    await expect(ctx.db.query("UPDATE market_quotes SET price = 1")).rejects.toThrow(/permission denied/);
  });

  it('a stale quote is flagged; a pending-license provider is never called and shows no prices', async () => {
    const mock = mockProvider();
    ctx = await createTestContext({ marketData: mock.market });
    await refreshMarketData(ctx.rawDb, mock.market);
    const security = (await ctx.get('/api/investments/securities?q=ABUK')).body.data.results[0];
    const p = (await ctx.post('/api/investments/portfolios', { name: 'محفظة', initialDate: '2026-01-01', initialCapital: '1000' })).body.data;
    const assetId = (await ctx.post(`/api/investments/portfolios/${p.portfolio.id}/assets`, { name: 'أبوقير', securityId: security.id, priceSource: 'provider' })).body.data.assetId;
    await ctx.post(`/api/investments/portfolios/${p.portfolio.id}/transactions`, { type: 'buy', tradeDate: '2026-02-01', assetId, quantity: '10', unitPrice: '50' });
    mock.state.quotes.set('ABUK', q('ABUK', '55', '2026-01-15'));
    await refreshMarketData(ctx.rawDb, mock.market);
    const d = (await ctx.get(`/api/investments/portfolios/${p.portfolio.id}`)).body.data;
    expect(d.holdings[0].price).toMatchObject({ source: 'provider', stale: true });
    expect(d.figures.staleHoldings).toBe(1);

    const pending: MarketData = { ...mock.market, state: 'pending_license', provider: null };
    const calls = mock.state.calls;
    expect(await refreshMarketData(ctx.rawDb, pending)).toEqual({ skipped: 'not_active' });
    expect(mock.state.calls).toBe(calls);
  });
});
