/**
 * Investment Intelligence end to end: the same figures as the stock page,
 * nothing written however many times it is opened (no transaction, balance,
 * price, notification or XP), strict per-account isolation, and indicators
 * that use recorded prices restated for splits, with volume only where a
 * provider supplied it.
 */
import { addDays, today } from '@pfm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { MarketData } from '../src/market-data/provider';
import { type TestContext, balanceOf, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
afterEach(async () => {
  await ctx?.close();
});

const d = (days: number) => addDays(today(), -days);

async function setup(options: Parameters<typeof createTestContext>[0] = {}) {
  ctx = await createTestContext(options);
  const bank = await createWallet(ctx, 'البنك', '50000.00', '2025-01-01');
  const res = await ctx.post('/api/investments/portfolios', { name: 'محفظة الاختبار', initialDate: d(200), initialCapital: '20000' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { bank, p: res.body.data.portfolio.id as number };
}
const asset = async (p: number, name: string, symbol?: string) => {
  const res = await ctx.post(`/api/investments/portfolios/${p}/assets`, { name, symbol });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.assetId as number;
};
const tx = async (p: number, body: Record<string, unknown>) => {
  const res = await ctx.post(`/api/investments/portfolios/${p}/transactions`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
};
const price = async (a: number, value: string, date: string) => {
  const res = await ctx.put(`/api/investments/assets/${a}/price`, { price: value, priceDate: date });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};

/** Every table a read must never touch. */
const TABLES = [
  'investment_portfolios',
  'investment_assets',
  'investment_transactions',
  'investment_prices',
  'investment_valuations',
  'investment_alerts',
  'market_quotes',
  'market_securities',
  'gold_transactions',
  'wallets',
  'notifications',
  'xp_transactions',
  'gamification_profiles',
  'stock_interactions',
  'stock_points_ledger',
];
async function fingerprint(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of TABLES) out[t] = (await ctx.rawDb.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0]!.n;
  const { rows } = await ctx.rawDb.query<{ xp: number }>('SELECT coalesce(sum(total_xp), 0)::int AS xp FROM gamification_profiles');
  return { ...out, totalXp: rows[0]!.xp };
}

describe('figures', () => {
  it('are the stock page’s own, for the command center and the portfolio', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    await tx(p, { type: 'buy', tradeDate: d(20), assetId: a, quantity: '100', unitPrice: '50', fees: '10' });
    await tx(p, { type: 'sell', tradeDate: d(10), assetId: a, quantity: '40', unitPrice: '60', fees: '5' });
    await price(a, '70', d(1));

    const page = (await ctx.get('/api/investments')).body.data;
    const detail = (await ctx.get(`/api/investments/portfolios/${p}`)).body.data;
    const center = (await ctx.get('/api/investments/intelligence')).body.data;
    const mine = (await ctx.get(`/api/investments/portfolios/${p}/intelligence`)).body.data;

    expect(center.totals).toMatchObject({ value: page.totals.value, cash: page.totals.cash, realized: page.totals.realized, unrealized: page.totals.unrealized, dividends: page.totals.dividends, openHoldings: page.totals.openHoldings });
    expect(mine).toMatchObject({ value: detail.figures.value, cash: detail.figures.cash, realized: detail.figures.realized, unrealized: detail.figures.unrealized });
    expect(mine.account).toEqual(detail.account);
    expect(mine.concentration).toEqual(detail.concentration);
    const row = mine.holdings[0];
    const source = detail.holdings[0];
    expect(row).toMatchObject({ assetId: a, quantity: source.quantity, averageCost: source.averageCost, costBasis: source.costBasis, marketValue: source.marketValue, unrealized: source.unrealized });
    expect(row.provenance).toMatchObject({ source: 'manual', dataType: 'manual', sourceTimestamp: d(1), confidence: 'user_entered' });
    expect(row.provenance.freshness).not.toBe('live');
  });

  it('give each investment portfolio its own concentration limits, as saved on its page (for Intelligence Settings)', async () => {
    const { p } = await setup();
    const second = (await ctx.post('/api/investments/portfolios', { name: 'محفظة ثانية', initialDate: d(30), initialCapital: '1000' })).body.data;
    const q = second.portfolio?.id ?? second.id;
    const defaults = (await ctx.get('/api/investments/intelligence')).body.data.portfolios.find((x: { portfolioId: number }) => x.portfolioId === p).limits;
    expect(defaults).toEqual((await ctx.get(`/api/investments/portfolios/${p}`)).body.data.concentration.settings);
    expect((await ctx.put(`/api/investments/portfolios/${q}/concentration-settings`, { stockWarning: '20', stockHigh: '35', sectorWarning: '45' })).status).toBe(200);
    const center = (await ctx.get('/api/investments/intelligence')).body.data;
    const limits = Object.fromEntries(center.portfolios.map((x: { portfolioId: number; limits: unknown }) => [x.portfolioId, x.limits]));
    expect(limits[q]).toEqual((await ctx.get(`/api/investments/portfolios/${q}`)).body.data.concentration.settings);
    expect(limits[q]).not.toEqual(limits[p]);
    expect(limits[p]).toEqual(defaults);
  });

  it('keep gold and silver apart from stocks and from each other', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم أ');
    await tx(p, { type: 'buy', tradeDate: d(5), assetId: a, quantity: '1', unitPrice: '100' });
    const center = (await ctx.get('/api/investments/intelligence')).body.data;
    const gold = (await ctx.get('/api/gold')).body.data.summary;
    expect(center.metals.gold).toEqual({ grams: gold.totalGrams, invested: gold.totalInvested, value: gold.estimatedCurrentValue });
    expect(center.metals).toHaveProperty('silver');
    expect(center.totals.value).toBe((await ctx.get('/api/investments')).body.data.totals.value);
  });
});

describe('read-only', () => {
  it('writes nothing and earns nothing, however often it is opened', async () => {
    const { bank, p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    await tx(p, { type: 'buy', tradeDate: d(30), assetId: a, quantity: '100', unitPrice: '50' });
    for (let i = 20; i >= 1; i--) await price(a, String(50 + (i % 3)), d(i));

    const before = await fingerprint();
    const wallet = await balanceOf(ctx, bank);
    const urls = [
      '/api/investments/intelligence',
      `/api/investments/portfolios/${p}/intelligence`,
      `/api/investments/assets/${a}/intelligence`,
      `/api/investments/portfolios/${p}/intelligence/proposal?assetId=${a}&quantity=10&price=55&fees=5`,
      `/api/investments/portfolios/${p}/intelligence/proposal?name=${encodeURIComponent('سهم جديد')}&quantity=10&price=55`,
      // Intelligence Settings' other sources.
      '/api/notifications/preferences',
      '/api/ai/status',
    ];
    for (let round = 0; round < 3; round++) {
      for (const url of urls) expect((await ctx.get(url)).status, url).toBe(200);
    }
    expect(await fingerprint()).toEqual(before);
    expect(await balanceOf(ctx, bank)).toBe(wallet);
  });

  it('a proposal for a new stock adds no stock, and its cash change is only reported', async () => {
    const { p } = await setup();
    const res = await ctx.get(`/api/investments/portfolios/${p}/intelligence/proposal?name=${encodeURIComponent('سهم جديد')}&quantity=100&price=50&fees=10`);
    expect(res.body.data).toMatchObject({ gross: '5000.00', cost: '5010.00', cashBefore: '20000.00', cashAfter: '14990.00', shortfall: '0.00', weightBefore: '0.00', weightAfter: '25.01' });
    expect((await ctx.get(`/api/investments/portfolios/${p}`)).body.data.assets).toEqual([]);
    expect((await ctx.get(`/api/investments/portfolios/${p}`)).body.data.figures.cash).toBe('20000.00');
  });

  it('refuses a malformed proposal', async () => {
    const { p } = await setup();
    expect((await ctx.get(`/api/investments/portfolios/${p}/intelligence/proposal?quantity=1&price=1`)).status).toBe(400);
    expect((await ctx.get(`/api/investments/portfolios/${p}/intelligence/proposal?name=x&quantity=-1&price=1`)).status).toBe(400);
  });
});

describe('ownership', () => {
  it('another account sees none of it, and signed-out requests are refused', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم سري');
    await tx(p, { type: 'buy', tradeDate: d(5), assetId: a, quantity: '10', unitPrice: '100' });
    const other = await ctx.registerUser('other.intel@example.com', testPhone());
    const as = (url: string) => ctx.request('GET', url, undefined, other.cookie);

    expect((await as(`/api/investments/portfolios/${p}/intelligence`)).status).toBe(404);
    expect((await as(`/api/investments/assets/${a}/intelligence`)).status).toBe(404);
    expect((await as(`/api/investments/portfolios/${p}/intelligence/proposal?assetId=${a}&quantity=1&price=1`)).status).toBe(404);
    const center = await as('/api/investments/intelligence');
    expect(center.status).toBe(200);
    expect(center.body.data.portfolios).toEqual([]);
    expect(center.body.data.totals.value).toBe('0.00');
    expect(JSON.stringify(center.body)).not.toContain('سهم سري');

    for (const url of ['/api/investments/intelligence', `/api/investments/portfolios/${p}/intelligence`, `/api/investments/assets/${a}/intelligence`]) {
      expect((await ctx.request('GET', url)).status, url).toBe(401);
    }
  });

  it('a stock of another of your portfolios is not a target for this one', async () => {
    const { p } = await setup();
    const second = await ctx.post('/api/investments/portfolios', { name: 'الثانية', initialDate: d(50), initialCapital: '100' });
    const a = await asset(second.body.data.portfolio.id, 'سهم الثانية');
    expect((await ctx.get(`/api/investments/portfolios/${p}/intelligence/proposal?assetId=${a}&quantity=1&price=1`)).status).toBe(404);
  });
});

describe('stock analysis', () => {
  it('says what manual prices cannot support, and needs no provider', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم أ');
    await tx(p, { type: 'buy', tradeDate: d(40), assetId: a, quantity: '10', unitPrice: '100' });
    for (let i = 30; i >= 1; i--) await price(a, String(100 + i), d(i));
    const { data } = (await ctx.get(`/api/investments/assets/${a}/intelligence`)).body;
    expect(data.observations).toBe(30);
    expect(data.indicators.rsi.available).toBe(true);
    expect(data.indicators.rsi.value).toBe(0);
    expect(data.indicators.obv).toEqual({ available: false, reason: 'no_volume' });
    expect(data.indicators.mfi).toEqual({ available: false, reason: 'no_volume' });
    expect(data.indicators.macd).toMatchObject({ available: false, reason: 'too_few_prices' });
  });

  it('restates prices before a split, so a split is not read as a crash; stored prices stay', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم أ');
    await tx(p, { type: 'buy', tradeDate: d(40), assetId: a, quantity: '10', unitPrice: '100' });
    for (let i = 30; i >= 11; i--) await price(a, '100', d(i));
    for (let i = 10; i >= 1; i--) await price(a, '20', d(i));
    const res = await ctx.post('/api/investments/corporate-actions', { action: { actionType: 'split', assetId: a, effectiveDate: d(10), ratioBase: '1', ratioNew: '5' }, apply: true });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const { data } = (await ctx.get(`/api/investments/assets/${a}/intelligence`)).body;
    expect(data.adjustedForCorporateActions).toBe(true);
    // Flat once restated: 100 before a 1→5 split is 20 after it.
    expect(data.indicators.rsi).toEqual({ available: true, value: 50 });
    expect(data.lastClose).toBe('20.0000');
    const stored = await ctx.rawDb.query<{ price: string }>('SELECT price FROM investment_prices WHERE asset_id = $1 AND price_date = $2', [a, d(30)]);
    expect(Number(stored.rows[0]!.price)).toBe(100);
  });

  it('uses provider quotes and their volume only while the provider is active, labelled by data type', async () => {
    const market: MarketData = { state: 'active', provider: null, providerId: 'mock', providerName: 'Mock', dataType: 'delayed' };
    const { p } = await setup({ marketData: market });
    const sec = await ctx.rawDb.query<{ id: number }>(`INSERT INTO market_securities (exchange, symbol, name_en, provider) VALUES ('EGX', 'MOCK', 'Mock', 'mock') RETURNING id`);
    const securityId = sec.rows[0]!.id;
    for (let i = 25; i >= 0; i--) {
      await ctx.rawDb.query(`INSERT INTO market_quotes (security_id, provider, data_type, price, market_date, metadata) VALUES ($1, 'mock', 'delayed', $2, $3, $4::jsonb)`, [securityId, 100 + (25 - i), d(i), JSON.stringify({ volume: i === 0 ? 5000 : 1000 })]);
    }
    const created = await ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'سهم مزود', symbol: 'MOCK', securityId, priceSource: 'provider' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const a = created.body.data.assetId as number;
    await tx(p, { type: 'buy', tradeDate: d(30), assetId: a, quantity: '10', unitPrice: '100' });

    const { data } = (await ctx.get(`/api/investments/assets/${a}/intelligence`)).body;
    expect(data.provenance).toMatchObject({ source: 'provider', provider: 'mock', dataType: 'delayed' });
    expect(data.provenance.freshness).not.toBe('live');
    expect(data.provenance.fetchedAt).toBeTruthy();
    expect(data.indicators.volumeSpike).toEqual({ available: true, value: { ratio: 5, spike: true } });
    expect(data.indicators.obv).toMatchObject({ available: true, value: { trend: 'rising' } });
    // The high and low are not stored, so MFI stays unavailable rather than guessed.
    expect(data.indicators.mfi).toEqual({ available: false, reason: 'no_high_low' });
  });
});

describe('market scanner', () => {
  it('scans held and watched stocks from their recorded prices, with the same readings as Stock Deep Analysis', async () => {
    const { p } = await setup();
    const held = await asset(p, 'سهم مملوك', 'HELD');
    const watched = await asset(p, 'سهم مراقب', 'WTCH');
    const bare = await asset(p, 'سهم بدون أسعار');
    await tx(p, { type: 'buy', tradeDate: d(40), assetId: held, quantity: '10', unitPrice: '100' });
    for (let i = 30; i >= 1; i--) await price(held, String(130 - (30 - i)), d(i));
    for (let i = 30; i >= 1; i--) await price(watched, String(70 + (30 - i)), d(i));

    const res = await ctx.get('/api/investments/intelligence/scanner');
    expect(res.status).toBe(200);
    const scan = res.body.data;
    expect(Date.parse(scan.calculatedAt)).toBeGreaterThan(Date.now() - 60_000);
    const by = Object.fromEntries(scan.stocks.map((s: { assetId: number }) => [s.assetId, s]));
    expect(by[held]).toMatchObject({ held: true, symbol: 'HELD', observations: 30, portfolioId: p });
    expect(by[watched]).toMatchObject({ held: false, observations: 30 });
    expect(by[bare]).toMatchObject({ held: false, observations: 0, signals: [], lastClose: null, provenance: null });
    expect(scan.totals).toMatchObject({ stocks: 3, withoutPrices: 1 });

    // A steady fall is oversold, a steady rise overbought — RSI equal to the stock page's.
    const fall = by[held].signals.find((s: { code: string }) => s.code === 'rsi_oversold');
    const rise = by[watched].signals.find((s: { code: string }) => s.code === 'rsi_overbought');
    expect(fall).toBeDefined();
    expect(rise).toBeDefined();
    const analysis = (await ctx.get(`/api/investments/assets/${held}/intelligence`)).body.data;
    expect(Number(fall.indicators[0].value)).toBeCloseTo(analysis.indicators.rsi.value, 2);
    // Manual prices: medium evidence at best, said plainly; the source is the stock's own.
    expect(fall.quality).not.toBe('high');
    expect(fall.limitations.join(' ')).toContain('أدخلتها بنفسك');
    expect(by[held].provenance).toMatchObject({ source: 'manual', confidence: 'user_entered' });
    expect(fall.key).toBe(`${held}:rsi_oversold:${d(1)}`);
    // Without a provider there is no volume: volume, OBV, MFI and liquidity are unavailable, not guessed.
    const missing = by[held].unavailable.map((u: { check: string }) => u.check);
    expect(missing).toEqual(expect.arrayContaining(['volume', 'obv', 'mfi']));
    expect(by[held].liquidity).toMatchObject({ available: false, reason: 'no_volume' });
    // Stocks with signals come first.
    expect(scan.stocks.at(-1).assetId).toBe(bare);
  });

  it('a stock’s detail: today’s signals and the earlier ones with what followed', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    for (let i = 45; i >= 1; i--) await price(a, String(i > 15 ? 100 - (45 - i) : 70 + (15 - i) * 2), d(i));
    const res = await ctx.get(`/api/investments/assets/${a}/intelligence/signals`);
    expect(res.status).toBe(200);
    const { stock, history } = res.body.data;
    expect(stock.assetId).toBe(a);
    expect(history.length).toBeGreaterThan(0);
    for (const h of history) {
      expect(h.date < d(1)).toBe(true);
      expect(h.closeNow).toBe(98);
    }
  });

  it('writes nothing and earns nothing, however often, and parallel requests agree', async () => {
    const { bank, p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    await tx(p, { type: 'buy', tradeDate: d(30), assetId: a, quantity: '100', unitPrice: '50' });
    for (let i = 25; i >= 1; i--) await price(a, String(50 + (i % 4)), d(i));
    const before = await fingerprint();
    const wallet = await balanceOf(ctx, bank);
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => ctx.get(i % 2 ? '/api/investments/intelligence/scanner' : `/api/investments/assets/${a}/intelligence/signals`)));
    for (const r of results) expect(r.status).toBe(200);
    const strip = (b: { data: { calculatedAt: string } }) => JSON.stringify({ ...b.data, calculatedAt: null });
    expect(new Set(results.filter((_, i) => i % 2).map((r) => strip(r.body))).size).toBe(1);
    expect(new Set(results.filter((_, i) => !(i % 2)).map((r) => strip(r.body))).size).toBe(1);
    expect(await fingerprint()).toEqual(before);
    expect(await balanceOf(ctx, bank)).toBe(wallet);
  });

  it('its actions award no XP: watching a stock (once, even when clicked twice), a note, rescans and the detail page', async () => {
    const { bank, p } = await setup();
    const held = await asset(p, 'سهم أ', 'TSTA');
    await tx(p, { type: 'buy', tradeDate: d(30), assetId: held, quantity: '10', unitPrice: '50' });
    const before = await fingerprint();
    const wallet = await balanceOf(ctx, bank);

    // Watch: the scanner's form posts the existing add-stock request. Two at once make one stock.
    const watch = await Promise.all([0, 1].map(() => ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'سهم مراقب', symbol: 'WTCH' })));
    expect(watch.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'سهم آخر', symbol: 'WTCH' })).status).toBe(409);
    const watched = watch.find((r) => r.status === 201)!.body.data.assetId as number;

    // A note, as the signal page saves it: an ordinary decision-journal entry linked to the stock.
    const note = await ctx.post(`/api/investments/portfolios/${p}/journal`, { entryDate: today(), kind: 'watch', title: 'RSI — سهم مراقب', assetId: watched, thesis: 'ملاحظة على الإشارة قبل أي قرار.' });
    expect(note.status, JSON.stringify(note.body)).toBe(201);
    const journal = (await ctx.get(`/api/investments/portfolios/${p}/journal`)).body.data;
    expect(journal).toHaveLength(1);
    expect(journal[0]).toMatchObject({ assetId: watched, kind: 'watch' });
    // Only the watched stock was added: no trade, no money, no XP, no stock interaction.
    expect(await fingerprint()).toEqual({ ...before, investment_assets: (before['investment_assets'] ?? 0) + 1 });
    expect(await balanceOf(ctx, bank)).toBe(wallet);

    // Prices are recorded on the portfolio page (with that page's own existing reward), then scanned.
    for (let i = 25; i >= 1; i--) await price(watched, String(80 - i), d(i));
    const priced = await fingerprint();
    for (let i = 0; i < 3; i++) {
      const scan = await ctx.get('/api/investments/intelligence/scanner');
      expect(scan.status).toBe(200);
      expect(scan.body.data.stocks.find((s: { assetId: number }) => s.assetId === watched).signals.length).toBeGreaterThan(0);
      expect((await ctx.get(`/api/investments/assets/${watched}/intelligence/signals`)).status).toBe(200);
    }
    expect(await fingerprint()).toEqual(priced);
    expect(await balanceOf(ctx, bank)).toBe(wallet);
    const { rows } = await ctx.rawDb.query<{ n: number }>("SELECT count(*)::int AS n FROM xp_rules WHERE action LIKE 'scanner%'");
    expect(rows[0]!.n).toBe(0);
  });

  it('another account sees none of it; signed-out requests are refused (scanner)', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم سري');
    const other = await ctx.registerUser('other.scan@example.com', testPhone());
    const as = (url: string) => ctx.request('GET', url, undefined, other.cookie);
    expect((await as(`/api/investments/assets/${a}/intelligence/signals`)).status).toBe(404);
    const scan = await as('/api/investments/intelligence/scanner');
    expect(scan.status).toBe(200);
    expect(scan.body.data.stocks).toEqual([]);
    expect(JSON.stringify(scan.body)).not.toContain('سهم سري');
    expect((await ctx.request('GET', '/api/investments/intelligence/scanner')).status).toBe(401);
    expect((await ctx.request('GET', `/api/investments/assets/${a}/intelligence/signals`)).status).toBe(401);
  });
});

describe('risk & exit manager', () => {
  const riskUrl = (p: number) => `/api/investments/portfolios/${p}/intelligence/risk`;
  const alert = async (body: Record<string, unknown>) => {
    const res = await ctx.post('/api/investments/alerts', body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  };

  it('uses the stock page’s own figures, and says the score needs more data with manual prices and no history', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    const b = await asset(p, 'سهم ب', 'TSTB');
    const bare = await asset(p, 'سهم بلا سعر', 'TSTC');
    await tx(p, { type: 'buy', tradeDate: d(20), assetId: a, quantity: '100', unitPrice: '50' });
    await tx(p, { type: 'buy', tradeDate: d(20), assetId: b, quantity: '10', unitPrice: '100' });
    await tx(p, { type: 'buy', tradeDate: d(20), assetId: bare, quantity: '5', unitPrice: '20' });
    await price(a, '40', d(1));
    await price(b, '110', d(1));

    const res = await ctx.get(riskUrl(p));
    expect(res.status).toBe(200);
    const r = res.body.data;
    const pi = (await ctx.get(`/api/investments/portfolios/${p}/intelligence`)).body.data;
    expect(r).toMatchObject({ value: pi.value, cash: pi.cash, unrealized: pi.unrealized, openHoldings: 3 });
    expect(r.invested).toBe('6100.00');
    expect(r.concentration.largest).toMatchObject({ assetId: a, weight: pi.concentration.largest.weight });
    const byId = Object.fromEntries(r.holdings.map((h: { assetId: number }) => [h.assetId, h]));
    // A 20% loss is a large loss; no price means insufficient data, never "low".
    expect(byId[a].risk.flags.map((f: { code: string }) => f.code)).toContain('large_loss');
    expect(byId[bare].risk).toMatchObject({ level: 'insufficient', flags: [{ code: 'no_price' }] });
    // One manual price each: no volatility, drawdown, technical or liquidity data — and no level.
    expect(r.score).toMatchObject({ level: 'insufficient', score: null });
    const missing = Object.fromEntries(r.score.factors.map((f: { key: string; missing: string | null }) => [f.key, f.missing]));
    expect(missing).toMatchObject({ volatility: 'too_few_values', drawdown: 'too_few_values', technical: 'too_few_prices', liquidity: 'no_volume', sector: 'sectors_unclassified' });
    expect(r.score.coverage).toBeLessThan(60);
    expect(byId[a].liquidityDays).toMatchObject({ available: false });
    // The drawdown shown is the recorded one, but too few steps to count in the score.
    expect(r.drawdown.observations).toBeLessThan(5);
  });

  it('with daily prices: a reproducible weighted score, stock volatility and drawdown, and saved alerts as stop-loss and target levels', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    await tx(p, { type: 'buy', tradeDate: d(45), assetId: a, quantity: '100', unitPrice: '100' });
    for (let i = 40; i >= 1; i--) await price(a, String(100 + ((i * 7) % 11) - 5), d(i));
    await alert({ assetId: a, condition: 'price_below', targetPrice: '90' });
    await alert({ assetId: a, condition: 'change_up', referencePrice: '100', changePercent: '20' });

    const [one, two] = [await ctx.get(riskUrl(p)), await ctx.get(riskUrl(p))];
    const strip = (b: { data: { calculatedAt: string } }) => JSON.stringify({ ...b.data, calculatedAt: null });
    expect(strip(one.body)).toBe(strip(two.body));
    const r = one.body.data;
    const s = r.score;
    const available = s.factors.filter((f: { available: boolean }) => f.available);
    const coverage = available.reduce((n: number, f: { weight: number }) => n + f.weight, 0);
    expect(s.coverage).toBe(coverage);
    expect(s.factors.find((f: { key: string }) => f.key === 'volatility').available).toBe(true);
    expect(s.factors.find((f: { key: string }) => f.key === 'liquidity').available).toBe(false);
    expect(coverage).toBeGreaterThanOrEqual(60);
    const expected = Number(((available.reduce((n: number, f: { contribution: number }) => n + f.contribution, 0) / coverage) * 100).toFixed(0));
    expect(s.score).toBe(expected);
    expect(s.level).not.toBe('insufficient');
    // One holding is 100% of the stocks: concentration is above the high limit.
    expect(s.factors.find((f: { key: string }) => f.key === 'concentration').score).toBeGreaterThanOrEqual(70);

    const h = r.holdings[0];
    expect(h.volatility.available).toBe(true);
    expect(h.maxDrawdown.available).toBe(true);
    expect(h.currentDrawdown.available).toBe(true);
    expect(h.technicalAssessed).toBe(true);
    expect(h.savedStops).toEqual([expect.objectContaining({ condition: 'price_below', price: '90.0000', enabled: true, triggered: false })]);
    expect(h.savedTargets).toEqual([expect.objectContaining({ condition: 'change_up', price: '120.0000' })]);
    expect(r.drawdown.available).toBe(true);
    expect(Number(r.drawdown.maxDrawdown.percent)).toBeLessThanOrEqual(0);
  });

  it('writes nothing and earns nothing, however often or in parallel; no notification is created', async () => {
    const { bank, p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    await tx(p, { type: 'buy', tradeDate: d(30), assetId: a, quantity: '100', unitPrice: '50' });
    for (let i = 25; i >= 1; i--) await price(a, String(50 - i / 5), d(i));
    await alert({ assetId: a, condition: 'price_below', targetPrice: '30' });
    const alertRows = async () => JSON.stringify((await ctx.rawDb.query('SELECT * FROM investment_alerts ORDER BY id')).rows);
    const before = await fingerprint();
    const alertsBefore = await alertRows();
    const wallet = await balanceOf(ctx, bank);
    const results = await Promise.all(Array.from({ length: 6 }, () => ctx.get(riskUrl(p))));
    for (const res of results) expect(res.status).toBe(200);
    expect(new Set(results.map((res) => JSON.stringify({ ...res.body.data, calculatedAt: null }))).size).toBe(1);
    expect(await fingerprint()).toEqual(before);
    // Reading does not check, fire or re-arm alerts.
    expect(await alertRows()).toBe(alertsBefore);
    expect(await balanceOf(ctx, bank)).toBe(wallet);
  });

  it('Step H1: Portfolio Intelligence carries the performance analysis and the risk score unchanged; Sharpe and beta are not offered', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    await tx(p, { type: 'buy', tradeDate: d(45), assetId: a, quantity: '100', unitPrice: '100' });
    for (let i = 40; i >= 1; i--) await price(a, String(100 + ((i * 7) % 11) - 5), d(i));
    const before = await fingerprint();
    const pi = (await ctx.get(`/api/investments/portfolios/${p}/intelligence`)).body.data;
    // Reading Portfolio Intelligence wrote nothing: no stock interaction, XP, notification or record.
    // (The /analysis route below records interactions; it is called only afterwards, to compare values.)
    expect(await fingerprint()).toEqual(before);
    const r = (await ctx.get(riskUrl(p))).body.data;
    const perf = (await ctx.get(`/api/investments/portfolios/${p}/analysis`)).body.data;
    // Same readings as the services the other pages use — nothing recalculated.
    expect(pi.performance.periods).toEqual(perf.periods);
    expect(pi.performance.benchmark).toEqual(perf.benchmark);
    expect(pi.performance.volatility).toEqual(perf.risk.volatility);
    expect(pi.performance.maxDrawdown).toEqual(perf.risk.maxDrawdown);
    expect(pi.performance.coverage).toEqual(perf.coverage);
    expect(pi.risk).toEqual({ score: r.score, level: r.score.level, openHoldings: r.openHoldings, elevatedHoldings: r.elevatedHoldings });
    expect(pi.performance.volatility.available).toBe(true);
    // No EGX30 closes here: every period's benchmark is absent or unavailable, and no difference is stated.
    for (const x of pi.performance.periods) {
      expect(x.benchmark === null || x.benchmark.available === false).toBe(true);
      expect(x.difference).toBeNull();
    }
    expect(pi.performance.notOffered.map((m: { metric: string }) => m.metric)).toEqual(['sharpe', 'beta']);
    expect(JSON.stringify(pi)).not.toMatch(/"sharpe"\s*:\s*[-\d]|"beta"\s*:\s*[-\d]/);
  });

  it('Step H1: with one manual price, performance says what is missing and the risk score is insufficient — never an estimate', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    await tx(p, { type: 'buy', tradeDate: d(20), assetId: a, quantity: '10', unitPrice: '50' });
    await price(a, '55', d(1));
    const before = await fingerprint();
    const pi = (await ctx.get(`/api/investments/portfolios/${p}/intelligence`)).body.data;
    expect(await fingerprint()).toEqual(before);
    expect(pi.performance.volatility).toMatchObject({ available: false, annualized: null });
    expect(pi.performance.volatility.reason).toBeTruthy();
    expect(pi.performance.maxDrawdown.available === false || pi.performance.maxDrawdown.percent !== undefined).toBe(true);
    expect(pi.risk).toMatchObject({ level: 'insufficient', score: { score: null, level: 'insufficient' } });
    // Isolation: another account can't read it.
    const other = await ctx.registerUser('other.h1@example.com', testPhone());
    expect((await ctx.request('GET', `/api/investments/portfolios/${p}/intelligence`, undefined, other.cookie)).status).toBe(404);
  });

  it('another account gets 404; signed-out requests are refused', async () => {
    const { p } = await setup();
    await asset(p, 'سهم سري');
    const other = await ctx.registerUser('other.risk@example.com', testPhone());
    expect((await ctx.request('GET', riskUrl(p), undefined, other.cookie)).status).toBe(404);
    expect((await ctx.request('GET', riskUrl(p))).status).toBe(401);
    expect((await ctx.request('GET', riskUrl(999999))).status).toBe(401);
  });
});
