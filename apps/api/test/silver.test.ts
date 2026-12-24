/**
 * Silver alongside gold (الذهب والفضة): the same ledger with metal = 'silver'.
 * Silver has its own purities (999, 925, 900, 800), its own prices and its
 * own valuation (weight × the latest sell price of exactly its fineness —
 * never a gold price, the calculator or a karat ratio). Gold's figures never
 * include silver and silver's never include gold; the dashboard and the
 * monthly report add the two once; zakat stays gold-only. Wallets move once
 * per purchase or sale, as with gold. Migration 0076 keeps every existing
 * gold row exactly as it was.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { runMigrations } from '../src/db/migrate';
import { TEST_PASSWORD, type TestContext, createTestContext, createWallet, openTestDatabase, testPhone, schemaBefore } from './helpers';

let ctx: TestContext;
let open: TestContext | null = null;
afterEach(async () => {
  const c = open;
  open = null;
  await c?.close();
});

async function setup() {
  ctx = await createTestContext();
  open = ctx;
  return { bank: await createWallet(ctx, 'البنك', '100000.00', '2026-01-01') };
}
const ok = async <T = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<T> => {
  const res = await p;
  if (res.status !== status) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body?.data as T;
};
const balance = async (id: number) => (await ctx.get(`/api/wallets/${id}`)).body.data.balance.balance as string;
const overview = (metal: 'gold' | 'silver' = 'gold') => ok<any>(ctx.get(metal === 'gold' ? '/api/gold' : '/api/gold?metal=silver'));
const buy = (body: Record<string, unknown>) => ok<any>(ctx.post('/api/gold', { date: '2026-05-07', ...body }), 201);
const price = (body: Record<string, unknown>) => ok<any[]>(ctx.put('/api/gold/prices', { date: '2026-05-10', ...body }));

describe('silver purchases', () => {
  it('a silver piece: its own purity, its wallet moves once, and it is listed only under silver', async () => {
    const { bank } = await setup();
    const p = await buy({ metal: 'silver', karat: 925, weightGrams: '250', purchasePrice: '12500', walletId: bank, description: 'سبيكة فضة' });
    expect(p).toMatchObject({ metal: 'silver', karat: 925, weightGrams: '250.000', purchasePrice: '12500.00', pricePerGram: '50.00', remainingGrams: '250.000' });
    expect(await balance(bank)).toBe('87500.00');
    const moves = await ctx.rawDb.query<{ amount: string }>(`SELECT amount::text FROM wallet_movements WHERE kind = 'gold_purchase'`);
    expect(moves.rows).toEqual([{ amount: '12500.00' }]);

    const silver = await overview('silver');
    expect(silver.metal).toBe('silver');
    expect(silver.transactions.map((t: any) => t.id)).toEqual([p.id]);
    expect(silver.summary).toMatchObject({ totalGrams: '250.000', totalInvested: '12500.00', transactionCount: 1 });
    const gold = await overview('gold');
    expect([gold.metal, gold.transactions, gold.summary.totalGrams]).toEqual(['gold', [], '0.000']);
  });

  it('defaults: no metal means gold 24K (as before silver existed); silver without a karat is 999', async () => {
    await setup();
    expect(await buy({ weightGrams: '1', purchasePrice: '7000' })).toMatchObject({ metal: 'gold', karat: 24 });
    expect(await buy({ metal: 'silver', weightGrams: '1', purchasePrice: '60' })).toMatchObject({ metal: 'silver', karat: 999 });
  });

  it('a purity of the other metal is refused (on create, edit, prices) and the database refuses it too', async () => {
    await setup();
    expect((await ctx.post('/api/gold', { date: '2026-05-07', metal: 'silver', karat: 24, weightGrams: '1', purchasePrice: '60' })).status).toBe(400);
    expect((await ctx.post('/api/gold', { date: '2026-05-07', metal: 'gold', karat: 925, weightGrams: '1', purchasePrice: '60' })).status).toBe(400);
    expect((await ctx.post('/api/gold', { date: '2026-05-07', metal: 'platinum', weightGrams: '1', purchasePrice: '60' })).status).toBe(400);
    const s = await buy({ metal: 'silver', karat: 999, weightGrams: '1', purchasePrice: '60' });
    expect((await ctx.patch(`/api/gold/${s.id}`, { karat: 21 })).status).toBe(422);
    expect((await ctx.patch(`/api/gold/${s.id}`, { karat: 925 })).status).toBe(200);
    expect((await ctx.put('/api/gold/prices', { date: '2026-05-10', metal: 'silver', karat: 24, buyPricePerGram: '60', sellPricePerGram: '55' })).status).toBe(400);
    await expect(
      ctx.rawDb.query(`INSERT INTO gold_transactions (user_id, date, type, metal, karat, weight_grams, purchase_price) VALUES ($1, '2026-05-07', 'buy', 'silver', 21, 1, 1)`, [ctx.user.id]),
    ).rejects.toThrow(/gold_transactions_karat_check/);
    await expect(
      ctx.rawDb.query(`INSERT INTO gold_pricing (user_id, date, metal, karat, buy_price_per_gram, sell_price_per_gram) VALUES ($1, '2026-05-07', 'gold', 999, 1, 1)`, [ctx.user.id]),
    ).rejects.toThrow(/gold_pricing_karat_check/);
  });
});

describe('silver prices and valuation', () => {
  it('a piece is valued at weight × the latest sell price of exactly its fineness; without one it counts at cost, never at a guess', async () => {
    await setup();
    const fine = await buy({ metal: 'silver', karat: 999, weightGrams: '100', purchasePrice: '5000' });
    const sterling = await buy({ metal: 'silver', karat: 925, weightGrams: '40.5', purchasePrice: '1800' });
    // Before any silver price: both unpriced, valued at cost, no profit.
    let s = await overview('silver');
    expect(s.summary).toMatchObject({ estimatedCurrentValue: '6800.00', unvaluedCount: 2, totalProfit: '0.00', currentGoldPrice: null });

    // A gold price changes nothing for silver.
    await price({ karat: 24, buyPricePerGram: '7300', sellPricePerGram: '7250' });
    expect((await overview('silver')).summary).toMatchObject({ estimatedCurrentValue: '6800.00', unvaluedCount: 2 });

    // 999's price values the 999 piece only (925 is not derived from it).
    await price({ metal: 'silver', karat: 999, buyPricePerGram: '62.50', sellPricePerGram: '58.75' });
    s = await overview('silver');
    const byId = (id: number) => s.transactions.find((t: any) => t.id === id);
    expect(byId(fine.id)).toMatchObject({ saleValue: '5875.00', profit: '875.00', profitPercent: '17.50', valueSource: 'market_price' });
    expect(byId(sterling.id)).toMatchObject({ saleValue: null, profit: null, valueSource: null });
    expect(s.summary).toMatchObject({ estimatedCurrentValue: '7675.00', pricedValue: '5875.00', unpricedCost: '1800.00', totalProfit: '875.00', unvaluedCount: 1, currentGoldPrice: '62.50' });

    // 925 gets its own price; a later 999 update replaces the earlier one (latest wins, the purchase cost never changes).
    await price({ metal: 'silver', karat: 925, buyPricePerGram: '57', sellPricePerGram: '52.40' });
    await price({ metal: 'silver', karat: 999, date: '2026-05-11', buyPricePerGram: '61', sellPricePerGram: '57.10' });
    s = await overview('silver');
    expect(byId(sterling.id)).toMatchObject({ saleValue: '2122.20', profit: '322.20' }); // 40.5 × 52.40
    expect(byId(fine.id)).toMatchObject({ saleValue: '5710.00', profit: '710.00', purchasePrice: '5000.00' });
    expect(s.summary).toMatchObject({ estimatedCurrentValue: '7832.20', totalInvested: '6800.00', totalProfit: '1032.20', unvaluedCount: 0 });

    // Latest prices are per metal; the history is per metal and fineness, with the manual source.
    expect(s.latestPrices.map((p: any) => [p.metal, p.karat, p.sellPricePerGram])).toEqual([
      ['silver', 999, '57.10'],
      ['silver', 925, '52.40'],
    ]);
    expect((await overview('gold')).latestPrices.map((p: any) => [p.metal, p.karat])).toEqual([['gold', 24]]);
    const history = await ok<any>(ctx.get('/api/gold/prices/history?metal=silver&karat=999'));
    expect(history).toMatchObject({ metal: 'silver', karat: 999, daysByKarat: { 999: 2, 925: 1, 900: 0, 800: 0 } });
    expect(history.points.map((p: any) => [p.date, p.sellPricePerGram, p.updates.map((u: any) => u.source)])).toEqual([
      ['2026-05-10', '58.75', ['manual']],
      ['2026-05-11', '57.10', ['manual']],
    ]);
    expect((await ok<any>(ctx.get('/api/gold/prices/history?karat=24'))).daysByKarat).toEqual({ 18: 0, 21: 0, 22: 0, 24: 1 });
  });

  it('a silver sale: proceeds into the wallet once, realized profit from the piece cost, the rest valued by its remaining weight', async () => {
    const { bank } = await setup();
    const p = await buy({ metal: 'silver', karat: 999, weightGrams: '100', purchasePrice: '5000', walletId: bank });
    await price({ metal: 'silver', karat: 999, buyPricePerGram: '62', sellPricePerGram: '60' });
    const sale = await ok<any>(ctx.post('/api/gold/sales', { date: '2026-06-01', sourcePurchaseId: p.id, weightGrams: '30', grossProceeds: '1850', saleFees: '50', walletId: bank }), 201);
    expect(sale).toMatchObject({ metal: 'silver', karat: 999, netProceeds: '1800.00', costOfSold: '1500.00', realizedProfit: '300.00' });
    expect(await balance(bank)).toBe('96800.00'); // 100000 − 5000 + 1800
    const s = await overview('silver');
    expect(s.transactions[0]).toMatchObject({ remainingGrams: '70.000', remainingCost: '3500.00', saleValue: '4200.00', profit: '700.00' });
    expect(s.realized).toMatchObject({ saleCount: 1, realizedProfit: '300.00' });
    expect((await overview('gold')).realized.saleCount).toBe(0);
    // The silver report is silver only; gold's is empty.
    const report = await ok<any>(ctx.get('/api/gold/report?metal=silver'));
    expect(report.rows.map((r: any) => [r.kind, r.karat])).toEqual([
      ['sell', 999],
      ['buy', 999],
    ]);
    expect(report.holdings).toMatchObject({ totalGrams: '70.000', estimatedCurrentValue: '4200.00' });
    expect((await ok<any>(ctx.get('/api/gold/report'))).rows).toEqual([]);
    // Deleting the sale returns the weight and takes the proceeds back out, once.
    expect((await ctx.del(`/api/gold/sales/${sale.id}`)).status).toBe(204);
    expect(await balance(bank)).toBe('95000.00');
  });
});

describe('gold and silver together', () => {
  it('gold figures are unchanged by silver; the dashboard and monthly report add the two once; zakat stays gold-only', async () => {
    const { bank } = await setup();
    await buy({ karat: 21, weightGrams: '10', purchasePrice: '60000', walletId: bank });
    await price({ karat: 21, buyPricePerGram: '6500', sellPricePerGram: '6400' });
    await ok(ctx.put('/api/gold/weight-prices', { karat: 21, weightGrams: '10', salePrice: '64000' }));
    const goldBefore = await overview('gold');
    const reportBefore = await ok<any>(ctx.get('/api/reports/monthly?year=2026&month=5'));
    const zakatBefore = await ok<any>(ctx.get('/api/zakat/preview?date=2026-05-31'));

    await buy({ metal: 'silver', karat: 999, weightGrams: '1000', purchasePrice: '35000', walletId: bank });
    await price({ metal: 'silver', karat: 999, buyPricePerGram: '62', sellPricePerGram: '60' });

    const goldAfter = await overview('gold');
    expect(goldAfter.summary).toEqual(goldBefore.summary);
    expect(goldAfter.transactions).toEqual(goldBefore.transactions);
    expect(goldAfter.summary.estimatedCurrentValue).toBe('64000.00');

    const dashboard = await ok<any>(ctx.get('/api/dashboard/overview?year=2026&month=5'));
    expect(dashboard.investments.gold.estimatedCurrentValue).toBe('64000.00');
    expect(dashboard.investments.silver).toMatchObject({ estimatedCurrentValue: '60000.00', totalGrams: '1000.000', totalProfit: '25000.00' });

    const report = await ok<any>(ctx.get('/api/reports/monthly?year=2026&month=5'));
    expect(report.money).toMatchObject({ goldValue: '64000.00', silverValue: '60000.00', preciousMetalsValue: '124000.00' });
    // Silver left the wallet (−35000) and came in as an investment worth 60000: the net position moves by +25000 only.
    expect(Number(report.money.investmentValue) - Number(reportBefore.money.investmentValue)).toBe(60000);
    expect(Number(report.money.netFinancialPosition) - Number(reportBefore.money.netFinancialPosition)).toBe(25000);

    // Zakat: silver neither adds grams nor borrows a price.
    const zakatAfter = await ok<any>(ctx.get('/api/zakat/preview?date=2026-05-31'));
    expect(zakatAfter).toEqual(zakatBefore);
  });

  it("another account can't see, sell or edit my silver, or my silver prices", async () => {
    const { bank } = await setup();
    const p = await buy({ metal: 'silver', karat: 999, weightGrams: '100', purchasePrice: '5000', walletId: bank });
    await price({ metal: 'silver', karat: 999, buyPricePerGram: '62', sellPricePerGram: '60' });
    const other = await ctx.registerUser('other.silver@example.com', testPhone());
    const as = (method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown) => ctx.request(method, url, body, other.cookie);
    const theirs = (await as('GET', '/api/gold?metal=silver')).body.data;
    expect([theirs.transactions, theirs.latestPrices, theirs.summary.totalGrams]).toEqual([[], [], '0.000']);
    expect((await as('PATCH', `/api/gold/${p.id}`, { purchasePrice: '1' })).status).toBe(404);
    expect((await as('POST', '/api/gold/sales', { date: '2026-06-01', sourcePurchaseId: p.id, weightGrams: '1', grossProceeds: '1' })).status).toBe(422);
    expect((await overview('silver')).transactions[0]).toMatchObject({ purchasePrice: '5000.00', remainingGrams: '100.000' });
  });
});

describe('migration 0076_silver', () => {
  it('keeps every existing gold record, price and wallet balance exactly; they all become metal = gold', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, schemaBefore('0076'));
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    const call = async (cookie: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => {
      const res = await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
      return { status: res.statusCode, body: res.json() };
    };
    const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'm76@example.com', phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
    const cookie = String(reg.headers['set-cookie']).split(';')[0]!;
    const uid = (await db.query<{ id: number }>(`SELECT id FROM users WHERE email = 'm76@example.com'`)).rows[0]!.id;
    const w = (await call(cookie, 'POST', '/api/wallets', { name: 'محفظة الذهب', type: 'bank', openingBalance: '100000', openingDate: '2026-01-01' })).body.data.id;
    // Written directly: this build's gold API already reads the metal column.
    const piece = (
      await db.query<{ id: number }>(`INSERT INTO gold_transactions (user_id, date, type, karat, weight_grams, purchase_price, gold_price_per_gram, wallet_id, description) VALUES ($1, '2026-03-01', 'buy', 21, 10.5, 63000, 5900, $2, 'سلسلة') RETURNING id`, [uid, w])
    ).rows[0]!.id;
    await db.query(`INSERT INTO gold_transactions (user_id, date, type, karat, weight_grams, purchase_price, sale_fees, source_purchase_id, wallet_id) VALUES ($1, '2026-04-01', 'sell', 21, 2.5, 16000, 100, $2, $3)`, [uid, piece, w]);
    await db.query(`INSERT INTO gold_pricing (user_id, date, karat, buy_price_per_gram, sell_price_per_gram, cashback_per_gram) VALUES ($1, '2026-04-02', 21, 6500, 6400, 0)`, [uid]);
    await db.query(`INSERT INTO gold_price_updates (user_id, date, karat, buy_price_per_gram, sell_price_per_gram) VALUES ($1, '2026-04-02', 21, 6500, 6400)`, [uid]);

    const snapshot = async () => ({
      gold: (await db.query(`SELECT id, date::text, type, karat, weight_grams::text, purchase_price::text, gold_price_per_gram::text, sale_fees::text, source_purchase_id, wallet_id, description, updated_at FROM gold_transactions ORDER BY id`)).rows,
      prices: (await db.query(`SELECT id, date::text, karat, buy_price_per_gram::text, sell_price_per_gram::text, updated_at FROM gold_pricing ORDER BY id`)).rows,
      updates: (await db.query(`SELECT id, date::text, karat, buy_price_per_gram::text, recorded_at FROM gold_price_updates ORDER BY id`)).rows,
      balance: (await call(cookie, 'GET', `/api/wallets/${w}`)).body.data.balance.balance,
    });
    const before = await snapshot();
    expect(before.balance).toBe('53000.00'); // 100000 − 63000 + 16000 (a sale's purchase_price is its net proceeds)

    expect((await runMigrations(db)).applied).toEqual(['0076_silver', '0077_app_updates', '0078_app_releases', '0079_app_update_languages', '0080_billing', '0081_platform_wealth_silver', '0082_billing_period_fees', '0083_billing_telegram_url', '0084_billing_revenue_baseline', '0085_referrals', '0086_admin_support', '0087_assets', '0088_referral_paid_ladder', '0089_xp_price_rewards', '0090_multi_currency', '0091_conversion_settings', '0092_mcp', '0093_association_collection_income', '0094_financial_goals', '0095_life_events', '0096_life_event_entry_edits', '0097_market_news_integrity', '0098_price_history', '0099_strategy_lab', '0100_price_reading_time', '0101_investment_decisions', '0102_transaction_tags', '0104_request_ids_and_definer_search_path', '0105_association_twice_a_month', '0106_monitoring', '0107_market_data', '0108_reference_rates', '0109_fundamentals_calendar', '0110_trade_reviews', '0111_dividends_settlement_alerts', '0112_public_avatars', '0113_salary_postponements', '0114_asset_payment_plans', '0115_timeshare_years', '0116_investment_prices_asset_date', '0117_investment_price_request_ids', '0118_gamification_lock_order', '0119_association_half_turns', '0120_freelance_client_delete', '0121_login_known_devices', '0122_security_log_key', '0123_audit_log_integrity', '0124_runtime_role', '0125_mfa', '0126_security_log_key_default', '0127_calendar_tasks', '0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
    expect(await snapshot()).toEqual(before);
    const metals = async (table: string) => (await db.query<{ metal: string }>(`SELECT DISTINCT metal FROM ${table}`)).rows.map((r) => r.metal);
    expect([await metals('gold_transactions'), await metals('gold_pricing'), await metals('gold_price_updates')]).toEqual([['gold'], ['gold'], ['gold']]);
    // The gold page reads them as before; silver starts empty.
    const gold = (await call(cookie, 'GET', '/api/gold')).body.data;
    expect(gold.transactions[0]).toMatchObject({ id: piece, metal: 'gold', karat: 21, remainingGrams: '8.000', description: 'سلسلة' });
    expect(gold.realized.saleCount).toBe(1);
    expect((await call(cookie, 'GET', '/api/gold?metal=silver')).body.data.transactions).toEqual([]);
    await app.close();
    await db.close();
  });
});
