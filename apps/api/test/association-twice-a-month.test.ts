/**
 * Twice-a-month associations (مرتين شهريًا) through the API: two fixed days of
 * every month, multiple shares with a turn each, edit rules that never move
 * recorded installments or collections, reminders, and migration 0105 leaving
 * existing associations exactly as they were.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { runMigrations } from '../src/db/migrate';
import { generateReminders } from '../src/services/reminders.service';
import { TEST_PASSWORD, type TestContext, balanceOf, createTestContext, createWallet, openTestDatabase, schemaBefore, testPhone } from './helpers';

let ctx: TestContext;
let cash: number;

beforeEach(async () => {
  ctx = await createTestContext();
  cash = await createWallet(ctx, 'Cash', '100000.00', '2025-01-01');
});
afterEach(() => ctx.close());

const twice = (extra: Record<string, unknown> = {}) =>
  ctx.post('/api/associations', {
    name: 'جمعية 1 و15',
    frequency: 'semimonthly',
    monthDay1: 1,
    monthDay2: 15,
    startDate: '2026-01-01',
    installmentsCount: 24,
    shareAmount: '500',
    ...extra,
  });
const pay = (id: number, date: string) => ctx.post(`/api/associations/${id}/payments`, { date, walletId: cash });
type Period = { number: number; start: string; end: string };

describe('creating a twice-a-month association', () => {
  it('1 and 15: every date is the 1st or the 15th, 24 periods = 12 months; 2 shares = 2 turns on their dates', async () => {
    const res = await twice({ shares: '2', collectionTurns: [4, 11] });
    expect(res.status).toBe(201);
    const a = res.body.data;
    expect(a).toMatchObject({
      frequency: 'semimonthly',
      monthDay1: 1,
      monthDay2: 15,
      installmentAmount: '1000.00',
      totalAmount: '24000.00',
      endDate: '2026-12-15',
      turnsRequired: 2,
    });
    expect(a.timeline).toHaveLength(24);
    expect(a.timeline.map((p: Period) => p.start.slice(8))).toEqual(Array.from({ length: 24 }, (_, i) => (i % 2 ? '15' : '01')));
    expect(a.timeline.slice(2, 4).map((p: Period) => [p.number, p.start, p.end])).toEqual([
      [3, '2026-02-01', '2026-02-14'],
      [4, '2026-02-15', '2026-02-28'],
    ]);
    // Each share collects a whole pot (24 shares × 500) on its own date.
    expect(a.turns.map((t: { label: string; date: string; amount: string }) => [t.label, t.date, t.amount])).toEqual([
      ['الحصة الأولى', '2026-02-15', '12000.00'],
      ['الحصة الثانية', '2026-06-01', '12000.00'],
    ]);
    // Both turns: 24,000 = everything paid over the cycle.
    expect(a.collectionAmount).toBe('24000.00');
  });

  it('15 and 31: the 31st is the last day of shorter months (28 February, 30 April, 29 February 2028)', async () => {
    const { body } = await twice({ monthDay1: 15, monthDay2: 31, startDate: '2027-12-15', installmentsCount: 12 });
    expect(body.data.timeline.map((p: Period) => p.start)).toEqual([
      '2027-12-15', '2027-12-31', '2028-01-15', '2028-01-31', '2028-02-15', '2028-02-29',
      '2028-03-15', '2028-03-31', '2028-04-15', '2028-04-30', '2028-05-15', '2028-05-31',
    ]);
  });

  it('two installments fall due each month (obligations)', async () => {
    const { body } = await twice({ monthDay1: 10, monthDay2: 25, startDate: '2026-03-10' });
    const id = body.data.id;
    await pay(id, '2026-03-10');
    const o = (await ctx.get('/api/associations/obligations?year=2026&month=4')).body.data;
    expect(o.items.map((i: { installmentNumber: number; dueDate: string }) => [i.installmentNumber, i.dueDate])).toEqual([
      [3, '2026-04-10'],
      [4, '2026-04-25'],
    ]);
  });

  it('refuses missing or impossible days and a start date that is not a payment day', async () => {
    for (const extra of [
      { monthDay1: null, monthDay2: null },
      { monthDay1: 15, monthDay2: 1 },
      { monthDay1: 28, monthDay2: 31 },
      { monthDay1: 0, monthDay2: 15 },
      { monthDay1: 1, monthDay2: 32 },
      { startDate: '2026-01-02' },
    ]) {
      const res = await twice(extra);
      expect(res.status, JSON.stringify(extra)).toBe(400);
    }
  });

  it('other frequencies ignore the days; every-two-weeks stays 14 days', async () => {
    const { body } = await twice({ frequency: 'biweekly', installmentsCount: 4 });
    expect(body.data).toMatchObject({ frequency: 'biweekly', monthDay1: null, monthDay2: null });
    expect(body.data.timeline.map((p: Period) => p.start)).toEqual(['2026-01-01', '2026-01-15', '2026-01-29', '2026-02-12']);
    const monthly = (await twice({ frequency: 'monthly', installmentsCount: 3 })).body.data;
    expect(monthly.timeline.map((p: Period) => p.start)).toEqual(['2026-01-01', '2026-02-01', '2026-03-01']);
  });
});

describe('editing never moves what was recorded', () => {
  it('before any payment: the days and the frequency can change and every date follows', async () => {
    const id = (await twice({ installmentsCount: 6 })).body.data.id;
    const changed = await ctx.patch(`/api/associations/${id}`, { monthDay1: 1, monthDay2: 20 });
    expect(changed.status).toBe(200);
    expect(changed.body.data.timeline.map((p: Period) => p.start).slice(0, 3)).toEqual(['2026-01-01', '2026-01-20', '2026-02-01']);
    // A monthly association becomes twice a month (days given, start on one of them) and back.
    const toMonthly = await ctx.patch(`/api/associations/${id}`, { frequency: 'monthly' });
    expect(toMonthly.body.data).toMatchObject({ frequency: 'monthly', monthDay1: null, monthDay2: null });
    expect((await ctx.patch(`/api/associations/${id}`, { frequency: 'semimonthly' })).status).toBe(422); // which days?
    const back = await ctx.patch(`/api/associations/${id}`, { frequency: 'semimonthly', monthDay1: 1, monthDay2: 15 });
    expect(back.body.data).toMatchObject({ frequency: 'semimonthly', monthDay1: 1, monthDay2: 15 });
    // The start date must stay a payment day.
    expect((await ctx.patch(`/api/associations/${id}`, { startDate: '2026-01-05' })).status).toBe(422);
    expect((await ctx.patch(`/api/associations/${id}`, { startDate: '2026-01-15' })).body.data.timeline[0].start).toBe('2026-01-15');
  });

  it('after a payment: days and frequency are locked; the payment, its expense and the balance stay as recorded', async () => {
    const id = (await twice()).body.data.id;
    await pay(id, '2026-01-01');
    await pay(id, '2026-01-15');
    const before = (await ctx.get(`/api/associations/${id}`)).body.data;
    const balance = await balanceOf(ctx, cash);
    expect(balance).toBe('99000.00');

    for (const patch of [{ monthDay1: 5, monthDay2: 20 }, { monthDay2: 16 }, { frequency: 'biweekly' }, { frequency: 'monthly' }]) {
      const res = await ctx.patch(`/api/associations/${id}`, patch);
      expect(res.status, JSON.stringify(patch)).toBe(422);
    }
    // Same days sent again is not a change; a name edit still works.
    expect((await ctx.patch(`/api/associations/${id}`, { monthDay1: 1, monthDay2: 15, name: 'جمعية العمل' })).status).toBe(200);

    const after = (await ctx.get(`/api/associations/${id}`)).body.data;
    expect(after.payments).toEqual(before.payments);
    expect(after.timeline.map((p: Period) => p.start)).toEqual(before.timeline.map((p: Period) => p.start));
    expect(after).toMatchObject({ currentInstallment: 2, paidAmount: '1000.00', monthDay1: 1, monthDay2: 15 });
    expect(await balanceOf(ctx, cash)).toBe(balance);
  });

  it('after a collection: the schedule is locked too (turn dates are tied to it)', async () => {
    const id = (await twice({ collectionTurns: [1] })).body.data.id;
    expect((await ctx.post(`/api/associations/${id}/payouts`, { date: '2026-01-01', amount: '1000', walletId: cash })).status).toBe(201);
    expect((await ctx.patch(`/api/associations/${id}`, { monthDay1: 2, monthDay2: 16, startDate: '2026-01-02' })).status).toBe(422);
    expect((await ctx.get(`/api/associations/${id}`)).body.data).toMatchObject({ monthDay1: 1, monthDay2: 15, receivedAmount: '1000.00' });
  });
});

describe('reminders', () => {
  it('two days before each fixed day, and on the turn', async () => {
    await twice({ name: 'مرتين', monthDay1: 1, monthDay2: 15, startDate: '2026-01-01', collectionTurns: [2], currentInstallment: 1 });
    const run = (date: string) => generateReminders(ctx.rawDb, date as never, ctx.user.id);
    const reminders = async () => (await ctx.rawDb.query<{ type: string; message: string }>(`SELECT type, message FROM notifications WHERE type LIKE 'association%' ORDER BY id`)).rows;

    await run('2026-01-12');
    expect(await reminders()).toEqual([]);
    await run('2026-01-13'); // installment 2 and the turn on the 15th, in 2 days
    const due = await reminders();
    expect(due.map((n) => n.type).sort()).toEqual(['association_due', 'association_turn']);
    expect(due.find((n) => n.type === 'association_due')?.message).toContain('الفترة 2');
    expect(due.find((n) => n.type === 'association_due')?.message).toContain('2026-01-15');
  });
});

describe('migration 0105', () => {
  it('keeps every existing association, payment and date; the new days are empty and only twice-a-month uses them', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, schemaBefore('0105'));
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'm105@example.com', phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
    const user = (await db.query<{ id: number }>(`SELECT id FROM users WHERE email = 'm105@example.com'`)).rows[0]!.id;
    for (const [name, frequency, start] of [
      ['شهرية', 'monthly', '2026-01-31'],
      ['كل أسبوعين', 'biweekly', '2026-02-03'],
      ['أسبوعية', 'weekly', '2026-03-04'],
    ] as const) {
      await db.query(
        `INSERT INTO associations (user_id, name, frequency, installments_count, installment_amount, start_date, prior_paid_count) VALUES ($1, $2, $3, 10, 1000, $4, 2)`,
        [user, name, frequency, start],
      );
    }
    const snapshot = async () =>
      (await db.query(`SELECT id, name, frequency, installments_count, installment_amount::text, start_date::text, prior_paid_count, shares::text, status FROM associations ORDER BY id`)).rows;
    const before = await snapshot();

    expect((await runMigrations(db)).applied).toEqual(['0105_association_twice_a_month', '0106_monitoring', '0107_market_data', '0108_reference_rates', '0109_fundamentals_calendar', '0110_trade_reviews', '0111_dividends_settlement_alerts', '0112_public_avatars', '0113_salary_postponements', '0114_asset_payment_plans', '0115_timeshare_years', '0116_investment_prices_asset_date', '0117_investment_price_request_ids', '0118_gamification_lock_order', '0119_association_half_turns', '0120_freelance_client_delete', '0121_login_known_devices', '0122_security_log_key', '0123_audit_log_integrity', '0124_runtime_role', '0125_mfa', '0126_security_log_key_default', '0127_calendar_tasks', '0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
    expect(await snapshot()).toEqual(before);
    expect((await db.query(`SELECT count(*)::int AS n FROM associations WHERE month_day_1 IS NOT NULL OR month_day_2 IS NOT NULL`)).rows[0]).toEqual({ n: 0 });

    const insert = (frequency: string, d1: number | null, d2: number | null) =>
      db.query(`INSERT INTO associations (user_id, name, frequency, month_day_1, month_day_2, installments_count, installment_amount, start_date) VALUES ($1, 'x', $2, $3, $4, 10, 1000, '2026-01-01')`, [user, frequency, d1, d2]);
    await expect(insert('semimonthly', null, null)).rejects.toThrow();
    await expect(insert('semimonthly', 15, 1)).rejects.toThrow();
    await expect(insert('semimonthly', 28, 31)).rejects.toThrow();
    await expect(insert('monthly', 1, 15)).rejects.toThrow();
    await expect(insert('fortnightly', null, null)).rejects.toThrow();
    await insert('semimonthly', 1, 15);
    await app.close();
    await db.close();
  });
});
