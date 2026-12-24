/**
 * Referrals: codes and links, attribution, what counts, the two reward
 * milestones (idempotent, Pro time only), the leaderboard and administration.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { migrations } from '../src/db/migrations';
import { runMigrations } from '../src/db/migrate';
import { DEFAULT_RATE_LIMITS } from '../src/lib/rate-limit';
import * as referrals from '../src/services/referrals.service';
import { type TestContext, type TestUser, createTestContext, openTestDatabase, testPhone, TEST_PASSWORD } from './helpers';

let ctx: TestContext;
let open: TestContext | null = null;
afterEach(async () => {
  const c = open;
  open = null;
  await c?.close();
});

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const as = (u: TestUser, method: Method, url: string, body?: unknown) => ctx.request(method, url, body, u.cookie);
async function ok<T = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<T> {
  const res = await p;
  if (res.status !== status) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data as T;
}
// A real 1×1 PNG: uploads are decoded and re-encoded, so a header followed by zeros is refused.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWNgYGBgAAAABQABh6FO1AAAAABJRU5ErkJggg==';

/** An administrator (the context's user) with InstaPay on, monthly Pro at 100; no plan limits; generous sign-up limits. */
async function setup() {
  ctx = await createTestContext({ rateLimits: { ...DEFAULT_RATE_LIMITS, register: { max: 1000, windowSec: 900 }, verifyEmailSubmit: { max: 1000, windowSec: 900 } } });
  open = ctx;
  await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
  const admin = ctx.user;
  const s = await ok<any>(as(admin, 'GET', '/api/admin/billing/settings'));
  await ok(as(admin, 'PUT', '/api/admin/billing/settings', { ...s, proMonthlyPrice: '100', paymentMethods: { ...s.paymentMethods, instapay: { enabled: true, account: '01111111111', instructions: '' } } }));
  return admin;
}
const signUp = async (referralCode?: string) => {
  const email = `r.${randomUUID().slice(0, 12)}@example.com`;
  const res = await ctx.request('POST', '/api/auth/register', { email, phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD, ...(referralCode === undefined ? {} : { referralCode }) });
  if (res.status !== 201) throw new Error(`register ${res.status} ${JSON.stringify(res.body)}`);
  return { id: res.body.data.user.id as number, email, cookie: String(res.headers['set-cookie']).split(';')[0]! };
};
/** Confirm the account's email through the real link. */
const confirm = async (u: TestUser) => {
  await ok(as(u, 'POST', '/api/account/email-verification', {}));
  const mail = ctx.verificationMail.filter((m) => m.to === u.email).at(-1)!;
  await ok(ctx.request('POST', '/api/auth/verify-email', { token: mail.link.split('#token=')[1] }));
};
const pay = async (admin: TestUser, u: TestUser, extra: Record<string, unknown> = {}) => {
  const r = await ok<any>(as(u, 'POST', '/api/billing/requests', { billingPeriod: 'monthly', method: 'instapay', requestId: randomUUID(), proof: { type: 'image/png', data: PNG }, ...extra }), 201);
  return r;
};
const mine = (u: TestUser) => ok<any>(as(u, 'GET', '/api/referrals'));
const plans = async (userId: number) => (await ctx.rawDb.query<{ source: string; starts_at: Date; ends_at: Date }>('SELECT source, starts_at, ends_at FROM user_plans WHERE user_id = $1 ORDER BY starts_at, id', [userId])).rows;
const DAY = 86_400_000;

describe('codes and links', () => {
  it('every account has its own code and a link on the configured public address; Free accounts too', async () => {
    const admin = await setup();
    const a = await signUp();
    const b = await signUp();
    const [ra, rb, radmin] = await Promise.all([mine(a), mine(b), mine(admin)]);
    for (const r of [ra, rb, radmin]) expect(r.code).toMatch(/^[A-Z2-9]{8}$/);
    expect(new Set([ra.code, rb.code, radmin.code]).size).toBe(3);
    expect(ra.link).toBe(`http://localhost:5173/register?ref=${ra.code}`);
    expect((await ok<any>(as(a, 'GET', '/api/billing'))).plan).toBe('free');
    // Stable: the same code every time.
    expect((await mine(a)).code).toBe(ra.code);
  });

  it('existing accounts get a code from the migration — nothing else in their records changes', async () => {
    const db = await openTestDatabase();
    try {
      await runMigrations(db, migrations.filter((m) => m.id < '0085'));
      for (let i = 1; i <= 3; i++) {
        await db.query(`INSERT INTO users (email, phone, password_hash) VALUES ($1, $2, 'x')`, [`old${i}@example.com`, `+2010000000${i}`]);
      }
      const before = (await db.query('SELECT * FROM users ORDER BY id')).rows;
      expect((await runMigrations(db)).applied).toEqual(['0085_referrals', '0086_admin_support', '0087_assets', '0088_referral_paid_ladder', '0089_xp_price_rewards', '0090_multi_currency', '0091_conversion_settings', '0092_mcp', '0093_association_collection_income', '0094_financial_goals', '0095_life_events', '0096_life_event_entry_edits', '0097_market_news_integrity', '0098_price_history', '0099_strategy_lab', '0100_price_reading_time', '0101_investment_decisions', '0102_transaction_tags', '0103_user_avatars', '0104_request_ids_and_definer_search_path', '0105_association_twice_a_month', '0106_monitoring', '0107_market_data', '0108_reference_rates', '0109_fundamentals_calendar', '0110_trade_reviews', '0111_dividends_settlement_alerts', '0112_public_avatars', '0113_salary_postponements', '0114_asset_payment_plans', '0115_timeshare_years', '0116_investment_prices_asset_date', '0117_investment_price_request_ids', '0118_gamification_lock_order', '0119_association_half_turns', '0120_freelance_client_delete', '0121_login_known_devices', '0122_security_log_key', '0123_audit_log_integrity', '0124_runtime_role', '0125_mfa', '0126_security_log_key_default', '0127_calendar_tasks', '0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
      expect((await db.query('SELECT * FROM users ORDER BY id')).rows).toEqual(before);
      const codes = (await db.query<{ code: string }>('SELECT code FROM referral_profiles ORDER BY user_id')).rows.map((r) => r.code);
      expect(codes).toHaveLength(3);
      for (const c of codes) expect(c).toMatch(/^[A-F0-9]{10}$/);
      expect(new Set(codes).size).toBe(3);
      // Running it again adds nothing (the migration list is applied once; the insert itself skips existing profiles).
      await db.query(`INSERT INTO referral_profiles (user_id, code) SELECT id, upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)) FROM users ON CONFLICT (user_id) DO NOTHING`);
      expect((await db.query('SELECT count(*)::int AS n FROM referral_profiles')).rows[0]).toEqual({ n: 3 });
    } finally {
      await db.close();
    }
  });
});

describe('attribution', () => {
  it('a valid code (any case, spaces) sets the referrer once, on the server; unknown, malformed and suspended codes are ignored and the sign-up goes on', async () => {
    await setup();
    const referrer = await signUp();
    const { code } = await mine(referrer);
    const friend = await signUp(`  ${code.toLowerCase()} `);
    expect((await ctx.rawDb.query('SELECT referrer_id, referred_id, qualified_at FROM referrals')).rows).toEqual([{ referrer_id: referrer.id, referred_id: friend.id, qualified_at: null }]);

    for (const bad of ['NOPE1234', '<script>', '', 'x'.repeat(40), 'ÄÖÜ12345']) await signUp(bad);
    await ctx.request('POST', '/api/auth/register', { email: `r.${randomUUID().slice(0, 8)}@example.com`, phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD, referralCode: { $ne: 1 } });
    expect((await ctx.rawDb.query('SELECT count(*)::int AS n FROM referrals')).rows[0]).toEqual({ n: 1 });

    // A suspended referrer's code attributes nothing.
    await ctx.rawDb.query(`UPDATE users SET status = 'suspended' WHERE id = $1`, [referrer.id]);
    await signUp(code);
    expect((await ctx.rawDb.query('SELECT count(*)::int AS n FROM referrals')).rows[0]).toEqual({ n: 1 });
  });

  it('no self-referral, one referrer per account, and nothing in the API can change it', async () => {
    await setup();
    const referrer = await signUp();
    const friend = await signUp((await mine(referrer)).code);
    // The database refuses a self-referral and a second row for the same account.
    await expect(ctx.rawDb.query('INSERT INTO referrals (referrer_id, referred_id) VALUES ($1, $1)', [friend.id])).rejects.toThrow(/check/i);
    await expect(ctx.rawDb.query('INSERT INTO referrals (referrer_id, referred_id) VALUES ($1, $2)', [ctx.user.id, friend.id])).rejects.toThrow(/unique|duplicate/i);
    // The settings endpoint takes only the leaderboard choice.
    expect((await as(friend, 'PUT', '/api/referrals/settings', { leaderboardHidden: true, referrerId: ctx.user.id, code: 'AAAAAAAA' })).status).toBe(200);
    expect((await ctx.rawDb.query('SELECT referrer_id FROM referrals WHERE referred_id = $1', [friend.id])).rows).toEqual([{ referrer_id: referrer.id }]);
    expect((await as(friend, 'PUT', '/api/referrals/settings', { leaderboardHidden: 'yes' })).status).toBe(400);
  });
});

describe('what counts', () => {
  it('a sign-up counts once its email is confirmed — once; unconfirmed sign-ups are shown as waiting, never counted; no referred identity is exposed', async () => {
    await setup();
    const referrer = await signUp();
    const { code } = await mine(referrer);
    const a = await signUp(code);
    const b = await signUp(code);
    expect(await mine(referrer)).toMatchObject({ registrations: 0, awaitingEmail: 2, registrationProgress: { earned: 0, current: 0, per: 5 } });
    await confirm(a);
    // Confirming again is refused (already confirmed) and counts nothing more.
    expect((await as(a, 'POST', '/api/account/email-verification', {})).status).toBe(409);
    const r = await mine(referrer);
    expect(r).toMatchObject({ registrations: 1, awaitingEmail: 1, registrationProgress: { current: 1, per: 5 } });
    expect(r.referrals.map((x: any) => x.status)).toEqual(['registered', 'awaiting_email']);
    const json = JSON.stringify(r);
    for (const secret of [a.email, b.email, String(a.id), String(b.id)]) expect(json).not.toContain(`"${secret}"`);
    expect(json).not.toMatch(/@example\.com/);
  });
});

describe('rewards: successful registrations', () => {
  it('5, 10 and 15 successful registrations grant 1, 2 and 3 months of Pro (from now on Free, each after the previous end); Pro everywhere; no payment created', async () => {
    const admin = await setup();
    const referrer = await signUp();
    const { code } = await mine(referrer);
    const friends: TestUser[] = [];
    for (let i = 0; i < 15; i++) friends.push(await signUp(code));
    const requestsBefore = (await ctx.rawDb.query('SELECT count(*)::int AS n FROM payment_requests')).rows[0];

    for (let i = 0; i < 4; i++) await confirm(friends[i]!);
    expect((await mine(referrer)).rewards).toEqual([]);
    expect((await ok<any>(as(referrer, 'GET', '/api/billing'))).plan).toBe('free');

    const t0 = Date.now();
    await confirm(friends[4]!);
    let r = await mine(referrer);
    expect(r).toMatchObject({ registrations: 5, rewardMonths: 1, registrationProgress: { earned: 1, current: 0 } });
    expect(r.rewards).toEqual([expect.objectContaining({ milestone: 'registrations', milestoneNumber: 1, threshold: 5, months: 1 })]);
    let p = await plans(referrer.id);
    expect(p).toHaveLength(1);
    expect(p[0]!.source).toBe('referral');
    expect(p[0]!.starts_at.getTime()).toBeGreaterThanOrEqual(t0 - 2000);
    const days = (p[0]!.ends_at.getTime() - p[0]!.starts_at.getTime()) / DAY;
    expect(days).toBeGreaterThanOrEqual(28);
    expect(days).toBeLessThanOrEqual(31.1);
    // Pro everywhere the app checks it: the plan, the limits, the admin count.
    const billing = await ok<any>(as(referrer, 'GET', '/api/billing'));
    expect(billing.plan).toBe('pro');
    expect(Object.values(billing.limits).every((v) => v === null)).toBe(true);
    expect((await ok<any>(as(admin, 'GET', '/api/admin/billing/stats'))).proAccounts).toBeGreaterThanOrEqual(1);

    for (let i = 5; i < 15; i++) await confirm(friends[i]!);
    r = await mine(referrer);
    expect(r).toMatchObject({ registrations: 15, rewardMonths: 3, registrationProgress: { earned: 3, current: 0 } });
    p = await plans(referrer.id);
    expect(p.map((x) => x.source)).toEqual(['referral', 'referral', 'referral']);
    // Each month starts where the previous one ends (time kept, never shortened).
    expect(p[1]!.starts_at).toEqual(p[0]!.ends_at);
    expect(p[2]!.starts_at).toEqual(p[1]!.ends_at);
    expect(r.proUntil).toBe(p[2]!.ends_at.toISOString());
    // Never a payment, invoice or revenue.
    expect((await ctx.rawDb.query('SELECT count(*)::int AS n FROM payment_requests')).rows[0]).toEqual(requestsBefore);
    expect((await ok<any>(as(admin, 'GET', '/api/admin/billing/stats'))).revenueTotal).toBe('0.00');
  });

  it('an existing Pro end is extended by a calendar month from that end (31 Jan → 29 Feb in a leap year, 28 Feb otherwise)', async () => {
    await setup();
    const add = async (referrerId: number, endsAt: string) => {
      await ctx.rawDb.query(`INSERT INTO user_plans (user_id, source, starts_at, ends_at) VALUES ($1, 'admin', $2::timestamptz - interval '10 days', $2)`, [referrerId, endsAt]);
      // Five confirmed referrals (test data; the reward logic is the service's).
      for (let i = 0; i < 5; i++) {
        const f = await signUp();
        await ctx.rawDb.query('INSERT INTO referrals (referrer_id, referred_id, qualified_at) VALUES ($1, $2, now())', [referrerId, f.id]);
      }
      await ctx.rawDb.transaction((tx) => referrals.grantEarnedRewards(tx, referrerId));
      return (await plans(referrerId)).find((x) => x.source === 'referral')!;
    };
    const leap = await add((await signUp()).id, '2028-01-31T10:00:00Z'); // 12:00 Cairo
    expect([leap.starts_at.toISOString(), leap.ends_at.toISOString()]).toEqual(['2028-01-31T10:00:00.000Z', '2028-02-29T10:00:00.000Z']);
    const common = await add((await signUp()).id, '2027-01-31T10:00:00Z');
    expect(common.ends_at.toISOString()).toBe('2027-02-28T10:00:00.000Z');
    // An already-ended Pro: the reward starts now, not at the old end.
    const ended = await add((await signUp()).id, '2026-01-01T00:00:00Z');
    expect(ended.starts_at.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });
});

describe('rewards: paid subscribers (the cumulative ladder)', () => {
  it('2 → 1 month, 5 → 3 more (4 in all), nothing between rungs; pending, rejected, cancelled, free (100% coupon), trial and granted Pro never count', async () => {
    const admin = await setup();
    const referrer = await signUp();
    const { code } = await mine(referrer);
    const friends: TestUser[] = [];
    for (let i = 0; i < 11; i++) friends.push(await signUp(code));
    const [p1, p2, p3, p4, p5, p6, pending, rejected, cancelled, free, trial] = friends as [TestUser, TestUser, TestUser, TestUser, TestUser, TestUser, TestUser, TestUser, TestUser, TestUser, TestUser];

    await pay(admin, pending);
    const rej = await pay(admin, rejected);
    await ok(as(admin, 'POST', `/api/admin/billing/requests/${rej.id}/reject`, { reason: 'غير واضح' }));
    const can = await pay(admin, cancelled);
    await ok(as(cancelled, 'POST', `/api/billing/requests/${can.id}/cancel`));
    await ok(as(admin, 'POST', '/api/admin/billing/coupons', { code: 'ALLFREE', kind: 'percent', value: '100' }), 201);
    const fr = await pay(admin, free, { couponCode: 'ALLFREE', proof: null });
    expect(fr.amount).toBe('0.00');
    await ok(as(admin, 'POST', `/api/admin/billing/requests/${fr.id}/approve`));
    await ok(as(trial, 'POST', '/api/billing/trial'));
    await ok(as(admin, 'POST', `/api/admin/billing/subscribers/${p6.id}/grant`, { days: 30 }));
    expect(await mine(referrer)).toMatchObject({ paid: 0, rewards: [] });

    const approve = async (u: TestUser) => {
      const r = await pay(admin, u);
      await ok(as(admin, 'POST', `/api/admin/billing/requests/${r.id}/approve`));
      return r;
    };
    await approve(p1);
    expect(await mine(referrer)).toMatchObject({ paid: 1, rewardMonths: 0, paidLadder: { eligible: 1, rungsReached: 0, next: { threshold: 2, months: 1, remaining: 1 } } });
    const second = await approve(p2);
    // A retried approval adds nothing.
    await ok(as(admin, 'POST', `/api/admin/billing/requests/${second.id}/approve`));
    // The same friend paying again is still one paid subscriber.
    await approve(p1);
    expect(await mine(referrer)).toMatchObject({ paid: 2, rewardMonths: 1, paidLadder: { eligible: 2, months: 1, rungsReached: 1, next: { threshold: 5, months: 3, remaining: 3 } } });
    await approve(p3);
    await approve(p4);
    expect((await mine(referrer)).rewardMonths).toBe(1);
    await approve(p5);
    await approve(p6);
    const r = await mine(referrer);
    expect(r).toMatchObject({ paid: 6, rewardMonths: 4, registrations: 0, paidLadder: { eligible: 6, months: 4, rungsReached: 2, next: { threshold: 10, months: 6, remaining: 4 } } });
    expect(r.paidLadder.rungs).toEqual([
      { threshold: 2, months: 1, reached: true },
      { threshold: 5, months: 3, reached: true },
      { threshold: 10, months: 6, reached: false },
    ]);
    expect(r.rewards.map((x: any) => [x.milestone, x.milestoneNumber, x.threshold, x.months])).toEqual([
      ['paid_ladder', 2, 5, 3],
      ['paid_ladder', 1, 2, 1],
    ]);
    // Pro time is added after the previous reward, never overwriting it: 1 month, then 3 more, back to back.
    const [first, next] = await plans(referrer.id);
    expect(first!.source).toBe('referral');
    expect(new Date(next!.starts_at).getTime()).toBe(new Date(first!.ends_at).getTime());
    // Rewards are Pro time, not payments: the referrer has no payment request.
    expect((await ctx.rawDb.query('SELECT count(*)::int AS n FROM payment_requests WHERE user_id = $1', [referrer.id])).rows[0]).toEqual({ n: 0 });
  });

  it('rewards from the previous rule (a month per 2) count toward the ladder: a rung grants only what is still owed, never less than before', async () => {
    const admin = await setup();
    const referrer = await signUp();
    const { code } = await mine(referrer);
    // Two months already granted under the previous rule (at 2 and 4 paid subscribers).
    for (const n of [1, 2]) {
      const p = await ctx.rawDb.query<{ id: number }>(`INSERT INTO user_plans (user_id, source, starts_at, ends_at, note) VALUES ($1, 'referral', now(), now() + interval '1 month', 'old') RETURNING id`, [referrer.id]);
      await ctx.rawDb.query(`INSERT INTO referral_rewards (user_id, milestone, milestone_number, threshold, months, user_plan_id) VALUES ($1, 'paid', $2, $3, 1, $4)`, [referrer.id, n, n * 2, p.rows[0]!.id]);
    }
    const friends: TestUser[] = [];
    for (let i = 0; i < 5; i++) friends.push(await signUp(code));
    for (const f of friends.slice(0, 2)) await ok(as(admin, 'POST', `/api/admin/billing/requests/${(await pay(admin, f)).id}/approve`));
    // Rung 1 (1 month) is already covered by the 2 months: recorded, nothing added.
    let r = await mine(referrer);
    expect(r).toMatchObject({ rewardMonths: 2, paidLadder: { months: 2, rungsReached: 1 } });
    expect(r.rewards.find((x: any) => x.milestone === 'paid_ladder')).toMatchObject({ months: 0, startsAt: null, endsAt: null });
    for (const f of friends.slice(2)) await ok(as(admin, 'POST', `/api/admin/billing/requests/${(await pay(admin, f)).id}/approve`));
    // Rung 2: the ladder's 4 months less the 2 already granted.
    r = await mine(referrer);
    expect(r).toMatchObject({ rewardMonths: 4, paidLadder: { months: 4, rungsReached: 2 } });
    expect(r.rewards.filter((x: any) => x.milestone === 'paid').map((x: any) => x.months)).toEqual([1, 1]);
    expect(await plans(referrer.id)).toHaveLength(3);
  });

  it('a payment whose Pro period an administrator revoked stops counting toward later rungs; rewards already granted stay', async () => {
    const admin = await setup();
    const referrer = await signUp();
    const { code } = await mine(referrer);
    const friends: TestUser[] = [];
    for (let i = 0; i < 5; i++) friends.push(await signUp(code));
    for (const f of friends.slice(0, 2)) await ok(as(admin, 'POST', `/api/admin/billing/requests/${(await pay(admin, f)).id}/approve`));
    expect((await mine(referrer)).rewardMonths).toBe(1);
    await ok(as(admin, 'POST', `/api/admin/billing/subscribers/${friends[0]!.id}/revoke`, {}));
    for (const f of friends.slice(2)) await ok(as(admin, 'POST', `/api/admin/billing/requests/${(await pay(admin, f)).id}/approve`));
    const r = await mine(referrer);
    // 5 paid, 4 eligible: rung 2 (5) not reached; the month from rung 1 stays.
    expect(r).toMatchObject({ paid: 5, rewardMonths: 1, paidLadder: { eligible: 4, rungsReached: 1, next: { threshold: 5, remaining: 1 } } });
    expect(await plans(referrer.id)).toHaveLength(1);
  });

  it('the same friend counts in both milestones — once in each', async () => {
    const admin = await setup();
    const referrer = await signUp();
    const { code } = await mine(referrer);
    const friends: TestUser[] = [];
    for (let i = 0; i < 5; i++) friends.push(await signUp(code));
    for (const f of friends) await confirm(f);
    for (const f of friends.slice(0, 2)) {
      const r = await pay(admin, f);
      await ok(as(admin, 'POST', `/api/admin/billing/requests/${r.id}/approve`));
    }
    const r = await mine(referrer);
    expect(r).toMatchObject({ registrations: 5, paid: 2, rewardMonths: 2 });
    expect(r.rewards.map((x: any) => x.milestone).sort()).toEqual(['paid_ladder', 'registrations']);
    expect(r.referrals.map((x: any) => x.status)).toEqual(['paid', 'paid', 'registered', 'registered', 'registered']);
  });
});

describe('idempotency', () => {
  it('retries and simultaneous processing never grant a reward twice; the ledger is unique per milestone', async () => {
    const admin = await setup();
    const referrer = await signUp();
    for (let i = 0; i < 10; i++) {
      const f = await signUp();
      await ctx.rawDb.query('INSERT INTO referrals (referrer_id, referred_id, qualified_at) VALUES ($1, $2, now())', [referrer.id, f.id]);
    }
    // Ten simultaneous attempts (admin reprocess) grant the two rewards once.
    const results = await Promise.all(Array.from({ length: 10 }, () => ok<any>(as(admin, 'POST', `/api/admin/referrals/${referrer.id}/reprocess`))));
    expect(results.reduce((s, x) => s + x.granted, 0)).toBe(2);
    expect((await mine(referrer)).rewardMonths).toBe(2);
    expect(await plans(referrer.id)).toHaveLength(2);
    await expect(ctx.rawDb.query(`INSERT INTO referral_rewards (user_id, milestone, milestone_number, threshold, user_plan_id) SELECT user_id, milestone, milestone_number, threshold, user_plan_id FROM referral_rewards LIMIT 1`)).rejects.toThrow(/unique|duplicate/i);
  });

  it('the paid ladder: simultaneous reprocessing records each rung once; a rung is unique per account', async () => {
    const admin = await setup();
    const referrer = await signUp();
    const { code } = await mine(referrer);
    for (let i = 0; i < 5; i++) {
      const f = await signUp(code);
      await ok(as(admin, 'POST', `/api/admin/billing/requests/${(await pay(admin, f)).id}/approve`));
    }
    // Remove the ladder's grants (as if earned before the ladder existed), then reprocess ten times at once.
    const ids = (await ctx.rawDb.query<{ user_plan_id: number }>(`DELETE FROM referral_rewards WHERE user_id = $1 AND milestone = 'paid_ladder' RETURNING user_plan_id`, [referrer.id])).rows.map((x) => x.user_plan_id);
    await ctx.rawDb.query('DELETE FROM user_plans WHERE id = ANY ($1)', [ids]);
    const results = await Promise.all(Array.from({ length: 10 }, () => ok<any>(as(admin, 'POST', `/api/admin/referrals/${referrer.id}/reprocess`))));
    expect(results.reduce((s, x) => s + x.granted, 0)).toBe(2);
    expect((await mine(referrer)).rewardMonths).toBe(4);
    await expect(ctx.rawDb.query(`INSERT INTO referral_rewards (user_id, milestone, milestone_number, threshold, months) VALUES ($1, 'paid_ladder', 1, 2, 0)`, [referrer.id])).rejects.toThrow(/unique|duplicate/i);
  });
});

describe('paid ladder backfill (dry run)', () => {
  it('reports what reprocessing would grant without writing anything, flags payments it can’t link, and reports nothing once granted', async () => {
    const admin = await setup();
    const referrer = await signUp();
    const { code } = await mine(referrer);
    const friends: TestUser[] = [];
    for (let i = 0; i < 6; i++) {
      const f = await signUp(code);
      friends.push(f);
      await ok(as(admin, 'POST', `/api/admin/billing/requests/${(await pay(admin, f)).id}/approve`));
    }
    // History from before the ladder: no ladder rungs yet; one payment can't be linked to its Pro period.
    const ids = (await ctx.rawDb.query<{ user_plan_id: number }>(`DELETE FROM referral_rewards WHERE user_id = $1 AND milestone = 'paid_ladder' RETURNING user_plan_id`, [referrer.id])).rows.map((x) => x.user_plan_id);
    await ctx.rawDb.query('DELETE FROM user_plans WHERE id = ANY ($1)', [ids]);
    await ctx.rawDb.query(`UPDATE user_plans SET payment_request_id = NULL, source = 'admin' WHERE user_id = $1 AND source = 'payment'`, [friends[5]!.id]);
    const counts = async () => (await ctx.rawDb.query(`SELECT (SELECT count(*) FROM referral_rewards) AS w, (SELECT count(*) FROM user_plans) AS p`)).rows[0];
    const before = await counts();

    const report = await ok<any>(as(admin, 'GET', '/api/admin/referrals/ladder-backfill'));
    expect(report.rows).toEqual([expect.objectContaining({ userId: referrer.id, paid: 6, eligible: 5, unlinked: 1, revoked: 0, paidMonths: 0, rungsRecorded: 0, rungsReached: 2, monthsToGrant: 4 })]);
    expect(report.totals).toEqual({ accounts: 1, rungsToRecord: 2, monthsToGrant: 4, flagged: 1 });
    expect(await counts()).toEqual(before);
    // Others can't see it.
    expect((await as(referrer, 'GET', '/api/admin/referrals/ladder-backfill')).status).toBe(403);

    // Reprocessing grants exactly what was reported; the report then shows nothing owed.
    expect(await ok<any>(as(admin, 'POST', `/api/admin/referrals/${referrer.id}/reprocess`))).toEqual({ granted: 2 });
    expect((await mine(referrer)).rewardMonths).toBe(4);
    const after = await ok<any>(as(admin, 'GET', '/api/admin/referrals/ladder-backfill'));
    expect(after.totals).toMatchObject({ accounts: 0, monthsToGrant: 0, flagged: 1 });
  });
});

describe('leaderboard', () => {
  it('ranks by successful registrations (ties: who got there first, then account), names only, matches the dashboard; hidden accounts are anonymous; the own place outside the top', async () => {
    const admin = await setup();
    const make = async (name: string | null, confirmed: number, pending = 0) => {
      const u = await signUp();
      if (name) await ctx.rawDb.query('UPDATE users SET display_name = $2 WHERE id = $1', [u.id, name]);
      const { code } = await mine(u);
      for (let i = 0; i < confirmed + pending; i++) {
        const f = await signUp(code);
        if (i < confirmed) await confirm(f);
      }
      return u;
    };
    const first = await make('سارة', 3);
    const tieEarly = await make('أحمد', 2);
    const tieLate = await make('منى', 2);
    const hidden = await make('سري', 1);
    const unconfirmedOnly = await make('بلا تأكيد', 0, 3);
    await ok(as(hidden, 'PUT', '/api/referrals/settings', { leaderboardHidden: true }));
    // Photos: shown to the other members by their public key — but never for a hidden account.
    await ok(as(first, 'PUT', '/api/account/avatar', { type: 'image/png', data: PNG }));
    await ok(as(hidden, 'PUT', '/api/account/avatar', { type: 'image/png', data: PNG }));

    const lb = await ok<any>(as(unconfirmedOnly, 'GET', '/api/referrals/leaderboard'));
    expect(lb.entries[0].avatarKey).toMatch(/^[0-9a-f]{32}$/);
    expect(lb.entries.slice(1).map((e: any) => e.avatarKey)).toEqual([null, null, null]);
    expect((await as(unconfirmedOnly, 'GET', `/api/avatars/${lb.entries[0].avatarKey}`)).status).toBe(200);
    expect(lb.entries.map((e: any) => [e.rank, e.name, e.registrations])).toEqual([
      [1, 'سارة', 3],
      [2, 'أحمد', 2],
      [3, 'منى', 2],
      [4, null, 1],
    ]);
    expect(lb.entries[3]).toMatchObject({ anonymous: true });
    expect(lb.participants).toBe(4);
    expect(lb.me).toBeNull(); // no successful registration: not ranked
    const json = JSON.stringify(lb);
    expect(json).not.toMatch(/@|phone|01\d{9}/);
    expect(json).not.toContain('سري');

    // The dashboard agrees with the board.
    for (const [u, rank, n] of [[first, 1, 3], [tieEarly, 2, 2], [tieLate, 3, 2], [hidden, 4, 1]] as const) {
      expect(await mine(u)).toMatchObject({ rank, registrations: n });
    }
    // The own place outside the shown top.
    const top2 = await referrals.leaderboard(ctx.rawDb, hidden.id, 2);
    expect(top2.entries.map((e) => e.rank)).toEqual([1, 2]);
    expect(top2.me).toMatchObject({ rank: 4, isMe: true, registrations: 1, name: null });
    // Hidden or not, a place on the board grants nothing.
    expect((await plans(first.id)).length).toBe(0);
    void admin;
  });
});

describe('administration', () => {
  it('administrators see totals, referrers and recent referrals (referred emails shortened); a missed reward shows as pending and reprocessing grants it, logged; others are refused', async () => {
    const admin = await setup();
    const referrer = await signUp();
    const { code } = await mine(referrer);
    const f = await signUp(code);
    await confirm(f);
    for (let i = 0; i < 4; i++) {
      const x = await signUp();
      await ctx.rawDb.query('INSERT INTO referrals (referrer_id, referred_id, qualified_at) VALUES ($1, $2, now())', [referrer.id, x.id]);
    }
    let s = await ok<any>(as(admin, 'GET', '/api/admin/referrals'));
    expect(s.totals).toMatchObject({ referrals: 5, registrations: 5, rewardsRegistrations: 0 });
    expect(s.referrers[0]).toMatchObject({ userId: referrer.id, email: referrer.email, registrations: 5, pending: 1 });
    expect(s.recent.some((r: any) => r.referred === `${f.email.slice(0, 2)}***@example.com`)).toBe(true);
    expect(JSON.stringify(s.recent)).not.toContain(f.email);

    expect((await as(referrer, 'GET', '/api/admin/referrals')).status).toBe(403);
    expect((await as(referrer, 'POST', `/api/admin/referrals/${referrer.id}/reprocess`)).status).toBe(403);
    expect(await ok<any>(as(admin, 'POST', `/api/admin/referrals/${referrer.id}/reprocess`))).toEqual({ granted: 1 });
    s = await ok<any>(as(admin, 'GET', '/api/admin/referrals'));
    expect(s.referrers[0]).toMatchObject({ pending: 0, rewardsRegistrations: 1 });
    expect(s.totals).toMatchObject({ rewardsRegistrations: 1, monthsGranted: 1 });
    const log = (await ctx.rawDb.query(`SELECT detail FROM security_events WHERE detail->>'action' = 'referral_rewards_reprocessed'`)).rows;
    expect(log.map((r: any) => r.detail)).toEqual([expect.objectContaining({ account: referrer.id, granted: 1 })]);
    expect((await as(admin, 'POST', '/api/admin/referrals/999999/reprocess')).status).toBe(404);
  });
});
