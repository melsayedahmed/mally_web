/**
 * Valuation from each stock's latest price only (migration 0116, performance): the figures must be exactly
 * those computed from the whole price history. Old ('all') and new ('latest') paths run on the same database
 * state and are compared field by field: holdings, portfolio figures, allocation, concentration, day change,
 * the overview totals, the dashboard's stock figures and the monthly report built from them. Synthetic data
 * only (TST* symbols, round numbers).
 */
import { addDays, today } from '@pfm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { MarketData, MarketDataProvider, ProviderQuote } from '../src/market-data/provider';
import { NO_MARKET_DATA } from '../src/market-data/provider';
import { refreshMarketData } from '../src/market-data/refresh';
import * as repo from '../src/repositories/investments.repo';
import { stockInvestments } from '../src/services/dashboard.service';
import { type PriceHistory, loadComputed, overviewWith, withComputedMemo } from '../src/services/investments.service';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext;
afterEach(() => ctx?.close());

const d = (days: number) => addDays(today(), -days);
const ok = async (res: Promise<{ status: number; body: any }>, status = [200, 201]) => {
  const r = await res;
  expect(status, JSON.stringify(r.body)).toContain(r.status);
  return r.body.data;
};
const portfolio = async (name: string, extra: Record<string, unknown> = {}) =>
  (await ok(ctx.post('/api/investments/portfolios', { name, initialDate: d(400), initialCapital: '500000', ...extra }))).portfolio.id as number;
const asset = async (p: number, symbol: string, extra: Record<string, unknown> = {}) =>
  (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { name: `سهم ${symbol}`, symbol, ...extra }))).assetId as number;
const buy = (p: number, a: number, quantity: string, unitPrice: string, days = 300) => ok(ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: d(days), assetId: a, quantity, unitPrice }));
const sell = (p: number, a: number, quantity: string, unitPrice: string, days: number) => ok(ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'sell', tradeDate: d(days), assetId: a, quantity, unitPrice }));
const price = (a: number, value: string, days: number, priceTime?: string) => ok(ctx.put(`/api/investments/assets/${a}/price`, { price: value, priceDate: d(days), ...(priceTime ? { priceTime } : {}) }));

/** Compare the old (whole history) and new (latest price) computation of every portfolio. */
async function expectSameValuation(market: MarketData = NO_MARKET_DATA) {
  const portfolios = await repo.listPortfolios(ctx.db);
  expect(portfolios.length).toBeGreaterThan(0);
  for (const p of portfolios) {
    const all = await loadComputed(ctx.db, market, p, today(), 'all');
    const latest = await loadComputed(ctx.db, market, p, today(), 'latest');
    // Every figure valuation produces.
    expect(latest.c.holdings).toEqual(all.c.holdings);
    expect(latest.c.figures).toEqual(all.c.figures);
    expect(latest.c.allocation).toEqual(all.c.allocation);
    expect(latest.c.concentration).toEqual(all.c.concentration);
    expect(latest.c.dayChange).toEqual(all.c.dayChange);
    expect(latest.c.state).toEqual(all.c.state);
    // The latest price of every stock is the one the full history ends with.
    for (const a of all.l.assets) {
      expect(latest.c.series.get(a.id)?.at(-1) ?? null).toEqual(all.c.series.get(a.id)?.at(-1) ?? null);
      const lastRecord = all.l.manual.filter((r) => r.assetId === a.id).at(-1) ?? null;
      expect(latest.l.manual.filter((r) => r.assetId === a.id)).toEqual(lastRecord ? [lastRecord] : []);
    }
    // The new path never reads the history: at most one price per stock.
    expect(latest.l.manual.length).toBeLessThanOrEqual(all.l.assets.length);
    expect(latest.l.priceHistory).toBe('latest');
  }
  // The overview, the dashboard's stock figures, and the same figures through the API.
  const view = (h: PriceHistory) => overviewWith(ctx.db, market, today(), h);
  expect((await view('latest')).overview).toEqual((await view('all')).overview);
  const oldStocks = await stockInvestments(ctx.db, market, today(), 'all');
  expect(await stockInvestments(ctx.db, market, today(), 'latest')).toEqual(oldStocks);
  expect(await ok(ctx.get('/api/investments'))).toEqual((await view('all')).overview);
  const y = Number(today().slice(0, 4));
  const m = Number(today().slice(5, 7));
  const dash = await ok(ctx.get(`/api/dashboard/overview?year=${y}&month=${m}`));
  expect(dash.investments.stocks).toEqual(oldStocks);
  const report = await ok(ctx.get(`/api/reports/monthly?year=${y}&month=${m}`));
  expect(report).toBeTruthy();
  return { oldStocks, report };
}

describe('valuation from the latest price equals valuation from the whole history', () => {
  it('every kind of history: several prices per day, timed readings, edits, deletions, empty, closed, unheld, stale, every asset type, manual valuation', async () => {
    ctx = await createTestContext();
    const p = await portfolio('محفظة المقارنة');

    // Daily untimed prices, one day re-entered (the record is replaced), one edited afterwards.
    const daily = await asset(p, 'TSTD');
    await buy(p, daily, '100', '50');
    for (const n of [30, 20, 10, 5]) await price(daily, String(50 + n / 5), n);
    await price(daily, '58.75', 5); // same day again
    const toEdit = (await ok(ctx.get(`/api/investments/portfolios/${p}/prices?pageSize=100`))).items.find((x: any) => x.assetId === daily && x.priceDate === d(10));
    await ok(ctx.put(`/api/investments/prices/${toEdit.id}`, { price: '61.25', priceDate: d(10) }));

    // Timed readings on the latest day, entered out of order; earlier untimed days.
    const timed = await asset(p, 'TSTT');
    await buy(p, timed, '40', '20');
    await price(timed, '21', 8);
    await price(timed, '22.10', 2, '10:00');
    await price(timed, '22.85', 2, '14:00');
    await price(timed, '23.40', 2, '12:30');

    // A later untimed day after a day of timed readings.
    const mixed = await asset(p, 'TSTM');
    await buy(p, mixed, '15', '30');
    await price(mixed, '31', 6, '09:45');
    await price(mixed, '31.50', 6, '13:15');
    await price(mixed, '32', 3);

    // The latest price deleted: the one before it values the holding again.
    const deleted = await asset(p, 'TSTX');
    await buy(p, deleted, '10', '100');
    await price(deleted, '101', 9);
    await price(deleted, '109', 4);
    const latestId = (await ok(ctx.get(`/api/investments/portfolios/${p}/prices?pageSize=100`))).items.find((x: any) => x.assetId === deleted && x.priceDate === d(4)).id;
    await ok(ctx.del(`/api/investments/prices/${latestId}`));

    // Held with no price at all (valued at cost, unpriced), each other asset type.
    const fund = await asset(p, 'TSTF', { assetType: 'fund' });
    await buy(p, fund, '12', '10');
    const etf = await asset(p, 'TSTE', { assetType: 'etf' });
    await buy(p, etf, '8', '25');
    await price(etf, '26', 7);
    const other = await asset(p, 'TSTO', { assetType: 'other' });
    await buy(p, other, '3', '1000');
    await price(other, '1100', 11);

    // Closed (all sold) with prices; never bought with prices; a stale price (months old).
    const closed = await asset(p, 'TSTC');
    await buy(p, closed, '20', '40', 200);
    await price(closed, '45', 150);
    await sell(p, closed, '20', '45', 100);
    await price(closed, '47', 50);
    const unheld = await asset(p, 'TSTU');
    await price(unheld, '12', 3);
    const stale = await asset(p, 'TSTS');
    await buy(p, stale, '50', '8', 250);
    await price(stale, '9', 200);

    // Bulk-entered prices for several stocks over several days.
    await ok(
      ctx.post('/api/investments/prices/bulk', {
        method: 'bulk',
        rows: [12, 13, 14].flatMap((n) => [
          { assetId: daily, date: d(n), price: String(55 + n) },
          { assetId: etf, date: d(n), price: String(24 + n / 10) },
        ]),
      }),
    );

    // A bonus issue after the price: older prices are expressed in today's shares for valuation.
    const bonus = await asset(p, 'TSTB');
    await buy(p, bonus, '100', '50', 120);
    await price(bonus, '60', 40);
    await ok(ctx.post('/api/investments/corporate-actions', { action: { actionType: 'bonus', assetId: bonus, exDate: d(32), effectiveDate: d(30), ratioNew: '1', ratioBase: '5', eligibleQuantity: '100' }, apply: true }));

    // A portfolio valued by statements (manual valuation), and an empty one.
    const statements = await portfolio('محفظة بكشوف', { valuationMode: 'manual' });
    const s1 = await asset(statements, 'TSTV');
    await buy(statements, s1, '10', '100');
    await price(s1, '120', 2);
    await ok(ctx.put(`/api/investments/portfolios/${statements}/valuations`, { valuationDate: d(15), value: '1150' }));
    await portfolio('محفظة فارغة');

    const { oldStocks } = await expectSameValuation();
    // Not a trivial comparison: the figures really come from these prices.
    expect(oldStocks.unpricedHoldings).toBeGreaterThan(0);
    expect(oldStocks.staleHoldings).toBeGreaterThan(0);
    expect(oldStocks.latestPriceDate).toBe(d(2));
  });

  it('provider quotes and manual reference prices: the same figures and day change', async () => {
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
    const quote = (value: string, marketDate: string) => quotes.set('TSTP', { symbol: 'TSTP', price: value, currency: 'EGP', marketDate, marketTime: null, metadata: {} });
    ctx = await createTestContext({ marketData: market });
    const p = await portfolio('محفظة المزود');
    await refreshMarketData(ctx.rawDb, market);
    const security = (await ok(ctx.get('/api/investments/securities?q=TSTP'))).results[0];
    const a = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { securityId: security.id, priceSource: 'provider' }))).assetId as number;
    await buy(p, a, '100', '70', 10);
    await price(a, '75', 3); // a manual reference price beside the quotes
    quote('80', d(2));
    await refreshMarketData(ctx.rawDb, market);
    quote('82', d(1));
    await refreshMarketData(ctx.rawDb, market);
    const manualOnly = await asset(p, 'TSTN');
    await buy(p, manualOnly, '5', '10');
    await price(manualOnly, '11', 1);
    await expectSameValuation(market);
  });
});

describe('the computed-portfolio memo', () => {
  it('computes a portfolio once inside the scope, never outside it, and never reuses it for a changed portfolio record', async () => {
    ctx = await createTestContext();
    const p = await portfolio('محفظة الذاكرة');
    const a = await asset(p, 'TSTQ');
    await buy(p, a, '10', '10');
    await price(a, '12', 1);
    const record = (await repo.listPortfolios(ctx.db)).find((x) => x.id === p)!;
    const outside = [await loadComputed(ctx.db, NO_MARKET_DATA, record, today()), await loadComputed(ctx.db, NO_MARKET_DATA, record, today())];
    expect(outside[0]).not.toBe(outside[1]);
    await withComputedMemo(async () => {
      const first = await loadComputed(ctx.db, NO_MARKET_DATA, record, today());
      expect(await loadComputed(ctx.db, NO_MARKET_DATA, record, today())).toBe(first);
      // A narrower price history reuses the whole history already computed (the same figures); a changed record is computed afresh.
      expect(await loadComputed(ctx.db, NO_MARKET_DATA, record, today(), 'latest')).toBe(first);
      expect(await loadComputed(ctx.db, NO_MARKET_DATA, { ...record, concentrationLimit: '30.00' }, today())).not.toBe(first);
      expect(first.c).toEqual(outside[0]!.c);
    });
  });
});
