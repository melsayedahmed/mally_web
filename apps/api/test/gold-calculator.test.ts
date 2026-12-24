/**
 * Gold calculator (حاسبة الذهب) as the workbook calculates it: each account's
 * rows (weight, commission, cash back) seeded once; buy R = (L2 + O) × N and
 * sell S = (L3 + P) × N from the latest 24K «سعر الذهب اليوم»; editing,
 * adding and deleting rows with validation; one table per account; and the
 * migrations on new and existing databases.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { runMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import { TEST_PASSWORD, type TestContext, createTestContext, openTestDatabase, testPhone, schemaBefore } from './helpers';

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
}

type Row = { id: number; weightGrams: string; commissionPerGram: string; cashbackPerGram: string; buyPrice: string | null; sellPrice: string | null };
type View = { prices: { date: string; buyPricePerGram: string; sellPricePerGram: string } | null; rows: Row[] };
const values = (rows: Row[]) => rows.map((r) => [r.weightGrams, r.commissionPerGram, r.cashbackPerGram, r.buyPrice, r.sellPrice]);
const view = async (): Promise<View> => (await ctx.get('/api/gold/calculator')).body.data;
const byWeight = (rows: Row[], w: string) => rows.find((r) => r.weightGrams === w)!;
const setPrice = (buy: string, sell: string, date = '2026-10-17') => ctx.put('/api/gold/prices', { date, karat: 24, buyPricePerGram: buy, sellPricePerGram: sell, cashbackPerGram: '28.50' });

/** The nine provided rows — written out here, not taken from the code under test. */
const PROVIDED = [
  ['1', '185', '28.5', '7436.5', '7337'],
  ['2.5', '110', '28.5', '18403.75', '18342.5'],
  ['5', '85', '28.5', '36682.5', '36685'],
  ['10', '82', '28.5', '73335', '73370'],
  ['20', '80', '28.5', '146630', '146740'],
  ['31.1', '79', '28.5', '227978.55', '228180.7'],
  ['50', '77', '28.5', '366425', '366850'],
  ['100', '75', '28.5', '732650', '733700'],
  ['116.65', '65', '17', '853469.725', '854519.575'],
];
const WITHOUT_PRICES = PROVIDED.map(([w, c, cb]) => [w, c, cb, null, null]);

describe('the calculator', () => {
  it('a new account has the nine rows; with L2 = 7,251.50 and L3 = 7,308.50 every buy and sell price is exactly as provided', async () => {
    await setup();
    // No gold price recorded yet: no buy or sell price (never guessed).
    expect(await view()).toEqual({ karat: 24, prices: null, rows: expect.any(Array), rowCounts: { 18: 0, 21: 0, 22: 0, 24: 9 } });
    expect(values((await view()).rows)).toEqual(WITHOUT_PRICES);
    expect((await setPrice('7251.50', '7308.50')).status).toBe(200);
    const v = await view();
    expect(v.prices).toEqual({ date: '2026-10-17', buyPricePerGram: '7251.50', sellPricePerGram: '7308.50' });
    expect(values(v.rows)).toEqual(PROVIDED);
  });

  it("today's price recalculates every row (the latest date wins); 21K prices don't apply", async () => {
    await setup();
    await setPrice('7251.50', '7308.50', '2026-10-16');
    await setPrice('7300', '7350.25', '2026-10-17');
    await ctx.put('/api/gold/prices', { date: '2026-10-18', karat: 21, buyPricePerGram: '6000', sellPricePerGram: '6100' });
    const v = await view();
    expect(v.prices).toMatchObject({ date: '2026-10-17', buyPricePerGram: '7300.00', sellPricePerGram: '7350.25' });
    expect(byWeight(v.rows, '1')).toMatchObject({ buyPrice: '7485', sellPrice: '7378.75' }); // (7300 + 185) × 1, (7350.25 + 28.5) × 1
    expect(byWeight(v.rows, '116.65')).toMatchObject({ buyPrice: '859127.25', sellPrice: '859389.7125' }); // 7,365 × 116.65 and 7,367.25 × 116.65, exact
  });

  it('is seeded once: rows deleted are never put back', async () => {
    await setup();
    for (const r of (await view()).rows) expect((await ctx.del(`/api/gold/calculator/${r.id}`)).status).toBe(200);
    expect((await view()).rows).toEqual([]);
    expect((await view()).rows).toEqual([]);
  });

  it('adds, edits and deletes rows; commission and cash back kept exactly; buy and sell follow', async () => {
    await setup();
    await setPrice('7251.50', '7308.50');
    const added = await ctx.post('/api/gold/calculator', { weightGrams: '3.125', commissionPerGram: '90.1234', cashbackPerGram: '28.50' });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    expect(byWeight(added.body.data.rows, '3.125')).toMatchObject({ commissionPerGram: '90.1234', cashbackPerGram: '28.5', buyPrice: '22942.573125', sellPrice: '22928.125' });
    expect(added.body.data.rows.map((r: Row) => r.weightGrams)).toEqual(['1', '2.5', '3.125', '5', '10', '20', '31.1', '50', '100', '116.65']);

    const target = byWeight((await view()).rows, '116.65');
    const edited = await ctx.patch(`/api/gold/calculator/${target.id}`, { cashbackPerGram: '17.25' });
    expect(byWeight(edited.body.data.rows, '116.65')).toMatchObject({ commissionPerGram: '65', cashbackPerGram: '17.25', buyPrice: '853469.725', sellPrice: '854548.7375' });
    const moved = await ctx.patch(`/api/gold/calculator/${target.id}`, { weightGrams: '116.64' });
    expect(byWeight(moved.body.data.rows, '116.64')).toMatchObject({ id: target.id });
    const removed = await ctx.del(`/api/gold/calculator/${target.id}`);
    expect(removed.body.data.rows.map((r: Row) => r.weightGrams)).not.toContain('116.64');
    expect((await ctx.del(`/api/gold/calculator/${target.id}`)).status).toBe(404);
    expect(values((await view()).rows)).toEqual(values(removed.body.data.rows)); // persisted
  });

  it('rejects invalid numbers, a weight of zero or less, and a weight already in the table (2.50 = 2.5)', async () => {
    await setup();
    const row = { weightGrams: '7', commissionPerGram: '80', cashbackPerGram: '20' };
    for (const patch of [{ weightGrams: '0' }, { weightGrams: '-1' }, { weightGrams: 'abc' }, { weightGrams: '1.2345' }, { commissionPerGram: '-5' }, { cashbackPerGram: '1e3' }, { commissionPerGram: '1.23456' }, { cashbackPerGram: '' }, { commissionPerGram: '1,000' }]) {
      const res = await ctx.post('/api/gold/calculator', { ...row, ...patch });
      expect(res.status, JSON.stringify(patch)).toBe(400);
      expect(Object.keys(res.body.error.fields)).toEqual(Object.keys(patch));
    }
    const dup = await ctx.post('/api/gold/calculator', { ...row, weightGrams: '2.50' });
    expect(dup.status).toBe(422);
    expect(dup.body.error.fields.weightGrams).toMatch(/يوجد صف عيار 24 بوزن/);
    const one = byWeight((await view()).rows, '1');
    expect((await ctx.patch(`/api/gold/calculator/${one.id}`, { weightGrams: '5.000' })).status).toBe(422);
    expect(values((await view()).rows)).toEqual(WITHOUT_PRICES);
  });

  it("each account has its own rows and its own gold price", async () => {
    await setup();
    await setPrice('7251.50', '7308.50');
    const mine = byWeight((await view()).rows, '1');
    await ctx.patch(`/api/gold/calculator/${mine.id}`, { commissionPerGram: '1' });
    const other = await ctx.registerUser('other@example.com', testPhone());
    const theirs: View = (await ctx.request('GET', '/api/gold/calculator', undefined, other.cookie)).body.data;
    expect(theirs.prices).toBeNull();
    expect(values(theirs.rows)).toEqual(WITHOUT_PRICES);
    expect((await ctx.request('PATCH', `/api/gold/calculator/${mine.id}`, { commissionPerGram: '2' }, other.cookie)).status).toBe(404);
    expect((await ctx.request('DELETE', `/api/gold/calculator/${mine.id}`, undefined, other.cookie)).status).toBe(404);
    expect(byWeight((await view()).rows, '1')).toMatchObject({ commissionPerGram: '1', buyPrice: '7252.5' });
    expect((await ctx.request('GET', '/api/gold/calculator')).status).toBe(401);
  });
});

describe('migrations 0052 and 0053', () => {
  it('existing accounts get the rows once and keep them; a later deployment changes nothing; new accounts get them on first open', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, schemaBefore('0052'));
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    const register = async (email: string) => {
      const res = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email, phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
      return String(res.headers['set-cookie']).split(';')[0]!;
    };
    const call = async (cookie: string, method: 'GET' | 'PATCH' | 'DELETE', url: string, payload?: object) => (await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) })).json();
    const a = await register('m52a@example.com');
    const b = await register('m52b@example.com');
    const gold = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM gold_transactions');

    // 0052 as it was released (typed totals), then 0053.
    expect((await runMigrations(db, migrations.filter((m) => m.id < '0053'))).applied).toEqual(['0052_gold_calculator']);
    const typed = await db.query<{ buy: string; sell: string }>("SELECT buy_price::text AS buy, sell_price::text AS sell FROM gold_calculator_rows WHERE weight_grams = 116.65 ORDER BY id LIMIT 1");
    expect(typed.rows[0]).toEqual({ buy: '853469.725', sell: '854519.575' });
    expect((await runMigrations(db)).applied).toEqual(['0053_gold_calculator_formulas', '0054_gold_sales', '0055_association_payment_reversals', '0056_credit_card_repayment_reversals', '0057_zakat', '0058_gold_price_updates', '0059_market_index_observations', '0060_market_index_manual_closes', '0061_cloud_portfolio_cash', '0062_installment_line_control', '0063_installment_external_payments', '0064_certificate_return_receipt_method', '0065_freelance', '0066_xp_coverage', '0067_budget_threshold_alerts', '0068_account_currency_language', '0069_installment_loans', '0070_debt_payment_wallet_impact', '0071_device_tokens', '0072_card_statement_credits', '0073_credit_card_appearance', '0074_credit_card_deletion', '0075_wallet_order', '0076_silver', '0077_app_updates', '0078_app_releases', '0079_app_update_languages', '0080_billing', '0081_platform_wealth_silver', '0082_billing_period_fees', '0083_billing_telegram_url', '0084_billing_revenue_baseline', '0085_referrals', '0086_admin_support', '0087_assets', '0088_referral_paid_ladder', '0089_xp_price_rewards', '0090_multi_currency', '0091_conversion_settings', '0092_mcp', '0093_association_collection_income', '0094_financial_goals', '0095_life_events', '0096_life_event_entry_edits', '0097_market_news_integrity', '0098_price_history', '0099_strategy_lab', '0100_price_reading_time', '0101_investment_decisions', '0102_transaction_tags', '0104_request_ids_and_definer_search_path', '0105_association_twice_a_month', '0106_monitoring', '0107_market_data', '0108_reference_rates', '0109_fundamentals_calendar', '0110_trade_reviews', '0111_dividends_settlement_alerts', '0112_public_avatars', '0113_salary_postponements', '0114_asset_payment_plans', '0115_timeshare_years', '0116_investment_prices_asset_date', '0117_investment_price_request_ids', '0118_gamification_lock_order', '0119_association_half_turns', '0120_freelance_client_delete', '0121_login_known_devices', '0122_security_log_key', '0123_audit_log_integrity', '0124_runtime_role', '0125_mfa', '0126_security_log_key_default', '0127_calendar_tasks', '0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
    // Nothing was deleted: the typed totals are still there (unused), every row kept.
    expect((await db.query("SELECT buy_price::text AS buy, sell_price::text AS sell FROM gold_calculator_rows WHERE weight_grams = 116.65 ORDER BY id LIMIT 1")).rows[0]).toEqual(typed.rows[0]);
    for (const cookie of [a, b]) expect(values((await call(cookie, 'GET', '/api/gold/calculator')).data.rows)).toEqual(WITHOUT_PRICES);
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM gold_calculator_rows')).rows[0]!.n).toBe(18);

    const rowsA: Row[] = (await call(a, 'GET', '/api/gold/calculator')).data.rows;
    await call(a, 'PATCH', `/api/gold/calculator/${byWeight(rowsA, '5').id}`, { commissionPerGram: '84' });
    await call(a, 'DELETE', `/api/gold/calculator/${byWeight(rowsA, '1').id}`);
    expect((await runMigrations(db)).applied).toEqual([]);
    const again: Row[] = (await call(a, 'GET', '/api/gold/calculator')).data.rows;
    expect(again).toHaveLength(8);
    expect(byWeight(again, '5').commissionPerGram).toBe('84');

    const c = await register('m52c@example.com');
    expect(values((await call(c, 'GET', '/api/gold/calculator')).data.rows)).toEqual(WITHOUT_PRICES);
    expect((await db.query("SELECT count(*)::int AS n FROM gold_calculator_rows WHERE buy_price IS NOT NULL AND user_id = (SELECT id FROM users WHERE email = 'm52c@example.com')")).rows[0]).toEqual({ n: 0 });
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM gold_transactions')).rows).toEqual(gold.rows);
    await app.close();
  });
});
