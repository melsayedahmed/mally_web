/**
 * Reversing an association installment payment (التراجع عن الدفعة):
 * - only the chosen payment is reversed; it stays in the history, marked,
 *   with its reason, and its expense leaves the ledger (a copy stays in
 *   audit_log), so its wallet gets exactly its amount back;
 * - the installment and the association are recomputed from the payments
 *   still active (paid → partly paid → unpaid), and so are obligations, the
 *   dashboard, the monthly report and reminders;
 * - a payment is reversed once (concurrent requests too), only by its owner,
 *   only in the latest installment, and never when its expense no longer
 *   matches it or sits on a closed card statement;
 * - payments recorded before migration 0055 can be reversed the same way.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { runMigrations } from '../src/db/migrate';
import { generateReminders } from '../src/services/reminders.service';
import { TEST_PASSWORD, type TestContext, balanceOf, count, createTestContext, createWallet, enteredOnTheirDates, openTestDatabase, testPhone, schemaBefore } from './helpers';

let ctx: TestContext;
let open: TestContext | null = null;
afterEach(async () => {
  const c = open;
  open = null;
  await c?.close();
});

async function setup(balance = '10000.00') {
  ctx = await createTestContext();
  open = ctx;
  return createWallet(ctx, 'المحفظة', balance, '2026-01-01');
}
const create = async (extra: Record<string, unknown> = {}) => {
  const res = await ctx.post('/api/associations', { name: 'جمعية الشغل', installmentAmount: '1000', installmentsCount: 10, startDate: '2026-10-01', ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as number;
};
const pay = async (id: number, walletId: number, amount?: string, date = '2026-10-05', notes?: string) => {
  const res = await ctx.post(`/api/associations/${id}/payments`, { date, walletId, ...(amount === undefined ? {} : { amount }), ...(notes ? { notes } : {}) });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
};
const reverse = (id: number, paymentId: number, body: Record<string, unknown> = {}) => ctx.post(`/api/associations/${id}/payments/${paymentId}/reverse`, body);
const detail = async (id: number) => (await ctx.get(`/api/associations/${id}`)).body.data;
const expenses = async () => (await ctx.db.query<{ id: number; amount: string }>('SELECT id, amount::text FROM expense_transactions ORDER BY id')).rows;

describe('reversing one payment', () => {
  it('a whole installment paid at once: back to unpaid, the full amount owed, the money back in its wallet', async () => {
    const w = await setup();
    const id = await create();
    const paid = await pay(id, w);
    expect(paid).toMatchObject({ currentInstallment: 1, paidAmount: '1000.00' });
    expect(await balanceOf(ctx, w)).toBe('9000.00');
    const [p] = paid.payments;
    expect(p).toMatchObject({ kind: 'full', canReverse: true, reverseBlockedReason: null, reversedAt: null });

    const res = await reverse(id, p.id, { reason: 'سُجلت بالخطأ' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const a = res.body.data;
    expect(a).toMatchObject({ currentInstallment: 0, paidAmount: '0.00', remainingAmount: '10000.00', openInstallmentPaid: '0.00', recordedPaymentsCount: 0, status: 'active' });
    expect(a.nextInstallment).toMatchObject({ number: 1, status: 'unpaid', paidAmount: '0.00', remainingAmount: '1000.00' });
    expect(await balanceOf(ctx, w)).toBe('10000.00');
    expect(await expenses()).toEqual([]);
    // Kept in the history, marked, with the reason and the expense it had created.
    expect(a.payments).toEqual([
      expect.objectContaining({
        id: p.id,
        date: '2026-10-05',
        amount: '1000.00',
        walletId: w,
        walletName: 'المحفظة',
        installmentNumber: 1,
        kind: 'full',
        expenseTransactionId: null,
        reversedExpenseId: p.expenseTransactionId,
        reversalReason: 'سُجلت بالخطأ',
        reversedAt: expect.any(String),
        canReverse: false,
        reverseBlockedReason: 'تم التراجع عن هذه الدفعة',
      }),
    ]);
    expect(a.installments).toEqual([expect.objectContaining({ installmentNumber: 1, status: 'unpaid', paidAmount: '0.00', remainingAmount: '1000.00' })]);
  });

  it('1,000 paid as 400 + 600: reversing the 400 leaves the 600, the installment partly paid with 400 owed, and exactly 400 back', async () => {
    const w = await setup();
    const id = await create();
    await pay(id, w, '400', '2026-10-02');
    const both = await pay(id, w, '600', '2026-10-06');
    expect(both).toMatchObject({ currentInstallment: 1, paidAmount: '1000.00' });
    expect(await balanceOf(ctx, w)).toBe('9000.00');
    const [p400, p600] = both.payments;
    expect([p400.kind, p600.kind]).toEqual(['partial', 'partial']);
    // Either payment of the latest installment can be reversed, not only the last one.
    expect([p400.canReverse, p600.canReverse]).toEqual([true, true]);

    const a = (await reverse(id, p400.id)).body.data;
    expect(a).toMatchObject({ currentInstallment: 0, paidAmount: '600.00', remainingAmount: '9400.00', openInstallmentPaid: '600.00', recordedPaymentsCount: 1 });
    expect(a.nextInstallment).toMatchObject({ number: 1, status: 'partial', paidAmount: '600.00', remainingAmount: '400.00' });
    expect(a.installments[0]).toMatchObject({ installmentNumber: 1, status: 'partial', paidAmount: '600.00', remainingAmount: '400.00' });
    expect(a.installments[0].payments.map((x: { amount: string; reversedAt: string | null }) => [x.amount, x.reversedAt !== null])).toEqual([
      ['400.00', true],
      ['600.00', false],
    ]);
    expect(await balanceOf(ctx, w)).toBe('9400.00');
    // The 600 and its expense are untouched.
    expect(await expenses()).toEqual([{ id: p600.expenseTransactionId, amount: '600.00' }]);
    expect(a.payments.find((x: { id: number }) => x.id === p600.id)).toMatchObject({ expenseTransactionId: p600.expenseTransactionId, reversedAt: null, canReverse: true });

    // Paying again completes installment 1 (not 2), next to the 600.
    const again = await pay(id, w, undefined, '2026-10-08');
    expect(again).toMatchObject({ currentInstallment: 1, paidAmount: '1000.00' });
    expect(again.payments.filter((x: { installmentNumber: number; reversedAt: string | null }) => x.installmentNumber === 1 && !x.reversedAt).map((x: { amount: string }) => x.amount)).toEqual([
      '600.00',
      '400.00',
    ]);
    expect(await balanceOf(ctx, w)).toBe('9000.00');

    // Reversing the last remaining payments returns it to unpaid.
    for (const x of again.payments.filter((y: { reversedAt: string | null }) => !y.reversedAt)) expect((await reverse(id, x.id)).status).toBe(200);
    expect((await detail(id)).nextInstallment).toMatchObject({ number: 1, status: 'unpaid', remainingAmount: '1000.00' });
    expect(await balanceOf(ctx, w)).toBe('10000.00');
  });

  it('the money goes back to the wallet the payment came from, and no other', async () => {
    const bank = await setup('5000.00');
    const cash = await createWallet(ctx, 'كاش البيت', '3000.00', '2026-01-01');
    const id = await create();
    await pay(id, bank, '300');
    const a = await pay(id, cash, '700');
    expect([await balanceOf(ctx, bank), await balanceOf(ctx, cash)]).toEqual(['4700.00', '2300.00']);
    await reverse(id, a.payments[1].id);
    expect([await balanceOf(ctx, bank), await balanceOf(ctx, cash)]).toEqual(['4700.00', '3000.00']);
  });

  it('every payment names a wallet (there is no wallet-less payment to reverse)', async () => {
    await setup();
    const id = await create();
    const res = await ctx.post(`/api/associations/${id}/payments`, { date: '2026-10-05', amount: '100' });
    expect(res.status).toBe(400);
    expect(await count(ctx, 'association_payments')).toBe(0);
  });

  it('only payments of the latest installment can be reversed; older ones say why', async () => {
    const w = await setup();
    const id = await create();
    await pay(id, w);
    const a = await pay(id, w, '250');
    const [first, second] = a.payments;
    expect(first).toMatchObject({ installmentNumber: 1, canReverse: false, reverseBlockedReason: expect.stringContaining('آخر قسط') });
    expect(second).toMatchObject({ installmentNumber: 2, canReverse: true });
    const res = await reverse(id, first.id);
    expect(res.status).toBe(422);
    expect(res.body.error.rule).toBe('INVALID_STATE');
    expect(await balanceOf(ctx, w)).toBe('8750.00');
    // Once installment 2 has nothing active, installment 1 becomes the latest.
    await reverse(id, second.id);
    expect((await detail(id)).payments[0]).toMatchObject({ canReverse: true });
    expect((await reverse(id, first.id)).status).toBe(200);
    expect(await balanceOf(ctx, w)).toBe('10000.00');
  });
});

describe('everything that reads payments counts active ones only', () => {
  it('obligations, dashboard, monthly report, expenses list and the association list', async () => {
    const w = await setup();
    const id = await create({ startDate: '2026-10-01' });
    await pay(id, w, '400', '2026-10-02');
    const a = await pay(id, w, '600', '2026-10-06');
    await reverse(id, a.payments[0].id);

    const ob = (await ctx.get('/api/associations/obligations?year=2026&month=10')).body.data;
    expect(ob).toMatchObject({ total: '1000.00', paid: '600.00', unpaid: '400.00' });
    expect(ob.items[0]).toMatchObject({ installmentNumber: 1, status: 'partial', paidAmount: '600.00', remainingAmount: '400.00' });
    const dash = (await ctx.get('/api/dashboard?year=2026&month=10')).body.data;
    expect(dash.obligations).toMatchObject({ total: '1000.00', paid: '600.00', unpaid: '400.00' });
    const report = (await ctx.get('/api/reports/monthly?year=2026&month=10')).body.data;
    expect(report.summary.totalExpenses).toBe('600.00');
    expect(report.money.totalWalletBalance).toBe('9400.00');
    const overview = (await ctx.get('/api/dashboard/overview?year=2026&month=10')).body.data;
    expect(overview.kpis.monthlyExpenses).toBe('600.00');
    const list = (await ctx.get('/api/expenses?year=2026&month=10')).body.data;
    expect((list.items ?? list).map((e: { amount: string }) => e.amount)).toEqual(['600.00']);
    const [item] = (await ctx.get('/api/associations')).body.data;
    expect(item).toMatchObject({ currentInstallment: 0, paidAmount: '600.00', remainingAmount: '9400.00', recordedPaymentsCount: 1 });
  });

  it('reminders ask for what is left once a payment is reversed', async () => {
    const w = await setup();
    const id = await create({ startDate: '2026-11-01' });
    await pay(id, w, '400', '2026-11-01');
    const a = await pay(id, w, '600', '2026-11-01');
    await reverse(id, a.payments[0].id);
    await generateReminders(ctx.rawDb, '2026-11-03' as never, ctx.user.id);
    const { rows } = await ctx.rawDb.query<{ type: string; message: string }>(`SELECT type, message FROM notifications WHERE type LIKE 'association%'`);
    expect(rows).toEqual([{ type: 'association_overdue', message: expect.stringContaining('ولم يُستكمل دفعه بعد (المتبقي 400.00') }]);
  });
});

describe('safety', () => {
  it('a payment is reversed once: a second reversal is refused (409) and a reversed payment can be neither edited nor deleted', async () => {
    const w = await setup();
    const id = await create();
    const a = await pay(id, w, '400');
    const p = a.payments[0];
    expect((await reverse(id, p.id)).status).toBe(200);
    const again = await reverse(id, p.id);
    expect(again.status).toBe(409);
    expect(again.body.error.message).toBe('تم التراجع عن هذه الدفعة من قبل');
    expect((await ctx.patch(`/api/associations/${id}/payments/${p.id}`, { notes: 'x' })).status).toBe(422);
    expect((await ctx.del(`/api/associations/${id}/payments/${p.id}`)).status).toBe(422);
    expect(await balanceOf(ctx, w)).toBe('10000.00');
    expect(await count(ctx, 'association_payments')).toBe(1);
  });

  it('two reversals at once: one succeeds, the other is refused; the wallet is credited once', async () => {
    const w = await setup();
    const id = await create();
    const p = (await pay(id, w, '400')).payments[0];
    const results = await Promise.all([reverse(id, p.id), reverse(id, p.id), reverse(id, p.id)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(await balanceOf(ctx, w)).toBe('10000.00');
    expect(await expenses()).toEqual([]);
  });

  it("another account can't reverse my payment or see it, and nothing changes", async () => {
    const w = await setup();
    const id = await create();
    const p = (await pay(id, w, '400')).payments[0];
    const other = await ctx.registerUser('other.reversal@example.com', testPhone());
    const res = await ctx.request('POST', `/api/associations/${id}/payments/${p.id}/reverse`, {}, other.cookie);
    expect(res.status).toBe(404);
    // Their own association can't reach my payment either.
    const theirs = (await ctx.request('POST', '/api/associations', { name: 'جمعيتهم', installmentAmount: '1000', installmentsCount: 5, startDate: '2026-10-01' }, other.cookie)).body.data.id;
    expect((await ctx.request('POST', `/api/associations/${theirs}/payments/${p.id}/reverse`, {}, other.cookie)).status).toBe(404);
    expect((await detail(id)).payments[0]).toMatchObject({ reversedAt: null });
    expect(await balanceOf(ctx, w)).toBe('9600.00');
  });

  it('an expense that no longer matches its payment is reported, not guessed at; nothing changes', async () => {
    const w = await setup();
    const id = await create();
    const p = (await pay(id, w, '400')).payments[0];
    await ctx.db.query('UPDATE expense_transactions SET amount = 399 WHERE id = $1', [p.expenseTransactionId]);
    const res = await reverse(id, p.id);
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(/لا يطابقها/);
    expect((await detail(id)).payments[0]).toMatchObject({ reversedAt: null, expenseTransactionId: p.expenseTransactionId });
    expect(await balanceOf(ctx, w)).toBe('9601.00');
  });

  it('a payment billed on a closed credit-card statement stays as it is', async () => {
    await setup();
    const card = (
      await ctx.post('/api/credit-cards', {
        name: 'بطاقة',
        creditLimit: '50000',
        repaymentMode: 'statement',
        statementClosingDay: 20,
        dueRule: 'days_after_close',
        paymentDueDays: 15,
        minPaymentType: 'percent',
        minPaymentValue: '5',
        openingDate: '2025-01-01',
      })
    ).body.data;
    const id = await create({ startDate: '2026-08-01' });
    const p = (await pay(id, card.walletId, '1000', '2026-08-05')).payments[0];
    await enteredOnTheirDates(ctx);
    await ctx.get(`/api/credit-cards/${card.id}?date=2026-10-25`); // closes the statements up to 20 October
    const res = await reverse(id, p.id);
    expect(res.status).toBe(422);
    expect(res.body.error.rule).toBe('LINKED_RECORD');
    expect((await detail(id)).payments[0]).toMatchObject({ reversedAt: null });
  });

  it('the history keeps the payment as it was; the removed expense is copied to audit_log; the database keeps a reversal final', async () => {
    const w = await setup();
    const id = await create();
    const p = (await pay(id, w, '400', '2026-10-03', 'دفعة أولى')).payments[0];
    await reverse(id, p.id, { reason: 'مكررة' });
    const { rows } = await ctx.rawDb.query<Record<string, unknown>>(
      'SELECT installment_number, date::text, amount::text, wallet_id, notes, reversal_reason, reversed_expense_id, expense_transaction_id FROM association_payments WHERE id = $1',
      [p.id],
    );
    expect(rows[0]).toEqual({
      installment_number: 1,
      date: '2026-10-03',
      amount: '400.00',
      wallet_id: w,
      notes: 'دفعة أولى',
      reversal_reason: 'مكررة',
      reversed_expense_id: p.expenseTransactionId,
      expense_transaction_id: null,
    });
    const audit = await ctx.rawDb.query<{ old_data: { amount: number | string; wallet_id: number; date: string } }>(
      `SELECT old_data FROM audit_log WHERE table_name = 'expense_transactions' AND action = 'DELETE' AND row_id = $1`,
      [p.expenseTransactionId],
    );
    expect(audit.rows).toHaveLength(1);
    expect(Number(audit.rows[0]!.old_data.amount)).toBe(400);
    expect(audit.rows[0]!.old_data).toMatchObject({ wallet_id: w, date: '2026-10-03' });
    // Not even a direct update can un-reverse or change it.
    await expect(ctx.db.query('UPDATE association_payments SET reversed_at = NULL, reversal_reason = NULL WHERE id = $1', [p.id])).rejects.toThrow(/reversed/);
    await expect(ctx.db.query('UPDATE association_payments SET amount = 1 WHERE id = $1', [p.id])).rejects.toThrow(/reversed/);
  });

  it('an empty or missing reason is fine; an overlong one is refused', async () => {
    const w = await setup();
    const id = await create();
    const [a, b] = (await pay(id, w, '400'), await pay(id, w, '300')).payments;
    expect((await reverse(id, a.id, { reason: 'x'.repeat(301) })).status).toBe(400);
    expect((await reverse(id, a.id, { reason: '   ' })).body.data.payments[0].reversalReason).toBeNull();
    // No body at all.
    expect((await ctx.request('POST', `/api/associations/${id}/payments/${b.id}/reverse`, undefined, ctx.user.cookie)).status).toBe(200);
  });
});

describe('payments recorded before reversals existed', () => {
  it('migration 0055 changes no payment, expense or balance; old payments can then be reversed', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, schemaBefore('0055'));
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    const call = async (cookie: string, method: 'GET' | 'POST', url: string, payload?: object) => {
      const res = await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
      return { status: res.statusCode, body: res.json() };
    };
    const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'm55@example.com', phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
    const cookie = String(reg.headers['set-cookie']).split(';')[0]!;
    const w = (await call(cookie, 'POST', '/api/wallets', { name: 'محفظة اختبار', type: 'cash', openingBalance: '10000', openingDate: '2026-01-01' })).body.data.id;
    // The current code reads the new columns, so the old rows are written the way the old code wrote them: an expense per payment.
    const user = (await db.query<{ id: number }>(`SELECT id FROM users WHERE email = 'm55@example.com'`)).rows[0]!.id;
    const category = (await db.query<{ id: number }>(`SELECT id FROM expense_categories WHERE user_id = $1 AND name = 'جمعيات'`, [user])).rows[0]!.id;
    const id = (
      await db.query<{ id: number }>(
        `INSERT INTO associations (user_id, name, installments_count, installment_amount, start_date) VALUES ($1, 'قديمة', 5, 1000, '2026-08-01') RETURNING id`,
        [user],
      )
    ).rows[0]!.id;
    for (const [n, date, amount] of [
      [1, '2026-09-01', '1000'],
      [2, '2026-10-01', '400'],
    ] as const) {
      const e = (
        await db.query<{ id: number }>(
          'INSERT INTO expense_transactions (user_id, date, amount, wallet_id, category_id, description) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
          [user, date, amount, w, category, `قسط جمعية "قديمة" رقم ${n}`],
        )
      ).rows[0]!.id;
      await db.query(
        'INSERT INTO association_payments (user_id, association_id, installment_number, date, amount, wallet_id, expense_transaction_id) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [user, id, n, date, amount, w, e],
      );
    }
    const rowsOf = async () =>
      (await db.query('SELECT id, installment_number, date::text, amount::text, wallet_id, expense_transaction_id FROM association_payments ORDER BY id')).rows;
    const before = await rowsOf();
    const expensesBefore = (await db.query('SELECT id, amount::text FROM expense_transactions ORDER BY id')).rows;
    expect((await call(cookie, 'GET', `/api/wallets/${w}`)).body.data.balance.balance).toBe('8600.00');

    expect((await runMigrations(db)).applied).toEqual(['0055_association_payment_reversals', '0056_credit_card_repayment_reversals', '0057_zakat', '0058_gold_price_updates', '0059_market_index_observations', '0060_market_index_manual_closes', '0061_cloud_portfolio_cash', '0062_installment_line_control', '0063_installment_external_payments', '0064_certificate_return_receipt_method', '0065_freelance', '0066_xp_coverage', '0067_budget_threshold_alerts', '0068_account_currency_language', '0069_installment_loans', '0070_debt_payment_wallet_impact', '0071_device_tokens', '0072_card_statement_credits', '0073_credit_card_appearance', '0074_credit_card_deletion', '0075_wallet_order', '0076_silver', '0077_app_updates', '0078_app_releases', '0079_app_update_languages', '0080_billing', '0081_platform_wealth_silver', '0082_billing_period_fees', '0083_billing_telegram_url', '0084_billing_revenue_baseline', '0085_referrals', '0086_admin_support', '0087_assets', '0088_referral_paid_ladder', '0089_xp_price_rewards', '0090_multi_currency', '0091_conversion_settings', '0092_mcp', '0093_association_collection_income', '0094_financial_goals', '0095_life_events', '0096_life_event_entry_edits', '0097_market_news_integrity', '0098_price_history', '0099_strategy_lab', '0100_price_reading_time', '0101_investment_decisions', '0102_transaction_tags', '0104_request_ids_and_definer_search_path', '0105_association_twice_a_month', '0106_monitoring', '0107_market_data', '0108_reference_rates', '0109_fundamentals_calendar', '0110_trade_reviews', '0111_dividends_settlement_alerts', '0112_public_avatars', '0113_salary_postponements', '0114_asset_payment_plans', '0115_timeshare_years', '0116_investment_prices_asset_date', '0117_investment_price_request_ids', '0118_gamification_lock_order', '0119_association_half_turns', '0120_freelance_client_delete', '0121_login_known_devices', '0122_security_log_key', '0123_audit_log_integrity', '0124_runtime_role', '0125_mfa', '0126_security_log_key_default', '0127_calendar_tasks', '0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
    expect(await rowsOf()).toEqual(before);
    expect((await db.query('SELECT id, amount::text FROM expense_transactions ORDER BY id')).rows).toEqual(expensesBefore);
    const after = (await call(cookie, 'GET', `/api/associations/${id}`)).body.data;
    expect(after).toMatchObject({ currentInstallment: 1, openInstallmentPaid: '400.00', paidAmount: '1400.00' });
    expect(after.payments.map((p: { reversedAt: string | null; canReverse: boolean }) => [p.reversedAt, p.canReverse])).toEqual([
      [null, false],
      [null, true],
    ]);
    expect((await call(cookie, 'GET', `/api/wallets/${w}`)).body.data.balance.balance).toBe('8600.00');

    const res = await call(cookie, 'POST', `/api/associations/${id}/payments/${after.payments[1].id}/reverse`, { reason: 'تجربة' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ currentInstallment: 1, openInstallmentPaid: '0.00', paidAmount: '1000.00' });
    expect((await call(cookie, 'GET', `/api/wallets/${w}`)).body.data.balance.balance).toBe('9000.00');
    await app.close();
  });
});
