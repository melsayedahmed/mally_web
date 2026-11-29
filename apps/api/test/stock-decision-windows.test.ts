/**
 * One stock's pages (price chart, technical chart, analysis, signals) read that stock's history only, and the
 * decision check reads its window only (performance). Every result must equal the one computed from every
 * stock's whole price history: old ('all') and new paths run on the same database state and are compared in
 * full. Also: the rows each one reads, the decision states and notifications a check stores (once), and
 * concurrent price writes with their checks. Synthetic data only (TST* symbols, generated prices).
 */
import { addDays, today } from '@pfm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { MarketData, MarketDataProvider, ProviderQuote } from '../src/market-data/provider';
import { NO_MARKET_DATA } from '../src/market-data/provider';
import { refreshMarketData } from '../src/market-data/refresh';
import { decisionReport, monitorDecisions, monitorDecisionsLocked } from '../src/services/investment-decisions.service';
import { decisionPrices, riskWithPerformance, signalDetail, stockAnalysis, technicalChart } from '../src/services/investment-intelligence.service';
import { detailPrices, getPortfolioDetail, joinWindows, priceHistory, requirePortfolio, withComputedMemo } from '../src/services/investments.service';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext | undefined;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined;
});

const NOW = new Date('2030-01-01T10:00:00Z');
const d = (days: number) => addDays(today(), -days);
const ok = async (res: Promise<{ status: number; body: any }>) => {
  const r = await res;
  expect([200, 201], JSON.stringify(r.body)).toContain(r.status);
  return r.body.data;
};
const c = () => ctx!;
const portfolio = async (name: string, initialDays: number, extra: Record<string, unknown> = {}) =>
  (await ok(c().post('/api/investments/portfolios', { name, initialDate: d(initialDays), initialCapital: '5000000', ...extra }))).portfolio.id as number;
const asset = async (p: number, symbol: string, extra: Record<string, unknown> = {}) => (await ok(c().post(`/api/investments/portfolios/${p}/assets`, { name: `سهم ${symbol}`, symbol, ...extra }))).assetId as number;
const tx = (p: number, body: Record<string, unknown>) => ok(c().post(`/api/investments/portfolios/${p}/transactions`, body));

/**
 * Daily prices from `fromDays` to `toDays` days back, straight into the table: `expr` is the price for day `g`
 * (days back) of stock `a`; some days skipped; every fifth day with open / high / low / volume (bars).
 */
async function prices(assetIds: number[], fromDays: number, toDays: number, expr = '20 + ((a * 13 + g * 7) % 31) + (g % 4) * 0.25') {
  await c().rawDb.query(
    `INSERT INTO investment_prices (user_id, asset_id, price, price_date, open, high, low, volume, entry_method)
     SELECT $1, a, round((${expr})::numeric, 4), CURRENT_DATE - g,
            CASE WHEN g % 5 = 0 THEN round((${expr})::numeric * 0.99, 4) END,
            CASE WHEN g % 5 = 0 THEN round((${expr})::numeric * 1.02, 4) END,
            CASE WHEN g % 5 = 0 THEN round((${expr})::numeric * 0.97, 4) END,
            CASE WHEN g % 5 = 0 THEN 10000 + g * 10 END, 'bulk'
       FROM unnest($2::int[]) a, generate_series($3::int, $4::int) g
      WHERE (g + a) % 4 <> 0`,
    [c().user.id, assetIds, toDays, fromDays],
  );
}

/**
 * A portfolio with every case at once, 700 days of history: rising, falling (stop / maximum loss), a split and
 * bonus shares inside and before the windows, a stock with only old prices, one held without any price, one
 * sold out, one only watched, timed readings, partial sales, deposits, withdrawals, dividends, fees, taxes,
 * and saved stop-loss / target alerts.
 */
async function bigPortfolio() {
  const p = await portfolio('محفظة القرارات', 800);
  const a = [] as number[];
  for (let i = 0; i < 8; i++) a.push(await asset(p, `TSTD${i}`));
  const [rise, fall, actions, old, unpriced, soldOut, watched, timed] = a as [number, number, number, number, number, number, number, number];
  for (const x of [rise, fall, actions, old, unpriced, soldOut, timed]) await tx(p, { type: 'buy', tradeDate: d(720), assetId: x, quantity: '1000', unitPrice: '30' });
  await prices([rise], 700, 1, '20 + (700 - g) * 0.05 + (g % 7) * 0.3');
  await prices([fall], 700, 1, 'CASE WHEN g > 60 THEN 60 + (g % 9) * 0.4 ELSE 30 + g * 0.45 END');
  await prices([actions, soldOut, watched, timed], 700, 2);
  await prices([old], 700, 520);
  await tx(p, { type: 'buy', tradeDate: d(400), assetId: fall, quantity: '200', unitPrice: '62' });
  await tx(p, { type: 'sell', tradeDate: d(150), assetId: rise, quantity: '300', unitPrice: '40' });
  await tx(p, { type: 'sell', tradeDate: d(250), assetId: soldOut, quantity: '1000', unitPrice: '35' });
  await tx(p, { type: 'deposit', tradeDate: d(300), amount: '80000' });
  await tx(p, { type: 'withdrawal', tradeDate: d(40), amount: '15000' });
  await tx(p, { type: 'dividend', tradeDate: d(90), assetId: rise, amount: '900', taxes: '90' });
  await tx(p, { type: 'fee', tradeDate: d(70), amount: '25' });
  await tx(p, { type: 'tax', tradeDate: d(65), amount: '15' });
  await ok(c().post('/api/investments/corporate-actions', { action: { actionType: 'bonus', assetId: actions, exDate: d(102), effectiveDate: d(100), ratioNew: '1', ratioBase: '4', eligibleQuantity: '1000' }, apply: true }));
  await ok(c().post('/api/investments/corporate-actions', { action: { actionType: 'split', assetId: rise, effectiveDate: d(450), ratioBase: '1', ratioNew: '2' }, apply: true }));
  // Timed readings on recent days without an untimed price.
  const free = (await c().rawDb.query<{ d: string }>(`SELECT (CURRENT_DATE - g)::text AS d FROM generate_series(3, 40) g WHERE NOT EXISTS (SELECT 1 FROM investment_prices WHERE asset_id = $1 AND price_date = CURRENT_DATE - g) LIMIT 3`, [timed])).rows.map((r) => r.d);
  for (const [i, day] of free.entries()) {
    await ok(c().put(`/api/investments/assets/${timed}/price`, { price: String(30 + i), priceDate: day, priceTime: '10:15' }));
    await ok(c().put(`/api/investments/assets/${timed}/price`, { price: String(31 + i), priceDate: day, priceTime: '14:20' }));
  }
  await ok(c().post('/api/investments/alerts', { assetId: fall, condition: 'price_below', targetPrice: '45' }));
  await ok(c().post('/api/investments/alerts', { assetId: rise, condition: 'price_above', targetPrice: '60' }));
  await c().rawDb.query('ANALYZE investment_prices');
  return { p, a, rise, fall, actions, old, unpriced, soldOut, watched, timed };
}

/** Count the rows of every statement that reads prices (all connections of the test database). */
function countPriceRows() {
  // Both connections: the API's (requests) and the test's own (jobs called directly); one and the same on PGlite.
  const dbs = [...new Set([c().appDb, c().rawDb])] as any[];
  const seen = { rows: 0, loads: 0 };
  const count = (sql: string, rows: unknown[]) => {
    if (!/FROM investment_prices/.test(sql) || !/^\s*SELECT/i.test(sql) || /count\(\*\)|DISTINCT price_date/.test(sql)) return;
    seen.rows += rows.length;
    seen.loads++;
  };
  const wrap = (t: any) =>
    new Proxy(t, {
      get: (target, k) =>
        k === 'query'
          ? async (sql: string, params?: unknown[]) => {
              const r = await target.query(sql, params);
              count(sql, r.rows);
              return r;
            }
          : k === 'transaction'
            ? (fn: any) => target.transaction((inner: any) => fn(wrap(inner)))
            : typeof target[k] === 'function'
              ? target[k].bind(target)
              : target[k],
    });
  const originals = dbs.map((raw) => raw.transaction.bind(raw));
  dbs.forEach((raw, i) => (raw.transaction = (fn: any) => originals[i]((t: any) => fn(wrap(t)))));
  return {
    seen,
    reset: () => Object.assign(seen, { rows: 0, loads: 0 }),
    restore: () => {
      dbs.forEach((raw, i) => (raw.transaction = originals[i]));
    },
  };
}

const priceTotal = async (assetId?: number) =>
  (await c().rawDb.query<{ n: number }>(`SELECT count(*)::int AS n FROM investment_prices${assetId ? ' WHERE asset_id = $1' : ''}`, assetId ? [assetId] : [])).rows[0]!.n;

/** Old (every stock's whole history) and new results of each one-stock page, for every stock of the portfolio. */
async function expectStockPagesSame(ids: readonly number[], market: MarketData = NO_MARKET_DATA) {
  const db = c().db;
  for (const id of ids) {
    expect(await priceHistory(db, market, id, today()), `price history ${id}`).toEqual(await priceHistory(db, market, id, today(), 'all'));
    expect(await technicalChart(db, market, id, today()), `technical ${id}`).toEqual(await technicalChart(db, market, id, today(), 'all'));
    expect(await stockAnalysis(db, market, id, today(), NOW), `analysis ${id}`).toEqual(await stockAnalysis(db, market, id, today(), NOW, 'all'));
    expect(await signalDetail(db, market, id, today(), NOW), `signals ${id}`).toEqual(await signalDetail(db, market, id, today(), NOW, 'all'));
  }
}

/** Old and new decision report and risk report of a portfolio: identical, and not trivial. */
async function expectDecisionsSame(p: number, market: MarketData = NO_MARKET_DATA) {
  const db = c().db;
  const fresh = await decisionReport(db, market, p, today(), NOW);
  expect(fresh).toEqual(await decisionReport(db, market, p, today(), NOW, 'all'));
  const risk = await withComputedMemo(() => riskWithPerformance(db, market, p, today(), NOW, decisionPrices(today())));
  const whole = await withComputedMemo(() => riskWithPerformance(db, market, p, today(), NOW));
  expect(risk.report).toEqual(whole.report);
  expect([...risk.bars]).toEqual([...whole.bars]);
  expect([...risk.bullish]).toEqual([...whole.bullish]);
  // The performance figures the check reads (risk and each stock's volatility / drawdown) are the whole history's.
  expect(risk.perf.risk).toEqual(whole.perf.risk);
  expect(risk.perf.stocks).toEqual(whole.perf.stocks);
  expect(risk.perf.periods.filter((x) => x.period !== 'all')).toEqual(whole.perf.periods.filter((x) => x.period !== 'all'));
  // Combined with the portfolio page's own window (the write follow-up): the same again.
  const detailWindow = detailPrices(await requirePortfolio(db, p), today());
  expect((await withComputedMemo(() => riskWithPerformance(db, market, p, today(), NOW, joinWindows(decisionPrices(today()), detailWindow)))).report).toEqual(whole.report);
  return fresh;
}

describe('one stock\'s pages read that stock\'s history only — and give exactly the same results', () => {
  it('price chart, technical chart, analysis and signals of every kind of stock (split, bonus, old prices, none, sold out, watched, timed readings)', async () => {
    ctx = await createTestContext();
    const { p, a, rise, timed } = await bigPortfolio();
    await expectStockPagesSame(a);
    // A young portfolio and one valued by statements too.
    const young = await portfolio('محفظة حديثة', 60);
    const y = await asset(young, 'TSTY');
    await tx(young, { type: 'buy', tradeDate: d(50), assetId: y, quantity: '10', unitPrice: '15' });
    await prices([y], 50, 1);
    const statements = await portfolio('محفظة بكشوف', 700, { valuationMode: 'manual' });
    const s = await asset(statements, 'TSTS');
    await tx(statements, { type: 'buy', tradeDate: d(600), assetId: s, quantity: '10', unitPrice: '100' });
    await prices([s], 600, 1);
    await ok(c().put(`/api/investments/portfolios/${statements}/valuations`, { valuationDate: d(100), value: '1200' }));
    await expectStockPagesSame([y, s]);
    // Not trivial: the pages really have history, adjustments and trades.
    const chart = await technicalChart(c().db, NO_MARKET_DATA, rise, today());
    expect(chart.adjusted).toBe(true);
    expect(chart.bars.length).toBeGreaterThan(300);
    expect((await priceHistory(c().db, NO_MARKET_DATA, timed, today())).points.length).toBeGreaterThan(300);
    expect((await stockAnalysis(c().db, NO_MARKET_DATA, rise, today(), NOW)).holding).not.toBeNull();
    void p;
  });

  it('the rows read: the stock\'s own prices and one latest price per other stock, not the portfolio\'s history', async () => {
    ctx = await createTestContext();
    const { a, rise } = await bigPortfolio();
    const total = await priceTotal();
    const own = await priceTotal(rise);
    const others = (await c().rawDb.query<{ n: number }>('SELECT count(DISTINCT asset_id)::int AS n FROM investment_prices WHERE asset_id = ANY($1::int[]) AND asset_id <> $2', [a, rise])).rows[0]!.n;
    const counter = countPriceRows();
    for (const url of [`/api/investments/assets/${rise}/price-history`, `/api/investments/assets/${rise}/technical`, `/api/investments/assets/${rise}/intelligence`, `/api/investments/assets/${rise}/intelligence/signals`]) {
      counter.reset();
      await ok(c().get(url));
      expect(counter.seen, url).toEqual({ rows: own + others, loads: 1 });
    }
    counter.restore();
    expect(own + others).toBeLessThan(total / 5);
  });

  it('a stock valued by provider quotes beside its own long price history', async () => {
    const quotes = new Map<string, ProviderQuote>();
    const provider: MarketDataProvider = {
      id: 'mock',
      name: 'Mock provider (tests)',
      dataType: 'end_of_day',
      listSecurities: async () => [{ symbol: 'TSTQ', nameEn: 'Test Quoted Co (mock)', nameAr: null, isin: null, currency: 'EGP' }],
      latestQuotes: async (symbols) => ({ quotes: symbols.map((s) => quotes.get(s)).filter((q): q is ProviderQuote => Boolean(q)), missing: [] }),
      history: async () => [],
    };
    const market: MarketData = { state: 'active', provider, providerId: 'mock', providerName: provider.name, dataType: 'end_of_day' };
    ctx = await createTestContext({ marketData: market });
    const p = await portfolio('محفظة المزود', 800);
    await refreshMarketData(c().rawDb, market);
    const security = (await ok(c().get('/api/investments/securities?q=TSTQ'))).results[0];
    const quoted = (await ok(c().post(`/api/investments/portfolios/${p}/assets`, { securityId: security.id, priceSource: 'provider' }))).assetId as number;
    const own = await asset(p, 'TSTN');
    for (const x of [quoted, own]) await tx(p, { type: 'buy', tradeDate: d(700), assetId: x, quantity: '50', unitPrice: '20' });
    await prices([quoted, own], 650, 3);
    for (const n of [3, 2, 1]) {
      quotes.set('TSTQ', { symbol: 'TSTQ', price: String(30 + n), currency: 'EGP', marketDate: d(n), marketTime: null, metadata: {} });
      await refreshMarketData(c().rawDb, market);
    }
    await expectStockPagesSame([quoted, own], market);
    await expectDecisionsSame(p, market);
  });
});

describe('the decision check reads its window only — and decides exactly the same', () => {
  it('decision report, risk report and the performance figures it reads, for every kind of holding', async () => {
    ctx = await createTestContext();
    const { p, fall, rise } = await bigPortfolio();
    const report = await expectDecisionsSame(p);
    // Not trivial: decisions with indicators, a stop and targets, and saved levels.
    expect(report.holdings.length).toBeGreaterThanOrEqual(5);
    expect(report.holdings.find((h) => h.assetId === fall)!.decision).not.toBe(report.holdings.find((h) => h.assetId === rise)!.decision);
    expect(new Set(report.holdings.map((h) => h.decision)).size).toBeGreaterThanOrEqual(2);
    // A young portfolio (the window is its whole history) and one valued by statements.
    const young = await portfolio('محفظة حديثة', 90);
    const y = await asset(young, 'TSTY');
    await tx(young, { type: 'buy', tradeDate: d(80), assetId: y, quantity: '10', unitPrice: '15' });
    await prices([y], 80, 1);
    await expectDecisionsSame(young);
    const statements = await portfolio('محفظة بكشوف', 800, { valuationMode: 'manual' });
    const s = await asset(statements, 'TSTS');
    await tx(statements, { type: 'buy', tradeDate: d(700), assetId: s, quantity: '10', unitPrice: '100' });
    await prices([s], 700, 1, '80 + (g % 11)');
    for (const n of [600, 300, 100, 10]) await ok(c().put(`/api/investments/portfolios/${statements}/valuations`, { valuationDate: d(n), value: String(1000 + n) }));
    await expectDecisionsSame(statements);
  });

  it('a check reads fewer price rows, once; it stores the same decisions and notifies once', async () => {
    ctx = await createTestContext();
    const { p } = await bigPortfolio();
    const total = await priceTotal();
    const counter = countPriceRows();
    const first = await monitorDecisionsLocked(c().db, NO_MARKET_DATA, p, today());
    expect(counter.seen.loads).toBe(1);
    expect(counter.seen.rows).toBeLessThan(total * 0.75);
    counter.restore();
    // The stored states are the whole history's decisions.
    const want = await decisionReport(c().db, NO_MARKET_DATA, p, today(), NOW, 'all');
    const stored = (await c().rawDb.query<{ asset_id: number; decision: string; price: string | null; price_date: string | null }>('SELECT asset_id, decision, price::text, price_date::text FROM investment_decision_states WHERE portfolio_id = $1 ORDER BY asset_id', [p])).rows;
    expect(stored.map((r) => [r.asset_id, r.decision])).toEqual([...want.holdings].sort((x, y) => x.assetId - y.assetId).map((h) => [h.assetId, h.decision]));
    expect(first.evaluated).toBe(want.holdings.length);
    // Again (window and whole history): nothing new is notified, nothing changes.
    const notes = async () => (await c().rawDb.query("SELECT dedupe_key, title FROM notifications WHERE type = 'investment_decision' ORDER BY id")).rows;
    const before = await notes();
    expect((await monitorDecisions(c().db, NO_MARKET_DATA, p, today())).notified).toBe(0);
    expect((await withComputedMemo(() => monitorDecisions(c().db, NO_MARKET_DATA, p, today(), new Date(), 'all'))).notified).toBe(0);
    expect(await notes()).toEqual(before);
    expect(new Set(before.map((n: any) => n.dedupe_key)).size).toBe(before.length);
  });

  it('the write follow-up loads once for the check and the page, and the page equals the whole history\'s', async () => {
    ctx = await createTestContext();
    const { p, rise } = await bigPortfolio();
    const counter = countPriceRows();
    const detail = await withComputedMemo(async () => {
      await monitorDecisionsLocked(c().db, NO_MARKET_DATA, p, today(), (x) => detailPrices(x, today()));
      return getPortfolioDetail(c().db, NO_MARKET_DATA, p, today());
    });
    expect(counter.seen.loads).toBe(1);
    counter.restore();
    expect(detail).toEqual(await getPortfolioDetail(c().db, NO_MARKET_DATA, p, today(), 'all').then((x) => ({ ...x, prices: detail.prices })));
    // Through the API: a saved price answers with the same page.
    const saved = await c().put(`/api/investments/assets/${rise}/price`, { price: '55.5', priceDate: d(0) });
    expect(saved.status).toBe(200);
    expect(saved.body.followUp).toMatchObject({ status: 'done', decisionCheck: 'done' });
    const { prices: _p, ...rest } = saved.body.data;
    const { prices: _q, ...whole } = await getPortfolioDetail(c().db, NO_MARKET_DATA, p, today(), 'all');
    expect(rest).toEqual(whole);
  });
});

describe('concurrent price writes and their decision checks', () => {
  it('ten writes on different stocks and a bulk save at once: every price saved once, the final decisions are the whole history\'s, nothing notified twice, wallets and XP untouched by the checks', async () => {
    ctx = await createTestContext({ poolMax: 10 });
    const { p, a, unpriced } = await bigPortfolio();
    const wallets = async () => (await c().rawDb.query('SELECT kind, source_id, wallet_id, amount::text, date::text FROM wallet_movements ORDER BY kind, source_id')).rows;
    const xp = async () => (await c().rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM xp_transactions')).rows[0]!.n;
    const walletsBefore = await wallets();
    const priced = a.filter((x) => x !== unpriced);
    const before = await priceTotal();
    const writes = priced.map((x, i) => c().put(`/api/investments/assets/${x}/price`, { price: String(40 + i), priceDate: d(0) }));
    const bulk = c().post('/api/investments/prices/bulk', { method: 'bulk', rows: priced.map((x, i) => ({ assetId: x, date: d(0), price: (40 + i).toFixed(2) })) });
    const results = await Promise.all([...writes, bulk]);
    for (const r of results) expect(r.status, JSON.stringify(r.body)).toBe(200);
    // One price per stock for today (the bulk save of the same values replaces nothing new).
    expect(await priceTotal()).toBe(before + priced.length);
    const want = await decisionReport(c().db, NO_MARKET_DATA, p, today(), NOW, 'all');
    const stored = (await c().rawDb.query<{ asset_id: number; decision: string; price: string | null }>('SELECT asset_id, decision, price::text FROM investment_decision_states WHERE portfolio_id = $1 ORDER BY asset_id', [p])).rows;
    expect(stored.map((r) => [r.asset_id, r.decision, r.price === null ? null : Number(r.price)])).toEqual(
      [...want.holdings].sort((x, y) => x.assetId - y.assetId).map((h) => [h.assetId, h.decision, h.price === null ? null : Number(h.price)]),
    );
    const notes = (await c().rawDb.query<{ dedupe_key: string }>("SELECT dedupe_key FROM notifications WHERE type = 'investment_decision'")).rows;
    expect(new Set(notes.map((n) => n.dedupe_key)).size).toBe(notes.length);
    // A follow-up run again changes nothing: no XP, no wallet movement, no new notification.
    const xpBefore = await xp();
    const again = await ok(c().post(`/api/investments/portfolios/${p}/follow-up`, {}));
    expect(again.portfolio.id).toBe(p);
    expect(await xp()).toBe(xpBefore);
    expect(await wallets()).toEqual(walletsBefore);
    expect((await c().rawDb.query("SELECT count(*)::int AS n FROM notifications WHERE type = 'investment_decision'")).rows[0]).toEqual({ n: notes.length });
  });
});
