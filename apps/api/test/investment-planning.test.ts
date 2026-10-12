/**
 * Investment goals, the realized profit / loss report and concentration
 * alerts end to end: each goal type measured its own way (and re-measured
 * after price changes and corrections, never permanently completed unless
 * locked), realized results of partial sales with fees (reversals and
 * corrections included, dividends kept apart), CSV export equal to the
 * report, concentration with missing / stale prices and sectors, alerts
 * created once, acknowledged, reopened and resolved — per portfolio and per
 * account, and never touching a wallet.
 */
import { addDays, today } from '@pfm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let open: TestContext | null = null;
afterEach(async () => {
  const c = open;
  open = null;
  await c?.close();
});

const d = (days: number) => addDays(today(), -days);

async function setup(capital = '20000') {
  ctx = await createTestContext();
  open = ctx;
  const bank = await createWallet(ctx, 'البنك', '50000.00', '2025-01-01');
  const p = await portfolio('محفظة الاختبار', capital);
  return { bank, p };
}
async function portfolio(name: string, capital: string, days = 120) {
  const res = await ctx.post('/api/investments/portfolios', { name, initialDate: d(days), initialCapital: capital });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.portfolio.id as number;
}
const asset = async (p: number, name: string, extra: Record<string, unknown> = {}) => {
  const res = await ctx.post(`/api/investments/portfolios/${p}/assets`, { name, ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.assetId as number;
};
const tx = async (p: number, body: Record<string, unknown>) => {
  const res = await ctx.post(`/api/investments/portfolios/${p}/transactions`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.transactionId as number;
};
const price = async (a: number, value: string, date = d(1)) => {
  const res = await ctx.put(`/api/investments/assets/${a}/price`, { price: value, priceDate: date });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
const goals = async () => (await ctx.get('/api/investments/goals')).body.data as any[];
const goal = async (id: number) => (await goals()).find((g) => g.id === id);
const createGoal = async (body: Record<string, unknown>) => {
  const res = await ctx.post('/api/investments/goals', body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.goalId as number;
};
const action = (id: number, a: string) => ctx.post(`/api/investments/goals/${id}/action`, { action: a });
const realized = async (q = '') => (await ctx.get(`/api/investments/realized${q}`)).body.data;
const concentration = async (p: number) => {
  const res = await ctx.get(`/api/investments/portfolios/${p}/concentration`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data;
};
const notifications = async () =>
  (await ctx.rawDb.query<{ n: number }>(`SELECT count(*)::int AS n FROM notifications WHERE type = 'investment_concentration' AND user_id = $1`, [ctx.user.id])).rows[0]!.n;
const counts = async () => {
  const { rows } = await ctx.rawDb.query<{ t: number; m: number }>(`SELECT (SELECT count(*)::int FROM investment_transactions) AS t, (SELECT count(*)::int FROM wallet_movements) AS m`);
  return rows[0]!;
};

// ---------------------------------------------------------------- goals

describe('investment goals', () => {
  it('portfolio value: progress follows prices, completes and returns to active, lock / unlock, archive / restore, edit and delete', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم أ');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '50' });
    await price(a, '50');
    const id = await createGoal({ name: 'محفظة 25 ألف', goalType: 'portfolio_value', targetAmount: '25000', portfolioIds: [p], targetDate: addDays(today(), 30), notes: 'ملاحظة' });

    let g = await goal(id);
    expect(g).toMatchObject({ state: 'active', status: 'active', allPortfolios: false, portfolios: [{ id: p, name: 'محفظة الاختبار', archived: false }] });
    expect(g.progress).toMatchObject({ current: '20000.00', target: '25000.00', remaining: '5000.00', percent: '80.00', bar: 80, reached: false, daysLeft: 30 });

    // Locking before it is reached is refused.
    expect((await action(id, 'lock')).status).toBe(422);

    await price(a, '110'); // 15,000 cash + 11,000 shares
    g = await goal(id);
    expect(g.progress).toMatchObject({ current: '26000.00', remaining: '0.00', percent: '104.00', bar: 100, reached: true });
    expect(g.state).toBe('completed');
    expect(g.status).toBe('active');

    // Not permanent: a lower price makes it active again.
    await price(a, '60');
    g = await goal(id);
    expect(g.progress).toMatchObject({ current: '21000.00', reached: false });
    expect(g.state).toBe('active');

    // Locked as achieved: stays completed with the amount at the time.
    await price(a, '110');
    expect((await action(id, 'lock')).status).toBe(200);
    await price(a, '60');
    g = await goal(id);
    expect(g).toMatchObject({ status: 'locked', state: 'completed', lockedAmount: '26000.00' });
    expect(g.progress.current).toBe('21000.00');
    expect((await action(id, 'unlock')).status).toBe(200);
    expect((await goal(id)).state).toBe('active');

    // Archive / restore (a locked goal comes back locked).
    await price(a, '110');
    await action(id, 'lock');
    expect((await action(id, 'archive')).status).toBe(200);
    expect((await goal(id)).state).toBe('archived');
    expect((await action(id, 'archive')).status).toBe(422);
    expect((await action(id, 'restore')).status).toBe(200);
    expect((await goal(id)).status).toBe('locked');

    // Changing the target of a locked goal returns it to active; a name edit alone would not.
    const put = await ctx.put(`/api/investments/goals/${id}`, { name: 'محفظة 30 ألف', goalType: 'portfolio_value', targetAmount: '30000', portfolioIds: [p] });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    g = await goal(id);
    expect(g).toMatchObject({ name: 'محفظة 30 ألف', status: 'active', state: 'active', lockedAmount: null });
    expect(g.progress.percent).toBe('86.67');

    expect((await ctx.del(`/api/investments/goals/${id}`)).status).toBe(204);
    expect(await goals()).toEqual([]);
  });

  it('validation: each goal type needs what it measures', async () => {
    const { p } = await setup();
    const bad = [
      { name: 'x', goalType: 'portfolio_value', targetAmount: '1000' },
      { name: 'x', goalType: 'portfolio_value', targetAmount: '1000', portfolioIds: [p, p + 1] },
      { name: 'x', goalType: 'dividend_income', targetAmount: '1000' },
      { name: 'x', goalType: 'dividend_income', targetAmount: '1000', dividendPeriod: 'since_start' },
      { name: 'x', goalType: 'combined_value', targetAmount: '0' },
      { name: '', goalType: 'combined_value', targetAmount: '100' },
      { name: 'x', goalType: 'other', targetAmount: '100' },
    ];
    for (const body of bad) expect((await ctx.post('/api/investments/goals', body)).status, JSON.stringify(body)).toBe(400);
    // A portfolio id that is not the user's is not found.
    expect((await ctx.post('/api/investments/goals', { name: 'x', goalType: 'portfolio_value', targetAmount: '100', portfolioIds: [p + 999] })).status).toBe(422);
  });

  it('combined value, realized profit and dividend income are measured separately; corrections and reversals re-measure them; portfolios stay independent', async () => {
    const { bank, p } = await setup();
    const q = await portfolio('محفظة ثانية', '5000', 60);
    const a = await asset(p, 'سهم أ');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '50' });
    await price(a, '60');
    const before = { wallet: await balanceOf(ctx, bank), ...(await counts()) };

    const value = await createGoal({ name: 'قيمة أ', goalType: 'portfolio_value', targetAmount: '30000', portfolioIds: [p] });
    const combined = await createGoal({ name: 'كل المحافظ', goalType: 'combined_value', targetAmount: '30000' });
    const onlyQ = await createGoal({ name: 'الثانية فقط', goalType: 'combined_value', targetAmount: '10000', portfolioIds: [q] });
    const profit = await createGoal({ name: 'ربح محقق', goalType: 'realized_profit', targetAmount: '2000', portfolioIds: [p] });
    const income = await createGoal({ name: 'دخل شهري', goalType: 'dividend_income', targetAmount: '100', dividendPeriod: 'monthly_average' });
    const since = await createGoal({ name: 'توزيعات من تاريخ', goalType: 'dividend_income', targetAmount: '100', dividendPeriod: 'since_start', startDate: d(20) });
    // Goals are definitions only: no transaction, no wallet movement.
    expect({ wallet: await balanceOf(ctx, bank), ...(await counts()) }).toEqual(before);

    expect((await goal(value)).progress.current).toBe('21000.00');
    expect((await goal(combined)).progress.current).toBe('26000.00');
    expect(await goal(combined)).toMatchObject({ allPortfolios: true, portfolios: [] });
    expect((await goal(onlyQ)).progress.current).toBe('5000.00');
    expect((await goal(profit)).progress.current).toBe('0.00');
    expect((await goal(profit)).caveats).toContain('لا توجد عمليات بيع في النطاق بعد.');

    // A sale: realized = proceeds − weighted-average cost of the shares sold; the value goal is unchanged by the sale itself at that price.
    const sale = await tx(p, { type: 'sell', tradeDate: d(10), assetId: a, quantity: '50', unitPrice: '70', fees: '10', taxes: '5' });
    let g = await goal(profit);
    expect(g.progress).toMatchObject({ current: '985.00', percent: '49.25' }); // 3,500 − 15 − 2,500
    expect((await goal(onlyQ)).progress.current).toBe('5000.00');

    // A correction re-measures; a reversal removes the sale.
    const fixed = await ctx.post(`/api/investments/transactions/${sale}/correct`, { reason: 'سعر خاطئ', transaction: { type: 'sell', tradeDate: d(10), assetId: a, quantity: '50', unitPrice: '60' } });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(201);
    expect((await goal(profit)).progress.current).toBe('500.00');
    expect((await ctx.post(`/api/investments/transactions/${fixed.body.data.transactionId}/reverse`, { reason: 'إلغاء' })).status).toBe(200);
    expect((await goal(profit)).progress.current).toBe('0.00');

    // Dividends: only received ones, net; the monthly average is the last 12 months ÷ 12.
    await ctx.post('/api/investments/dividends', { assetId: a, status: 'expected', perShare: '50', quantity: '100', paymentDate: addDays(today(), 10) });
    expect((await goal(income)).progress.current).toBe('0.00');
    await tx(p, { type: 'dividend', tradeDate: d(30), assetId: a, amount: '1300', taxes: '100' });
    g = await goal(income);
    expect(g.progress).toMatchObject({ current: '100.00', reached: true });
    expect(g.state).toBe('completed');
    expect((await goal(since)).progress.current).toBe('0.00'); // received before its start date
    // Dividends are not sale profit.
    expect((await goal(profit)).progress.current).toBe('0.00');
  });
});

// ---------------------------------------------------------------- realized report

describe('realized profit / loss report', () => {
  it('partial sales with fees, totals by portfolio / stock / month / year, filters, reversals, corrections, dividends apart, CSV equal to the report — no wallet effect', async () => {
    const { bank, p } = await setup();
    const a = await asset(p, 'سهم أ', { symbol: 'TSTA' });
    const b = await asset(p, 'سهم ب');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '50', fees: '10', taxes: '5' });
    await tx(p, { type: 'buy', tradeDate: d(90), assetId: a, quantity: '100', unitPrice: '60' });
    await tx(p, { type: 'buy', tradeDate: d(80), assetId: b, quantity: '10', unitPrice: '100' });
    const saleA = await tx(p, { type: 'sell', tradeDate: d(60), assetId: a, quantity: '50', unitPrice: '70', fees: '7', taxes: '3' });
    const saleB = await tx(p, { type: 'sell', tradeDate: d(50), assetId: b, quantity: '10', unitPrice: '80', fees: '2' });
    await tx(p, { type: 'dividend', tradeDate: d(40), assetId: a, amount: '100', taxes: '10' });
    await price(a, '90');
    const before = { wallet: await balanceOf(ctx, bank), ...(await counts()) };

    let r = await realized();
    expect(r.rows).toHaveLength(2);
    const rowA = r.rows.find((x: any) => x.transactionId === saleA);
    // Average cost (5,015 + 6,000) ÷ 200 shares; 50 sold.
    expect(rowA).toMatchObject({ assetName: 'سهم أ', symbol: 'TSTA', symbolVerified: false, quantity: '50', unitPrice: '70.0000', gross: '3500.00', fees: '7.00', taxes: '3.00', proceeds: '3490.00', costOfSold: '2753.75', realized: '736.25', returnPercent: '26.74' });
    expect(r.rows.find((x: any) => x.transactionId === saleB)).toMatchObject({ costOfSold: '1000.00', proceeds: '798.00', realized: '-202.00', returnPercent: '-20.20' });
    expect(r.summary.totals).toMatchObject({ sales: 2, profit: '736.25', loss: '202.00', net: '534.25', gross: '4300.00', fees: '9.00', taxes: '3.00', costOfSold: '3753.75' });
    // Never gross proceeds, never unrealized, never dividends.
    expect(r.summary.totals.net).not.toBe(r.summary.totals.gross);
    expect(r.dividends).toMatchObject({ count: 1, gross: '100.00', taxes: '10.00', net: '90.00' });
    expect(r.summary.byPortfolio).toEqual([expect.objectContaining({ label: 'محفظة الاختبار', net: '534.25' })]);
    expect(r.summary.byStock.map((s: any) => [s.label, s.net])).toEqual([
      ['سهم أ', '736.25'],
      ['سهم ب', '-202.00'],
    ]);
    expect(r.summary.byYear.reduce((n: number, y: any) => n + y.sales, 0)).toBe(2);
    expect(r.summary.byMonth.reduce((n: number, m: any) => n + m.sales, 0)).toBe(2);
    // The engine's figure on the portfolio page is the same.
    expect((await ctx.get(`/api/investments/portfolios/${p}`)).body.data.figures.realized).toBe('534.25');

    // Filters.
    expect((await realized('?result=loss')).rows.map((x: any) => x.transactionId)).toEqual([saleB]);
    expect((await realized('?result=profit')).summary.totals).toMatchObject({ net: '736.25', loss: '0.00' });
    expect((await realized(`?assetId=${a}`)).rows.map((x: any) => x.transactionId)).toEqual([saleA]);
    expect((await realized(`?from=${d(55)}`)).rows.map((x: any) => x.transactionId)).toEqual([saleB]);
    expect((await realized(`?to=${d(55)}`)).dividends.count).toBe(0);
    expect((await realized(`?portfolioId=${p + 999}`)).rows).toEqual([]);
    expect((await ctx.get(`/api/investments/realized?from=${d(10)}&to=${d(20)}`)).status).toBe(400);

    // CSV = the rows and totals of the same filters.
    const csv = await ctx.inject({ method: 'GET', url: '/api/investments/realized/export.csv?result=all' });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toContain('realized-profit-loss');
    const lines = csv.body.split('\r\n');
    expect(lines.filter((l) => l.includes('سهم أ') || l.includes('سهم ب'))).toHaveLength(2);
    expect(csv.body).toContain('736.25');
    expect(csv.body).toContain('-202.00');
    expect(lines.find((l) => l.startsWith('صافي الربح/الخسارة المحققة'))).toBe('صافي الربح/الخسارة المحققة,534.25');
    const lossCsv = (await ctx.inject({ method: 'GET', url: '/api/investments/realized/export.csv?result=loss' })).body;
    expect(lossCsv).not.toContain('736.25');
    expect(lossCsv.split('\r\n').find((l) => l.startsWith('صافي الربح/الخسارة المحققة'))).toBe('صافي الربح/الخسارة المحققة,-202.00');

    // Reports never write.
    expect({ wallet: await balanceOf(ctx, bank), ...(await counts()) }).toEqual(before);

    // A reversed sale leaves the report; a corrected one appears as corrected.
    await ctx.post(`/api/investments/transactions/${saleB}/reverse`, { reason: 'خطأ' });
    const corrected = await ctx.post(`/api/investments/transactions/${saleA}/correct`, { reason: 'كمية', transaction: { type: 'sell', tradeDate: d(60), assetId: a, quantity: '40', unitPrice: '70', fees: '7', taxes: '3' } });
    expect(corrected.status, JSON.stringify(corrected.body)).toBe(201);
    r = await realized();
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ transactionId: corrected.body.data.transactionId, quantity: '40', proceeds: '2790.00', costOfSold: '2203.00', realized: '587.00' });
    expect(r.summary.totals).toMatchObject({ profit: '587.00', loss: '0.00', net: '587.00' });
    // The audit trail keeps both originals.
    const kept = await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_transactions WHERE id = ANY($1) AND reversed_at IS NOT NULL', [[saleA, saleB]]);
    expect(kept.rows[0]!.n).toBe(2);
  });
});

// ---------------------------------------------------------------- concentration

describe('concentration', () => {
  it('weights on one base, missing and stale prices disclosed, sectors from your classification, thresholds configurable', async () => {
    const { p } = await setup('10000');
    const a = await asset(p, 'سهم أ', { sector: 'بنوك' });
    const b = await asset(p, 'سهم ب', { sector: '  بنوك ' });
    const c = await asset(p, 'سهم ج', { sector: 'عقارات' });
    const e = await asset(p, 'سهم د');
    await tx(p, { type: 'buy', tradeDate: d(90), assetId: a, quantity: '40', unitPrice: '100' });
    await tx(p, { type: 'buy', tradeDate: d(90), assetId: b, quantity: '20', unitPrice: '100' });
    await tx(p, { type: 'buy', tradeDate: d(90), assetId: c, quantity: '10', unitPrice: '100' }); // never priced
    await tx(p, { type: 'buy', tradeDate: d(90), assetId: e, quantity: '5', unitPrice: '100' });
    await price(a, '100');
    await price(b, '100', d(40)); // manual price older than 30 days: stale
    await price(e, '100');

    const v = await concentration(p);
    const r = v.report;
    // Base = priced holdings (4,000 + 2,000 + 500) + cash (2,500) = 9,000.
    expect(r).toMatchObject({ base: 'priced_holdings_and_cash', total: '9000.00', stocksValue: '6500.00', cash: '2500.00', top5Weight: '72.22', complete: false, sectorsComplete: false });
    expect(r.items.map((i: any) => [i.name, i.weight, i.level])).toEqual([
      ['سهم أ', '44.44', 'high'],
      ['سهم ب', '22.22', null],
      ['سهم د', '5.56', null],
    ]);
    expect(r.largest).toMatchObject({ name: 'سهم أ', weight: '44.44' });
    expect(r.sectors).toEqual([expect.objectContaining({ label: 'بنوك', value: '6000.00', weight: '66.67', holdings: 2, level: 'warning' })]);
    expect(r.unclassified).toMatchObject({ holdings: 1, value: '500.00', weight: '5.56' });
    expect(r.unpriced).toMatchObject({ holdings: 1, cost: '1000.00', names: ['سهم ج'] });
    expect(r.stale).toMatchObject({ holdings: 1, value: '2000.00' });
    expect(r.unreliableWeight).toBe('30.00'); // (2,000 stale + 1,000 unpriced at cost) ÷ 10,000
    expect(r.breaches.map((x: any) => [x.scope, x.label, x.level, x.threshold, x.stale])).toEqual([
      ['stock', 'سهم أ', 'high', '40.00', false],
      ['sector', 'بنوك', 'warning', '50.00', true],
    ]);
    // The portfolio page has the same report.
    expect((await ctx.get(`/api/investments/portfolios/${p}`)).body.data.concentration).toEqual(r);

    // Thresholds: validated, saved, applied.
    expect((await ctx.put(`/api/investments/portfolios/${p}/concentration-settings`, { stockWarning: '40', stockHigh: '30', sectorWarning: '50' })).status).toBe(400);
    expect((await ctx.put(`/api/investments/portfolios/${p}/concentration-settings`, { stockWarning: '4', stockHigh: '30', sectorWarning: '50' })).status).toBe(400);
    const saved = await ctx.put(`/api/investments/portfolios/${p}/concentration-settings`, { stockWarning: '20', stockHigh: '50', sectorWarning: '70' });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.data.report.settings).toEqual({ stockWarning: '20.00', stockHigh: '50.00', sectorWarning: '70.00' });
    expect(saved.body.data.report.items.map((i: any) => i.level)).toEqual(['warning', 'warning', null]);
    expect(saved.body.data.report.sectors[0].level).toBeNull();
  });

  it('alerts: created once (no duplicates on refresh), acknowledged, reopened on a material change, resolved and reactivated; per portfolio', async () => {
    const { bank, p } = await setup('10000');
    const q = await portfolio('محفظة نقدية', '1000');
    const a = await asset(p, 'سهم أ', { sector: 'بنوك' });
    const b = await asset(p, 'سهم ب', { sector: 'بنوك' });
    await tx(p, { type: 'buy', tradeDate: d(90), assetId: a, quantity: '40', unitPrice: '100' });
    await tx(p, { type: 'buy', tradeDate: d(90), assetId: b, quantity: '20', unitPrice: '100' });
    await price(a, '100');
    await price(b, '100');
    // A high threshold well above the warning one, so small moves stay at the same level.
    const settings = (stockWarning: string, stockHigh: string, sectorWarning: string) => ctx.put(`/api/investments/portfolios/${p}/concentration-settings`, { stockWarning, stockHigh, sectorWarning });
    expect((await settings('25', '60', '50')).status).toBe(200);
    const walletBefore = await balanceOf(ctx, bank);
    const txBefore = (await counts()).t;

    let v = await concentration(p);
    expect(v.checked).toBe(true);
    expect(v.alerts.map((x: any) => [x.scope, x.label, x.level, x.state, x.weight, x.threshold])).toEqual([
      ['sector', 'بنوك', 'warning', 'open', '60.00', '50.00'],
      ['stock', 'سهم أ', 'warning', 'open', '40.00', '25.00'],
    ]);
    const stockAlert = v.alerts.find((x: any) => x.scope === 'stock');
    expect(stockAlert.message).toBe('سهم «سهم أ» يمثل 40.00% من محفظة «محفظة الاختبار»، متجاوزاً حد التركّز الذي حددته (25.00%).');
    expect(stockAlert).toMatchObject({ portfolioId: p, portfolioName: 'محفظة الاختبار', priceDate: d(1), stale: false, complete: true });
    expect(await notifications()).toBe(2);
    const n = (await ctx.rawDb.query<{ title: string; message: string; action_url: string }>(`SELECT title, message, action_url FROM notifications WHERE type = 'investment_concentration' ORDER BY id LIMIT 1`)).rows[0]!;
    expect(n.action_url).toBe(`/investments/${p}`);
    expect(n.message).toContain('وليس حكماً على السهم أو توصية');

    // Refreshing changes nothing that notifies.
    await concentration(p);
    await concentration(p);
    expect(await notifications()).toBe(2);
    expect((await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_concentration_alerts')).rows[0]!.n).toBe(2);

    // Acknowledge: stays quiet while the share moves a little.
    const ack = await ctx.post(`/api/investments/concentration-alerts/${stockAlert.id}/acknowledge`, {});
    expect(ack.status, JSON.stringify(ack.body)).toBe(200);
    expect(ack.body.data.alerts.find((x: any) => x.id === stockAlert.id).state).toBe('acknowledged');
    expect((await ctx.post(`/api/investments/concentration-alerts/${stockAlert.id}/acknowledge`, {})).status).toBe(422);
    await price(a, '105'); // 4,200 ÷ 10,200 = 41.18% (+1.18)
    v = await concentration(p);
    expect(v.alerts.find((x: any) => x.id === stockAlert.id)).toMatchObject({ state: 'acknowledged', weight: '41.18' });
    expect(await notifications()).toBe(2);

    // A material increase (≥ 5 points since acknowledged) reopens it once.
    await price(a, '125'); // 5,000 ÷ 11,000 = 45.45% (+5.45 since acknowledged)
    v = await concentration(p);
    expect(v.alerts.find((x: any) => x.id === stockAlert.id)).toMatchObject({ state: 'open', level: 'warning', weight: '45.45', threshold: '25.00' });
    expect(await notifications()).toBe(3);
    await concentration(p);
    expect(await notifications()).toBe(3);

    // A higher level reopens an open alert as a new episode (notified once).
    await settings('25', '45', '50');
    v = await concentration(p);
    expect(v.alerts.find((x: any) => x.id === stockAlert.id)).toMatchObject({ state: 'open', level: 'high', threshold: '45.00' });
    expect(await notifications()).toBe(4);
    await concentration(p);
    expect(await notifications()).toBe(4);

    // Below the thresholds: resolved. Over again: reactivated and notified.
    await settings('60', '70', '90');
    v = await concentration(p);
    expect(v.alerts.map((x: any) => x.state)).toEqual(['resolved', 'resolved']);
    await settings('25', '60', '50');
    v = await concentration(p);
    expect(v.alerts.map((x: any) => x.state)).toEqual(['open', 'open']);
    expect(await notifications()).toBe(6);

    // Another portfolio has its own (none here); an archived portfolio is not checked.
    expect((await concentration(q)).alerts).toEqual([]);
    await ctx.post(`/api/investments/portfolios/${q}/status`, { status: 'archived' });
    expect((await concentration(q)).checked).toBe(false);

    // Nothing here moved money or recorded a transaction (only the price records above).
    expect(await balanceOf(ctx, bank)).toBe(walletBefore);
    expect((await counts()).t).toBe(txBefore);

    // The "financial" in-app preference is respected.
    await ctx.rawDb.query('INSERT INTO notification_preferences (user_id, in_app_financial) VALUES ($1, false) ON CONFLICT (user_id) DO UPDATE SET in_app_financial = false', [ctx.user.id]);
    await settings('60', '70', '90');
    await concentration(p);
    await settings('25', '60', '50');
    await concentration(p);
    expect(await notifications()).toBe(6);
  });
});

// ---------------------------------------------------------------- access

describe('access', () => {
  it('every endpoint needs a session; another account cannot read or change these records', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم أ');
    await tx(p, { type: 'buy', tradeDate: d(90), assetId: a, quantity: '100', unitPrice: '100' });
    await tx(p, { type: 'sell', tradeDate: d(50), assetId: a, quantity: '10', unitPrice: '120' });
    await price(a, '100');
    const g = await createGoal({ name: 'هدف', goalType: 'portfolio_value', targetAmount: '30000', portfolioIds: [p] });
    const alert = (await concentration(p)).alerts[0];
    expect(alert).toBeTruthy();

    const reads = ['/api/investments/goals', '/api/investments/realized', '/api/investments/realized/export.csv', `/api/investments/portfolios/${p}/concentration`];
    for (const url of reads) expect((await ctx.request('GET', url, undefined, '')).status, url).toBe(401);
    expect((await ctx.request('POST', '/api/investments/goals', { name: 'x', goalType: 'combined_value', targetAmount: '1' }, '')).status).toBe(401);

    const other = await ctx.registerUser('other.planning@example.com', '01055507777');
    const as = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => ctx.request(method, url, body, other.cookie);
    expect((await as('GET', '/api/investments/goals')).body.data).toEqual([]);
    const theirReport = (await as('GET', '/api/investments/realized')).body.data;
    expect(theirReport.rows).toEqual([]);
    expect(theirReport.portfolios).toEqual([]);
    const theirCsv = await as('GET', '/api/investments/realized/export.csv');
    expect(String((theirCsv as any).body ?? '')).not.toContain('سهم أ');
    expect((await as('GET', `/api/investments/portfolios/${p}/concentration`)).status).toBe(404);
    expect((await as('PUT', `/api/investments/portfolios/${p}/concentration-settings`, { stockWarning: '30', stockHigh: '40', sectorWarning: '50' })).status).toBe(404);
    expect((await as('POST', `/api/investments/concentration-alerts/${alert.id}/acknowledge`, {})).status).toBe(404);
    expect((await as('PUT', `/api/investments/goals/${g}`, { name: 'x', goalType: 'combined_value', targetAmount: '1' })).status).toBe(404);
    expect((await as('POST', `/api/investments/goals/${g}/action`, { action: 'archive' })).status).toBe(404);
    expect((await as('DELETE', `/api/investments/goals/${g}`)).status).toBe(404);
    // Their goal cannot point at this account's portfolio.
    expect((await as('POST', '/api/investments/goals', { name: 'x', goalType: 'portfolio_value', targetAmount: '1', portfolioIds: [p] })).status).toBe(422);
    // Nothing of ours changed.
    expect((await goal(g)).status).toBe('active');
    expect((await concentration(p)).report.settings.stockWarning).toBe('25.00');
  });
});
