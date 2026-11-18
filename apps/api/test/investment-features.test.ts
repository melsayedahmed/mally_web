/**
 * Stock page features end to end: price-chart history, the performance
 * summary (reconciled with every holding and sale), allocation and
 * concentration, transaction history integrity, and price alerts (checked
 * only on reliable prices recorded after arming, notified once per arming,
 * isolated per account). No wallet, income or expense is ever touched.
 */
import { PRICE_HISTORY_DAYS, addDays, priceChartWindow, today } from '@pfm/shared';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { MarketData, MarketDataProvider, ProviderQuote } from '../src/market-data/provider';
import { refreshMarketData } from '../src/market-data/refresh';
import { TEST_CRON_SECRET, type TestContext, balanceOf, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
afterEach(async () => ctx?.close());

const d = (days: number) => addDays(today(), -days);
const pause = () => new Promise((r) => setTimeout(r, 5));

async function setup(options: Parameters<typeof createTestContext>[0] = {}) {
  ctx = await createTestContext(options);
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
  return res.body.data;
};
const price = async (assetId: number, p: string, date: string) => {
  const res = await ctx.put(`/api/investments/assets/${assetId}/price`, { price: p, priceDate: date });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data;
};
const detail = async (id: number) => (await ctx.get(`/api/investments/portfolios/${id}`)).body.data;
const alertNotices = async (alertId?: number) =>
  (
    await ctx.rawDb.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM notifications WHERE type = 'investment_price_alert'${alertId ? ` AND (metadata->>'alertId')::int = ${Number(alertId)}` : ''}`,
    )
  ).rows[0]!.n;

// ---------------------------------------------------------------- summary, sales, allocation

describe('performance summary', () => {
  it('reconciles with every holding and sale: WAC with fees, partial sale, dividends, stand-alone costs, an unpriced holding', async () => {
    const { bank, portfolioId: p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    const b = await asset(p, 'سهم ب', 'TSTB');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '50', fees: '10' });
    await tx(p, { type: 'buy', tradeDate: d(90), assetId: a, quantity: '50', unitPrice: '60', fees: '5' });
    const sale = await tx(p, { type: 'sell', tradeDate: d(80), assetId: a, quantity: '60', unitPrice: '70', fees: '7' });
    await tx(p, { type: 'buy', tradeDate: d(70), assetId: b, quantity: '10', unitPrice: '100' });
    await tx(p, { type: 'fee', tradeDate: d(60), amount: '25' });
    await tx(p, { type: 'dividend', tradeDate: d(50), assetId: a, amount: '200', taxes: '20' });
    await price(a, '80', d(5));
    const x = await detail(p);
    const f = x.figures;

    // Weighted average cost includes purchase fees: (5,010 + 3,005) / 150; 60 sold → 3,206 of cost, 4,193 net proceeds.
    expect(x.sales).toEqual([{ transactionId: sale.transactionId, assetId: a, quantity: '60', averageCost: '53.4333', costOfSold: '3206.00', proceeds: '4193.00', realized: '987.00', provisional: false }]);
    const ha = x.holdings.find((h: { asset: { id: number } }) => h.asset.id === a);
    const hb = x.holdings.find((h: { asset: { id: number } }) => h.asset.id === b);
    expect(ha).toMatchObject({ quantity: '90', costBasis: '4809.00', marketValue: '7200.00', unrealized: '2391.00', realized: '987.00', priced: true });
    expect(hb).toMatchObject({ quantity: '10', costBasis: '1000.00', marketValue: '1000.00', unrealized: null, priced: false });
    expect(f).toMatchObject({
      cash: '15333.00',
      costBasis: '5809.00',
      holdingsValue: '8200.00',
      pricedHoldingsValue: '7200.00',
      unpricedCost: '1000.00',
      unrealized: '2391.00',
      realized: '987.00',
      dividends: '180.00',
      standaloneCosts: '25.00',
      value: '23533.00',
      netInvested: '20000.00',
      totalReturn: '3533.00',
      returnPercent: '17.67',
    });
    // value − net invested = realized + unrealized + dividends − stand-alone costs (nothing counted twice).
    const sum = (...v: string[]) => v.reduce((s, n) => s + Math.round(Number(n) * 100), 0);
    expect(sum(f.realized, f.unrealized, f.dividends) - sum(f.standaloneCosts)).toBe(sum(f.totalReturn));
    expect(sum(ha.costBasis, hb.costBasis)).toBe(sum(f.costBasis));
    // Today's change needs market quotes of the current session — manual prices never produce one.
    expect(x.dayChange).toMatchObject({ available: false, value: null, reason: 'manual_prices' });
    // Wallet untouched (stand-alone).
    expect(await balanceOf(ctx, bank)).toBe('50000.00');
  });

  it('allocation uses one market-value base, excludes and discloses unpriced holdings, and flags concentration by a configurable threshold', async () => {
    const { portfolioId: p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    const b = await asset(p, 'سهم ب', 'TSTB');
    const c = await asset(p, 'سهم ج', 'TSTC');
    await tx(p, { type: 'buy', tradeDate: d(30), assetId: a, quantity: '100', unitPrice: '60' });
    await tx(p, { type: 'buy', tradeDate: d(30), assetId: b, quantity: '100', unitPrice: '20' });
    await tx(p, { type: 'buy', tradeDate: d(30), assetId: c, quantity: '10', unitPrice: '100' });
    await price(a, '70', d(2));
    let al = (await price(b, '30', d(2))).allocation;
    // Cash 11,000 + A 7,000 + B 3,000 = 21,000; C (no price, cost 1,000) is left out of every percentage.
    expect(al).toMatchObject({ available: true, total: '21000.00', stocksValue: '10000.00', cash: '11000.00', stocksWeight: '47.62', cashWeight: '52.38', excludedCost: '1000.00', limit: '25.00', overLimit: 1 });
    expect(al.items).toEqual([
      expect.objectContaining({ assetId: a, value: '7000.00', weight: '33.33', weightOfStocks: '70.00', overLimit: true }),
      expect.objectContaining({ assetId: b, value: '3000.00', weight: '14.29', weightOfStocks: '30.00', overLimit: false }),
    ]);
    expect(al.excluded).toEqual([expect.objectContaining({ assetId: c, costBasis: '1000.00' })]);
    // 1 ÷ (0.7² + 0.3²) = 1.72 → behaves like 1.7 equal holdings.
    expect(al.effectiveHoldings).toBe('1.7');
    expect(al.top3Weight).toBe('47.62');

    // Pricing C updates the allocation at once.
    al = (await price(c, '100', d(1))).allocation;
    expect(al.excluded).toEqual([]);
    expect(al.items.map((i: { assetId: number }) => i.assetId)).toEqual([a, b, c]);

    // Threshold: validated (5–100) and saved per portfolio.
    expect((await ctx.post(`/api/investments/portfolios/${p}/concentration-limit`, { limit: '4' })).status).toBe(400);
    expect((await ctx.post(`/api/investments/portfolios/${p}/concentration-limit`, { limit: '150' })).status).toBe(400);
    const saved = await ctx.post(`/api/investments/portfolios/${p}/concentration-limit`, { limit: '40' });
    expect(saved.status).toBe(200);
    expect(saved.body.data.portfolio.concentrationLimit).toBe('40.00');
    expect(saved.body.data.allocation).toMatchObject({ limit: '40.00', overLimit: 0 });
  });
});

// ---------------------------------------------------------------- transaction history integrity

describe('transaction history', () => {
  it('edits and deletes are safe: replayed in full, refused when a later sale would oversell, retries never duplicate', async () => {
    const { portfolioId: p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    const buy = await tx(p, { type: 'buy', tradeDate: d(30), assetId: a, quantity: '100', unitPrice: '50' });
    const requestId = randomUUID();
    const sell = await tx(p, { type: 'sell', tradeDate: d(20), assetId: a, quantity: '80', unitPrice: '55', fees: '4', requestId });
    // The same request again: same transaction, no second sale.
    const again = await ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'sell', tradeDate: d(20), assetId: a, quantity: '80', unitPrice: '55', fees: '4', requestId });
    expect(again.status).toBe(200);
    expect(again.body.data.transactionId).toBe(sell.transactionId);

    // Deleting (reversing) the purchase would leave the sale without shares.
    const del = await ctx.post(`/api/investments/transactions/${buy.transactionId}/reverse`, { reason: 'خطأ' });
    expect(del.status).toBe(422);
    expect(del.body.error.rule).toBe('INSUFFICIENT_SHARES');
    // Editing the purchase down to 50 shares: refused for the same reason; nothing changed.
    const edit = await ctx.post(`/api/investments/transactions/${buy.transactionId}/correct`, {
      reason: 'الكمية',
      transaction: { type: 'buy', tradeDate: d(30), assetId: a, quantity: '50', unitPrice: '50' },
    });
    expect(edit.status).toBe(422);
    expect((await detail(p)).transactions.filter((t: { reversedAt: string | null }) => !t.reversedAt)).toHaveLength(3);

    // Editing the sale's price recalculates its realized result; the original stays on record as reversed.
    const fixed = await ctx.post(`/api/investments/transactions/${sell.transactionId}/correct`, {
      reason: 'سعر خاطئ',
      transaction: { type: 'sell', tradeDate: d(20), assetId: a, quantity: '80', unitPrice: '60', fees: '4' },
    });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(201);
    const x = fixed.body.data.portfolio;
    expect(x.sales).toEqual([expect.objectContaining({ transactionId: fixed.body.data.transactionId, costOfSold: '4000.00', proceeds: '4796.00', realized: '796.00' })]);
    expect(x.transactions.find((t: { id: number }) => t.id === sell.transactionId)).toMatchObject({ reversedAt: expect.any(String), reversalReason: 'سعر خاطئ' });
    // Deleting the corrected sale removes its result.
    const gone = await ctx.post(`/api/investments/transactions/${fixed.body.data.transactionId}/reverse`, { reason: 'إلغاء' });
    expect(gone.status).toBe(200);
    expect(gone.body.data.sales).toEqual([]);
    expect(gone.body.data.figures).toMatchObject({ realized: '0.00', costBasis: '5000.00' });
  });
});

// ---------------------------------------------------------------- price chart history

describe('price history', () => {
  it('returns recorded prices only (sorted, with source), your trades and average cost; empty when none; other accounts get 404', async () => {
    const { portfolioId: p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    const empty = (await ctx.get(`/api/investments/assets/${a}/price-history`)).body.data;
    expect(empty).toMatchObject({ assetId: a, valuedBy: 'manual', points: [], reference: [], trades: [], averageCost: null });
    await tx(p, { type: 'buy', tradeDate: d(40), assetId: a, quantity: '10', unitPrice: '50', fees: '1' });
    await price(a, '55', d(20));
    await price(a, '52.5', d(30));
    await price(a, '61', d(3));
    const h = (await ctx.get(`/api/investments/assets/${a}/price-history`)).body.data;
    expect(h.points.map((x: { date: string; price: string; source: string }) => [x.date, x.price, x.source])).toEqual([
      [d(30), '52.5000', 'manual'],
      [d(20), '55.0000', 'manual'],
      [d(3), '61.0000', 'manual'],
    ]);
    expect(h.trades).toEqual([expect.objectContaining({ date: d(40), type: 'buy', quantity: '10.0000', unitPrice: '50.0000' })]);
    expect(h.averageCost).toBe('50.1000');
    expect(h.market).toMatchObject({ state: 'not_configured' });
    const other = await ctx.registerUser('other.chart@example.com', testPhone());
    expect((await ctx.request('GET', `/api/investments/assets/${a}/price-history`, undefined, other.cookie)).status).toBe(404);
  });

  it('covers five years for the 3- and 5-year periods (with the price just before them); older prices are not sent', async () => {
    const { portfolioId: p } = await setup();
    const a = await asset(p, 'سهم طويل', 'TSTL');
    await tx(p, { type: 'buy', tradeDate: d(1500), assetId: a, quantity: '10', unitPrice: '20', fundFromNewCapital: true });
    await price(a, '15', d(PRICE_HISTORY_DAYS + 30)); // before the five years and the month before them: not sent
    await price(a, '18', d(1840)); // just before the five-year period: its change is measured from here
    await price(a, '25', d(1100)); // three years ago — older than the 400 days the chart used to get
    await price(a, '40', d(500));
    await price(a, '61', d(3));
    const h = (await ctx.get(`/api/investments/assets/${a}/price-history`)).body.data;
    expect(h.points.map((x: { date: string; price: string }) => [x.date, x.price])).toEqual([
      [d(1840), '18.0000'],
      [d(1100), '25.0000'],
      [d(500), '40.0000'],
      [d(3), '61.0000'],
    ]);
    expect(h.trades).toEqual([expect.objectContaining({ date: d(1500), type: 'buy' })]);
    // The shared period logic gives the five-year change from the price before the period, no invented point.
    expect(priceChartWindow(h.points, '5y', today())).toMatchObject({ available: true, baseline: { date: d(1840) }, last: { date: d(3) }, change: '43.0000' });
    expect(priceChartWindow(h.points, '3y', today())).toMatchObject({ available: true, baseline: { date: d(1100) }, change: '36.0000' });
  });
});

// ---------------------------------------------------------------- price alerts

describe('price alerts', () => {
  it('validates rules and never triggers on the price that existed before the alert', async () => {
    const { portfolioId: p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    await price(a, '100', d(1));
    const missing = await ctx.post('/api/investments/alerts', { assetId: a, condition: 'price_above' });
    expect(missing.status).toBe(400);
    expect(missing.body.error.fields.targetPrice).toBeTruthy();
    expect((await ctx.post('/api/investments/alerts', { assetId: a, condition: 'change_down', referencePrice: '100', changePercent: '100' })).status).toBe(400);
    expect((await ctx.post('/api/investments/alerts', { assetId: a, condition: 'price_above', targetPrice: '-5' })).status).toBe(400);
    expect((await ctx.post('/api/investments/alerts', { assetId: 999999, condition: 'price_above', targetPrice: '5' })).status).toBe(404);

    const res = await ctx.post('/api/investments/alerts', { assetId: a, condition: 'price_above', targetPrice: '90', note: 'هدف' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const alert = res.body.data.alerts[0];
    // The current price (recorded earlier) already meets it: shown, but it is not a trigger.
    expect(alert).toMatchObject({ status: 'active', targetPrice: '90.0000', meetsNow: true, triggeredAt: null, currentPrice: { price: '100.0000', source: 'manual', date: d(1) } });
    expect(await alertNotices()).toBe(0);
  });

  it('a later qualifying price triggers once and notifies once; re-arming allows the next trigger', async () => {
    const { bank, portfolioId: p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    await price(a, '80', d(2));
    const id = (await ctx.post('/api/investments/alerts', { assetId: a, condition: 'price_above', targetPrice: '90' })).body.data.alertId;
    await pause();
    await price(a, '89.99', d(1));
    expect((await ctx.get('/api/investments/alerts')).body.data[0]).toMatchObject({ status: 'active', triggeredAt: null, lastCheckedAt: expect.any(String) });
    await pause();
    await price(a, '90', d(0)); // equal to the target counts
    let list = (await ctx.get(`/api/investments/alerts?portfolioId=${p}`)).body.data;
    expect(list[0]).toMatchObject({ id, status: 'triggered', triggeredPrice: '90.0000', triggeredPriceDate: d(0), triggeredSource: 'manual', triggeredAt: expect.any(String) });
    expect(await alertNotices(id)).toBe(1);
    const notice = (await ctx.get('/api/notifications')).body.data.items.find((n: { type: string }) => n.type === 'investment_price_alert');
    expect(notice).toMatchObject({ category: 'financial', actionUrl: `/investments/${p}` });
    expect(notice.message).toContain('ليست لحظية');

    // Another qualifying price: no second trigger, no duplicate notification.
    await pause();
    await price(a, '95', d(0));
    list = (await ctx.get('/api/investments/alerts')).body.data;
    expect(list[0]).toMatchObject({ status: 'triggered', triggeredPrice: '90.0000' });
    expect(await alertNotices(id)).toBe(1);

    // Re-arming (enable) clears the trigger; only a price recorded afterwards counts.
    list = (await ctx.post(`/api/investments/alerts/${id}/enabled`, { enabled: true })).body.data;
    expect(list[0]).toMatchObject({ status: 'active', triggeredAt: null, meetsNow: true });
    await pause();
    await price(a, '96', d(0));
    expect((await ctx.get('/api/investments/alerts')).body.data[0]).toMatchObject({ status: 'triggered', triggeredPrice: '96.0000' });
    expect(await alertNotices(id)).toBe(2);
    expect(await balanceOf(ctx, bank)).toBe('50000.00');
  });

  it('below / percentage rules, watched stocks, disabled alerts, stale and back-dated prices', async () => {
    const { portfolioId: p } = await setup();
    const watched = await asset(p, 'سهم للمتابعة', 'TSTW'); // added, never bought
    await price(watched, '100', d(3));
    const below = (await ctx.post('/api/investments/alerts', { assetId: watched, condition: 'price_below', targetPrice: '95' })).body.data.alertId;
    const up = (await ctx.post('/api/investments/alerts', { assetId: watched, condition: 'change_up', referencePrice: '100', changePercent: '10' })).body.data.alertId;
    const down = (await ctx.post('/api/investments/alerts', { assetId: watched, condition: 'change_down', referencePrice: '100', changePercent: '7.5' })).body.data.alertId;
    const off = (await ctx.post('/api/investments/alerts', { assetId: watched, condition: 'price_below', targetPrice: '99' })).body.data.alertId;
    await ctx.post(`/api/investments/alerts/${off}/enabled`, { enabled: false });
    const byId = async () => new Map(((await ctx.get('/api/investments/alerts')).body.data as { id: number; status: string }[]).map((x) => [x.id, x]));
    expect((await byId()).get(up)).toMatchObject({ targetPrice: '110.0000', changePercent: '10.00', referencePrice: '100.0000' });
    expect((await byId()).get(down)).toMatchObject({ targetPrice: '92.5000' });

    // A back-dated price (older than the current one) is history, not a new current price.
    await pause();
    await price(watched, '50', d(10));
    // A stale current price (older than 30 days) never triggers.
    await price(watched, '40', d(60)); // also history
    let m = await byId();
    expect([...m.values()].every((x) => x.status !== 'triggered')).toBe(true);

    await price(watched, '92.5', d(0));
    m = await byId();
    expect(m.get(below)).toMatchObject({ status: 'triggered' });
    expect(m.get(down)).toMatchObject({ status: 'triggered' });
    expect(m.get(up)).toMatchObject({ status: 'active' });
    expect(m.get(off)).toMatchObject({ status: 'disabled', triggeredAt: null });
    await pause();
    await price(watched, '110', d(0));
    expect((await byId()).get(up)).toMatchObject({ status: 'triggered', triggeredPrice: '110.0000' });
    expect(await alertNotices()).toBe(3);
  });

  it('stale-only price: an alert created after a 40-day-old price is not triggered by it', async () => {
    const { portfolioId: p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    const id = (await ctx.post('/api/investments/alerts', { assetId: a, condition: 'price_above', targetPrice: '10' })).body.data.alertId;
    await pause();
    await price(a, '50', d(40)); // the only (so current) price, but stale
    expect((await ctx.get('/api/investments/alerts')).body.data[0]).toMatchObject({ id, status: 'active', currentPrice: { stale: true } });
    expect(await alertNotices()).toBe(0);
  });

  it('editing re-arms; deleting removes; the financial in-app preference off records the trigger without a notification', async () => {
    const { portfolioId: p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    const id = (await ctx.post('/api/investments/alerts', { assetId: a, condition: 'price_above', targetPrice: '50' })).body.data.alertId;
    await pause();
    await price(a, '60', d(0));
    expect((await ctx.get('/api/investments/alerts')).body.data[0]).toMatchObject({ status: 'triggered' });
    const edited = await ctx.put(`/api/investments/alerts/${id}`, { condition: 'price_below', targetPrice: '40' });
    expect(edited.status).toBe(200);
    expect(edited.body.data[0]).toMatchObject({ condition: 'price_below', targetPrice: '40.0000', status: 'active', triggeredAt: null });

    const prefs = (await ctx.get('/api/notifications/preferences')).body.data;
    expect((await ctx.put('/api/notifications/preferences', { ...prefs, inAppFinancial: false })).status).toBe(200);
    await pause();
    await price(a, '39', d(0));
    expect((await ctx.get('/api/investments/alerts')).body.data[0]).toMatchObject({ status: 'triggered', triggeredPrice: '39.0000' });
    expect(await alertNotices(id)).toBe(1); // only the first trigger's

    expect((await ctx.del(`/api/investments/alerts/${id}`)).status).toBe(204);
    expect((await ctx.get('/api/investments/alerts')).body.data).toEqual([]);
  });

  it('another account cannot see, change, delete or notify an alert, nor create one on your stock', async () => {
    const { portfolioId: p } = await setup();
    const a = await asset(p, 'سهم أ', 'TSTA');
    const id = (await ctx.post('/api/investments/alerts', { assetId: a, condition: 'price_above', targetPrice: '50' })).body.data.alertId;
    const other = await ctx.registerUser('other.alerts@example.com', testPhone());
    const as = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => ctx.request(method, url, body, other.cookie);
    expect((await as('GET', '/api/investments/alerts')).body.data).toEqual([]);
    expect((await as('PUT', `/api/investments/alerts/${id}`, { condition: 'price_above', targetPrice: '1' })).status).toBe(404);
    expect((await as('POST', `/api/investments/alerts/${id}/enabled`, { enabled: false })).status).toBe(404);
    expect((await as('DELETE', `/api/investments/alerts/${id}`)).status).toBe(404);
    expect((await as('POST', '/api/investments/alerts', { assetId: a, condition: 'price_above', targetPrice: '1' })).status).toBe(404);
    // The notification function only acts on the caller's own triggered alerts.
    const theirs = (await ctx.rawDb.query<{ id: number }>(`SELECT id FROM users WHERE email = 'other.alerts@example.com'`)).rows[0]!.id;
    await ctx.rawDb.query(`UPDATE investment_alerts SET triggered_at = now(), triggered_price = 60, triggered_price_date = current_date, triggered_source = 'manual' WHERE id = $1`, [id]);
    const forged = await ctx.rawDb.transaction(async (t) => {
      await t.query(`SELECT set_config('app.user_id', $1, true)`, [String(theirs)]);
      await t.exec('SET LOCAL ROLE pfm_app');
      return (await t.query<{ created: boolean }>(`SELECT notify_investment_alert($1, 'x', 'y') AS created`, [id])).rows[0]!.created;
    });
    expect(forged).toBe(false);
    expect(await alertNotices()).toBe(0);
    // The app role cannot insert notifications directly.
    await expect(ctx.db.query(`INSERT INTO notifications (category, type, title, message) VALUES ('financial', 'x', 'x', 'x')`)).rejects.toThrow(/permission denied/);
  });
});

// ---------------------------------------------------------------- provider quotes (mock, licensed)

function mockMarket() {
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
  const quote = (price: string, marketDate: string) => quotes.set('TSTP', { symbol: 'TSTP', price, currency: 'EGP', marketDate, marketTime: null, metadata: {} });
  return { market, quote };
}

describe('with a licensed provider (mock)', () => {
  it("today's change from two sessions; the daily job triggers alerts on refreshed quotes once; the chart shows provider data", async () => {
    const mock = mockMarket();
    const { portfolioId: p } = await setup({ marketData: mock.market });
    await refreshMarketData(ctx.rawDb, mock.market);
    const security = (await ctx.get('/api/investments/securities?q=TSTP')).body.data.results[0];
    const a = (await ctx.post(`/api/investments/portfolios/${p}/assets`, { securityId: security.id, priceSource: 'provider' })).body.data.assetId;
    await tx(p, { type: 'buy', tradeDate: d(10), assetId: a, quantity: '100', unitPrice: '70' });
    mock.quote('80', d(2));
    await refreshMarketData(ctx.rawDb, mock.market);
    expect((await detail(p)).dayChange).toMatchObject({ available: false, reason: 'missing_previous' });

    const id = (await ctx.post('/api/investments/alerts', { assetId: a, condition: 'price_above', targetPrice: '85' })).body.data.alertId;
    await pause();
    mock.quote('90', d(1));
    const daily = async () => (await ctx.app.inject({ method: 'GET', url: '/api/internal/daily-jobs', headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } })).json().data;
    expect((await daily()).alerts).toMatchObject({ users: 1, triggered: 1 });
    expect((await ctx.get('/api/investments/alerts')).body.data[0]).toMatchObject({ id, status: 'triggered', triggeredSource: 'provider', triggeredPrice: '90.0000', triggeredPriceDate: d(1) });
    expect((await daily()).alerts).toMatchObject({ triggered: 0 });
    expect(await alertNotices(id)).toBe(1);

    const x = await detail(p);
    // 100 shares × (90 − 80) between the last two sessions.
    expect(x.dayChange).toMatchObject({ available: true, value: '1000.00', percent: '12.50', date: d(1), previousDate: d(2) });
    const h = (await ctx.get(`/api/investments/assets/${a}/price-history`)).body.data;
    expect(h).toMatchObject({ valuedBy: 'provider', market: { state: 'active', dataType: 'end_of_day' } });
    expect(h.points.map((pt: { price: string; source: string; dataType: string }) => [pt.price, pt.source, pt.dataType])).toEqual([
      ['80.0000', 'provider', 'end_of_day'],
      ['90.0000', 'provider', 'end_of_day'],
    ]);
  });
});
