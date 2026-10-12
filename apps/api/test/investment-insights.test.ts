/**
 * Investment insights end to end: dividend records (statuses, receipt as one
 * transaction, duplicates, linking, undo), the decision journal, what-if
 * scenarios and rebalancing targets (never records or money), time-weighted
 * returns against a benchmark, risk, dividend reinvestment, headlines from a
 * mock licensed source, and the dashboard widget (same totals as the stock
 * page). Every endpoint is signed-in only and per account.
 */
import { addDays, today } from '@pfm/shared';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { normalizeArticles } from '../src/market-data/news';
import { type MarketData, MarketDataError, type MarketDataProvider, type NewsProvider, type ProviderQuote, type RawArticle } from '../src/market-data/provider';
import { refreshMarketData, refreshNews } from '../src/market-data/refresh';
import { type TestContext, balanceOf, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let open: TestContext | null = null;
afterEach(async () => {
  // Each context is closed once (the pure tests open none).
  const c = open;
  open = null;
  await c?.close();
});

const d = (days: number) => addDays(today(), -days);

async function setup(options: Parameters<typeof createTestContext>[0] = {}) {
  ctx = await createTestContext(options);
  open = ctx;
  const bank = await createWallet(ctx, 'البنك', '50000.00', '2025-01-01');
  const res = await ctx.post('/api/investments/portfolios', { name: 'محفظة الاختبار', initialDate: d(120), initialCapital: '20000' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { bank, portfolioId: res.body.data.portfolio.id as number };
}
const asset = async (portfolioId: number, name: string, symbol?: string) => {
  const res = await ctx.post(`/api/investments/portfolios/${portfolioId}/assets`, { name, symbol });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.assetId as number;
};
const tx = async (portfolioId: number, body: Record<string, unknown>) => {
  const res = await ctx.post(`/api/investments/portfolios/${portfolioId}/transactions`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.transactionId as number;
};
const price = async (assetId: number, p: string, date: string) => {
  const res = await ctx.put(`/api/investments/assets/${assetId}/price`, { price: p, priceDate: date });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
const detail = async (id: number) => (await ctx.get(`/api/investments/portfolios/${id}`)).body.data;
const dividends = async (id: number) => (await ctx.get(`/api/investments/portfolios/${id}/dividends`)).body.data;
const txCount = async () => (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_transactions')).rows[0]!.n;

// ---------------------------------------------------------------- dividends

describe('dividends', () => {
  it('pending records are never cash; a receipt is one transaction (retry-safe); duplicates, double counts and over-eligible shares are refused', async () => {
    const { bank, portfolioId: p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '50' });
    const walletBefore = await balanceOf(ctx, bank);

    // Expected (future payment) and announced: no cash, no income.
    const exp = await ctx.post('/api/investments/dividends', { assetId: a, status: 'expected', perShare: '1.5', quantity: '100', paymentDate: addDays(today(), 20) });
    expect(exp.status, JSON.stringify(exp.body)).toBe(201);
    expect((await ctx.post('/api/investments/dividends', { assetId: a, status: 'announced', perShare: '1', quantity: '150', exDate: d(30), paymentDate: d(25) })).status).toBe(422);
    expect((await ctx.post('/api/investments/dividends', { assetId: a, status: 'announced', perShare: '1', quantity: '100', exDate: d(30), paymentDate: d(25) })).status).toBe(201);
    expect((await detail(p)).figures).toMatchObject({ dividends: '0.00', cash: '15000.00' });
    let v = await dividends(p);
    expect(v.summary.pending.expected).toMatchObject({ gross: '150.00', net: '150.00', count: 1 });
    expect(v.summary.pending.announced).toMatchObject({ net: '100.00', count: 1 });
    expect(v.summary.received).toMatchObject({ net: '0.00', count: 0 });

    // Received directly, with withholding tax; a retry returns the first record.
    const requestId = randomUUID();
    const body = { assetId: a, status: 'received', perShare: '2', quantity: '100', taxes: '10', paymentDate: d(20), requestId };
    const first = await ctx.post('/api/investments/dividends', body);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const before = await txCount();
    const again = await ctx.post('/api/investments/dividends', body);
    expect(again.status).toBe(200);
    expect(again.body.data).toMatchObject({ dividendId: first.body.data.dividendId, created: false });
    expect(await txCount()).toBe(before);
    expect((await detail(p)).figures).toMatchObject({ dividends: '190.00', cash: '15190.00' });
    // The same dividend again (no request id) is a duplicate.
    expect((await ctx.post('/api/investments/dividends', { ...body, requestId: undefined })).status).toBe(409);
    // Received with a future date or with taxes above the gross: refused.
    expect((await ctx.post('/api/investments/dividends', { ...body, requestId: undefined, paymentDate: addDays(today(), 1), perShare: '3' })).status).toBe(422);
    expect((await ctx.post('/api/investments/dividends', { ...body, requestId: undefined, perShare: '3', taxes: '400' })).status).toBe(400);

    // A dividend transaction recorded directly: a record of it cannot record it again, but can link it.
    const direct = await tx(p, { type: 'dividend', tradeDate: d(15), assetId: a, amount: '50' });
    const rec = (await ctx.post('/api/investments/dividends', { assetId: a, status: 'confirmed', perShare: '0.5', quantity: '100', paymentDate: d(15) })).body.data.dividendId;
    const dup = await ctx.post(`/api/investments/dividends/${rec}/receive`, { date: d(15) });
    expect(dup.status).toBe(409);
    expect(dup.body.error.message).toContain(`عملية رقم ${direct}`);
    v = await dividends(p);
    expect(v.unlinkedTransactions).toEqual([{ id: direct, assetId: a, date: d(15), net: '50.00' }]);
    // Different amounts cannot be linked.
    const other = await tx(p, { type: 'dividend', tradeDate: d(14), assetId: a, amount: '49' });
    const rec2 = (await ctx.post('/api/investments/dividends', { assetId: a, status: 'confirmed', perShare: '0.5', quantity: '100', paymentDate: d(14) })).body.data.dividendId;
    expect((await ctx.post(`/api/investments/dividends/${rec2}/receive`, { date: d(14), linkTransactionId: other })).status).toBe(422);
    const linked = await ctx.post(`/api/investments/dividends/${rec}/receive`, { date: d(15), linkTransactionId: direct });
    expect(linked.status, JSON.stringify(linked.body)).toBe(200);
    v = linked.body.data;
    // Linking adds nothing: received = 190 + 50 + the unlinked 49.
    expect((await detail(p)).figures.dividends).toBe('289.00');
    expect(v.figuresDividends).toBe('289.00');
    expect(v.summary.received).toMatchObject({ net: '289.00', count: 3 });
    expect(v.summary.byYear.reduce((s: number, y: { net: string }) => s + Number(y.net), 0)).toBe(289);
    expect(v.summary.byStock).toEqual([expect.objectContaining({ assetId: a, received: expect.objectContaining({ net: '289.00' }) })]);
    expect(v.entries.filter((e: { status: string }) => e.status === 'received')).toHaveLength(3);

    // Editing / deleting a received record is refused; undoing the receipt reverses its transaction (kept, with the reason).
    const received = first.body.data.dividendId;
    expect((await ctx.put(`/api/investments/dividends/${received}`, { status: 'confirmed', perShare: '2', quantity: '100', paymentDate: d(20) })).status).toBe(422);
    expect((await ctx.del(`/api/investments/dividends/${received}`)).status).toBe(422);
    const undo = await ctx.post(`/api/investments/dividends/${received}/undo-receipt`, { reason: 'سجلته بالخطأ' });
    expect(undo.status, JSON.stringify(undo.body)).toBe(200);
    expect(undo.body.data.records.find((r: { id: number }) => r.id === received)).toMatchObject({ status: 'confirmed', transactionId: null });
    expect((await detail(p)).figures).toMatchObject({ dividends: '99.00', cash: '15099.00' });
    const reversed = (await detail(p)).transactions.find((t: { type: string; reversalReason: string | null }) => t.type === 'dividend' && t.reversalReason === 'سجلته بالخطأ');
    expect(reversed).toBeTruthy();

    // A linked transaction reversed from the history: its record is no longer received; correcting it there is refused.
    const fix = await ctx.post(`/api/investments/transactions/${direct}/correct`, { reason: 'x', transaction: { type: 'dividend', tradeDate: d(15), assetId: a, amount: '60' } });
    expect(fix.status).toBe(422);
    expect((await ctx.post(`/api/investments/transactions/${direct}/reverse`, { reason: 'إلغاء' })).status).toBe(200);
    expect((await dividends(p)).records.find((r: { id: number }) => r.id === rec)).toMatchObject({ status: 'confirmed', transactionId: null });

    // Pending records can be edited and deleted.
    expect((await ctx.put(`/api/investments/dividends/${exp.body.data.dividendId}`, { status: 'announced', perShare: '1.75', quantity: '100', paymentDate: addDays(today(), 20) })).status).toBe(200);
    expect((await ctx.del(`/api/investments/dividends/${exp.body.data.dividendId}`)).status).toBe(200);
    // Wallets are never touched (stand-alone portfolio).
    expect(await balanceOf(ctx, bank)).toBe(walletBefore);
  });
});

// ---------------------------------------------------------------- journal, scenarios, rebalancing

describe('journal', () => {
  it('links entries to a stock / transaction of the same portfolio, validates, edits and deletes; a stock with notes cannot be deleted', async () => {
    const { portfolioId: p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    const buy = await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '10', unitPrice: '50' });
    const other = (await ctx.post('/api/investments/portfolios', { name: 'محفظة أخرى', initialDate: d(10), initialCapital: '100' })).body.data.portfolio.id;
    const otherDeposit = (await detail(other)).transactions[0].id;

    const entry = { entryDate: d(100), kind: 'buy', title: 'سبب الشراء', transactionId: buy, thesis: 'نمو الأرباح', priceTarget: '70', horizon: 'medium', risks: 'المنافسة', tags: ['نمو', ' نمو ', 'بنوك'] };
    const res = await ctx.post(`/api/investments/portfolios/${p}/journal`, entry);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const saved = res.body.data.journal[0];
    // The transaction's stock becomes the entry's stock; tags are trimmed and unique.
    expect(saved).toMatchObject({ assetId: a, assetName: 'سهم أ', transactionId: buy, priceTarget: '70.0000', horizon: 'medium', tags: ['نمو', 'بنوك'] });
    expect(saved.transaction).toMatchObject({ id: buy, type: 'buy', quantity: '10.0000', reversed: false });

    expect((await ctx.post(`/api/investments/portfolios/${p}/journal`, { ...entry, transactionId: otherDeposit })).status).toBe(422);
    expect((await ctx.post(`/api/investments/portfolios/${p}/journal`, { ...entry, title: '  ' })).status).toBe(400);
    expect((await ctx.post(`/api/investments/portfolios/${p}/journal`, { ...entry, priceTarget: '-1' })).status).toBe(400);
    expect((await ctx.post(`/api/investments/portfolios/${p}/journal`, { ...entry, tags: ['x'.repeat(31)] })).status).toBe(400);
    // Optional: an entry with a title only.
    expect((await ctx.post(`/api/investments/portfolios/${p}/journal`, { entryDate: d(1), kind: 'other', title: 'ملاحظة' })).status).toBe(201);

    const up = await ctx.put(`/api/investments/journal/${saved.id}`, { ...entry, outcome: 'تحقق الهدف', lessons: 'الصبر' });
    expect(up.status).toBe(200);
    expect(up.body.data.find((j: { id: number }) => j.id === saved.id)).toMatchObject({ outcome: 'تحقق الهدف', lessons: 'الصبر' });

    const b = await asset(p, 'سهم ب');
    await ctx.post(`/api/investments/portfolios/${p}/journal`, { entryDate: d(1), kind: 'watch', title: 'متابعة', assetId: b });
    expect((await ctx.del(`/api/investments/assets/${b}`)).status).toBe(422);
    expect((await ctx.del(`/api/investments/journal/${saved.id}`)).status).toBe(200);
    expect((await ctx.get(`/api/investments/portfolios/${p}/journal`)).body.data).toHaveLength(2);
  });
});

describe('what-if scenarios and rebalancing', () => {
  it('saves price changes and targets only — no transaction, holding, figure or wallet changes', async () => {
    const { bank, portfolioId: p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    const b = await asset(p, 'سهم ب', 'TSTB');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '50' });
    await tx(p, { type: 'buy', tradeDate: d(90), assetId: b, quantity: '50', unitPrice: '100' });
    await price(a, '60', d(5));
    await price(b, '80', d(5));
    const figures = (await detail(p)).figures;
    const txs = await txCount();
    const wallet = await balanceOf(ctx, bank);

    const sc = await ctx.post(`/api/investments/portfolios/${p}/scenarios`, { name: 'هبوط 10%', globalPercent: '-10', items: [{ assetId: b, kind: 'price', value: '90' }] });
    expect(sc.status, JSON.stringify(sc.body)).toBe(201);
    expect(sc.body.data.scenarios[0]).toMatchObject({ name: 'هبوط 10%', globalPercent: '-10.00', items: [{ assetId: b, kind: 'price', value: '90.0000' }] });
    expect((await ctx.post(`/api/investments/portfolios/${p}/scenarios`, { name: 'هبوط 10%', items: [] })).status).toBe(409);
    expect((await ctx.post(`/api/investments/portfolios/${p}/scenarios`, { name: 'x', globalPercent: '-101' })).status).toBe(400);
    expect((await ctx.post(`/api/investments/portfolios/${p}/scenarios`, { name: 'y', items: [{ assetId: a, kind: 'price', value: '0' }] })).status).toBe(400);
    const id = sc.body.data.scenarioId;
    expect((await ctx.put(`/api/investments/scenarios/${id}`, { name: 'هبوط 20%', globalPercent: '-20', items: [] })).status).toBe(200);

    // Targets: over 100% refused; under 100% saved with no suggestions; 100% gives trades within held shares.
    expect((await ctx.put(`/api/investments/portfolios/${p}/rebalance`, { targets: [{ assetId: a, percent: '70' }, { assetId: b, percent: '40' }] })).status).toBe(400);
    const partial = await ctx.put(`/api/investments/portfolios/${p}/rebalance`, { targets: [{ assetId: a, percent: '30' }] });
    expect(partial.body.data.result).toMatchObject({ available: false, reason: 'not_100', targetsTotal: '30.00' });
    const plan = await ctx.put(`/api/investments/portfolios/${p}/rebalance`, { targets: [{ assetId: a, percent: '30' }, { assetId: b, percent: '30' }], cashPercent: '40' });
    expect(plan.status, JSON.stringify(plan.body)).toBe(200);
    const r = plan.body.data.result;
    // Total = 6,000 + 4,000 + cash 10,000 = 20,000 → targets 6,000 / 6,000 / 8,000.
    expect(r).toMatchObject({ available: true, total: '20000.00', buys: '2000.00', sells: '0.00', cashAfter: '8000.00', shortfall: null });
    expect(r.rows.find((x: { assetId: number }) => x.assetId === b)).toMatchObject({ status: 'under', action: 'buy', shares: '25', tradeValue: '2000.00' });
    expect(r.rows.find((x: { assetId: number }) => x.assetId === a)).toMatchObject({ status: 'on_target', action: 'none' });
    const foreign = (await ctx.post('/api/investments/portfolios', { name: 'أخرى', initialDate: d(5) })).body.data.portfolio.id;
    const fa = await asset(foreign, 'سهم خارجي');
    expect((await ctx.put(`/api/investments/portfolios/${p}/rebalance`, { targets: [{ assetId: fa, percent: '10' }], remainderToCash: true })).status).toBe(422);

    expect((await detail(p)).figures).toEqual(figures);
    expect(await txCount()).toBe(txs);
    expect(await balanceOf(ctx, bank)).toBe(wallet);
    expect((await ctx.del(`/api/investments/scenarios/${id}`)).status).toBe(200);
    expect((await ctx.del(`/api/investments/portfolios/${p}/rebalance`)).body.data).toMatchObject({ plan: null, result: null });
  });
});

// ---------------------------------------------------------------- analysis, benchmark, reinvestment

function mockMarket(options: { benchmark?: { date: string; close: string }[]; news?: () => Promise<RawArticle[]> } = {}) {
  const quotes = new Map<string, ProviderQuote>();
  const provider: MarketDataProvider = {
    id: 'mock',
    name: 'Mock provider (tests)',
    dataType: 'end_of_day',
    listSecurities: async () => [{ symbol: 'TSTP', nameEn: 'Test Listed Co (mock)', nameAr: null, isin: null, currency: 'EGP' }],
    latestQuotes: async (symbols) => ({ quotes: symbols.map((s) => quotes.get(s)).filter((q): q is ProviderQuote => Boolean(q)), missing: [] }),
    history: async () => [],
    indexHistory: async () => options.benchmark ?? [],
  };
  const news: NewsProvider = { id: 'mock', name: 'Mock news (tests)', latest: options.news ?? (async () => []) };
  const market: MarketData = {
    state: 'active',
    provider,
    providerId: 'mock',
    providerName: provider.name,
    dataType: 'end_of_day',
    benchmarks: options.benchmark ? [{ id: 'EGX30', symbol: 'EGX30.MOCK' }] : [],
    news: { state: 'active', provider: news, providerId: 'mock', providerName: news.name },
  };
  return { market };
}

describe('performance analysis', () => {
  it('time-weighted returns remove deposits; the benchmark is measured over the same dates; risk needs enough regular data', async () => {
    const mock = mockMarket({ benchmark: [{ date: d(95), close: '900' }, { date: d(41), close: '1000' }, { date: d(10), close: '1050' }] });
    const { portfolioId: p } = await setup({ marketData: mock.market });
    await refreshMarketData(ctx.rawDb, mock.market);
    const a = await asset(p, 'سهم أ', 'TSTA');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '50' });
    await price(a, '60', d(50));
    await tx(p, { type: 'deposit', tradeDate: d(40), amount: '10000' });
    await price(a, '66', d(10));

    const x = (await ctx.get(`/api/investments/portfolios/${p}/analysis`)).body.data;
    const period = (k: string) => x.periods.find((r: { period: string }) => r.period === k);
    // 20,000 → 21,000 (+5%), +10,000 deposited, 31,000 → 31,600 (+1.94%): chained 7.03%, not the 5.33% a simple gain ÷ invested would give.
    expect(period('all')).toMatchObject({ available: true, twr: '7.03', gain: '1600.00', netFlows: '30000.00', startsAtInception: true, endDate: d(10) });
    expect(period('3m')).toMatchObject({ twr: '7.03', baselineDate: d(100), gain: '1600.00', netFlows: '10000.00' });
    expect(period('1m')).toMatchObject({ twr: '1.94', baselineDate: d(40), gain: '600.00' });
    // EGX30 over the same dates: close of d41 (1 day before the baseline) → d10.
    expect(period('1m').benchmark).toMatchObject({ available: true, startDate: d(41), endDate: d(10), percent: '5.00' });
    expect(period('1m').difference).toBe('-3.06');
    expect(x.benchmark).toMatchObject({ id: 'EGX30', state: 'active', last: { date: d(10), close: '1050.0000' }, changePercent: '5.00' });
    // A custom period with no record before its end.
    const custom = (await ctx.get(`/api/investments/portfolios/${p}/analysis?from=${d(200)}&to=${d(150)}`)).body.data.custom;
    expect(custom).toMatchObject({ available: false, reason: 'no_data' });
    expect((await ctx.get(`/api/investments/portfolios/${p}/analysis?from=${d(10)}&to=${d(20)}`)).status).toBe(400);
    // Four recorded steps: too few for volatility; drawdown is stated with its coverage.
    expect(x.risk.volatility).toMatchObject({ available: false, reason: 'too_few' });
    expect(x.risk.maxDrawdown).toMatchObject({ available: true, percent: '0.00' });
    expect(x.coverage).toMatchObject({ manualPrices: true, openHoldings: 1, unpricedHoldings: 0 });
    expect(x.stocks[0]).toMatchObject({ assetId: a, observations: 1, volatility: { available: false } });
  });

  it('without a provider the benchmark is unavailable (never filled in)', async () => {
    const { portfolioId: p } = await setup();
    const x = (await ctx.get(`/api/investments/portfolios/${p}/analysis`)).body.data;
    expect(x.benchmark).toMatchObject({ state: 'not_configured', last: null });
    expect(x.periods.every((r: { benchmark: unknown; difference: unknown }) => r.benchmark === null && r.difference === null)).toBe(true);
  });
});

describe('dividend reinvestment', () => {
  it('reinvests received dividends at the recorded price of their date; nothing is recorded', async () => {
    const { portfolioId: p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '50' });
    await price(a, '60', d(50));
    await ctx.post('/api/investments/dividends', { assetId: a, status: 'received', perShare: '3', quantity: '100', paymentDate: d(48) });
    await price(a, '66', d(10));
    await tx(p, { type: 'dividend', tradeDate: d(5), assetId: a, amount: '200' });
    const before = await txCount();
    const r = (await ctx.get(`/api/investments/portfolios/${p}/reinvestment`)).body.data;
    const s = r.stocks[0];
    // 300 at 60 → 5 shares; then 200 + 5 × 2 at 66 → 3 shares, 12 left.
    expect(s.events.map((e: { sharesBought: string; cashLeft: string; extraDividend: string }) => [e.sharesBought, e.extraDividend, e.cashLeft])).toEqual([
      ['5', '0.00', '0.00'],
      ['3', '10.00', '12.00'],
    ]);
    expect(s.retained).toMatchObject({ shares: '100', dividends: '500.00', value: '7100.00' });
    expect(s.reinvested).toMatchObject({ shares: '108', extraShares: '8', dividends: '510.00', cash: '12.00', value: '7140.00' });
    expect(s.difference).toBe('40.00');
    expect(r.totals).toMatchObject({ retained: '7100.00', reinvested: '7140.00', difference: '40.00', stocks: 1 });
    expect(await txCount()).toBe(before);
  });
});

// ---------------------------------------------------------------- news

describe('news', () => {
  it('drops articles without a headline, link or date, unrelated ones and duplicates', () => {
    const now = new Date('2026-10-12T10:00:00Z');
    const r = normalizeArticles(
      [
        { url: 'https://news.example/a?utm_source=x#top', headline: ' أرباح  الشركة ', publishedAt: '2026-10-10T08:00:00Z', symbols: ['TSTP.EGX'] },
        { url: 'https://NEWS.example/a/', headline: 'نفس الخبر', publishedAt: '2026-10-10T08:00:00Z', symbols: ['TSTQ'] },
        { url: 'javascript:alert(1)', headline: 'x', publishedAt: '2026-10-10T08:00:00Z', symbols: ['TSTP'] },
        { url: 'https://news.example/b', headline: '', publishedAt: '2026-10-10T08:00:00Z', symbols: ['TSTP'] },
        { url: 'https://news.example/c', headline: 'بلا تاريخ', publishedAt: 'not a date', symbols: ['TSTP'] },
        { url: 'https://news.example/d', headline: 'في المستقبل', publishedAt: '2026-10-20T00:00:00Z', symbols: ['TSTP'] },
        { url: 'https://news.example/e', headline: 'سهم آخر', publishedAt: '2026-10-10T08:00:00Z', symbols: ['OTHER.EGX'] },
      ],
      ['TSTP', 'TSTQ'],
      now,
    );
    expect(r.articles).toEqual([{ url: 'https://news.example/a', headline: 'أرباح الشركة', source: 'news.example', publishedAt: '2026-10-10T08:00:00.000Z', symbols: ['TSTP', 'TSTQ'] }]);
    expect(r.dropped).toEqual({ missingFields: 4, unrelated: 1, duplicates: 1 });
  });

  it('stores headlines for held verified tickers once; a provider error keeps the last list and is reported', async () => {
    let fail = false;
    const mock = mockMarket({
      news: async () => {
        if (fail) throw new MarketDataError('quota', 'تم تجاوز حد الاستخدام لدى مزود الأسعار');
        return [
          { url: 'https://news.example/1', headline: 'خبر عن TSTP', publishedAt: new Date(Date.now() - 3_600_000).toISOString(), symbols: ['TSTP.EGX'] },
          { url: 'https://news.example/1?utm_medium=x', headline: 'مكرر', publishedAt: new Date().toISOString(), symbols: ['TSTP'] },
        ];
      },
    });
    const { portfolioId: p } = await setup({ marketData: mock.market });
    expect((await ctx.get('/api/investments/news')).body.data).toMatchObject({ state: 'active', trackedSymbols: 0, articles: [] });
    await refreshMarketData(ctx.rawDb, mock.market);
    const security = (await ctx.get('/api/investments/securities?q=TSTP')).body.data.results[0];
    const a = (await ctx.post(`/api/investments/portfolios/${p}/assets`, { securityId: security.id, priceSource: 'manual' })).body.data.assetId;
    expect(await refreshNews(ctx.rawDb, mock.market)).toMatchObject({ status: 'ok', stored: 1, dropped: 1 });
    expect(await refreshNews(ctx.rawDb, mock.market)).toMatchObject({ status: 'ok', stored: 1 });
    let v = (await ctx.get(`/api/investments/news?portfolioId=${p}`)).body.data;
    expect(v.articles).toHaveLength(1);
    expect(v.articles[0]).toMatchObject({ headline: 'خبر عن TSTP', url: 'https://news.example/1', source: 'news.example', symbols: ['TSTP'], related: [{ assetId: a, symbol: 'TSTP', portfolioId: p }] });
    expect(v.lastRun).toMatchObject({ status: 'ok' });
    fail = true;
    expect(await refreshNews(ctx.rawDb, mock.market)).toMatchObject({ status: 'failed' });
    v = (await ctx.get('/api/investments/news')).body.data;
    expect(v.articles).toHaveLength(1);
    expect(v.lastRun).toMatchObject({ status: 'failed' });
    expect(v.lastRun.detail).toContain('quota');
    expect((await ctx.get('/api/investments/news?symbol=bad sym')).status).toBe(400);
  });
});

// ---------------------------------------------------------------- dashboard and access

describe('dashboard widget', () => {
  it('shows exactly the stock page totals, the largest holdings, received dividends and unavailable market data without a provider', async () => {
    const { portfolioId: p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    const b = await asset(p, 'سهم ب', 'TSTB');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '50' });
    await tx(p, { type: 'buy', tradeDate: d(90), assetId: b, quantity: '10', unitPrice: '100' });
    await price(a, '60', d(5));
    await tx(p, { type: 'dividend', tradeDate: d(3), assetId: a, amount: '120', taxes: '12' });
    const second = (await ctx.post('/api/investments/portfolios', { name: 'الثانية', initialDate: d(30), initialCapital: '1000' })).body.data.portfolio.id;
    await tx(second, { type: 'buy', tradeDate: d(20), assetId: await asset(second, 'سهم ج'), quantity: '10', unitPrice: '10' });

    const w = (await ctx.get('/api/investments/dashboard')).body.data;
    const overview = (await ctx.get('/api/investments')).body.data;
    expect(w.totals).toEqual(overview.totals);
    expect(w.holdings.map((h: { name: string }) => h.name)).toEqual(['سهم أ', 'سهم ب', 'سهم ج']);
    expect(w.holdings[0]).toMatchObject({ portfolioId: p, marketValue: '6000.00', unrealized: '1000.00', priced: true, dayChange: null, price: { source: 'manual', date: d(5) } });
    expect(w.holdings[1]).toMatchObject({ priced: false, unrealized: null, price: null });
    expect(w.dividends).toMatchObject({ all: '108.00', last12m: '108.00' });
    expect(w.dividends.all).toBe(overview.totals.dividends);
    expect(w.prices).toMatchObject({ manual: 1, unpriced: 2, provider: 0, latestDate: d(5) });
    expect(w.indices[0]).toMatchObject({ id: 'EGX30', state: 'not_configured', last: null });
    expect(w.news).toMatchObject({ state: 'not_configured', articles: [] });
    expect(w.market.state).toBe('not_configured');
    expect(w.performance.map((r: { period: string }) => r.period)).toEqual(['1m', '3m', 'ytd', '1y']);
    expect(w.performanceExcluded).toBe(0);
  });

  it('every new endpoint needs a session, and another account sees none of these records', async () => {
    const { portfolioId: p } = await setup();
    const a = await asset(p, 'سهم أ');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '10', unitPrice: '50' });
    const div = (await ctx.post('/api/investments/dividends', { assetId: a, status: 'expected', perShare: '1', quantity: '10', paymentDate: d(1) })).body.data.dividendId;
    const note = (await ctx.post(`/api/investments/portfolios/${p}/journal`, { entryDate: d(1), kind: 'other', title: 'ملاحظة' })).body.data.entryId;
    const sc = (await ctx.post(`/api/investments/portfolios/${p}/scenarios`, { name: 's' })).body.data.scenarioId;
    const reads = [
      '/api/investments/dashboard',
      '/api/investments/news',
      '/api/investments/benchmarks',
      `/api/investments/portfolios/${p}/dividends`,
      `/api/investments/portfolios/${p}/journal`,
      `/api/investments/portfolios/${p}/scenarios`,
      `/api/investments/portfolios/${p}/rebalance`,
      `/api/investments/portfolios/${p}/analysis`,
      `/api/investments/portfolios/${p}/reinvestment`,
    ];
    for (const url of reads) expect((await ctx.request('GET', url, undefined, '')).status, url).toBe(401);
    expect((await ctx.request('POST', '/api/investments/dividends', { assetId: a, perShare: '1', quantity: '1', paymentDate: d(1) }, '')).status).toBe(401);

    const other = await ctx.registerUser('other.insights@example.com', '01055501234');
    const as = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => ctx.request(method, url, body, other.cookie);
    for (const url of reads.slice(3)) expect((await as('GET', url)).status, url).toBe(404);
    expect((await as('POST', '/api/investments/dividends', { assetId: a, perShare: '1', quantity: '1', paymentDate: d(1) })).status).toBe(404);
    expect((await as('PUT', `/api/investments/dividends/${div}`, { status: 'confirmed', perShare: '1', quantity: '10', paymentDate: d(1) })).status).toBe(404);
    expect((await as('POST', `/api/investments/dividends/${div}/receive`, { date: d(1) })).status).toBe(404);
    expect((await as('DELETE', `/api/investments/dividends/${div}`)).status).toBe(404);
    expect((await as('PUT', `/api/investments/journal/${note}`, { entryDate: d(1), kind: 'other', title: 'x' })).status).toBe(404);
    expect((await as('DELETE', `/api/investments/journal/${note}`)).status).toBe(404);
    expect((await as('PUT', `/api/investments/scenarios/${sc}`, { name: 'x' })).status).toBe(404);
    expect((await as('DELETE', `/api/investments/scenarios/${sc}`)).status).toBe(404);
    expect((await as('PUT', `/api/investments/portfolios/${p}/rebalance`, { targets: [] })).status).toBe(404);
    const theirs = (await as('GET', '/api/investments/dashboard')).body.data;
    expect(theirs.holdings).toEqual([]);
    expect(theirs.totals.portfolios).toBe(0);
    // Direct table access stays inside the account.
    expect((await ctx.rawDb.query('SELECT count(*)::int AS n FROM investment_dividends')).rows[0]).toMatchObject({ n: 1 });
    expect((await ctx.db.query('SELECT count(*)::int AS n FROM investment_journal_entries')).rows[0]).toMatchObject({ n: 1 });
  });
});
