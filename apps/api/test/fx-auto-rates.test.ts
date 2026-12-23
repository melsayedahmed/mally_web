/**
 * Automatic exchange rates (0143): five free rate services tried in order, each answer read whatever its shape, the
 * first complete and believable one kept as the day's rates (a later fetch that day replaces them); a big move is
 * believed only when two services agree on it. Each account gets its own copy — every pair of supported currencies,
 * one row per day, buy = sell = mid — the first time it reads its rates, and every existing use of saved rates
 * (a conversion's rate in effect) reads them.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FX_SOURCES, refreshFxRates } from '../src/market-data/fx-rates';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

const RATES = { EGP: 50, EUR: 0.92, GBP: 0.78, SAR: 3.75, AED: 3.6725, QAR: 3.64 };
const lower = (r: Record<string, number>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.toLowerCase(), v]));
/** Each service's own answer shape, as fetched on 2026-12-23. */
const answers = (r: Record<string, number> = RATES): Record<string, unknown> => ({
  'open.er-api.com': { result: 'success', base_code: 'USD', rates: { USD: 1, ...r } },
  'currency-api (jsDelivr)': { date: '2026-12-22', usd: lower(r) },
  'currency-api (pages.dev)': { date: '2026-12-22', usd: lower(r) },
  'floatrates.com': Object.fromEntries(Object.entries(r).map(([k, v]) => [k.toLowerCase(), { code: k, rate: String(v), inverseRate: String(1 / v) }])),
  'coinbase.com': { data: { currency: 'USD', rates: Object.fromEntries(Object.entries(r).map(([k, v]) => [k, String(v)])) } },
});
const urlOf = Object.fromEntries(FX_SOURCES.map((s) => [s.url, s.name]));
/** A fetcher answering from `byName` (a missing one fails like a network error). */
const fetcher = (byName: Record<string, unknown>) => async (url: string) => {
  const body = byName[urlOf[url]!];
  if (body === undefined) throw new Error('fetch failed');
  return body;
};
const stored = async () =>
  (await ctx.rawDb.query<{ currency: string; per_usd: string; source: string }>(`SELECT btrim(currency) AS currency, per_usd::text, source FROM fx_rates ORDER BY currency`)).rows;

describe('fetching the rates', () => {
  it('reads every service’s own answer the same way', async () => {
    for (const s of FX_SOURCES) {
      const res = await refreshFxRates(ctx.rawDb, { sources: [s], fetcher: fetcher(answers()), date: '2026-12-23' });
      expect(res.source, s.name).toBe(s.name);
      expect(res.rates).toMatchObject({ USD: '1', EGP: '50.00000000', SAR: '3.75000000' });
    }
  });

  it('falls back through the services in order: down, incomplete, nonsense — the next one answers', async () => {
    const all = answers();
    const res = await refreshFxRates(ctx.rawDb, {
      fetcher: fetcher({ 'currency-api (jsDelivr)': { usd: { egp: 50 } }, 'currency-api (pages.dev)': { usd: { ...lower(RATES), qar: 'n/a' } }, 'floatrates.com': all['floatrates.com'] }),
      date: '2026-12-23',
    });
    expect(res.source).toBe('floatrates.com');
    expect(res.tried.map((t) => t.error)).toEqual(['fetch failed', 'no EUR', 'no QAR', null]);
    expect((await stored()).find((r) => r.currency === 'EGP')).toEqual({ currency: 'EGP', per_usd: '50.00000000', source: 'floatrates.com' });
    // Nothing answers: nothing kept, and it says so.
    const none = await refreshFxRates(ctx.rawDb, { fetcher: fetcher({}), date: '2026-12-24' });
    expect(none).toMatchObject({ source: null, rates: null });
    expect(none.tried).toHaveLength(5);
  });

  it('a later fetch the same day replaces it; a big move is believed only when two services agree', async () => {
    await refreshFxRates(ctx.rawDb, { fetcher: fetcher(answers()), date: '2026-12-23' });
    await refreshFxRates(ctx.rawDb, { fetcher: fetcher(answers({ ...RATES, EGP: 50.5 })), date: '2026-12-23' });
    expect((await stored()).find((r) => r.currency === 'EGP')!.per_usd).toBe('50.50000000');
    // One broken feed says 5 pounds: refused, the others (unchanged) answer.
    const broken = answers({ ...RATES, EGP: 5 });
    const res = await refreshFxRates(ctx.rawDb, { fetcher: fetcher({ ...answers({ ...RATES, EGP: 51 }), 'open.er-api.com': broken['open.er-api.com'] }), date: '2026-12-24' });
    expect(res).toMatchObject({ source: 'currency-api (jsDelivr)', rates: { EGP: '51.00000000' } });
    // A devaluation every service reports: the second one confirms it.
    const moved = await refreshFxRates(ctx.rawDb, { fetcher: fetcher(answers({ ...RATES, EGP: 75 })), date: '2026-12-25' });
    expect(moved).toMatchObject({ source: 'currency-api (jsDelivr)', rates: { EGP: '75.00000000' } });
  });

  it('the internal job needs the scheduler’s secret', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/api/internal/fx-rates' })).statusCode).toBe(404);
  });
});

describe('an account’s automatic rates', () => {
  it('every pair of supported currencies, written the market’s way, one row per day; used by conversions', async () => {
    await refreshFxRates(ctx.rawDb, { fetcher: fetcher(answers()), date: '2026-12-22' });
    await refreshFxRates(ctx.rawDb, { fetcher: fetcher(answers({ ...RATES, EGP: 51 })), date: '2026-12-23' });
    const rates = (await ctx.get('/api/exchange-rates')).body.data as { baseCurrency: string; quoteCurrency: string; effectiveDate: string; buyRate: string; sellRate: string; midRate: string; auto: boolean; notes: string }[];
    const auto = rates.filter((r) => r.auto);
    // 7 currencies: 21 pairs, 2 days.
    expect(auto).toHaveLength(42);
    expect(auto.find((r) => r.baseCurrency === 'USD' && r.quoteCurrency === 'EGP' && r.effectiveDate === '2026-12-23')).toMatchObject({ buyRate: '51', sellRate: '51', midRate: '51', notes: 'تلقائي — open.er-api.com' });
    // A cross rate: 1 EUR = 51 / 0.92 EGP.
    expect(auto.find((r) => r.baseCurrency === 'EUR' && r.quoteCurrency === 'EGP' && r.effectiveDate === '2026-12-23')!.midRate).toBe('55.434783');
    expect(auto.find((r) => r.baseCurrency === 'EUR' && r.quoteCurrency === 'USD')).toBeTruthy();
    // Read again: nothing doubled; the evening's change to today updates today's row.
    expect((await ctx.get('/api/exchange-rates')).body.data.filter((r: { auto: boolean }) => r.auto)).toHaveLength(42);
    await refreshFxRates(ctx.rawDb, { fetcher: fetcher(answers({ ...RATES, EGP: 51.2 })), date: '2026-12-23' });
    const again = (await ctx.get('/api/exchange-rates')).body.data as typeof rates;
    expect(again.filter((r) => r.auto)).toHaveLength(42);
    expect(again.find((r) => r.auto && r.baseCurrency === 'USD' && r.quoteCurrency === 'EGP' && r.effectiveDate === '2026-12-23')!.midRate).toBe('51.2');

    // A transfer EGP → USD at the saved rate in effect: the automatic one.
    const egp = (await ctx.post('/api/wallets', { name: 'البنك', type: 'bank', openingBalance: '10000', openingDate: '2026-01-01' })).body.data.id;
    const usd = (await ctx.post('/api/wallets', { name: 'دولار', type: 'cash', openingBalance: '0', openingDate: '2026-01-01', currency: 'USD' })).body.data.id;
    const t = await ctx.post('/api/transfers', { date: '2026-12-23', fromWalletId: egp, toWalletId: usd, amount: '512.00', rateSide: 'sell' });
    expect(t.status, JSON.stringify(t.body)).toBe(201);
    expect(t.body.data).toMatchObject({ toAmount: '10.00', exchangeRate: '51.2' });
  });

  it('another account gets its own copy; it never sees this one’s', async () => {
    await refreshFxRates(ctx.rawDb, { fetcher: fetcher(answers()), date: '2026-12-23' });
    await ctx.get('/api/exchange-rates');
    const owners = (await ctx.rawDb.query<{ n: number }>('SELECT count(DISTINCT user_id)::int AS n FROM exchange_rates WHERE auto')).rows[0]!.n;
    expect(owners).toBe(1);
  });
});
