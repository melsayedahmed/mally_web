/**
 * Migration 0038 on a database that already holds accounts and money: every
 * user, record and wallet balance is exactly what it was before.
 */
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { runMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import { TEST_PASSWORD, openTestDatabase, testPhone, schemaBefore } from './helpers';

const CARD_LOOK_COLUMNS = ['nickname', 'network', 'color', 'accent_color', 'number_display'];
/** Card columns added after 0046 (look: 0073; deletion: 0074) — compared separately. */
const LATER_CARD_COLUMNS = [...CARD_LOOK_COLUMNS, 'deleted_at'];

describe('migration 0038_investments', () => {
  it('preserves existing users, records and wallet balances', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, schemaBefore('0038'));
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    const call = async (cookie: string, method: 'GET' | 'POST', url: string, payload?: object) => {
      const res = await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
      return { status: res.statusCode, body: res.json() };
    };
    const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'm@example.com', phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
    const cookie = String(reg.headers['set-cookie']).split(';')[0]!;
    const w1 = (await call(cookie, 'POST', '/api/wallets', { name: 'محفظة اختبار أ', type: 'cash', openingBalance: '5000', openingDate: '2026-01-01' })).body.data.id;
    const w2 = (await call(cookie, 'POST', '/api/wallets', { name: 'محفظة اختبار ب', type: 'bank', openingBalance: '20000', openingDate: '2026-01-01' })).body.data.id;
    const cat = (await call(cookie, 'GET', '/api/categories')).body.data[0].id;
    const src = (await call(cookie, 'GET', '/api/income-sources')).body.data[0].id;
    // Written directly: this build's expense and income APIs already read tables of later migrations (0046, 0065).
    const uid = (await db.query<{ id: number }>(`SELECT id FROM users WHERE email = 'm@example.com'`)).rows[0]!.id;
    await db.query(`INSERT INTO expense_transactions (user_id, date, amount, category_id, wallet_id) VALUES ($1, '2026-03-01', 250.50, $2, $3)`, [uid, cat, w1]);
    await db.query(`INSERT INTO income_transactions (user_id, date, amount, income_source_id, wallet_id) VALUES ($1, '2026-03-02', 9000, $2, $3)`, [uid, src, w2]);
    expect((await call(cookie, 'POST', '/api/transfers', { date: '2026-03-03', amount: '1000', fromWalletId: w2, toWalletId: w1 })).status).toBe(201);

    const state = async () => {
      // Wallet by wallet: this build's wallet list is ordered by a column of a later migration (0075).
      const ids = (await db.query<{ id: number }>('SELECT id FROM wallets ORDER BY id')).rows.map((r) => r.id);
      const wallets = await Promise.all(ids.map(async (id) => [id, (await call(cookie, 'GET', `/api/wallets/${id}`)).body.data.balance.balance]));
      const { rows } = await db.query<{ t: string; n: number }>(
        `SELECT 'users' AS t, count(*)::int AS n FROM users UNION ALL SELECT 'expenses', count(*)::int FROM expense_transactions
         UNION ALL SELECT 'income', count(*)::int FROM income_transactions UNION ALL SELECT 'transfers', count(*)::int FROM wallet_transfers
         UNION ALL SELECT 'movements', count(*)::int FROM wallet_movements`,
      );
      return { wallets, counts: rows };
    };
    const before = await state();
    expect(before.wallets).toEqual(expect.arrayContaining([[w1, '5749.50'], [w2, '28000.00']]));

    const result = await runMigrations(db);
    expect(result.applied).toEqual(['0038_investments', '0039_investment_alerts', '0040_investment_insights', '0041_investment_goals_concentration', '0042_corporate_actions', '0043_investment_transaction_notes', '0044_investment_clouds', '0045_market_admin', '0046_credit_card_installments', '0047_job_runs', '0048_stock_rewards', '0049_subscriptions', '0050_unified_points', '0051_association_partial_payments', '0052_gold_calculator', '0053_gold_calculator_formulas', '0054_gold_sales', '0055_association_payment_reversals', '0056_credit_card_repayment_reversals', '0057_zakat', '0058_gold_price_updates', '0059_market_index_observations', '0060_market_index_manual_closes', '0061_cloud_portfolio_cash', '0062_installment_line_control', '0063_installment_external_payments', '0064_certificate_return_receipt_method', '0065_freelance', '0066_xp_coverage', '0067_budget_threshold_alerts', '0068_account_currency_language', '0069_installment_loans', '0070_debt_payment_wallet_impact', '0071_device_tokens', '0072_card_statement_credits', '0073_credit_card_appearance', '0074_credit_card_deletion', '0075_wallet_order', '0076_silver', '0077_app_updates', '0078_app_releases', '0079_app_update_languages', '0080_billing', '0081_platform_wealth_silver', '0082_billing_period_fees', '0083_billing_telegram_url', '0084_billing_revenue_baseline', '0085_referrals', '0086_admin_support', '0087_assets', '0088_referral_paid_ladder', '0089_xp_price_rewards', '0090_multi_currency', '0091_conversion_settings', '0092_mcp', '0093_association_collection_income', '0094_financial_goals', '0095_life_events', '0096_life_event_entry_edits', '0097_market_news_integrity', '0098_price_history', '0099_strategy_lab', '0100_price_reading_time', '0101_investment_decisions', '0102_transaction_tags', '0104_request_ids_and_definer_search_path', '0105_association_twice_a_month', '0106_monitoring', '0107_market_data', '0108_reference_rates', '0109_fundamentals_calendar', '0110_trade_reviews', '0111_dividends_settlement_alerts', '0112_public_avatars', '0113_salary_postponements', '0114_asset_payment_plans', '0115_timeshare_years', '0116_investment_prices_asset_date', '0117_investment_price_request_ids', '0118_gamification_lock_order', '0119_association_half_turns', '0120_freelance_client_delete', '0121_login_known_devices', '0122_security_log_key', '0123_audit_log_integrity', '0124_runtime_role', '0125_mfa', '0126_security_log_key_default', '0127_calendar_tasks', '0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
    expect(await state()).toEqual(before);
    // The new module starts empty for existing accounts.
    expect((await call(cookie, 'GET', '/api/investments')).body.data.portfolios).toEqual([]);
    await app.close();
    await db.close();
  });
});

describe('migration 0039_investment_alerts', () => {
  it('keeps every existing portfolio, transaction, price and figure; adds the default threshold and empty alerts', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, schemaBefore('0039'));
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'm39@example.com', phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
    const cookie = String(reg.headers['set-cookie']).split(';')[0]!;
    const uid = (await db.query<{ id: number }>(`SELECT id FROM users WHERE email = 'm39@example.com'`)).rows[0]!.id;
    // Data recorded before 0039 (written directly: this build's API already expects the new column).
    const p = (await db.query<{ id: number }>(`INSERT INTO investment_portfolios (user_id, name) VALUES ($1, 'محفظة قبل التحديث') RETURNING id`, [uid])).rows[0]!.id;
    const a = (await db.query<{ id: number }>(`INSERT INTO investment_assets (user_id, portfolio_id, name, symbol) VALUES ($1, $2, 'سهم تجريبي', 'TSTM') RETURNING id`, [uid, p])).rows[0]!.id;
    await db.query(`INSERT INTO investment_transactions (user_id, portfolio_id, type, trade_date, gross_amount, net_amount) VALUES ($1, $2, 'deposit', '2026-01-01', 10000, 10000)`, [uid, p]);
    await db.query(
      `INSERT INTO investment_transactions (user_id, portfolio_id, asset_id, type, trade_date, quantity, unit_price, gross_amount, fees, net_amount) VALUES ($1, $2, $3, 'buy', '2026-01-02', 100, 50, 5000, 10, 5010)`,
      [uid, p, a],
    );
    await db.query(
      `INSERT INTO investment_transactions (user_id, portfolio_id, asset_id, type, trade_date, quantity, unit_price, gross_amount, fees, net_amount) VALUES ($1, $2, $3, 'sell', '2026-02-01', 40, 60, 2400, 4, 2396)`,
      [uid, p, a],
    );
    await db.query(`INSERT INTO investment_prices (user_id, asset_id, price, price_date) VALUES ($1, $2, 55, '2026-03-01')`, [uid, a]);
    const counts = async () =>
      (
        await db.query<{ t: string; n: number }>(
          `SELECT 'p' AS t, count(*)::int AS n FROM investment_portfolios UNION ALL SELECT 'a', count(*)::int FROM investment_assets
           UNION ALL SELECT 't', count(*)::int FROM investment_transactions UNION ALL SELECT 'pr', count(*)::int FROM investment_prices
           UNION ALL SELECT 'm', count(*)::int FROM wallet_movements`,
        )
      ).rows;
    const before = await counts();

    expect((await runMigrations(db)).applied).toEqual(['0039_investment_alerts', '0040_investment_insights', '0041_investment_goals_concentration', '0042_corporate_actions', '0043_investment_transaction_notes', '0044_investment_clouds', '0045_market_admin', '0046_credit_card_installments', '0047_job_runs', '0048_stock_rewards', '0049_subscriptions', '0050_unified_points', '0051_association_partial_payments', '0052_gold_calculator', '0053_gold_calculator_formulas', '0054_gold_sales', '0055_association_payment_reversals', '0056_credit_card_repayment_reversals', '0057_zakat', '0058_gold_price_updates', '0059_market_index_observations', '0060_market_index_manual_closes', '0061_cloud_portfolio_cash', '0062_installment_line_control', '0063_installment_external_payments', '0064_certificate_return_receipt_method', '0065_freelance', '0066_xp_coverage', '0067_budget_threshold_alerts', '0068_account_currency_language', '0069_installment_loans', '0070_debt_payment_wallet_impact', '0071_device_tokens', '0072_card_statement_credits', '0073_credit_card_appearance', '0074_credit_card_deletion', '0075_wallet_order', '0076_silver', '0077_app_updates', '0078_app_releases', '0079_app_update_languages', '0080_billing', '0081_platform_wealth_silver', '0082_billing_period_fees', '0083_billing_telegram_url', '0084_billing_revenue_baseline', '0085_referrals', '0086_admin_support', '0087_assets', '0088_referral_paid_ladder', '0089_xp_price_rewards', '0090_multi_currency', '0091_conversion_settings', '0092_mcp', '0093_association_collection_income', '0094_financial_goals', '0095_life_events', '0096_life_event_entry_edits', '0097_market_news_integrity', '0098_price_history', '0099_strategy_lab', '0100_price_reading_time', '0101_investment_decisions', '0102_transaction_tags', '0104_request_ids_and_definer_search_path', '0105_association_twice_a_month', '0106_monitoring', '0107_market_data', '0108_reference_rates', '0109_fundamentals_calendar', '0110_trade_reviews', '0111_dividends_settlement_alerts', '0112_public_avatars', '0113_salary_postponements', '0114_asset_payment_plans', '0115_timeshare_years', '0116_investment_prices_asset_date', '0117_investment_price_request_ids', '0118_gamification_lock_order', '0119_association_half_turns', '0120_freelance_client_delete', '0121_login_known_devices', '0122_security_log_key', '0123_audit_log_integrity', '0124_runtime_role', '0125_mfa', '0126_security_log_key_default', '0127_calendar_tasks', '0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
    expect(await counts()).toEqual(before);
    const res = await app.inject({ method: 'GET', url: `/api/investments/portfolios/${p}`, headers: { cookie } });
    const d = res.json().data;
    expect(d.portfolio.concentrationLimit).toBe('25.00');
    // 60 shares left at 50.10 each (5,010 × 60/100 = 3,006); sold 40 for 2,396 net against 2,004 cost.
    expect(d.figures).toMatchObject({ cash: '7386.00', costBasis: '3006.00', realized: '392.00', holdingsValue: '3300.00', unrealized: '294.00', value: '10686.00', totalReturn: '686.00' });
    expect(d.sales).toEqual([expect.objectContaining({ quantity: '40', costOfSold: '2004.00', proceeds: '2396.00', realized: '392.00' })]);
    expect((await app.inject({ method: 'GET', url: '/api/investments/alerts', headers: { cookie } })).json().data).toEqual([]);
    await app.close();
    await db.close();
  });
});

describe('migration 0040_investment_insights', () => {
  it('changes no existing row: figures, dividends, alerts and wallets stay; the new tables start empty', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, schemaBefore('0040'));
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'm40@example.com', phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
    const cookie = String(reg.headers['set-cookie']).split(';')[0]!;
    const call = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => {
      const res = await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
      return { status: res.statusCode, body: res.json() };
    };
    const uid = (await db.query<{ id: number }>(`SELECT id FROM users WHERE email = 'm40@example.com'`)).rows[0]!.id;
    // Data recorded before 0040 (written directly: this build's API already expects later columns).
    const p = (await db.query<{ id: number }>(`INSERT INTO investment_portfolios (user_id, name) VALUES ($1, 'قبل 0040') RETURNING id`, [uid])).rows[0]!.id;
    const a = (await db.query<{ id: number }>(`INSERT INTO investment_assets (user_id, portfolio_id, name, symbol) VALUES ($1, $2, 'سهم', 'TSTN') RETURNING id`, [uid, p])).rows[0]!.id;
    await db.query(`INSERT INTO investment_transactions (user_id, portfolio_id, type, trade_date, gross_amount, net_amount) VALUES ($1, $2, 'deposit', '2026-01-01', 10000, 10000)`, [uid, p]);
    await db.query(
      `INSERT INTO investment_transactions (user_id, portfolio_id, asset_id, type, trade_date, quantity, unit_price, gross_amount, fees, net_amount) VALUES ($1, $2, $3, 'buy', '2026-01-02', 100, 50, 5000, 10, 5010)`,
      [uid, p, a],
    );
    await db.query(`INSERT INTO investment_transactions (user_id, portfolio_id, asset_id, type, trade_date, gross_amount, taxes, net_amount) VALUES ($1, $2, $3, 'dividend', '2026-02-01', 300, 30, 270)`, [uid, p, a]);
    await db.query(`INSERT INTO investment_prices (user_id, asset_id, price, price_date) VALUES ($1, $2, 60, '2026-03-01')`, [uid, a]);
    await db.query(`INSERT INTO investment_alerts (user_id, asset_id, condition, target_price) VALUES ($1, $2, 'price_above', 70)`, [uid, a]);
    const counts = async () =>
      (
        await db.query<{ t: string; n: number }>(
          `SELECT 'p' AS t, count(*)::int AS n FROM investment_portfolios UNION ALL SELECT 'a', count(*)::int FROM investment_assets
           UNION ALL SELECT 't', count(*)::int FROM investment_transactions UNION ALL SELECT 'pr', count(*)::int FROM investment_prices
           UNION ALL SELECT 'al', count(*)::int FROM investment_alerts UNION ALL SELECT 'r', count(*)::int FROM market_data_runs
           UNION ALL SELECT 'm', count(*)::int FROM wallet_movements`,
        )
      ).rows;
    const before = await counts();

    expect((await runMigrations(db)).applied).toEqual(['0040_investment_insights', '0041_investment_goals_concentration', '0042_corporate_actions', '0043_investment_transaction_notes', '0044_investment_clouds', '0045_market_admin', '0046_credit_card_installments', '0047_job_runs', '0048_stock_rewards', '0049_subscriptions', '0050_unified_points', '0051_association_partial_payments', '0052_gold_calculator', '0053_gold_calculator_formulas', '0054_gold_sales', '0055_association_payment_reversals', '0056_credit_card_repayment_reversals', '0057_zakat', '0058_gold_price_updates', '0059_market_index_observations', '0060_market_index_manual_closes', '0061_cloud_portfolio_cash', '0062_installment_line_control', '0063_installment_external_payments', '0064_certificate_return_receipt_method', '0065_freelance', '0066_xp_coverage', '0067_budget_threshold_alerts', '0068_account_currency_language', '0069_installment_loans', '0070_debt_payment_wallet_impact', '0071_device_tokens', '0072_card_statement_credits', '0073_credit_card_appearance', '0074_credit_card_deletion', '0075_wallet_order', '0076_silver', '0077_app_updates', '0078_app_releases', '0079_app_update_languages', '0080_billing', '0081_platform_wealth_silver', '0082_billing_period_fees', '0083_billing_telegram_url', '0084_billing_revenue_baseline', '0085_referrals', '0086_admin_support', '0087_assets', '0088_referral_paid_ladder', '0089_xp_price_rewards', '0090_multi_currency', '0091_conversion_settings', '0092_mcp', '0093_association_collection_income', '0094_financial_goals', '0095_life_events', '0096_life_event_entry_edits', '0097_market_news_integrity', '0098_price_history', '0099_strategy_lab', '0100_price_reading_time', '0101_investment_decisions', '0102_transaction_tags', '0104_request_ids_and_definer_search_path', '0105_association_twice_a_month', '0106_monitoring', '0107_market_data', '0108_reference_rates', '0109_fundamentals_calendar', '0110_trade_reviews', '0111_dividends_settlement_alerts', '0112_public_avatars', '0113_salary_postponements', '0114_asset_payment_plans', '0115_timeshare_years', '0116_investment_prices_asset_date', '0117_investment_price_request_ids', '0118_gamification_lock_order', '0119_association_half_turns', '0120_freelance_client_delete', '0121_login_known_devices', '0122_security_log_key', '0123_audit_log_integrity', '0124_runtime_role', '0125_mfa', '0126_security_log_key_default', '0127_calendar_tasks', '0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
    expect(await counts()).toEqual(before);
    // 100 shares at 60 + cash 10,000 − 5,010 + 270.
    expect((await call('GET', `/api/investments/portfolios/${p}`)).body.data.figures).toMatchObject({ cash: '5260.00', holdingsValue: '6000.00', value: '11260.00', unrealized: '990.00', dividends: '270.00', totalReturn: '1260.00' });
    // The dividend recorded before is listed as received (no record needed) and counted once.
    const div = (await call('GET', `/api/investments/portfolios/${p}/dividends`)).body.data;
    expect(div).toMatchObject({ records: [], figuresDividends: '270.00', summary: { received: { net: '270.00', count: 1 } } });
    for (const t of ['investment_dividends', 'investment_journal_entries', 'investment_scenarios', 'investment_rebalance_plans', 'market_benchmark_closes', 'market_news']) {
      expect((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0]!.n, t).toBe(0);
    }
    await db.query(`INSERT INTO market_data_runs (provider, kind, status, started_at) VALUES ('mock', 'news', 'ok', now())`);
    await app.close();
    await db.close();
  });
});

describe('migration 0041_investment_goals_concentration', () => {
  it('changes no existing row; portfolios keep their threshold and get the new defaults, stocks no sector; goals and alerts start empty', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, schemaBefore('0041'));
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'm41@example.com', phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
    const cookie = String(reg.headers['set-cookie']).split(';')[0]!;
    const call = async (method: 'GET' | 'POST', url: string, payload?: object) => {
      const res = await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
      return { status: res.statusCode, body: res.json() };
    };
    const uid = (await db.query<{ id: number }>(`SELECT id FROM users WHERE email = 'm41@example.com'`)).rows[0]!.id;
    const wallet = (await call('POST', '/api/wallets', { name: 'محفظة نقدية', type: 'cash', openingBalance: '3000', openingDate: '2026-01-01' })).body.data.id;
    // Data recorded before 0041 (written directly: this build's API already expects the new columns).
    const p = (await db.query<{ id: number }>(`INSERT INTO investment_portfolios (user_id, name, concentration_limit) VALUES ($1, 'قبل 0041', 30) RETURNING id`, [uid])).rows[0]!.id;
    const a = (await db.query<{ id: number }>(`INSERT INTO investment_assets (user_id, portfolio_id, name, symbol) VALUES ($1, $2, 'سهم', 'TSTO') RETURNING id`, [uid, p])).rows[0]!.id;
    await db.query(`INSERT INTO investment_transactions (user_id, portfolio_id, type, trade_date, gross_amount, net_amount) VALUES ($1, $2, 'deposit', '2026-01-01', 10000, 10000)`, [uid, p]);
    await db.query(
      `INSERT INTO investment_transactions (user_id, portfolio_id, asset_id, type, trade_date, quantity, unit_price, gross_amount, net_amount) VALUES ($1, $2, $3, 'buy', '2026-01-02', 100, 50, 5000, 5000)`,
      [uid, p, a],
    );
    await db.query(
      `INSERT INTO investment_transactions (user_id, portfolio_id, asset_id, type, trade_date, quantity, unit_price, gross_amount, fees, net_amount) VALUES ($1, $2, $3, 'sell', '2026-02-01', 20, 70, 1400, 5, 1395)`,
      [uid, p, a],
    );
    await db.query(`INSERT INTO investment_prices (user_id, asset_id, price, price_date) VALUES ($1, $2, 60, '2026-03-01')`, [uid, a]);
    await db.query(`INSERT INTO investment_journal_entries (user_id, portfolio_id, asset_id, entry_date, kind, title) VALUES ($1, $2, $3, '2026-01-02', 'buy', 'سبب الشراء')`, [uid, p, a]);
    const counts = async () =>
      (
        await db.query<{ t: string; n: number }>(
          `SELECT 'p' AS t, count(*)::int AS n FROM investment_portfolios UNION ALL SELECT 'a', count(*)::int FROM investment_assets
           UNION ALL SELECT 't', count(*)::int FROM investment_transactions UNION ALL SELECT 'pr', count(*)::int FROM investment_prices
           UNION ALL SELECT 'j', count(*)::int FROM investment_journal_entries UNION ALL SELECT 'n', count(*)::int FROM notifications
           UNION ALL SELECT 'm', count(*)::int FROM wallet_movements`,
        )
      ).rows;
    const before = await counts();

    expect((await runMigrations(db)).applied).toEqual(['0041_investment_goals_concentration', '0042_corporate_actions', '0043_investment_transaction_notes', '0044_investment_clouds', '0045_market_admin', '0046_credit_card_installments', '0047_job_runs', '0048_stock_rewards', '0049_subscriptions', '0050_unified_points', '0051_association_partial_payments', '0052_gold_calculator', '0053_gold_calculator_formulas', '0054_gold_sales', '0055_association_payment_reversals', '0056_credit_card_repayment_reversals', '0057_zakat', '0058_gold_price_updates', '0059_market_index_observations', '0060_market_index_manual_closes', '0061_cloud_portfolio_cash', '0062_installment_line_control', '0063_installment_external_payments', '0064_certificate_return_receipt_method', '0065_freelance', '0066_xp_coverage', '0067_budget_threshold_alerts', '0068_account_currency_language', '0069_installment_loans', '0070_debt_payment_wallet_impact', '0071_device_tokens', '0072_card_statement_credits', '0073_credit_card_appearance', '0074_credit_card_deletion', '0075_wallet_order', '0076_silver', '0077_app_updates', '0078_app_releases', '0079_app_update_languages', '0080_billing', '0081_platform_wealth_silver', '0082_billing_period_fees', '0083_billing_telegram_url', '0084_billing_revenue_baseline', '0085_referrals', '0086_admin_support', '0087_assets', '0088_referral_paid_ladder', '0089_xp_price_rewards', '0090_multi_currency', '0091_conversion_settings', '0092_mcp', '0093_association_collection_income', '0094_financial_goals', '0095_life_events', '0096_life_event_entry_edits', '0097_market_news_integrity', '0098_price_history', '0099_strategy_lab', '0100_price_reading_time', '0101_investment_decisions', '0102_transaction_tags', '0104_request_ids_and_definer_search_path', '0105_association_twice_a_month', '0106_monitoring', '0107_market_data', '0108_reference_rates', '0109_fundamentals_calendar', '0110_trade_reviews', '0111_dividends_settlement_alerts', '0112_public_avatars', '0113_salary_postponements', '0114_asset_payment_plans', '0115_timeshare_years', '0116_investment_prices_asset_date', '0117_investment_price_request_ids', '0118_gamification_lock_order', '0119_association_half_turns', '0120_freelance_client_delete', '0121_login_known_devices', '0122_security_log_key', '0123_audit_log_integrity', '0124_runtime_role', '0125_mfa', '0126_security_log_key_default', '0127_calendar_tasks', '0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
    expect(await counts()).toEqual(before);
    const d = (await call('GET', `/api/investments/portfolios/${p}`)).body.data;
    // The existing threshold stays the stock warning; the new ones get their defaults.
    expect(d.portfolio).toMatchObject({ concentrationLimit: '30.00', concentrationHighLimit: '40.00', sectorLimit: '50.00' });
    expect(d.assets[0].sector).toBeNull();
    // 80 shares at 60 + cash 6,395; sold 20 for 1,395 net against 1,000 cost.
    expect(d.figures).toMatchObject({ cash: '6395.00', holdingsValue: '4800.00', value: '11195.00', realized: '395.00' });
    expect(d.concentration.settings).toEqual({ stockWarning: '30.00', stockHigh: '40.00', sectorWarning: '50.00' });
    expect((await call('GET', '/api/investments/goals')).body.data).toEqual([]);
    expect((await call('GET', '/api/investments/realized')).body.data.summary.totals).toMatchObject({ sales: 1, net: '395.00' });
    for (const t of ['investment_goals', 'investment_goal_portfolios', 'investment_concentration_alerts']) {
      expect((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0]!.n, t).toBe(0);
    }
    expect((await call('GET', '/api/wallets')).body.data.find((w: { id: number }) => w.id === wallet).balance.balance).toBe('3000.00');
    await app.close();
    await db.close();
  });
});

describe('migration 0042_corporate_actions', () => {
  it('changes no existing row: figures and dividend records stay (now unverified, not cancelled); corporate actions start empty', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, schemaBefore('0042'));
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'm42@example.com', phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
    const cookie = String(reg.headers['set-cookie']).split(';')[0]!;
    const call = async (url: string) => (await app.inject({ method: 'GET', url, headers: { cookie } })).json();
    const uid = (await db.query<{ id: number }>(`SELECT id FROM users WHERE email = 'm42@example.com'`)).rows[0]!.id;
    // Data recorded before 0042 (written directly: this build's API already expects the new columns).
    const p = (await db.query<{ id: number }>(`INSERT INTO investment_portfolios (user_id, name) VALUES ($1, 'قبل 0042') RETURNING id`, [uid])).rows[0]!.id;
    const a = (await db.query<{ id: number }>(`INSERT INTO investment_assets (user_id, portfolio_id, name, symbol) VALUES ($1, $2, 'سهم', 'TSTZ') RETURNING id`, [uid, p])).rows[0]!.id;
    await db.query(`INSERT INTO investment_transactions (user_id, portfolio_id, type, trade_date, gross_amount, net_amount) VALUES ($1, $2, 'deposit', '2026-01-01', 10000, 10000)`, [uid, p]);
    await db.query(
      `INSERT INTO investment_transactions (user_id, portfolio_id, asset_id, type, trade_date, quantity, unit_price, gross_amount, net_amount) VALUES ($1, $2, $3, 'buy', '2026-01-02', 100, 50, 5000, 5000)`,
      [uid, p, a],
    );
    await db.query(`INSERT INTO investment_prices (user_id, asset_id, price, price_date) VALUES ($1, $2, 60, '2026-03-01')`, [uid, a]);
    await db.query(`INSERT INTO investment_dividends (user_id, asset_id, status, per_share, quantity, gross_amount, net_amount, payment_date) VALUES ($1, $2, 'announced', 1, 100, 100, 100, '2026-06-01')`, [uid, a]);
    const counts = async () =>
      (
        await db.query<{ t: string; n: number }>(
          `SELECT 'p' AS t, count(*)::int AS n FROM investment_portfolios UNION ALL SELECT 'a', count(*)::int FROM investment_assets
           UNION ALL SELECT 't', count(*)::int FROM investment_transactions UNION ALL SELECT 'd', count(*)::int FROM investment_dividends
           UNION ALL SELECT 'm', count(*)::int FROM wallet_movements`,
        )
      ).rows;
    const before = await counts();

    expect((await runMigrations(db)).applied).toEqual(['0042_corporate_actions', '0043_investment_transaction_notes', '0044_investment_clouds', '0045_market_admin', '0046_credit_card_installments', '0047_job_runs', '0048_stock_rewards', '0049_subscriptions', '0050_unified_points', '0051_association_partial_payments', '0052_gold_calculator', '0053_gold_calculator_formulas', '0054_gold_sales', '0055_association_payment_reversals', '0056_credit_card_repayment_reversals', '0057_zakat', '0058_gold_price_updates', '0059_market_index_observations', '0060_market_index_manual_closes', '0061_cloud_portfolio_cash', '0062_installment_line_control', '0063_installment_external_payments', '0064_certificate_return_receipt_method', '0065_freelance', '0066_xp_coverage', '0067_budget_threshold_alerts', '0068_account_currency_language', '0069_installment_loans', '0070_debt_payment_wallet_impact', '0071_device_tokens', '0072_card_statement_credits', '0073_credit_card_appearance', '0074_credit_card_deletion', '0075_wallet_order', '0076_silver', '0077_app_updates', '0078_app_releases', '0079_app_update_languages', '0080_billing', '0081_platform_wealth_silver', '0082_billing_period_fees', '0083_billing_telegram_url', '0084_billing_revenue_baseline', '0085_referrals', '0086_admin_support', '0087_assets', '0088_referral_paid_ladder', '0089_xp_price_rewards', '0090_multi_currency', '0091_conversion_settings', '0092_mcp', '0093_association_collection_income', '0094_financial_goals', '0095_life_events', '0096_life_event_entry_edits', '0097_market_news_integrity', '0098_price_history', '0099_strategy_lab', '0100_price_reading_time', '0101_investment_decisions', '0102_transaction_tags', '0104_request_ids_and_definer_search_path', '0105_association_twice_a_month', '0106_monitoring', '0107_market_data', '0108_reference_rates', '0109_fundamentals_calendar', '0110_trade_reviews', '0111_dividends_settlement_alerts', '0112_public_avatars', '0113_salary_postponements', '0114_asset_payment_plans', '0115_timeshare_years', '0116_investment_prices_asset_date', '0117_investment_price_request_ids', '0118_gamification_lock_order', '0119_association_half_turns', '0120_freelance_client_delete', '0121_login_known_devices', '0122_security_log_key', '0123_audit_log_integrity', '0124_runtime_role', '0125_mfa', '0126_security_log_key_default', '0127_calendar_tasks', '0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
    expect(await counts()).toEqual(before);
    const d = (await call(`/api/investments/portfolios/${p}`)).data;
    expect(d.figures).toMatchObject({ cash: '5000.00', holdingsValue: '6000.00', value: '11000.00', unrealized: '1000.00', pendingCostHoldings: 0 });
    expect(d.corporateEvents).toEqual([]);
    expect(d.holdings[0]).toMatchObject({ quantity: '100', costPending: false });
    const div = (await call(`/api/investments/portfolios/${p}/dividends`)).data;
    expect(div.records[0]).toMatchObject({ status: 'announced', recordDate: null, verification: 'unverified', source: 'manual', cancelledAt: null });
    expect((await call('/api/investments/corporate-actions')).data.rows).toEqual([expect.objectContaining({ kind: 'cash_dividend', state: 'announced' })]);
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_corporate_actions')).rows[0]!.n).toBe(0);
    await app.close();
    await db.close();
  });
});

describe('migration 0043_investment_transaction_notes', () => {
  it('changes no row; the app may edit a transaction note but still not its amounts', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, migrations.filter((m) => m.id < '0043'));
    const uid = (await db.query<{ id: number }>(`INSERT INTO users (email) VALUES ('m43@example.com') RETURNING id`)).rows[0]!.id;
    const p = (await db.query<{ id: number }>(`INSERT INTO investment_portfolios (user_id, name) VALUES ($1, 'قبل 0043') RETURNING id`, [uid])).rows[0]!.id;
    const t = (await db.query<{ id: number }>(`INSERT INTO investment_transactions (user_id, portfolio_id, type, trade_date, gross_amount, net_amount, notes) VALUES ($1, $2, 'deposit', '2026-01-01', 10000, 10000, 'قديمة') RETURNING id`, [uid, p])).rows[0]!.id;
    // Columns added later (0049: subscription link and reference; 0061: cloud transfer link) are new and empty; every existing value stays.
    const snapshot = async () => (await db.query<Record<string, unknown>>('SELECT * FROM investment_transactions ORDER BY id')).rows.map(({ subscription_id: _s, external_reference: _r, cloud_transaction_id: _c, fee_category: _f, ...row }) => row);
    const before = await snapshot();
    expect((await runMigrations(db)).applied).toEqual(['0043_investment_transaction_notes', '0044_investment_clouds', '0045_market_admin', '0046_credit_card_installments', '0047_job_runs', '0048_stock_rewards', '0049_subscriptions', '0050_unified_points', '0051_association_partial_payments', '0052_gold_calculator', '0053_gold_calculator_formulas', '0054_gold_sales', '0055_association_payment_reversals', '0056_credit_card_repayment_reversals', '0057_zakat', '0058_gold_price_updates', '0059_market_index_observations', '0060_market_index_manual_closes', '0061_cloud_portfolio_cash', '0062_installment_line_control', '0063_installment_external_payments', '0064_certificate_return_receipt_method', '0065_freelance', '0066_xp_coverage', '0067_budget_threshold_alerts', '0068_account_currency_language', '0069_installment_loans', '0070_debt_payment_wallet_impact', '0071_device_tokens', '0072_card_statement_credits', '0073_credit_card_appearance', '0074_credit_card_deletion', '0075_wallet_order', '0076_silver', '0077_app_updates', '0078_app_releases', '0079_app_update_languages', '0080_billing', '0081_platform_wealth_silver', '0082_billing_period_fees', '0083_billing_telegram_url', '0084_billing_revenue_baseline', '0085_referrals', '0086_admin_support', '0087_assets', '0088_referral_paid_ladder', '0089_xp_price_rewards', '0090_multi_currency', '0091_conversion_settings', '0092_mcp', '0093_association_collection_income', '0094_financial_goals', '0095_life_events', '0096_life_event_entry_edits', '0097_market_news_integrity', '0098_price_history', '0099_strategy_lab', '0100_price_reading_time', '0101_investment_decisions', '0102_transaction_tags', '0103_user_avatars', '0104_request_ids_and_definer_search_path', '0105_association_twice_a_month', '0106_monitoring', '0107_market_data', '0108_reference_rates', '0109_fundamentals_calendar', '0110_trade_reviews', '0111_dividends_settlement_alerts', '0112_public_avatars', '0113_salary_postponements', '0114_asset_payment_plans', '0115_timeshare_years', '0116_investment_prices_asset_date', '0117_investment_price_request_ids', '0118_gamification_lock_order', '0119_association_half_turns', '0120_freelance_client_delete', '0121_login_known_devices', '0122_security_log_key', '0123_audit_log_integrity', '0124_runtime_role', '0125_mfa', '0126_security_log_key_default', '0127_calendar_tasks', '0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
    expect(await snapshot()).toEqual(before);
    expect((await db.query('SELECT subscription_id, external_reference, cloud_transaction_id FROM investment_transactions')).rows).toEqual([{ subscription_id: null, external_reference: null, cloud_transaction_id: null }]);
    const asApp = async (sql: string) =>
      db.transaction(async (tx) => {
        await tx.query(`SELECT set_config('app.user_id', $1, true)`, [String(uid)]);
        await tx.exec('SET LOCAL ROLE pfm_app');
        return tx.query(sql);
      });
    await asApp(`UPDATE investment_transactions SET notes = 'جديدة' WHERE id = ${t}`);
    expect((await db.query<{ notes: string }>('SELECT notes FROM investment_transactions WHERE id = $1', [t])).rows[0]!.notes).toBe('جديدة');
    await expect(asApp(`UPDATE investment_transactions SET gross_amount = 1, net_amount = 1 WHERE id = ${t}`)).rejects.toThrow(/permission denied/);
    await expect(asApp(`DELETE FROM investment_transactions WHERE id = ${t}`)).rejects.toThrow(/permission denied/);
    await db.close();
  });
});

describe('migrations 0044_investment_clouds and 0045_market_admin', () => {
  it('change no existing row: wallet movements, portfolios and the security catalogue stay; EGX is seeded; settings default; clouds start empty', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, migrations.filter((m) => m.id < '0044'));
    const uid = (await db.query<{ id: number }>(`INSERT INTO users (email) VALUES ('m44@example.com') RETURNING id`)).rows[0]!.id;
    const w = (await db.query<{ id: number }>(`INSERT INTO wallets (user_id, name, type, opening_balance, opening_date) VALUES ($1, 'بنك', 'bank', 1000, '2026-01-01') RETURNING id`, [uid])).rows[0]!.id;
    const p = (await db.query<{ id: number }>(`INSERT INTO investment_portfolios (user_id, name, funding_mode) VALUES ($1, 'قبل 0044', 'linked') RETURNING id`, [uid])).rows[0]!.id;
    await db.query(`INSERT INTO investment_transactions (user_id, portfolio_id, type, trade_date, gross_amount, net_amount, wallet_id) VALUES ($1, $2, 'deposit', '2026-01-02', 300, 300, $3)`, [uid, p, w]);
    await db.query(`INSERT INTO market_securities (symbol, name_en, provider) VALUES ('TSTZ', 'Test Z', 'mock')`);
    const snapshot = async () => ({
      movements: (await db.query('SELECT kind, source_id, wallet_id, date, amount FROM wallet_movements ORDER BY kind, source_id')).rows,
      securities: (await db.query('SELECT id, exchange, symbol, name_en, name_ar, provider, active, verified_at FROM market_securities ORDER BY id')).rows,
      portfolios: (await db.query('SELECT * FROM investment_portfolios ORDER BY id')).rows,
    });
    const before = await snapshot();
    expect((await runMigrations(db, migrations.filter((m) => m.id < '0046'))).applied).toEqual(['0044_investment_clouds', '0045_market_admin']);
    expect(await snapshot()).toEqual(before);
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_clouds')).rows[0]!.n).toBe(0);
    expect((await db.query('SELECT code, name_ar, currency, timezone, trading_days, session_open FROM market_exchanges')).rows).toEqual([
      { code: 'EGX', name_ar: 'البورصة المصرية', currency: 'EGP', timezone: 'Africa/Cairo', trading_days: [], session_open: null },
    ]);
    expect((await db.query('SELECT auto_refresh, symbols_refresh_days FROM market_settings')).rows).toEqual([{ auto_refresh: true, symbols_refresh_days: 7 }]);
    expect((await db.query('SELECT admin_edited_at, admin_archived FROM market_securities')).rows).toEqual([{ admin_edited_at: null, admin_archived: false }]);
    // A security must now name a known exchange.
    await expect(db.query(`INSERT INTO market_securities (exchange, symbol, provider) VALUES ('NONE', 'TSTY', 'manual')`)).rejects.toThrow();
    await db.close();
  });
});

describe('migration 0046_credit_card_installments', () => {
  it('changes no existing row: cards, charges, closed statements, expenses and balances stay; plans start empty', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, migrations.filter((m) => m.id < '0046'));
    const uid = (await db.query<{ id: number }>(`INSERT INTO users (email) VALUES ('m46@example.com') RETURNING id`)).rows[0]!.id;
    const cat = (await db.query<{ id: number }>(`INSERT INTO expense_categories (user_id, name) VALUES ($1, 'مشتريات') RETURNING id`, [uid])).rows[0]!.id;
    const w = (await db.query<{ id: number }>(`INSERT INTO wallets (user_id, name, type, opening_balance, opening_date) VALUES ($1, 'بطاقة', 'card', -500, '2026-01-01') RETURNING id`, [uid])).rows[0]!.id;
    const card = (
      await db.query<{ id: number }>(
        `INSERT INTO credit_cards (user_id, wallet_id, name, credit_limit, repayment_mode, statement_closing_day, due_rule, payment_due_days)
         VALUES ($1, $2, 'بطاقة', 20000, 'statement', 20, 'days_after_close', 15) RETURNING id`,
        [uid, w],
      )
    ).rows[0]!.id;
    const e = (await db.query<{ id: number }>(`INSERT INTO expense_transactions (user_id, date, amount, category_id, wallet_id) VALUES ($1, '2026-02-10', 1200, $2, $3) RETURNING id`, [uid, cat, w])).rows[0]!.id;
    const st = (
      await db.query<{ id: number }>(
        `INSERT INTO credit_card_statements (user_id, card_id, period_start, period_end, due_date, balance) VALUES ($1, $2, '2026-01-21', '2026-02-20', '2026-03-07', 1200) RETURNING id`,
        [uid, card],
      )
    ).rows[0]!.id;
    await db.query(
      `INSERT INTO credit_card_charges (user_id, card_id, movement_kind, source_id, charge_date, posting_date, statement_id) VALUES ($1, $2, 'expense', $3, '2026-02-10', '2026-02-10', $4)`,
      [uid, card, e, st],
    );
    const snapshot = async () => ({
      // The look columns 0073 adds (defaults checked below) aren't there before.
      cards: (await db.query('SELECT * FROM credit_cards ORDER BY id')).rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !LATER_CARD_COLUMNS.includes(k)))),
      statements: (await db.query('SELECT * FROM credit_card_statements ORDER BY id')).rows,
      charges: (await db.query('SELECT * FROM credit_card_charges ORDER BY id')).rows,
      // The payment instrument column 0131 adds (empty, checked below) and 0140's subcategory (empty) aren't there before.
      expenses: (await db.query('SELECT * FROM expense_transactions ORDER BY id')).rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !['instrument_id', 'subcategory_id', 'original_amount', 'original_currency', 'original_rate'].includes(k)))),
      movements: (await db.query('SELECT kind, source_id, wallet_id, date, amount FROM wallet_movements ORDER BY kind, source_id')).rows,
      balance: (await db.query(`SELECT opening_balance FROM wallets WHERE id = $1`, [w])).rows,
    });
    const before = await snapshot();
    expect((await runMigrations(db)).applied).toEqual(['0046_credit_card_installments', '0047_job_runs', '0048_stock_rewards', '0049_subscriptions', '0050_unified_points', '0051_association_partial_payments', '0052_gold_calculator', '0053_gold_calculator_formulas', '0054_gold_sales', '0055_association_payment_reversals', '0056_credit_card_repayment_reversals', '0057_zakat', '0058_gold_price_updates', '0059_market_index_observations', '0060_market_index_manual_closes', '0061_cloud_portfolio_cash', '0062_installment_line_control', '0063_installment_external_payments', '0064_certificate_return_receipt_method', '0065_freelance', '0066_xp_coverage', '0067_budget_threshold_alerts', '0068_account_currency_language', '0069_installment_loans', '0070_debt_payment_wallet_impact', '0071_device_tokens', '0072_card_statement_credits', '0073_credit_card_appearance', '0074_credit_card_deletion', '0075_wallet_order', '0076_silver', '0077_app_updates', '0078_app_releases', '0079_app_update_languages', '0080_billing', '0081_platform_wealth_silver', '0082_billing_period_fees', '0083_billing_telegram_url', '0084_billing_revenue_baseline', '0085_referrals', '0086_admin_support', '0087_assets', '0088_referral_paid_ladder', '0089_xp_price_rewards', '0090_multi_currency', '0091_conversion_settings', '0092_mcp', '0093_association_collection_income', '0094_financial_goals', '0095_life_events', '0096_life_event_entry_edits', '0097_market_news_integrity', '0098_price_history', '0099_strategy_lab', '0100_price_reading_time', '0101_investment_decisions', '0102_transaction_tags', '0103_user_avatars', '0104_request_ids_and_definer_search_path', '0105_association_twice_a_month', '0106_monitoring', '0107_market_data', '0108_reference_rates', '0109_fundamentals_calendar', '0110_trade_reviews', '0111_dividends_settlement_alerts', '0112_public_avatars', '0113_salary_postponements', '0114_asset_payment_plans', '0115_timeshare_years', '0116_investment_prices_asset_date', '0117_investment_price_request_ids', '0118_gamification_lock_order', '0119_association_half_turns', '0120_freelance_client_delete', '0121_login_known_devices', '0122_security_log_key', '0123_audit_log_integrity', '0124_runtime_role', '0125_mfa', '0126_security_log_key_default', '0127_calendar_tasks', '0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
    expect(await snapshot()).toEqual(before);
    expect((await db.query(`SELECT ${CARD_LOOK_COLUMNS.join(', ')} FROM credit_cards`)).rows).toEqual([{ nickname: null, network: null, color: null, accent_color: null, number_display: 'last_four' }]);
    expect((await db.query('SELECT deleted_at FROM credit_cards')).rows).toEqual([{ deleted_at: null }]);
    expect((await db.query('SELECT instrument_id FROM expense_transactions')).rows).toEqual([{ instrument_id: null }]);
    // 0142's original amount, currency and rate: empty for an existing expense.
    expect((await db.query('SELECT original_amount, original_currency, original_rate FROM expense_transactions')).rows).toEqual([{ original_amount: null, original_currency: null, original_rate: null }]);
    for (const t of ['credit_card_installment_plans', 'credit_card_installments', 'credit_card_installment_events']) {
      expect((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0]!.n).toBe(0);
    }
    // A line on a closed statement can never be marked replaced.
    const plan = (
      await db.query<{ id: number }>(
        `INSERT INTO credit_card_installment_plans (user_id, card_id, description, purchase_date, purchase_amount, installment_count, first_due_date, method, purchase_expense_id)
         VALUES ($1, $2, 'تجربة', '2026-02-10', 1200, 1, '2026-03-07', 'interest_free', $3) RETURNING id`,
        [uid, card, e],
      )
    ).rows[0]!.id;
    const line = (
      await db.query<{ id: number }>(
        `INSERT INTO credit_card_installments (user_id, plan_id, number, kind, billing_date, due_date, principal, interest, fees, statement_id)
         VALUES ($1, $2, 1, 'installment', '2026-02-20', '2026-03-07', 1200, 0, 0, $3) RETURNING id`,
        [uid, plan, st],
      )
    ).rows[0]!.id;
    await expect(db.query(`UPDATE credit_card_installments SET status = 'replaced', replaced_at = now() WHERE id = $1`, [line])).rejects.toThrow();
    // A cancelled plan owns no expense.
    await expect(db.query(`UPDATE credit_card_installment_plans SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'x' WHERE id = $1`, [plan])).rejects.toThrow();
    await db.close();
  });
});

describe('migration 0049_subscriptions', () => {
  it('changes no existing row: transactions, corporate actions, wallet movements and point rules stay; new tables start empty; the new rules hold', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, migrations.filter((m) => m.id < '0049'));
    const uid = (await db.query<{ id: number }>(`INSERT INTO users (email) VALUES ('m49@example.com') RETURNING id`)).rows[0]!.id;
    const w = (await db.query<{ id: number }>(`INSERT INTO wallets (user_id, name, type, opening_balance, opening_date) VALUES ($1, 'بنك', 'bank', 1000, '2026-01-01') RETURNING id`, [uid])).rows[0]!.id;
    const p = (await db.query<{ id: number }>(`INSERT INTO investment_portfolios (user_id, name, funding_mode) VALUES ($1, 'قبل 0049', 'linked') RETURNING id`, [uid])).rows[0]!.id;
    const a = (await db.query<{ id: number }>(`INSERT INTO investment_assets (user_id, portfolio_id, name, symbol) VALUES ($1, $2, 'سهم', 'TSTM') RETURNING id`, [uid, p])).rows[0]!.id;
    await db.query(`INSERT INTO investment_transactions (user_id, portfolio_id, type, trade_date, gross_amount, net_amount, wallet_id) VALUES ($1, $2, 'deposit', '2026-01-02', 5000, 5000, $3)`, [uid, p, w]);
    const b = (
      await db.query<{ id: number }>(
        `INSERT INTO investment_transactions (user_id, portfolio_id, asset_id, type, trade_date, quantity, unit_price, gross_amount, fees, net_amount) VALUES ($1, $2, $3, 'buy', '2026-01-03', 100, 10, 1000, 5, 1005) RETURNING id`,
        [uid, p, a],
      )
    ).rows[0]!.id;
    await db.query(
      `INSERT INTO investment_corporate_actions (user_id, portfolio_id, asset_id, action_type, ratio_new, ratio_base, eligible_quantity, subscription_price, exercise_transaction_id, exercised_quantity)
       VALUES ($1, $2, $3, 'rights', 1, 4, 100, 10, $4, 25)`,
      [uid, p, a, b],
    );
    const snapshot = async () => ({
      transactions: (await db.query<Record<string, unknown>>('SELECT * FROM investment_transactions ORDER BY id')).rows.map(({ subscription_id: _s, external_reference: _r, cloud_transaction_id: _c, fee_category: _f, ...row }) => row),
      actions: (await db.query<Record<string, unknown>>('SELECT * FROM investment_corporate_actions ORDER BY id')).rows.map(
        ({ offering_id: _o, eligibility_status: _e, eligibility_basis: _b, eligibility_checked_at: _c, rights_tradable: _t, rights_symbol: _y, rights_trading_start: _ts, rights_trading_end: _te, ...row }) => row,
      ),
      movements: (await db.query('SELECT kind, source_id, wallet_id, date, amount FROM wallet_movements ORDER BY kind, source_id')).rows,
      rules: (await db.query('SELECT rule, kind, points, enabled FROM stock_point_rules ORDER BY rule')).rows,
    });
    const before = await snapshot();
    expect((await runMigrations(db)).applied).toEqual(['0049_subscriptions', '0050_unified_points', '0051_association_partial_payments', '0052_gold_calculator', '0053_gold_calculator_formulas', '0054_gold_sales', '0055_association_payment_reversals', '0056_credit_card_repayment_reversals', '0057_zakat', '0058_gold_price_updates', '0059_market_index_observations', '0060_market_index_manual_closes', '0061_cloud_portfolio_cash', '0062_installment_line_control', '0063_installment_external_payments', '0064_certificate_return_receipt_method', '0065_freelance', '0066_xp_coverage', '0067_budget_threshold_alerts', '0068_account_currency_language', '0069_installment_loans', '0070_debt_payment_wallet_impact', '0071_device_tokens', '0072_card_statement_credits', '0073_credit_card_appearance', '0074_credit_card_deletion', '0075_wallet_order', '0076_silver', '0077_app_updates', '0078_app_releases', '0079_app_update_languages', '0080_billing', '0081_platform_wealth_silver', '0082_billing_period_fees', '0083_billing_telegram_url', '0084_billing_revenue_baseline', '0085_referrals', '0086_admin_support', '0087_assets', '0088_referral_paid_ladder', '0089_xp_price_rewards', '0090_multi_currency', '0091_conversion_settings', '0092_mcp', '0093_association_collection_income', '0094_financial_goals', '0095_life_events', '0096_life_event_entry_edits', '0097_market_news_integrity', '0098_price_history', '0099_strategy_lab', '0100_price_reading_time', '0101_investment_decisions', '0102_transaction_tags', '0103_user_avatars', '0104_request_ids_and_definer_search_path', '0105_association_twice_a_month', '0106_monitoring', '0107_market_data', '0108_reference_rates', '0109_fundamentals_calendar', '0110_trade_reviews', '0111_dividends_settlement_alerts', '0112_public_avatars', '0113_salary_postponements', '0114_asset_payment_plans', '0115_timeshare_years', '0116_investment_prices_asset_date', '0117_investment_price_request_ids', '0118_gamification_lock_order', '0119_association_half_turns', '0120_freelance_client_delete', '0121_login_known_devices', '0122_security_log_key', '0123_audit_log_integrity', '0124_runtime_role', '0125_mfa', '0126_security_log_key_default', '0127_calendar_tasks', '0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
    const after = await snapshot();
    expect(after.transactions).toEqual(before.transactions);
    expect(after.actions).toEqual(before.actions);
    expect(after.movements).toEqual(before.movements);
    // Only the nine new rules are added.
    expect(after.rules.filter((r) => !before.rules.some((x) => (x as { rule: string }).rule === (r as { rule: string }).rule))).toHaveLength(9);
    expect((await db.query('SELECT eligibility_status, offering_id FROM investment_corporate_actions')).rows).toEqual([{ eligibility_status: 'unverified', offering_id: null }]);
    for (const t of ['market_offerings', 'investment_offerings', 'investment_subscription_applications', 'investment_subscription_allocations', 'investment_rights_movements']) {
      expect((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0]!.n, t).toBe(0);
    }
    // A subscription payment needs its application; a calendar entry needs its source.
    await expect(db.query(`INSERT INTO investment_transactions (user_id, portfolio_id, type, trade_date, gross_amount, net_amount) VALUES ($1, $2, 'subscription_payment', '2026-01-04', 10, 10)`, [uid, p])).rejects.toThrow();
    await expect(db.query(`INSERT INTO market_offerings (offering_type, company_name) VALUES ('ipo', 'بدون مصدر')`)).rejects.toThrow();
    // The app role reads the calendar but cannot write it, and cannot rewrite a rights movement.
    const asApp = async (sql: string) =>
      db.transaction(async (tx) => {
        await tx.query(`SELECT set_config('app.user_id', $1, true)`, [String(uid)]);
        await tx.exec('SET LOCAL ROLE pfm_app');
        return tx.query(sql);
      });
    await asApp('SELECT * FROM market_offerings');
    await expect(asApp(`INSERT INTO market_offerings (offering_type, company_name, verified_on, source_name) VALUES ('ipo', 'x', '2026-01-01', 'x')`)).rejects.toThrow(/permission denied/);
    await expect(asApp(`UPDATE investment_rights_movements SET quantity = 1`)).rejects.toThrow(/permission denied/);
    await db.close();
  });
});

describe('migration 0050_unified_points', () => {
  it('moves every stock award into the global ledger once, adds its points to the global total once, keeps leagues and records the run', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, migrations.filter((m) => m.id < '0050'));
    const uid = (await db.query<{ id: number }>(`INSERT INTO users (email) VALUES ('m50@example.com') RETURNING id`)).rows[0]!.id;
    // Existing global XP (not stock) and its profile / league.
    await db.query(`INSERT INTO xp_transactions (user_id, action, category, cap_group, xp, dedupe_key, day, period) VALUES ($1, 'wallet_created', 'organizing', 'wallets', 20, 'wallet_created:wallets:1', '2026-09-03', '2026-09')`, [uid]);
    await db.query(`INSERT INTO gamification_profiles (user_id, total_xp) VALUES ($1, 20)`, [uid]);
    await db.query(`INSERT INTO league_memberships (user_id, period, league, xp) VALUES ($1, '2026-09', 'bronze', 20)`, [uid]);
    // Stock awards in the previous, separate ledger (one historical, one live).
    await db.query(
      `INSERT INTO stock_points_ledger (user_id, rule, award_key, points, occurred_at, date_basis, awarded_at) VALUES
         ($1, 't_record_buy', 't_record_buy', 10, '2025-03-01T10:00:00Z', 'record', '2026-10-01T09:00:00Z'),
         ($1, 'c_weekly_review', 'c_weekly_review:2026-09-26', 25, '2026-09-30T10:00:00Z', 'interaction', '2026-10-01T09:00:00Z')`,
      [uid],
    );
    expect((await runMigrations(db)).applied).toEqual(['0050_unified_points', '0051_association_partial_payments', '0052_gold_calculator', '0053_gold_calculator_formulas', '0054_gold_sales', '0055_association_payment_reversals', '0056_credit_card_repayment_reversals', '0057_zakat', '0058_gold_price_updates', '0059_market_index_observations', '0060_market_index_manual_closes', '0061_cloud_portfolio_cash', '0062_installment_line_control', '0063_installment_external_payments', '0064_certificate_return_receipt_method', '0065_freelance', '0066_xp_coverage', '0067_budget_threshold_alerts', '0068_account_currency_language', '0069_installment_loans', '0070_debt_payment_wallet_impact', '0071_device_tokens', '0072_card_statement_credits', '0073_credit_card_appearance', '0074_credit_card_deletion', '0075_wallet_order', '0076_silver', '0077_app_updates', '0078_app_releases', '0079_app_update_languages', '0080_billing', '0081_platform_wealth_silver', '0082_billing_period_fees', '0083_billing_telegram_url', '0084_billing_revenue_baseline', '0085_referrals', '0086_admin_support', '0087_assets', '0088_referral_paid_ladder', '0089_xp_price_rewards', '0090_multi_currency', '0091_conversion_settings', '0092_mcp', '0093_association_collection_income', '0094_financial_goals', '0095_life_events', '0096_life_event_entry_edits', '0097_market_news_integrity', '0098_price_history', '0099_strategy_lab', '0100_price_reading_time', '0101_investment_decisions', '0102_transaction_tags', '0103_user_avatars', '0104_request_ids_and_definer_search_path', '0105_association_twice_a_month', '0106_monitoring', '0107_market_data', '0108_reference_rates', '0109_fundamentals_calendar', '0110_trade_reviews', '0111_dividends_settlement_alerts', '0112_public_avatars', '0113_salary_postponements', '0114_asset_payment_plans', '0115_timeshare_years', '0116_investment_prices_asset_date', '0117_investment_price_request_ids', '0118_gamification_lock_order', '0119_association_half_turns', '0120_freelance_client_delete', '0121_login_known_devices', '0122_security_log_key', '0123_audit_log_integrity', '0124_runtime_role', '0125_mfa', '0126_security_log_key_default', '0127_calendar_tasks', '0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
    const rows = (await db.query<{ action: string; dedupe_key: string; xp: number; day: string; metadata: { ledgerId: number; occurredAt: string; historical: boolean } }>(
      `SELECT action, dedupe_key, xp, day::text AS day, metadata FROM xp_transactions WHERE user_id = $1 AND action LIKE 'stock\\_%' ORDER BY id`, [uid])).rows;
    expect(rows.map((r) => [r.action, r.dedupe_key, r.xp, r.day])).toEqual([
      ['stock_t_record_buy', 'stock:t_record_buy', 10, '2026-10-01'],
      ['stock_c_weekly_review', 'stock:c_weekly_review:2026-09-26', 25, '2026-10-01'],
    ]);
    expect(rows[0]!.metadata).toMatchObject({ historical: true, occurredAt: expect.stringMatching(/^2025-03-01/) });
    // One balance: the old XP + the stock points, once; leagues untouched; the legacy ledger kept as it was.
    expect((await db.query('SELECT total_xp FROM gamification_profiles WHERE user_id = $1', [uid])).rows).toEqual([{ total_xp: 55 }]);
    expect((await db.query('SELECT period, xp FROM league_memberships WHERE user_id = $1', [uid])).rows).toEqual([{ period: '2026-09', xp: 20 }]);
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM stock_points_ledger')).rows[0]!.n).toBe(2);
    // Copying again can't duplicate (same dedupe key, unique per user).
    await expect(db.query(`INSERT INTO xp_transactions (user_id, action, category, cap_group, xp, dedupe_key) VALUES ($1, 'stock_t_record_buy', 'investing', 'x', 10, 'stock:t_record_buy')`, [uid])).rejects.toThrow();
    const run = (await db.query<{ status: string; steps: Record<string, number> }>(`SELECT status, steps FROM job_runs WHERE job = 'points_unification'`)).rows;
    expect(run).toEqual([{ status: 'ok', steps: expect.objectContaining({ legacyAwards: 2, copiedAwards: 2, users: 1, points: 35, overlap: 0 }) }]);
    // The stock view reads the global ledger.
    expect((await db.query('SELECT rule, award_key, points FROM stock_points_awards WHERE user_id = $1 ORDER BY id', [uid])).rows).toEqual([
      { rule: 't_record_buy', award_key: 't_record_buy', points: 10 },
      { rule: 'c_weekly_review', award_key: 'c_weekly_review:2026-09-26', points: 25 },
    ]);
    await db.close();
  });
});
