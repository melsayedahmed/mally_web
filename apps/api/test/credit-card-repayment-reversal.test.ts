/**
 * Reversing a credit-card payment (التراجع عن السداد):
 * - only the chosen payment is reversed; its transfer (and fee) leaves the
 *   ledger, so the source wallet gets back exactly what left it and the card
 *   owes the amount again — never as a new purchase, never with interest or
 *   installments charged again;
 * - outstanding, available credit, plan lines (paid / remaining / status) and
 *   statements are recomputed from the payments still active, oldest due
 *   first; the purchase, its interest and fees and the schedule stay intact;
 * - the payment stays in the history (card and plan), with its reason, and
 *   the plan's history records which lines lost paid amounts;
 * - reversed once (concurrent requests too), only by its owner, and never
 *   when the paying card's closed statement billed it;
 * - migration 0056 changes no existing row.
 */
import { type InstallmentLine, Money } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { runMigrations } from '../src/db/migrate';
import { TEST_PASSWORD, type TestContext, balanceOf, count, createTestContext, createWallet, enteredOnTheirDates, openTestDatabase, testPhone, schemaBefore } from './helpers';

let ctx: TestContext;
let bank: number;
let food: number;

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '100000.00', '2025-01-01');
  food = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
});
afterEach(() => ctx.close());

const TODAY = '2026-10-20';
const purchaseCard = async (extra: Record<string, unknown> = {}) =>
  (await ctx.post('/api/credit-cards', { name: 'بطاقة أ', creditLimit: '50000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2025-01-01', ...extra })).body.data;
const createPlan = async (cardId: number, extra: Record<string, unknown> = {}) => {
  const res = await ctx.post(`/api/credit-cards/${cardId}/installments?date=2026-10-15`, {
    description: 'ثلاجة',
    amount: '6000',
    date: '2026-10-10',
    categoryId: food,
    count: 3,
    firstDueDate: '2026-11-10',
    method: 'interest_free',
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.plan;
};
const plan = async (id: number) => (await ctx.get(`/api/credit-cards/installments/${id}?date=${TODAY}`)).body.data;
const card = async (id: number, today = TODAY) => (await ctx.get(`/api/credit-cards/${id}?date=${today}`)).body.data;
const live = (p: { lines: InstallmentLine[] }): InstallmentLine[] => p.lines.filter((l) => !l.superseded);
const payPlan = async (planId: number, body: Record<string, unknown>, from = bank) => {
  const res = await ctx.post(`/api/credit-cards/installments/${planId}/pay?date=${TODAY}`, { fromWalletId: from, date: TODAY, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.transferId as number;
};
const reverse = (cardId: number, transferId: number, body: Record<string, unknown> = {}, today = TODAY) =>
  ctx.post(`/api/credit-cards/${cardId}/repayments/${transferId}/reverse?date=${today}`, body);
/** The schedule as created: amounts, split and dates (never changed by a reversal). */
const schedule = (p: { lines: InstallmentLine[] }) => live(p).map((l) => [l.id, l.number, l.principal, l.interest, l.fees, l.amount, l.dueDate]);
const expenses = async () => (await ctx.db.query<{ id: number; amount: string }>('SELECT id, amount::text FROM expense_transactions ORDER BY id')).rows;

describe('reversing one card payment', () => {
  it('a whole installment payment: the line is owed again, the wallet gets it back, the purchase and schedule stay as they were', async () => {
    const a = await purchaseCard();
    const p = await createPlan(a.id);
    const created = await plan(p.id);
    const expensesBefore = await expenses();
    const t = await payPlan(p.id, { lineIds: [live(created)[0]!.id] });
    let now = await plan(p.id);
    expect(live(now)[0]).toMatchObject({ status: 'paid', paid: '2000.00', remaining: '0.00' });
    expect(await balanceOf(ctx, bank)).toBe('98000.00');
    expect((await card(a.id)).figures).toMatchObject({ outstanding: '4000.00', available: '46000.00' });

    const res = await reverse(a.id, t, { reason: 'سُجّل بالخطأ' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.figures).toMatchObject({ outstanding: '6000.00', available: '44000.00', limitUsed: '6000.00' });
    expect(res.body.data.paidTotal).toBe('0.00');
    expect(await balanceOf(ctx, bank)).toBe('100000.00');
    expect(await balanceOf(ctx, a.walletId)).toBe('-6000.00');
    now = await plan(p.id);
    expect(live(now)[0]).toMatchObject({ status: 'due', paid: '0.00', remaining: '2000.00' });
    expect(now).toMatchObject({ purchaseAmount: '6000.00', totalPayable: '6000.00', remaining: '6000.00', paidTotal: '0.00', installmentsPaid: 0, status: 'active' });
    // The purchase is still one expense of 6,000 and the schedule is the one created.
    expect(await expenses()).toEqual(expensesBefore);
    expect(schedule(now)).toEqual(schedule(created));

    // The payment stays in the history: on the card, on the plan and in the plan's log.
    expect(res.body.data.credits).toEqual([]);
    expect(res.body.data.reversedPayments).toEqual([
      expect.objectContaining({ transferId: t, date: TODAY, amount: '2000.00', feeAmount: '0.00', fromWalletName: 'البنك', reason: 'سُجّل بالخطأ', reversedAt: expect.any(String) }),
    ]);
    expect(now.payments).toEqual([expect.objectContaining({ transferId: t, amount: '2000.00', reversedAt: expect.any(String), reversalReason: 'سُجّل بالخطأ' })]);
    const ev = now.events.find((e: { kind: string }) => e.kind === 'payment_reversed');
    expect(ev.detail).toMatchObject({ transferId: t, amount: '2000.00', fromWalletName: 'البنك', reason: 'سُجّل بالخطأ', lines: [{ number: 1, paidBefore: '2000.00', paidAfter: '0.00' }] });
  });

  it('2,000 paid as 800 + 1,200: reversing the 800 keeps the 1,200; the installment is partly paid with 800 left; exactly 800 back', async () => {
    const a = await purchaseCard();
    const p = await createPlan(a.id);
    const t800 = await payPlan(p.id, { amount: '800' });
    const t1200 = await payPlan(p.id, { amount: '1200' });
    expect(live(await plan(p.id))[0]).toMatchObject({ status: 'paid', paid: '2000.00' });
    expect(await balanceOf(ctx, bank)).toBe('98000.00');

    const c = (await reverse(a.id, t800)).body.data;
    expect(c.figures).toMatchObject({ outstanding: '4800.00', available: '45200.00' });
    expect(c.credits.map((x: { sourceId: number; amount: string }) => [x.sourceId, x.amount])).toEqual([[t1200, '1200.00']]);
    expect(live(await plan(p.id))[0]).toMatchObject({ status: 'partial', paid: '1200.00', remaining: '800.00' });
    expect(await balanceOf(ctx, bank)).toBe('98800.00');

    // And with nothing left, the installment is simply owed again.
    await reverse(a.id, t1200);
    expect(live(await plan(p.id))[0]).toMatchObject({ status: 'due', paid: '0.00', remaining: '2000.00' });
    expect((await card(a.id)).figures).toMatchObject({ outstanding: '6000.00', available: '44000.00' });
    expect(await balanceOf(ctx, bank)).toBe('100000.00');
  });

  it('the money goes back to the wallet it came from, and no other', async () => {
    const cash = await createWallet(ctx, 'خزنة', '5000.00', '2025-01-01');
    const a = await purchaseCard();
    const p = await createPlan(a.id);
    await payPlan(p.id, { amount: '700' });
    const fromCash = await payPlan(p.id, { amount: '300' }, cash);
    expect([await balanceOf(ctx, bank), await balanceOf(ctx, cash)]).toEqual(['99300.00', '4700.00']);
    await reverse(a.id, fromCash);
    expect([await balanceOf(ctx, bank), await balanceOf(ctx, cash)]).toEqual(['99300.00', '5000.00']);
  });

  it('every card payment comes from a wallet (there is no wallet-less payment to reverse)', async () => {
    const a = await purchaseCard();
    await createPlan(a.id);
    expect((await ctx.post(`/api/credit-cards/${a.id}/repayments`, { date: TODAY, amount: '100' })).status).toBe(400);
    expect(await count(ctx, 'wallet_transfers')).toBe(0);
  });

  it('principal, interest and fees: the lines keep their split; what each line received is recomputed; no interest is charged again', async () => {
    const a = await purchaseCard();
    const p = await createPlan(a.id, { amount: '12000', downPayment: '2000', count: 12, method: 'reducing_balance', rate: '24', rateBasis: 'annual_nominal', fees: '150' });
    const created = await plan(p.id);
    const expensesBefore = await expenses();
    expect(expensesBefore).toHaveLength(3); // purchase, interest, fees
    const [down, first] = live(created) as [InstallmentLine, InstallmentLine];
    const t = await payPlan(p.id, { lineIds: [down.id, first.id] });
    expect(live(await plan(p.id)).slice(0, 2).map((l) => l.status)).toEqual(['paid', 'paid']);

    const c = (await reverse(a.id, t)).body.data;
    const after = await plan(p.id);
    expect(schedule(after)).toEqual(schedule(created));
    expect(live(after).slice(0, 2).map((l) => [l.paid, l.remaining])).toEqual([
      ['0.00', down.amount],
      ['0.00', first.amount],
    ]);
    expect(after).toMatchObject({ totalInterest: created.totalInterest, totalFees: created.totalFees, totalPayable: created.totalPayable, remaining: created.totalPayable, paidTotal: '0.00' });
    expect(await expenses()).toEqual(expensesBefore);
    expect(c.figures.outstanding).toBe(created.totalPayable);
    expect(await balanceOf(ctx, a.walletId)).toBe(`-${created.totalPayable}`);
  });

  it('a payment that is not tied to a plan (a plain card repayment) is reversed the same way, recomputing statements oldest first', async () => {
    const a = await ctx.post('/api/credit-cards', {
      name: 'بطاقة ب',
      creditLimit: '80000',
      repaymentMode: 'statement',
      statementClosingDay: 20,
      dueRule: 'days_after_close',
      paymentDueDays: 15,
      openingDate: '2025-01-01',
    });
    const b = a.body.data;
    const bought = await ctx.post(`/api/credit-cards/${b.id}/purchases?date=2026-09-10`, { date: '2026-09-10', amount: '1500', categoryId: food });
    expect(bought.status, JSON.stringify(bought.body)).toBe(201);
    const repaid = await ctx.post(`/api/credit-cards/${b.id}/repayments?date=2026-09-25`, { fromWalletId: bank, date: '2026-09-25', amount: '1500' });
    expect(repaid.status, JSON.stringify(repaid.body)).toBe(201);
    const t = repaid.body.data.transferId;
    await enteredOnTheirDates(ctx);
    const before = await card(b.id, '2026-10-25');
    expect(before.statements[0]).toMatchObject({ balance: '1500.00', paid: '1500.00', status: 'paid' });
    const after = (await reverse(b.id, t, {}, '2026-10-25')).body.data;
    // The closed statement keeps its figures; only what it received changes.
    expect(after.statements[0]).toMatchObject({ id: before.statements[0].id, balance: '1500.00', paid: '0.00', remaining: '1500.00' });
    expect(after.figures.outstanding).toBe('1500.00');
    expect(await balanceOf(ctx, bank)).toBe('100000.00');
  });
});

describe('dashboard, reports and expenses', () => {
  it('a repayment was never an expense; reversing it changes no expense total, only balances', async () => {
    const a = await purchaseCard();
    const p = await createPlan(a.id);
    const t = await payPlan(p.id, { amount: '2000' });
    const report = async () => (await ctx.get('/api/reports/monthly?year=2026&month=10')).body.data;
    const overview = async () => (await ctx.get('/api/dashboard/overview?year=2026&month=10')).body.data;
    const r1 = await report();
    expect(r1.summary.totalExpenses).toBe('6000.00');
    expect((await overview()).kpis.monthlyExpenses).toBe('6000.00');
    const walletsBefore = r1.money.totalWalletBalance;

    await reverse(a.id, t);
    const r2 = await report();
    expect(r2.summary.totalExpenses).toBe('6000.00');
    expect((await overview()).kpis.monthlyExpenses).toBe('6000.00');
    // The bank gets 2,000 back and the card owes 2,000 more: the net is unchanged. The wallets (assets) and the
    // card debt (a liability) are apart: both rise by 2,000.
    expect(r2.money.totalWalletBalance).toBe(Money.of(walletsBefore).plus('2000').toString());
    expect(r2.money.creditCardDebt).toBe(Money.of(r1.money.creditCardDebt).plus('2000').toString());
    expect(r2.money.netFinancialPosition).toBe(r1.money.netFinancialPosition);
    const cards = (await ctx.get(`/api/credit-cards?date=${TODAY}`)).body.data;
    expect(cards.totals).toMatchObject({ outstanding: '6000.00', available: '44000.00' });
  });

  it("a transfer fee goes with its payment: the paying wallet gets amount + fee back and the fee is no longer an expense", async () => {
    expect(
      (
        await ctx.patch(`/api/wallets/${bank}`, {
          transferFeeEnabled: true,
          transferFeeMethod: 'per_unit',
          transferFeePerUnit: '1',
          transferFeeUnitAmount: '1000',
          transferFeeUnitRounding: 'proportional',
          transferFeeMin: '0.5',
          transferFeeMax: '20',
          transferFeePayer: 'source',
        })
      ).status,
    ).toBe(200);
    const a = await purchaseCard();
    await createPlan(a.id);
    const sent = await ctx.post('/api/transfers', { date: TODAY, amount: '2000', fromWalletId: bank, toWalletId: a.walletId });
    expect(sent.body.data).toMatchObject({ feeAmount: '2.00' });
    expect(await balanceOf(ctx, bank)).toBe('97998.00');
    const c = await card(a.id);
    expect(c.credits[0]).toMatchObject({ isRepayment: true, feeAmount: '2.00', canReverse: true });
    const after = (await reverse(a.id, sent.body.data.id)).body.data;
    expect(await balanceOf(ctx, bank)).toBe('100000.00');
    expect((await ctx.db.query('SELECT 1 FROM expense_transactions WHERE transfer_id IS NOT NULL')).rows).toHaveLength(0);
    expect(after.reversedPayments[0]).toMatchObject({ amount: '2000.00', feeAmount: '2.00' });
  });
});

describe('safety', () => {
  it('a payment is reversed once: a second reversal is refused (409); the old delete can no longer reach it', async () => {
    const a = await purchaseCard();
    const p = await createPlan(a.id);
    const t = await payPlan(p.id, { amount: '500' });
    expect((await reverse(a.id, t)).status).toBe(200);
    const again = await reverse(a.id, t);
    expect(again.status).toBe(409);
    expect(again.body.error.message).toBe('تم التراجع عن هذا السداد من قبل');
    expect((await ctx.del(`/api/credit-cards/${a.id}/repayments/${t}?date=${TODAY}`)).status).toBe(404);
    expect(await balanceOf(ctx, bank)).toBe('100000.00');
    expect(await count(ctx, 'credit_card_repayment_reversals')).toBe(1);
  });

  it('three reversals at once: one succeeds, the others are refused; the wallet is credited once', async () => {
    const a = await purchaseCard();
    const p = await createPlan(a.id);
    const t = await payPlan(p.id, { amount: '500' });
    const results = await Promise.all([reverse(a.id, t), reverse(a.id, t), reverse(a.id, t)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(await balanceOf(ctx, bank)).toBe('100000.00');
    expect((await card(a.id)).figures.outstanding).toBe('6000.00');
    expect(await count(ctx, 'credit_card_repayment_reversals')).toBe(1);
  });

  it("another account can't reverse my payment, see it, or reach it through its own card", async () => {
    const a = await purchaseCard();
    const p = await createPlan(a.id);
    const t = await payPlan(p.id, { amount: '500' });
    const other = await ctx.registerUser('other.card.reversal@example.com', testPhone());
    const as = (url: string) => ctx.request('POST', url, {}, other.cookie);
    expect((await as(`/api/credit-cards/${a.id}/repayments/${t}/reverse`)).status).toBe(404);
    const theirs = (await ctx.request('POST', '/api/credit-cards', { name: 'بطاقتهم', creditLimit: '1000', repaymentMode: 'purchase_days', repaymentDays: 30, openingDate: '2025-01-01' }, other.cookie)).body.data;
    expect((await as(`/api/credit-cards/${theirs.id}/repayments/${t}/reverse`)).status).toBe(404);
    expect(await balanceOf(ctx, bank)).toBe('99500.00');
    expect((await card(a.id)).credits).toHaveLength(1);
    // Their reversal list never shows mine.
    expect((await ctx.request('GET', `/api/credit-cards/${theirs.id}`, undefined, other.cookie)).body.data.reversedPayments).toEqual([]);
  });

  it('a payment made from another card and billed on that card’s closed statement stays as it is', async () => {
    const a = await purchaseCard();
    await createPlan(a.id);
    const payer = (
      await ctx.post('/api/credit-cards', {
        name: 'بطاقة الدفع',
        creditLimit: '20000',
        repaymentMode: 'statement',
        statementClosingDay: 20,
        dueRule: 'days_after_close',
        paymentDueDays: 15,
        openingDate: '2025-01-01',
      })
    ).body.data;
    const paid = await ctx.post(`/api/credit-cards/${a.id}/repayments?date=2026-10-12`, { fromWalletId: payer.walletId, date: '2026-10-12', amount: '1000' });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    await enteredOnTheirDates(ctx);
    await card(payer.id, '2026-10-25'); // closes the paying card's statement of 20 October
    const c = await card(a.id, '2026-10-25');
    expect(c.credits[0]).toMatchObject({ canReverse: false, reverseBlockedReason: expect.stringContaining('كشف حساب مغلق') });
    const res = await reverse(a.id, paid.body.data.transferId, {}, '2026-10-25');
    expect(res.status).toBe(422);
    expect(res.body.error.rule).toBe('LINKED_RECORD');
    expect(await count(ctx, 'credit_card_repayment_reversals')).toBe(0);
    expect((await card(a.id, '2026-10-25')).figures.outstanding).toBe('5000.00');
  });

  it('a reason is optional and at most 300 characters; the reversal record can be neither edited nor deleted by the app', async () => {
    const a = await purchaseCard();
    const p = await createPlan(a.id);
    const t1 = await payPlan(p.id, { amount: '100' });
    const t2 = await payPlan(p.id, { amount: '200' });
    expect((await reverse(a.id, t1, { reason: 'x'.repeat(301) })).status).toBe(400);
    expect((await reverse(a.id, t1, { reason: '  ' })).body.data.reversedPayments[0].reason).toBeNull();
    expect((await ctx.request('POST', `/api/credit-cards/${a.id}/repayments/${t2}/reverse?date=${TODAY}`, undefined, ctx.user.cookie)).status).toBe(200);
    await expect(ctx.db.query(`UPDATE credit_card_repayment_reversals SET amount = 1`)).rejects.toThrow(/permission denied/);
    await expect(ctx.db.query(`DELETE FROM credit_card_repayment_reversals`)).rejects.toThrow(/permission denied/);
  });
});

describe('association payment reversal is unchanged', () => {
  it('reversing an association payment still works as before', async () => {
    const id = (await ctx.post('/api/associations', { name: 'جمعية', installmentAmount: '1000', installmentsCount: 5, startDate: '2026-10-01' })).body.data.id;
    const a = (await ctx.post(`/api/associations/${id}/payments`, { date: '2026-10-05', walletId: bank })).body.data;
    const res = await ctx.post(`/api/associations/${id}/payments/${a.payments[0].id}/reverse`, {});
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ currentInstallment: 0, paidAmount: '0.00' });
    expect(await balanceOf(ctx, bank)).toBe('100000.00');
  });
});

describe('payments recorded before reversals existed', () => {
  it('migration 0056 changes no transfer, plan event or balance', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, schemaBefore('0056'));
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'm56@example.com', phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
    const cookie = String(reg.headers['set-cookie']).split(';')[0]!;
    const call = async (method: 'GET' | 'POST', url: string, payload?: object) => {
      const res = await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
      return { status: res.statusCode, body: res.json() };
    };
    // A wallet → wallet transfer (the shape of every card payment) on the old schema.
    const from = (await call('POST', '/api/wallets', { name: 'مصدر', type: 'cash', openingBalance: '5000', openingDate: '2026-01-01' })).body.data.id;
    const to = (await call('POST', '/api/wallets', { name: 'وجهة', type: 'bank', openingBalance: '0', openingDate: '2026-01-01' })).body.data.id;
    expect((await call('POST', '/api/transfers', { date: '2026-10-05', amount: '1200', fromWalletId: from, toWalletId: to })).status).toBe(201);
    const rows = async () => ({
      transfers: (await db.query('SELECT id, date::text, amount::text, from_wallet_id, to_wallet_id FROM wallet_transfers ORDER BY id')).rows,
      events: (await db.query('SELECT id, kind FROM credit_card_installment_events ORDER BY id')).rows,
    });
    const before = await rows();

    expect((await runMigrations(db)).applied).toEqual(['0056_credit_card_repayment_reversals', '0057_zakat', '0058_gold_price_updates', '0059_market_index_observations', '0060_market_index_manual_closes', '0061_cloud_portfolio_cash', '0062_installment_line_control', '0063_installment_external_payments', '0064_certificate_return_receipt_method', '0065_freelance', '0066_xp_coverage', '0067_budget_threshold_alerts', '0068_account_currency_language', '0069_installment_loans', '0070_debt_payment_wallet_impact', '0071_device_tokens', '0072_card_statement_credits', '0073_credit_card_appearance', '0074_credit_card_deletion', '0075_wallet_order', '0076_silver', '0077_app_updates', '0078_app_releases', '0079_app_update_languages', '0080_billing', '0081_platform_wealth_silver', '0082_billing_period_fees', '0083_billing_telegram_url', '0084_billing_revenue_baseline', '0085_referrals', '0086_admin_support', '0087_assets', '0088_referral_paid_ladder', '0089_xp_price_rewards', '0090_multi_currency', '0091_conversion_settings', '0092_mcp', '0093_association_collection_income', '0094_financial_goals', '0095_life_events', '0096_life_event_entry_edits', '0097_market_news_integrity', '0098_price_history', '0099_strategy_lab', '0100_price_reading_time', '0101_investment_decisions', '0102_transaction_tags', '0104_request_ids_and_definer_search_path', '0105_association_twice_a_month', '0106_monitoring', '0107_market_data', '0108_reference_rates', '0109_fundamentals_calendar', '0110_trade_reviews', '0111_dividends_settlement_alerts', '0112_public_avatars', '0113_salary_postponements', '0114_asset_payment_plans', '0115_timeshare_years', '0116_investment_prices_asset_date', '0117_investment_price_request_ids', '0118_gamification_lock_order', '0119_association_half_turns', '0120_freelance_client_delete', '0121_login_known_devices', '0122_security_log_key', '0123_audit_log_integrity', '0124_runtime_role', '0125_mfa', '0126_security_log_key_default', '0127_calendar_tasks', '0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
    expect(await rows()).toEqual(before);
    expect((await call('GET', `/api/wallets/${from}`)).body.data.balance.balance).toBe('3800.00');
    expect((await db.query('SELECT count(*)::int AS n FROM credit_card_repayment_reversals')).rows[0]).toEqual({ n: 0 });
    await app.close();
  });
});
