/**
 * Pending orders (migration 0128): record, follow against the current price, one "near your target" notification
 * per arming (re-armed by a new target or threshold), status changes with the purchase / sale linked, expiry, and
 * isolation. Also the migration itself: fees the Thndr import recorded from Thndr's own labels get their category,
 * nothing else changes. Illustrative data only (TST* symbols, round numbers).
 */
import { addDays, today } from '@pfm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { runMigrations } from '../src/db/migrate';
import { TEST_PASSWORD, type TestContext, createTestContext, openTestDatabase, schemaBefore, testPhone } from './helpers';

let ctx: TestContext;
let open: TestContext | null = null;
afterEach(async () => {
  await open?.close();
  open = null;
});

const d = (days: number) => addDays(today(), -days);
const ok = async (p: Promise<{ status: number; body: any }>, status = 200) => {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data;
};
async function setup() {
  ctx = await createTestContext();
  open = ctx;
  const p = (await ok(ctx.post('/api/investments/portfolios', { name: 'محفظة الأوامر', initialDate: d(60), initialCapital: '50000' }), 201)).portfolio.id as number;
  const a = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'سهم TSTO', symbol: 'TSTO' }), 201)).assetId as number;
  return { p, a };
}
const price = (a: number, value: string, date = today()) => ok(ctx.put(`/api/investments/assets/${a}/price`, { price: value, priceDate: date }));
const notifications = async () =>
  (await ctx.rawDb.query<{ title: string; message: string; dedupe_key: string }>("SELECT title, message, dedupe_key FROM notifications WHERE type = 'investment_pending_order' ORDER BY id")).rows;

describe('pending orders', () => {
  it('records an order, shows its distance from the current price, and refuses bad input', async () => {
    const { p, a } = await setup();
    await price(a, '10.50', d(1));
    const created = await ok(ctx.post(`/api/investments/portfolios/${p}/pending-orders`, { assetId: a, side: 'buy', quantity: '100', targetPrice: '10', orderDate: d(1), alertPercent: '2' }), 201);
    expect(created.orders).toHaveLength(1);
    expect(created.orders[0]).toMatchObject({ side: 'buy', quantity: '100', targetPrice: '10', status: 'pending', distancePercent: '5.00', near: false, value: '1000.00', current: { price: '10.5000' } });
    // The same request again returns the first order.
    const rid = crypto.randomUUID();
    const one = await ok(ctx.post(`/api/investments/portfolios/${p}/pending-orders`, { assetId: a, side: 'sell', quantity: '5', targetPrice: '12', orderDate: d(1), requestId: rid }), 201);
    const two = await ok(ctx.post(`/api/investments/portfolios/${p}/pending-orders`, { assetId: a, side: 'sell', quantity: '5', targetPrice: '12', orderDate: d(1), requestId: rid }), 201);
    expect(two.orderId).toBe(one.orderId);
    expect(two.orders).toHaveLength(2);

    expect((await ctx.post(`/api/investments/portfolios/${p}/pending-orders`, { assetId: a, side: 'buy', quantity: '1', targetPrice: '10', orderDate: addDays(today(), 1) })).status).toBe(422);
    expect((await ctx.post(`/api/investments/portfolios/${p}/pending-orders`, { assetId: a, side: 'buy', quantity: '1', targetPrice: '10', orderDate: d(2), expiresOn: d(3) })).status).toBe(400);
    expect((await ctx.post(`/api/investments/portfolios/${p}/pending-orders`, { assetId: a, side: 'hold', quantity: '1', targetPrice: '10', orderDate: d(2) })).status).toBe(400);
    const p2 = (await ok(ctx.post('/api/investments/portfolios', { name: 'أخرى', initialDate: d(60) }), 201)).portfolio.id;
    expect((await ctx.post(`/api/investments/portfolios/${p2}/pending-orders`, { assetId: a, side: 'buy', quantity: '1', targetPrice: '10', orderDate: d(2) })).status).toBe(422);
  });

  it('notifies once when a new price comes near the target; a new target re-arms it; a price away from it stays quiet', async () => {
    const { p, a } = await setup();
    await price(a, '10.10', d(2));
    // Already near when created: no notification until a price is recorded after it.
    const { orderId } = await ok(ctx.post(`/api/investments/portfolios/${p}/pending-orders`, { assetId: a, side: 'buy', quantity: '100', targetPrice: '10', orderDate: d(2), alertPercent: '2' }), 201);
    expect(await notifications()).toEqual([]);
    await price(a, '10.50', d(1)); // 5% above: not near
    expect(await notifications()).toEqual([]);
    await price(a, '10.15'); // 1.5% above: near
    expect(await notifications()).toHaveLength(1);
    expect((await notifications())[0]!.title).toContain('TSTO');
    await price(a, '9.90'); // still near: no second notification
    await price(a, '10.05');
    expect(await notifications()).toHaveLength(1);
    let list = await ok(ctx.get(`/api/investments/pending-orders?portfolioId=${p}`));
    expect(list[0]).toMatchObject({ near: true, alertedPrice: '10.15', alertedPriceDate: today() });

    // A new target re-arms the alert; the next near price notifies again.
    await ok(ctx.put(`/api/investments/pending-orders/${orderId}`, { quantity: '100', targetPrice: '9.50', orderDate: d(2), alertPercent: '1' }));
    list = await ok(ctx.get(`/api/investments/pending-orders?assetId=${a}`));
    expect(list[0]).toMatchObject({ alertedAt: null, near: false });
    await price(a, '9.58');
    expect(await notifications()).toHaveLength(2);
    // A note-only edit does not re-arm.
    await ok(ctx.put(`/api/investments/pending-orders/${orderId}`, { quantity: '100', targetPrice: '9.50', orderDate: d(2), alertPercent: '1', note: 'من ثاندر' }));
    await price(a, '9.55');
    expect(await notifications()).toHaveLength(2);
  });

  it('a sell order is near when the price rises to within the threshold below the target', async () => {
    const { p, a } = await setup();
    await ok(ctx.post(`/api/investments/portfolios/${p}/pending-orders`, { assetId: a, side: 'sell', quantity: '10', targetPrice: '20', orderDate: d(3), alertPercent: '3' }), 201);
    await price(a, '19.00', d(2)); // 5% below
    expect(await notifications()).toHaveLength(0);
    await price(a, '19.50', d(1)); // 2.5% below
    expect(await notifications()).toHaveLength(1);
  });

  it('is marked executed with its purchase (suggested), cancelled, reopened; expires after its last day', async () => {
    const { p, a } = await setup();
    const { orderId } = await ok(ctx.post(`/api/investments/portfolios/${p}/pending-orders`, { assetId: a, side: 'buy', quantity: '100', targetPrice: '10', orderDate: d(5) }), 201);
    const buy = await ok(ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: d(3), assetId: a, quantity: '100', unitPrice: '9.95' }), 201);
    let list = await ok(ctx.get(`/api/investments/pending-orders?portfolioId=${p}`));
    expect(list[0].suggestedTransactionId).toBe(buy.transactionId);
    // The wrong side or a future date is refused.
    const sell = await ok(ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'sell', tradeDate: d(2), assetId: a, quantity: '10', unitPrice: '11' }), 201);
    expect((await ctx.post(`/api/investments/pending-orders/${orderId}/status`, { status: 'executed', transactionId: sell.transactionId })).status).toBe(422);
    expect((await ctx.post(`/api/investments/pending-orders/${orderId}/status`, { status: 'cancelled', date: d(6) })).status).toBe(422);
    list = await ok(ctx.post(`/api/investments/pending-orders/${orderId}/status`, { status: 'executed', transactionId: buy.transactionId, date: d(3) }));
    expect(list[0]).toMatchObject({ status: 'executed', statusDate: d(3), executedTransactionId: buy.transactionId, near: false, suggestedTransactionId: null });
    // Executed orders are not edited; back to pending first.
    expect((await ctx.put(`/api/investments/pending-orders/${orderId}`, { quantity: '1', targetPrice: '10', orderDate: d(5) })).status).toBe(422);
    list = await ok(ctx.post(`/api/investments/pending-orders/${orderId}/status`, { status: 'pending' }));
    expect(list[0]).toMatchObject({ status: 'pending', statusDate: null, executedTransactionId: null });
    list = await ok(ctx.post(`/api/investments/pending-orders/${orderId}/status`, { status: 'cancelled' }));
    expect(list[0]).toMatchObject({ status: 'cancelled', statusDate: today() });

    const late = await ok(ctx.post(`/api/investments/portfolios/${p}/pending-orders`, { assetId: a, side: 'buy', quantity: '5', targetPrice: '8', orderDate: d(10), expiresOn: d(4) }), 201);
    const expired = late.orders.find((o: any) => o.id === late.orderId);
    expect(expired).toMatchObject({ status: 'expired', statusDate: d(3) });
    await price(a, '8.01');
    expect(await notifications()).toHaveLength(0);

    expect((await ctx.del(`/api/investments/pending-orders/${orderId}`)).status).toBe(200);
    expect((await ok(ctx.get(`/api/investments/pending-orders?portfolioId=${p}`))).map((o: any) => o.id)).toEqual([late.orderId]);
  });

  it('another account sees none of them and cannot change them', async () => {
    const { p, a } = await setup();
    const { orderId } = await ok(ctx.post(`/api/investments/portfolios/${p}/pending-orders`, { assetId: a, side: 'buy', quantity: '1', targetPrice: '10', orderDate: d(1) }), 201);
    const other = await ctx.registerUser('orders-other@example.com', testPhone());
    expect((await ctx.request('GET', '/api/investments/pending-orders', undefined, other.cookie)).body.data).toEqual([]);
    expect((await ctx.request('POST', `/api/investments/pending-orders/${orderId}/status`, { status: 'cancelled' }, other.cookie)).status).toBe(404);
    expect((await ctx.request('DELETE', `/api/investments/pending-orders/${orderId}`, undefined, other.cookie)).status).toBe(404);
    expect((await ctx.request('POST', `/api/investments/portfolios/${p}/pending-orders`, { assetId: a, side: 'buy', quantity: '1', targetPrice: '10', orderDate: d(1) }, other.cookie)).status).toBe(404);
  });
});

describe('migration 0128_investment_orders_fees_performance', () => {
  it('classifies only the fees the Thndr import recorded from Thndr’s own labels; no amount or other row changes', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, schemaBefore('0128'));
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'm128@example.com', phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
    const uid = (await db.query<{ id: number }>(`SELECT id FROM users WHERE email = 'm128@example.com'`)).rows[0]!.id;
    const p = (await db.query<{ id: number }>(`INSERT INTO investment_portfolios (user_id, name) VALUES ($1, 'ثاندر') RETURNING id`, [uid])).rows[0]!.id;
    await db.query(`INSERT INTO investment_transactions (user_id, portfolio_id, type, trade_date, gross_amount, net_amount) VALUES ($1, $2, 'deposit', '2026-01-01', 1000, 1000)`, [uid, p]);
    const fee = (notes: string, requestId: string | null) =>
      db.query(`INSERT INTO investment_transactions (user_id, portfolio_id, type, trade_date, gross_amount, net_amount, notes, request_id) VALUES ($1, $2, 'fee', '2026-02-01', 245, 245, $3, $4)`, [uid, p, notes, requestId]);
    await fee('ثاندر: رسوم الاشتراك', crypto.randomUUID());
    await fee('ثاندر: رسوم تسوية', crypto.randomUUID());
    await fee('ثاندر: رسوم بنكية', crypto.randomUUID());
    await fee('ثاندر: خصم نقدي', crypto.randomUUID());
    // Typed by hand with the same words: not the importer's, not reclassified.
    await fee('ثاندر: رسوم الاشتراك', null);
    await fee('اشتراك', null);
    const amounts = async () => (await db.query<{ s: string; n: number }>('SELECT sum(net_amount)::text AS s, count(*)::int AS n FROM investment_transactions')).rows[0];
    const before = await amounts();

    expect((await runMigrations(db)).applied).toEqual(['0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
    expect(await amounts()).toEqual(before);
    const cats = (await db.query<{ notes: string; fee_category: string | null; manual: boolean }>("SELECT notes, fee_category, request_id IS NULL AS manual FROM investment_transactions WHERE type = 'fee' ORDER BY id")).rows;
    expect(cats.map((c) => c.fee_category)).toEqual(['platform_subscription', 'settlement', 'bank', null, null, null]);
    expect((await db.query<{ v: string }>('SELECT performance_min_start::text AS v FROM investment_portfolios')).rows[0]!.v).toBe('1000.00');
    // Only a fee may carry a category.
    await expect(db.query(`UPDATE investment_transactions SET fee_category = 'other' WHERE type = 'deposit'`)).rejects.toThrow();
    await app.close();
    await db.close();
  });
});
