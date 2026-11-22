/**
 * EGX follow-up: unassigned dividends (cash in now, linked to the stock once, later), T+N cash settlement (a display
 * split of the same cash), and the near-price and daily-move alerts.
 */
import { addDays, settlementDate, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

const ok = async (p: Promise<{ status: number; body: any }>, status = 201) => {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data;
};

async function portfolio(name = 'ثاندر') {
  const p = (await ok(ctx.post('/api/investments/portfolios', { name, initialDate: '2026-01-01', initialCapital: '50000' }))).portfolio.id;
  const a = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'مدينة مصر', symbol: 'MASR' }))).assetId;
  const tx = (body: Record<string, unknown>) => ok(ctx.post(`/api/investments/portfolios/${p}/transactions`, body));
  return { p, a, tx };
}

describe('unassigned dividends', () => {
  it('counts the cash at once and moves into the stock when linked, once', async () => {
    const { p, a, tx } = await portfolio();
    await tx({ type: 'buy', tradeDate: '2026-02-01', assetId: a, quantity: '1000', unitPrice: '4' });
    const before = await ok(ctx.get(`/api/investments/portfolios/${p}`), 200);
    const div = await tx({ type: 'dividend', tradeDate: '2026-06-02', amount: '220.86' });
    let d = await ok(ctx.get(`/api/investments/portfolios/${p}`), 200);
    expect(d.figures.cash).toBe((Number(before.figures.cash) + 220.86).toFixed(2));
    expect(d.figures.dividends).toBe('220.86');
    expect(d.holdings.find((h: { asset: { id: number } }) => h.asset.id === a).dividends).toBe('0.00');

    let view = await ok(ctx.get(`/api/investments/portfolios/${p}/dividends`), 200);
    expect(view.unassigned).toEqual([expect.objectContaining({ id: div.transactionId, net: '220.86' })]);
    expect(view.summary.received.net).toBe('220.86');
    expect(view.summary.unassigned.net).toBe('220.86');
    expect(view.figuresDividends).toBe('220.86');

    // Link it to its stock: the stock's dividends change, the cash and the portfolio's dividends do not.
    await ok(ctx.put(`/api/investments/transactions/${div.transactionId}/stock`, { assetId: a }), 200);
    d = await ok(ctx.get(`/api/investments/portfolios/${p}`), 200);
    expect(d.holdings.find((h: { asset: { id: number } }) => h.asset.id === a).dividends).toBe('220.86');
    expect(d.figures.dividends).toBe('220.86');
    expect(d.figures.cash).toBe((Number(before.figures.cash) + 220.86).toFixed(2));
    view = await ok(ctx.get(`/api/investments/portfolios/${p}/dividends`), 200);
    expect(view.unassigned).toEqual([]);
    expect(view.summary.byStock[0]).toMatchObject({ assetId: a });

    // Once only; never on another kind of transaction.
    expect((await ctx.put(`/api/investments/transactions/${div.transactionId}/stock`, { assetId: a })).status).toBe(422);
    const buy = await tx({ type: 'buy', tradeDate: '2026-07-01', assetId: a, quantity: '10', unitPrice: '4' });
    expect((await ctx.put(`/api/investments/transactions/${buy.transactionId}/stock`, { assetId: a })).status).toBe(422);
    // The database refuses it too, whatever the API does.
    await expect(ctx.db.query(`UPDATE investment_transactions SET asset_id = NULL WHERE id = $1`, [div.transactionId])).rejects.toThrow(/unassigned dividend/);
  });

  it('refuses a stock of another portfolio and another user’s dividend', async () => {
    const { tx } = await portfolio();
    const div = await tx({ type: 'dividend', tradeDate: '2026-06-02', amount: '100' });
    const other = await portfolio('محفظة أخرى');
    expect((await ctx.put(`/api/investments/transactions/${div.transactionId}/stock`, { assetId: other.a })).status).toBe(422);
    const stranger = await ctx.registerUser('div-other@example.com', '01099990011');
    expect((await ctx.request('PUT', `/api/investments/transactions/${div.transactionId}/stock`, { assetId: other.a }, stranger.cookie)).status).toBe(404);
  });
});

describe('cash settlement', () => {
  it('splits the same cash into available and still settling; T+0 has nothing pending', async () => {
    expect(settlementDate('2026-11-19', 2)).toBe('2026-11-23'); // Thursday + 2 business days skips Friday and Saturday
    expect(settlementDate('2026-11-22', 0)).toBe('2026-11-22');
    const { p, a, tx } = await portfolio();
    const now = today();
    await tx({ type: 'buy', tradeDate: addDays(now, -30), assetId: a, quantity: '1000', unitPrice: '4' });
    await tx({ type: 'sell', tradeDate: now, assetId: a, quantity: '500', unitPrice: '5' });
    let d = await ok(ctx.get(`/api/investments/portfolios/${p}`), 200);
    expect(d.portfolio.settlementDays).toBe(2);
    expect(d.settlement).toMatchObject({ days: 2, cash: d.figures.cash, pending: '2500.00', available: (Number(d.figures.cash) - 2500).toFixed(2) });
    expect(d.settlement.items[0]).toMatchObject({ tradeDate: now, settlesOn: settlementDate(now, 2), amount: '2500.00' });

    d = await ok(ctx.post(`/api/investments/portfolios/${p}/settlement-days`, { settlementDays: 0 }), 200);
    expect(d.settlement).toMatchObject({ days: 0, pending: '0.00', available: d.figures.cash, items: [] });
    expect((await ctx.post(`/api/investments/portfolios/${p}/settlement-days`, { settlementDays: 4 })).status).toBe(400);
  });
});

describe('near-price and daily-move alerts', () => {
  it('fire on a new price close to the level, or a big move from the previous close', async () => {
    const { a } = await portfolio();
    const now = today();
    await ok(ctx.put(`/api/investments/assets/${a}/price`, { priceDate: addDays(now, -1), price: '10' }), 200);
    const near = await ok(ctx.post('/api/investments/alerts', { assetId: a, condition: 'near_price', targetPrice: '9', changePercent: '3', note: 'وقف الخسارة' }));
    const move = await ok(ctx.post('/api/investments/alerts', { assetId: a, condition: 'day_move', changePercent: '5' }));
    expect((await ctx.post('/api/investments/alerts', { assetId: a, condition: 'near_price', changePercent: '3' })).status).toBe(400);
    expect((await ctx.post('/api/investments/alerts', { assetId: a, condition: 'day_move', changePercent: '100' })).status).toBe(400);
    const list = await ok(ctx.get('/api/investments/alerts'), 200);
    expect(list.find((x: { id: number }) => x.id === move.alertId)).toMatchObject({ condition: 'day_move', targetPrice: null, changePercent: '5.00' });

    // 9.20 today: within 3% of 9 (8.73–9.27) and −8% from yesterday's 10 — both fire, once each.
    await ok(ctx.put(`/api/investments/assets/${a}/price`, { priceDate: now, price: '9.2' }), 200);
    const after = await ok(ctx.get('/api/investments/alerts'), 200);
    for (const id of [near.alertId, move.alertId]) expect(after.find((x: { id: number }) => x.id === id).status).toBe('triggered');
    const n = await ctx.db.query<{ message: string }>(`SELECT message FROM notifications WHERE type = 'investment_price_alert' ORDER BY id`);
    expect(n.rows).toHaveLength(2);
    expect(n.rows.map((r) => r.message).join(' ')).toContain('وقف الخسارة');
  });
});

describe('stock-market event reminders', () => {
  it('remind of a rights issue’s last day, a coupon’s ex-date and a calendar event — once each', async () => {
    const { generateReminders } = await import('../src/services/reminders.service');
    const { p, a, tx } = await portfolio();
    const now = today();
    await tx({ type: 'buy', tradeDate: addDays(now, -100), assetId: a, quantity: '400', unitPrice: '5' });
    await ok(
      ctx.post('/api/investments/corporate-actions', { action: { actionType: 'rights', assetId: a, exDate: addDays(now, -40), recordDate: addDays(now, -39), ratioNew: '1', ratioBase: '4', eligibleQuantity: '400', subscriptionPrice: '1', subscriptionStart: addDays(now, -5), subscriptionEnd: addDays(now, 2) }, apply: false }),
    );
    await ok(ctx.post('/api/investments/dividends', { assetId: a, status: 'announced', perShare: '0.5', quantity: '400', exDate: addDays(now, 1), paymentDate: addDays(now, 20) }));
    await ok(ctx.post('/api/investments/calendar/events', { symbol: 'MASR', kind: 'agm', eventDate: now, title: 'الجمعية العامة العادية' }));
    await ok(ctx.post('/api/investments/calendar/events', { kind: 'earnings', eventDate: addDays(now, 10), title: 'بعيد' }));

    await generateReminders(ctx.rawDb, now, ctx.user.id);
    await generateReminders(ctx.rawDb, now, ctx.user.id);
    const n = await ctx.db.query<{ title: string; message: string; action_url: string }>(`SELECT title, message, action_url FROM notifications WHERE type = 'investment_event' ORDER BY title`);
    expect(n.rows.map((r) => r.title).sort()).toEqual(['آخر يوم للاكتتاب في حق أولوية مدينة مصر', 'جمعية عمومية عادية — MASR', 'كوبون مدينة مصر'].sort());
    expect(n.rows.find((r) => r.title.startsWith('كوبون'))!.message).toContain('غداً');
    expect(n.rows.find((r) => r.title.startsWith('آخر يوم'))!.action_url).toBe('/investments/actions');
    expect(p).toBeGreaterThan(0);
  });
});

describe('watchlist', () => {
  it('lists closed positions with the move since the sale, and watched stocks; held ones are not on it', async () => {
    const { p, a, tx } = await portfolio();
    const w = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'كيما', symbol: 'KIMA' }))).assetId;
    const held = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'التجاري الدولي', symbol: 'COMI' }))).assetId;
    await tx({ type: 'buy', tradeDate: '2026-02-01', assetId: a, quantity: '1000', unitPrice: '4' });
    await tx({ type: 'sell', tradeDate: '2026-03-01', assetId: a, quantity: '1000', unitPrice: '5' });
    await tx({ type: 'buy', tradeDate: '2026-02-01', assetId: held, quantity: '10', unitPrice: '80' });
    await ok(ctx.put(`/api/investments/assets/${a}/price`, { priceDate: '2026-10-01', price: '5.5' }), 200);
    await ok(ctx.put(`/api/investments/assets/${a}/price`, { priceDate: '2026-11-02', price: '6' }), 200);
    await ok(ctx.put(`/api/investments/assets/${a}/price`, { priceDate: '2026-11-03', price: '6.3' }), 200);
    const list = await ok(ctx.get('/api/investments/watchlist'), 200);
    expect(list.rows.map((r: { assetId: number }) => r.assetId).sort()).toEqual([a, w].sort());
    const closed = list.rows.find((r: { assetId: number }) => r.assetId === a);
    expect(closed).toMatchObject({ kind: 'closed', price: { price: '6.3000', date: '2026-11-03' }, dayChange: '5.00', monthChange: '14.55', lastSale: { date: '2026-03-01', price: '5.0000' }, sinceSale: '26.00' });
    expect(list.rows.find((r: { assetId: number }) => r.assetId === w)).toMatchObject({ kind: 'watched', price: null, lastSale: null, sinceSale: null });
  });
});

describe('period reports', () => {
  it('the year in one page: realized, dividends, fees and taxes, capital', async () => {
    const { p, a, tx } = await portfolio();
    await tx({ type: 'buy', tradeDate: '2026-01-20', assetId: a, quantity: '1000', unitPrice: '4', fees: '10' });
    await tx({ type: 'sell', tradeDate: '2026-03-01', assetId: a, quantity: '500', unitPrice: '5', fees: '6', taxes: '1' });
    await tx({ type: 'dividend', tradeDate: '2026-06-02', assetId: a, amount: '150', taxes: '15' });
    await tx({ type: 'dividend', tradeDate: '2026-07-02', amount: '40' });
    await tx({ type: 'fee', tradeDate: '2026-08-01', amount: '10' });
    await tx({ type: 'withdrawal', tradeDate: '2026-09-01', amount: '1000' });
    const r = await ok(ctx.get('/api/investments/annual-report?year=2026'), 200);
    // Realized: 2500 − 7 − 500 × (4010 / 1000) = 488.00
    expect(r.realized).toMatchObject({ sales: 1, net: '488.00', gains: '488.00', losses: '0.00' });
    expect(r.dividends).toMatchObject({ count: 2, gross: '190.00', taxes: '15.00', net: '175.00', unassigned: 1 });
    expect(r.costs).toMatchObject({ tradeFees: '16.00', tradeTaxes: '1.00', otherFees: '10.00', total: '27.00' });
    expect(r.capital).toMatchObject({ deposits: '50000.00', withdrawals: '1000.00' });
    expect(r.netResult).toBe('653.00');
    expect(r.stocks[0]).toMatchObject({ assetId: a, realized: '488.00', dividendsNet: '135.00' });
    expect(r.byMonth.map((m: { month: string }) => m.month)).toEqual(['2026-01', '2026-03', '2026-06', '2026-07', '2026-08']);
    // Nothing was recorded in 2025.
    const r25 = await ok(ctx.get('/api/investments/annual-report?year=2025'), 200);
    expect(r25.realized.sales).toBe(0);
    expect(p).toBeGreaterThan(0);
  });

  it('the monthly report: full for Pro, the headline only for a free account', async () => {
    const { p, a, tx } = await portfolio();
    await tx({ type: 'buy', tradeDate: '2026-09-10', assetId: a, quantity: '1000', unitPrice: '4' });
    await ok(ctx.put(`/api/investments/assets/${a}/price`, { priceDate: '2026-09-30', price: '4' }), 200);
    await tx({ type: 'sell', tradeDate: '2026-10-15', assetId: a, quantity: '200', unitPrice: '5' });
    await ok(ctx.put(`/api/investments/assets/${a}/price`, { priceDate: '2026-10-31', price: '4.5' }), 200);
    const free = await ok(ctx.get(`/api/investments/portfolios/${p}/monthly-report?month=2026-10`), 200);
    expect(free).toMatchObject({ locked: true, month: '2026-10' });
    expect(free.trades).toBeUndefined();
    await ctx.rawDb.query(`INSERT INTO user_plans (user_id, source, starts_at, ends_at) VALUES ($1, 'admin', now() - interval '1 day', now() + interval '30 days')`, [ctx.user.id]);
    const r = await ok(ctx.get(`/api/investments/portfolios/${p}/monthly-report?month=2026-10`), 200);
    expect(r).toMatchObject({ locked: false, month: '2026-10', from: '2026-10-01', to: '2026-10-31' });
    expect(r.twr).toBe(free.twr);
    expect(r.best).toMatchObject({ assetId: a });
    expect(r.trades).toEqual([expect.objectContaining({ type: 'sell', date: '2026-10-15', realized: '200.00' })]);
    expect((await ctx.get(`/api/investments/portfolios/${p}/monthly-report?month=2026-13`)).status).toBe(400);
  });
});
