/**
 * Partial installment payments for associations (الجمعيات):
 * - an installment is paid at once or in several payments, each its own
 *   expense of the amount actually paid; it counts as paid (current
 *   installment, status, behind, obligations) only once they reach it;
 * - zero, negative and excessive amounts and payments a wallet can't cover
 *   are refused, concurrent payments never overpay or overspend;
 * - the dashboard, the monthly report and the obligations count partial
 *   payments once, as what was paid;
 * - installments paid in full before this change keep their history.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { generateReminders } from '../src/services/reminders.service';
import { runMigrations } from '../src/db/migrate';
import { TEST_PASSWORD, type TestContext, balanceOf, count, createTestContext, createWallet, openTestDatabase, testPhone, schemaBefore } from './helpers';

let ctx: TestContext;
let open: TestContext | null = null;
afterEach(async () => {
  const c = open;
  open = null;
  await c?.close();
});

async function setup(balance = '10000.00', poolMax?: number) {
  ctx = await createTestContext({ poolMax });
  open = ctx;
  return createWallet(ctx, 'المحفظة', balance, '2026-01-01');
}
const create = async (extra: Record<string, unknown> = {}) => {
  const res = await ctx.post('/api/associations', { name: 'جمعية الشغل', installmentAmount: '2000', installmentsCount: 10, startDate: '2026-10-01', ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as number;
};
const pay = (id: number, walletId: number, amount?: string, date = '2026-10-05') =>
  ctx.post(`/api/associations/${id}/payments`, { date, walletId, ...(amount === undefined ? {} : { amount }) });
const detail = async (id: number) => (await ctx.get(`/api/associations/${id}`)).body.data;
const expenseAmounts = async () => (await ctx.db.query<{ amount: string }>('SELECT amount::text FROM expense_transactions ORDER BY id')).rows.map((r) => r.amount);

describe('one installment, paid at once or in parts', () => {
  it('a full payment in one transaction: one expense of the installment, the installment paid (as before)', async () => {
    const w = await setup();
    const id = await create();
    const res = await pay(id, w);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ currentInstallment: 1, paidAmount: '2000.00', remainingAmount: '18000.00', openInstallmentPaid: '0.00', recordedPaymentsCount: 1 });
    expect(res.body.data.nextInstallment).toMatchObject({ number: 2, status: 'unpaid', paidAmount: '0.00', remainingAmount: '2000.00' });
    expect(res.body.data.installments).toEqual([expect.objectContaining({ installmentNumber: 1, status: 'paid', paidAmount: '2000.00', remainingAmount: '0.00' })]);
    const { rows } = await ctx.db.query<{ description: string }>('SELECT description FROM expense_transactions');
    expect(rows[0]!.description).toBe('قسط جمعية "جمعية الشغل" رقم 1');
    expect(await balanceOf(ctx, w)).toBe('8000.00');
  });

  it('500 + 700 + 800: partly paid until the payments reach 2,000; status, paid and remaining after each payment', async () => {
    const w = await setup();
    const id = await create();

    let a = (await pay(id, w, '500', '2026-10-02')).body.data;
    expect(a).toMatchObject({ currentInstallment: 0, status: 'active', paidAmount: '500.00', remainingAmount: '19500.00', openInstallmentPaid: '500.00', recordedPaymentsCount: 1 });
    expect(a.nextInstallment).toMatchObject({ number: 1, amount: '2000.00', paidAmount: '500.00', remainingAmount: '1500.00', status: 'partial' });
    expect(a.action).toMatchObject({ kind: 'pay', amount: '1500.00', number: 1 });
    expect(a.timeline[0]).toMatchObject({ paid: false, paymentStatus: 'partial', paidAmount: '500.00', remainingAmount: '1500.00' });
    expect(await balanceOf(ctx, w)).toBe('9500.00');

    a = (await pay(id, w, '700', '2026-10-05')).body.data;
    expect(a).toMatchObject({ currentInstallment: 0, paidAmount: '1200.00', openInstallmentPaid: '1200.00' });
    expect(a.nextInstallment).toMatchObject({ number: 1, paidAmount: '1200.00', remainingAmount: '800.00', status: 'partial' });
    expect(await balanceOf(ctx, w)).toBe('8800.00');

    // No amount = what is left of the installment.
    a = (await pay(id, w, undefined, '2026-10-09')).body.data;
    expect(a).toMatchObject({ currentInstallment: 1, paidAmount: '2000.00', remainingAmount: '18000.00', openInstallmentPaid: '0.00', recordedPaymentsCount: 3 });
    expect(a.nextInstallment).toMatchObject({ number: 2, status: 'unpaid', remainingAmount: '2000.00' });
    expect(a.timeline[0]).toMatchObject({ paid: true, paymentStatus: 'paid' });
    expect(await balanceOf(ctx, w)).toBe('8000.00');

    // Each payment its own expense, with its date, wallet and amount; the history groups them under installment 1.
    expect(await expenseAmounts()).toEqual(['500.00', '700.00', '800.00']);
    expect(a.installments).toHaveLength(1);
    expect(a.installments[0]).toMatchObject({ installmentNumber: 1, dueDate: '2026-10-01', amount: '2000.00', paidAmount: '2000.00', remainingAmount: '0.00', status: 'paid' });
    expect(a.installments[0].payments.map((p: { date: string; amount: string; walletName: string }) => [p.date, p.amount, p.walletName])).toEqual([
      ['2026-10-02', '500.00', 'المحفظة'],
      ['2026-10-05', '700.00', 'المحفظة'],
      ['2026-10-09', '800.00', 'المحفظة'],
    ]);
    const { rows } = await ctx.db.query<{ description: string }>('SELECT description FROM expense_transactions ORDER BY id');
    expect(rows.map((r) => r.description)).toEqual([
      'دفعة من قسط جمعية "جمعية الشغل" رقم 1',
      'دفعة من قسط جمعية "جمعية الشغل" رقم 1',
      'دفعة من قسط جمعية "جمعية الشغل" رقم 1',
    ]);
  });

  it('a partial payment never makes the association complete; the last installment completes it only when fully paid', async () => {
    const w = await setup();
    const id = await create({ installmentsCount: 2, currentInstallment: 1 });
    const a = (await pay(id, w, '1999.99')).body.data;
    expect(a).toMatchObject({ status: 'active', currentInstallment: 1, remainingAmount: '0.01' });
    const done = (await pay(id, w, '0.01')).body.data;
    expect(done).toMatchObject({ status: 'completed', currentInstallment: 2, remainingAmount: '0.00', nextInstallment: null, action: { kind: 'none' } });
    expect((await pay(id, w, '1')).body.error.rule).toBe('INVALID_STATE');
  });
});

describe('refused payments change nothing', () => {
  it('zero, negative and more than what is left of the installment', async () => {
    const w = await setup();
    const id = await create();
    expect((await pay(id, w, '0')).status).toBe(400);
    expect((await pay(id, w, '-100')).status).toBe(400);
    expect((await pay(id, w, '2000.01')).status).toBe(422);
    expect((await pay(id, w, '500')).status).toBe(201);
    const over = await pay(id, w, '1500.01');
    expect(over.status).toBe(422);
    expect(over.body.error.rule).toBe('INVALID_INPUT');
    expect(over.body.error.fields.amount).toMatch(/أكبر من المتبقي من القسط 1/);
    expect(await count(ctx, 'association_payments')).toBe(1);
    expect(await expenseAmounts()).toEqual(['500.00']);
    expect(await balanceOf(ctx, w)).toBe('9500.00');
  });

  it('a wallet that does not hold the payment: refused; what it holds can be paid', async () => {
    const w = await setup('300.00');
    const id = await create();
    const res = await pay(id, w, '500');
    expect(res.status).toBe(422);
    expect(res.body.error.rule).toBe('INSUFFICIENT_FUNDS');
    expect(await count(ctx, 'expense_transactions')).toBe(0);
    expect((await pay(id, w, '300')).status).toBe(201);
    expect(await balanceOf(ctx, w)).toBe('0.00');
    // Moving a payment to a wallet without the money is refused too.
    const empty = await createWallet(ctx, 'فارغة', '0.00', '2026-01-01');
    const p = (await detail(id)).payments[0];
    expect((await ctx.patch(`/api/associations/${id}/payments/${p.id}`, { walletId: empty })).body.error.rule).toBe('INSUFFICIENT_FUNDS');
  });

  it('concurrent payments: never more than the installment, never more than the wallet', async () => {
    const w = await setup();
    const id = await create();
    const results = await Promise.all([pay(id, w, '1500'), pay(id, w, '1500')]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
    expect((await detail(id)).openInstallmentPaid).toBe('1500.00');
    expect(await balanceOf(ctx, w)).toBe('8500.00');

    // Two associations on one wallet holding 2,500: only one 2,000 payment fits.
    const small = await createWallet(ctx, 'صغيرة', '2500.00', '2026-01-01');
    const a = await create({ name: 'أ' });
    const b = await create({ name: 'ب' });
    const both = await Promise.all([pay(a, small, '2000'), pay(b, small, '2000')]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(both.find((r) => r.status === 422)!.body.error.rule).toBe('INSUFFICIENT_FUNDS');
    expect(await balanceOf(ctx, small)).toBe('500.00');
  });

  // PGlite (and the default PostgreSQL run) has one connection, so the requests above take turns.
  // With TEST_DATABASE_URL this runs them on separate connections at the same time.
  it.runIf(!!process.env.TEST_DATABASE_URL)('PostgreSQL, separate connections: simultaneous payments still never overpay or overspend', async () => {
    const w = await setup('10000.00', 6);
    const id = await create();
    const results = await Promise.all(Array.from({ length: 6 }, () => pay(id, w, '700')));
    // 2,000 takes two payments of 700; a third would overpay it.
    expect(results.filter((r) => r.status === 201)).toHaveLength(2);
    expect(results.filter((r) => r.status !== 201).every((r) => r.status === 422)).toBe(true);
    expect((await detail(id)).openInstallmentPaid).toBe('1400.00');
    expect(await balanceOf(ctx, w)).toBe('8600.00');

    const small = await createWallet(ctx, 'صغيرة', '2500.00', '2026-01-01');
    const ids = [await create({ name: 'أ' }), await create({ name: 'ب' }), await create({ name: 'ج' })];
    const both = await Promise.all(ids.map((x) => pay(x, small, '2000')));
    expect(both.filter((r) => r.status === 201)).toHaveLength(1);
    expect(both.filter((r) => r.status === 422).every((r) => r.body.error.rule === 'INSUFFICIENT_FUNDS')).toBe(true);
    expect(await balanceOf(ctx, small)).toBe('500.00');
    expect(await count(ctx, 'association_payments')).toBe(3);
  });

  it('the database refuses an overpaid installment even without the service', async () => {
    const w = await setup();
    const id = await create();
    await pay(id, w, '1500');
    const p = (await detail(id)).payments[0];
    await expect(ctx.db.query('UPDATE association_payments SET amount = 2000.01 WHERE id = $1', [p.id])).rejects.toThrow(/overpaid/);
  });
});

describe('editing and removing payments', () => {
  it('removing the latest payment reopens the installment; only the latest payment can be removed', async () => {
    const w = await setup();
    const id = await create();
    await pay(id, w, '500');
    await pay(id, w, '1500');
    const [first, second] = (await detail(id)).payments;
    expect((await ctx.del(`/api/associations/${id}/payments/${first.id}`)).body.error.rule).toBe('INVALID_STATE');
    const after = (await ctx.del(`/api/associations/${id}/payments/${second.id}`)).body.data;
    expect(after).toMatchObject({ currentInstallment: 0, openInstallmentPaid: '500.00', paidAmount: '500.00' });
    expect(after.nextInstallment).toMatchObject({ number: 1, status: 'partial', remainingAmount: '1500.00' });
    expect(await balanceOf(ctx, w)).toBe('9500.00');
  });

  it('changing the installments paid before tracking moves a partly paid installment with the others', async () => {
    const w = await setup();
    const id = await create({ currentInstallment: 2 });
    await pay(id, w, '500');
    expect((await detail(id)).installments[0]).toMatchObject({ installmentNumber: 3, status: 'partial' });
    const moved = (await ctx.patch(`/api/associations/${id}`, { currentInstallment: 4 })).body.data;
    expect(moved).toMatchObject({ currentInstallment: 4, priorPaidCount: 4, openInstallmentPaid: '500.00' });
    expect(moved.installments[0]).toMatchObject({ installmentNumber: 5, status: 'partial', paidAmount: '500.00' });
    // The partly paid installment needs a period of its own.
    expect((await ctx.patch(`/api/associations/${id}`, { currentInstallment: 10 })).status).toBe(422);
    // The installment amount is locked once a payment exists, partial or not.
    expect((await ctx.patch(`/api/associations/${id}`, { installmentAmount: '2500' })).status).toBe(422);
  });
});

describe('reminders', () => {
  it('a partly paid installment is reminded with what is left of it', async () => {
    const w = await setup();
    const id = await create({ startDate: '2026-11-01' });
    await pay(id, w, '500', '2026-11-01');
    await generateReminders(ctx.rawDb, '2026-11-03' as never, ctx.user.id);
    const { rows } = await ctx.rawDb.query<{ type: string; message: string }>(`SELECT type, message FROM notifications WHERE type LIKE 'association%'`);
    expect(rows).toEqual([{ type: 'association_overdue', message: expect.stringContaining('ولم يُستكمل دفعه بعد (المتبقي 1,500.00') }]);
  });
});

describe('summaries, obligations, dashboard and the monthly report', () => {
  it('count partial payments as what was paid — once — and never as a whole installment', async () => {
    const w = await setup();
    const id = await create();
    await pay(id, w, '500', '2026-10-02');
    await pay(id, w, '700', '2026-10-05');

    const ob = (await ctx.get('/api/associations/obligations?year=2026&month=10')).body.data;
    expect(ob).toMatchObject({ total: '2000.00', paid: '1200.00', unpaid: '800.00' });
    expect(ob.items[0]).toMatchObject({ installmentNumber: 1, amount: '2000.00', paid: false, status: 'partial', paidAmount: '1200.00', remainingAmount: '800.00' });

    const dash = (await ctx.get('/api/dashboard?year=2026&month=10')).body.data;
    expect(dash.obligations).toMatchObject({ total: '2000.00', paid: '1200.00', unpaid: '800.00' });

    const report = (await ctx.get('/api/reports/monthly?year=2026&month=10')).body.data;
    expect(report.summary.totalExpenses).toBe('1200.00');
    expect(report.money.totalWalletBalance).toBe('8800.00');
    const overview = (await ctx.get('/api/dashboard/overview?year=2026&month=10')).body.data;
    expect(overview.kpis.monthlyExpenses).toBe('1200.00');

    // The list summary and "behind": a partly paid installment is still owed.
    const [item] = (await ctx.get('/api/associations')).body.data;
    expect(item).toMatchObject({ currentInstallment: 0, paidAmount: '1200.00', remainingAmount: '18800.00', progressPercent: '6.00' });
  });
});

describe('installments paid in full before partial payments existed', () => {
  it('migration 0051 keeps every recorded installment, expense and balance; partial payments work afterwards', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, schemaBefore('0051'));
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    const call = async (cookie: string, method: 'GET' | 'POST', url: string, payload?: object) => {
      const res = await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
      return { status: res.statusCode, body: res.json() };
    };
    const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'm51@example.com', phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
    const cookie = String(reg.headers['set-cookie']).split(';')[0]!;
    const w = (await call(cookie, 'POST', '/api/wallets', { name: 'محفظة اختبار', type: 'cash', openingBalance: '10000', openingDate: '2026-01-01' })).body.data.id;
    // Two whole installments recorded the way the code before 0051 wrote them (today's code reads columns that
    // schema doesn't have yet): one installment already paid before tracking, then installments 2 and 3, each an expense.
    const user = (await db.query<{ id: number }>(`SELECT id FROM users WHERE email = 'm51@example.com'`)).rows[0]!.id;
    const category = (await db.query<{ id: number }>(`SELECT id FROM expense_categories WHERE user_id = $1 AND name = 'جمعيات'`, [user])).rows[0]!.id;
    const id = (
      await db.query<{ id: number }>(
        `INSERT INTO associations (user_id, name, installments_count, installment_amount, start_date, prior_paid_count) VALUES ($1, 'قديمة', 5, 2000, '2026-08-01', 1) RETURNING id`,
        [user],
      )
    ).rows[0]!.id;
    for (const [n, date] of [
      [2, '2026-09-01'],
      [3, '2026-10-01'],
    ] as const) {
      const e = (
        await db.query<{ id: number }>(
          'INSERT INTO expense_transactions (user_id, date, amount, wallet_id, category_id, description) VALUES ($1, $2, 2000, $3, $4, $5) RETURNING id',
          [user, date, w, category, `قسط جمعية "قديمة" رقم ${n}`],
        )
      ).rows[0]!.id;
      await db.query(
        'INSERT INTO association_payments (user_id, association_id, installment_number, date, amount, wallet_id, expense_transaction_id) VALUES ($1, $2, $3, $4, 2000, $5, $6)',
        [user, id, n, date, w, e],
      );
    }
    const rowsOf = async () => ({
      payments: (await db.query('SELECT id, installment_number, date::text, amount::text, wallet_id, expense_transaction_id FROM association_payments ORDER BY id')).rows,
      expenses: (await db.query('SELECT id, date::text, amount::text, wallet_id FROM expense_transactions ORDER BY id')).rows,
    });
    const before = await rowsOf();
    const beforeBalance = (await call(cookie, 'GET', `/api/wallets/${w}`)).body.data.balance.balance;
    expect(beforeBalance).toBe('6000.00');

    expect((await runMigrations(db)).applied).toEqual(['0051_association_partial_payments', '0052_gold_calculator', '0053_gold_calculator_formulas', '0054_gold_sales', '0055_association_payment_reversals', '0056_credit_card_repayment_reversals', '0057_zakat', '0058_gold_price_updates', '0059_market_index_observations', '0060_market_index_manual_closes', '0061_cloud_portfolio_cash', '0062_installment_line_control', '0063_installment_external_payments', '0064_certificate_return_receipt_method', '0065_freelance', '0066_xp_coverage', '0067_budget_threshold_alerts', '0068_account_currency_language', '0069_installment_loans', '0070_debt_payment_wallet_impact', '0071_device_tokens', '0072_card_statement_credits', '0073_credit_card_appearance', '0074_credit_card_deletion', '0075_wallet_order', '0076_silver', '0077_app_updates', '0078_app_releases', '0079_app_update_languages', '0080_billing', '0081_platform_wealth_silver', '0082_billing_period_fees', '0083_billing_telegram_url', '0084_billing_revenue_baseline', '0085_referrals', '0086_admin_support', '0087_assets', '0088_referral_paid_ladder', '0089_xp_price_rewards', '0090_multi_currency', '0091_conversion_settings', '0092_mcp', '0093_association_collection_income', '0094_financial_goals', '0095_life_events', '0096_life_event_entry_edits', '0097_market_news_integrity', '0098_price_history', '0099_strategy_lab', '0100_price_reading_time', '0101_investment_decisions', '0102_transaction_tags', '0104_request_ids_and_definer_search_path', '0105_association_twice_a_month', '0106_monitoring', '0107_market_data', '0108_reference_rates', '0109_fundamentals_calendar', '0110_trade_reviews', '0111_dividends_settlement_alerts', '0112_public_avatars', '0113_salary_postponements', '0114_asset_payment_plans', '0115_timeshare_years', '0116_investment_prices_asset_date', '0117_investment_price_request_ids', '0118_gamification_lock_order', '0119_association_half_turns', '0120_freelance_client_delete', '0121_login_known_devices', '0122_security_log_key', '0123_audit_log_integrity', '0124_runtime_role', '0125_mfa', '0126_security_log_key_default', '0127_calendar_tasks', '0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
    expect(await rowsOf()).toEqual(before);
    const after = (await call(cookie, 'GET', `/api/associations/${id}`)).body.data;
    expect(after).toMatchObject({ currentInstallment: 3, paidAmount: '6000.00', remainingAmount: '4000.00', openInstallmentPaid: '0.00' });
    expect(after.installments.map((i: { installmentNumber: number; status: string }) => [i.installmentNumber, i.status])).toEqual([
      [2, 'paid'],
      [3, 'paid'],
    ]);
    expect((await call(cookie, 'GET', `/api/wallets/${w}`)).body.data.balance.balance).toBe(beforeBalance);

    // And now part of installment 4.
    const part = await call(cookie, 'POST', `/api/associations/${id}/payments`, { date: '2026-10-05', walletId: w, amount: '250' });
    expect(part.status).toBe(201);
    expect(part.body.data).toMatchObject({ currentInstallment: 3, openInstallmentPaid: '250.00', paidAmount: '6250.00' });
    await app.close();
  });
});
