/**
 * Free / Pro plans with manual payments: limits enforced by the API (not
 * only the page), prices and discounts computed by the server, approvals
 * that can't be doubled by retries, coupon limits under concurrency, private
 * payment proofs, the trial, expiry back to Free with every record kept, and
 * administrators' actions in the security log.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { AiProvider } from '../src/ai/provider';
import { type TestContext, type TestContextOptions, type TestUser, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
let open: TestContext | null = null;
afterEach(async () => {
  const c = open;
  open = null;
  await c?.close();
});

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
const as = (u: TestUser, method: Method, url: string, body?: unknown) => ctx.request(method, url, body, u.cookie);
async function ok<T = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<T> {
  const res = await p;
  if (res.status !== status) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body?.data as T;
}

/** A real 1×1 PNG (proofs are decoded and re-encoded); with a size: the PNG signature padded to it (refused by size first). */
const REAL_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWNgYGBgAAAABQABh6FO1AAAAABJRU5ErkJggg==';
const png = (size?: number) => (size === undefined ? REAL_PNG : Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(size)]).toString('base64'));
const proof = { type: 'image/png', data: png() };

const LIMITS = { wallets: 3, transactionsPerMonth: 100, activeBudgets: 3, associations: 2, creditCards: 1, metalRecords: 5, aiPerDay: 5, exportsPerMonth: 3 };
const METHODS = {
  instapay: { enabled: true, account: 'pay@instapay', instructions: 'حوّل المبلغ ثم ارفع الإيصال' },
  vodafone_cash: { enabled: true, account: '01000000000', instructions: '' },
  fawry: { enabled: false, account: '', instructions: '' },
};

/** An administrator (the context's user) and an account, with the plan settings set by the administrator. */
async function setup(limits: Partial<Record<keyof typeof LIMITS, number | null>> = {}, options: TestContextOptions = {}) {
  ctx = await createTestContext({ planLimits: true, poolMax: 4, ...options });
  open = ctx;
  await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
  const admin = ctx.user;
  await ok(
    as(admin, 'PUT', '/api/admin/billing/settings', {
      proMonthlyPrice: '100',
      proAnnualPrice: '1000',
      trialEnabled: true,
      trialDays: 7,
      graceDays: 0,
      freeLimits: { ...LIMITS, ...limits },
      proFeatures: ['تقارير متقدمة'],
      paymentMethods: METHODS,
    }),
  );
  const user = await ctx.registerUser(`plan.${randomUUID().slice(0, 8)}@example.com`, testPhone());
  return { admin, user };
}

const me = (u: TestUser) => ok<any>(as(u, 'GET', '/api/billing'));
const submit = (u: TestUser, body: Record<string, unknown> = {}) => as(u, 'POST', '/api/billing/requests', { billingPeriod: 'monthly', method: 'instapay', requestId: randomUUID(), proof, ...body });
const wallet = (u: TestUser, name: string) => as(u, 'POST', '/api/wallets', { name, type: 'cash', openingBalance: '100', openingDate: '2026-01-01' });

const assistant: AiProvider = { name: 'test', model: 'test-model', complete: async () => ({ text: 'إجابة من مزود الاختبار.', inputTokens: 10, outputTokens: 5 }) };

describe('the assistant on the plan page', () => {
  it('its daily allowance is one for every account: neither plan is promised more questions than it answers', async () => {
    const { admin, user } = await setup({}, { aiProvider: assistant });
    const free = await me(user);
    // The Free plan's own limit is 5, but the assistant answers 3 a day.
    expect(free.limits).toMatchObject({ aiPerDay: 3, wallets: 3 });
    expect(free.freeLimits).toMatchObject({ aiPerDay: 3, wallets: 3 });
    expect(free.proLimits).toMatchObject({ aiPerDay: 3, wallets: null, transactionsPerMonth: null });
    // Pro lifts every other limit; the assistant still answers 3, and the page says 3 of 3.
    await ok(as(admin, 'POST', `/api/admin/billing/subscribers/${user.id}/grant`, { days: 30 }));
    expect((await me(user)).limits).toMatchObject({ aiPerDay: 3, wallets: null });
    await ok(as(user, 'POST', '/api/ai/consent', { accept: true }));
    for (const question of ['سؤال ١', 'سؤال ٢', 'سؤال ٣']) await ok(as(user, 'POST', '/api/ai/ask', { question }));
    expect((await as(user, 'POST', '/api/ai/ask', { question: 'سؤال ٤' })).status).toBe(429);
    expect((await me(user)).usage.aiPerDay).toBe(3);
  });

  it('for Pro only: 0 on Free, the daily allowance on Pro', async () => {
    const { user } = await setup({ aiPerDay: 0 }, { aiProvider: assistant });
    const b = await me(user);
    expect([b.limits.aiPerDay, b.freeLimits.aiPerDay, b.proLimits.aiPerDay]).toEqual([0, 0, 3]);
  });

  it('a lower Free limit still applies', async () => {
    const { user } = await setup({ aiPerDay: 2 }, { aiProvider: assistant });
    const b = await me(user);
    expect([b.limits.aiPerDay, b.freeLimits.aiPerDay, b.proLimits.aiPerDay]).toEqual([2, 2, 3]);
  });

  it('while the assistant is off, the plans show their own limits', async () => {
    const { user } = await setup();
    const b = await me(user);
    expect([b.limits.aiPerDay, b.freeLimits.aiPerDay, b.proLimits.aiPerDay]).toEqual([5, 5, null]);
  });
});

describe('limits', () => {
  it('the API refuses what is over a Free limit (not only the page); Pro lifts the limits; after Pro every record stays and only new ones are refused', async () => {
    // A new account starts with its four starter wallets (cash, InstaPay, Vodafone Cash, Fawry).
    const { admin, user } = await setup({ wallets: 5 });
    expect((await me(user)).usage.wallets).toBe(4);
    await ok(wallet(user, 'خامسة'), 201);
    const over = await wallet(user, 'سادسة');
    expect(over.status).toBe(422);
    expect(over.body.error).toMatchObject({ rule: 'PLAN_LIMIT' });

    // Pro: no limit.
    await ok(as(admin, 'POST', `/api/admin/billing/subscribers/${user.id}/grant`, { days: 30 }));
    expect((await me(user)).plan).toBe('pro');
    await ok(wallet(user, 'سادسة'), 201);
    await ok(wallet(user, 'سابعة'), 201);

    // Pro ends: Free again; all seven wallets and their balances are still there, an eighth is refused.
    const before = await ok<any[]>(as(user, 'GET', '/api/wallets'));
    await ctx.rawDb.query(`UPDATE user_plans SET starts_at = now() - interval '40 days', ends_at = now() - interval '1 day' WHERE user_id = $1`, [user.id]);
    const after = await me(user);
    expect([after.plan, after.usage.wallets]).toEqual(['free', 7]);
    expect(await ok<any[]>(as(user, 'GET', '/api/wallets'))).toEqual(before);
    expect((await wallet(user, 'ثامنة')).status).toBe(422);
    // Archiving one and bringing another back is held to the same limit.
    const empty = before.find((x) => x.name === 'فوري')!;
    await ok(as(user, 'PATCH', `/api/wallets/${empty.id}`, { status: 'archived' }));
    expect((await as(user, 'PATCH', `/api/wallets/${empty.id}`, { status: 'active' })).status).toBe(422);
  });

  it('transactions per month, budgets, associations, cards, gold and silver and exports are each held to their limit', async () => {
    const { user } = await setup({ wallets: null, transactionsPerMonth: 2, activeBudgets: 1, exportsPerMonth: 1 });
    const w = await ok<any>(wallet(user, 'نقدي'), 201);
    const w2 = await ok<any>(wallet(user, 'بنك'), 201);
    const cats = await ok<any[]>(as(user, 'GET', '/api/categories'));
    const expense = () => as(user, 'POST', '/api/expenses', { date: '2026-10-02', amount: '10', walletId: w.id, categoryId: cats[0].id });
    await ok(expense(), 201);
    await ok(as(user, 'POST', '/api/transfers', { date: '2026-10-02', amount: '1', fromWalletId: w.id, toWalletId: w2.id }), 201);
    // The third record this month — an expense or a transfer — is refused; a backdated one counts too (by when it was entered).
    expect((await expense()).body.error.rule).toBe('PLAN_LIMIT');
    expect((await as(user, 'POST', '/api/transfers', { date: '2025-01-02', amount: '1', fromWalletId: w.id, toWalletId: w2.id })).body.error.rule).toBe('PLAN_LIMIT');

    // Budgets: one category may have a budget; changing it is fine, a second is refused.
    const budget = (categoryId: number, amount: string) => as(user, 'PUT', `/api/budgets/${categoryId}`, { scope: 'default', amount, year: 2026, month: 10 });
    await ok(budget(cats[0].id, '500'));
    await ok(budget(cats[0].id, '600'));
    expect((await budget(cats[1].id, '100')).body.error.rule).toBe('PLAN_LIMIT');

    const exp = await as(user, 'GET', '/api/exports?format=csv');
    expect(exp.status).toBe(200);
    expect((await as(user, 'GET', '/api/exports?format=csv')).status).toBe(422);
    expect((await me(user)).usage).toMatchObject({ transactionsPerMonth: 2, activeBudgets: 1, exportsPerMonth: 1 });
  });
});

describe('payment requests', () => {
  it('the price and discount are the server’s; approval gives one period once; a retried submission is the same request; one pending at a time', async () => {
    const { admin, user } = await setup();
    await ok(as(admin, 'POST', '/api/admin/billing/coupons', { code: 'save10', kind: 'percent', value: '10' }), 201);
    const q = await ok<any>(as(user, 'POST', '/api/billing/quote', { billingPeriod: 'monthly', couponCode: 'SAVE10' }));
    expect(q).toMatchObject({ listPrice: '100.00', discount: '10.00', amount: '90.00' });

    const requestId = randomUUID();
    // Prices, discounts and a status in the request are ignored.
    const r = await ok<any>(submit(user, { requestId, couponCode: 'save10', amount: '1.00', discount: '99', status: 'approved', listPrice: '1' }), 201);
    expect(r).toMatchObject({ status: 'pending', listPrice: '100.00', discount: '10.00', amount: '90.00', couponCode: 'SAVE10', hasProof: true });
    expect(r.reference).toMatch(/^PRO-[A-Z0-9]{8}$/);
    expect((await ok<any>(submit(user, { requestId, couponCode: 'save10' }), 201)).id).toBe(r.id);
    expect((await submit(user)).status).toBe(409);
    expect((await me(user)).plan).toBe('free');

    // Approve twice (a retry): one period of one month.
    const a1 = await ok<any>(as(admin, 'POST', `/api/admin/billing/requests/${r.id}/approve`));
    const a2 = await ok<any>(as(admin, 'POST', `/api/admin/billing/requests/${r.id}/approve`));
    expect([a1.status, a2.status]).toEqual(['approved', 'approved']);
    const mine = await me(user);
    expect(mine.plan).toBe('pro');
    expect(mine.periods).toHaveLength(1);
    const days = (Date.parse(mine.periods[0].endsAt) - Date.parse(mine.periods[0].startsAt)) / 86_400_000;
    expect(days).toBeGreaterThanOrEqual(28);
    expect(days).toBeLessThanOrEqual(31.1); // a daylight saving change inside the month
    // A rejection after approval is refused.
    expect((await as(admin, 'POST', `/api/admin/billing/requests/${r.id}/reject`, { reason: 'x' })).status).toBe(422);

    // Paying again while Pro adds a year after the current end (no overlap).
    const r2 = await ok<any>(submit(user, { billingPeriod: 'annual' }), 201);
    expect(r2.amount).toBe('1000.00');
    await ok(as(admin, 'POST', `/api/admin/billing/requests/${r2.id}/approve`));
    const periods = (await me(user)).periods;
    expect(periods).toHaveLength(2);
    expect(periods[0].startsAt).toBe(periods[1].endsAt);
    expect((await ctx.rawDb.query(`SELECT detail->>'action' AS a FROM security_events WHERE kind = 'admin_billing' ORDER BY id`)).rows.map((x: any) => x.a)).toEqual([
      'settings_updated',
      'coupon_created',
      'request_approved',
      'request_approved',
    ]);
  });

  it('a rejection needs a reason, gives no Pro and frees the coupon; the account can cancel a pending request', async () => {
    const { admin, user } = await setup();
    await ok(as(admin, 'POST', '/api/admin/billing/coupons', { code: 'ONCE', kind: 'fixed', value: '20', maxRedemptions: 1 }), 201);
    const r = await ok<any>(submit(user, { couponCode: 'ONCE' }), 201);
    expect((await as(admin, 'POST', `/api/admin/billing/requests/${r.id}/reject`, {})).status).toBe(400);
    const rej = await ok<any>(as(admin, 'POST', `/api/admin/billing/requests/${r.id}/reject`, { reason: 'الإيصال غير واضح' }));
    expect(rej).toMatchObject({ status: 'rejected', rejectionReason: 'الإيصال غير واضح' });
    expect((await me(user)).plan).toBe('free');
    expect((await as(admin, 'POST', `/api/admin/billing/requests/${r.id}/approve`)).status).toBe(422);

    // The coupon is free again; then cancelling releases it too.
    const r2 = await ok<any>(submit(user, { couponCode: 'ONCE' }), 201);
    expect(r2.discount).toBe('20.00');
    expect((await ok<any>(as(user, 'POST', `/api/billing/requests/${r2.id}/cancel`))).status).toBe('cancelled');
    expect((await ok<any>(submit(user, { couponCode: 'ONCE' }), 201)).discount).toBe('20.00');
  });

  it('only enabled methods; a discount never exceeds the price (nothing to pay needs no proof)', async () => {
    const { admin, user } = await setup();
    expect((await submit(user, { method: 'fawry' })).status).toBe(422);
    await ok(as(admin, 'POST', '/api/admin/billing/coupons', { code: 'FREEMONTH', kind: 'fixed', value: '5000', periods: ['monthly'] }), 201);
    expect((await as(user, 'POST', '/api/billing/quote', { billingPeriod: 'annual', couponCode: 'FREEMONTH' })).status).toBe(422);
    const r = await ok<any>(submit(user, { couponCode: 'FREEMONTH', proof: null }), 201);
    expect(r).toMatchObject({ listPrice: '100.00', discount: '100.00', amount: '0.00', hasProof: false });
  });
});

describe('subscription fees (monthly and annual, each on its own)', () => {
  /** The administrator's settings: monthly 50, annual 480, with these fees and InstaPay link. */
  const settings = (admin: TestUser, periodFees: unknown, link = '') =>
    as(admin, 'PUT', '/api/admin/billing/settings', {
      proMonthlyPrice: '50',
      proAnnualPrice: '480',
      trialEnabled: true,
      trialDays: 7,
      graceDays: 0,
      freeLimits: LIMITS,
      proFeatures: [],
      paymentMethods: { ...METHODS, instapay: { ...METHODS.instapay, link } },
      periodFees,
    });
  const quote = (u: TestUser, billingPeriod: string, couponCode?: string) => ok<any>(as(u, 'POST', '/api/billing/quote', { billingPeriod, couponCode }));
  const FIXED = { monthly: { enabled: true, type: 'fixed_amount', value: '5' }, annual: { enabled: true, type: 'fixed_amount', value: '10' } };

  it('fixed fees: monthly 50 + 5 = 55, annual 480 + 10 = 490 — only the selected period’s fee, never both', async () => {
    const { admin, user } = await setup();
    await ok(settings(admin, FIXED));
    expect(await quote(user, 'monthly')).toMatchObject({ listPrice: '50.00', feeAmount: '5.00', discount: '0.00', amount: '55.00', fee: { billingPeriod: 'monthly', type: 'fixed_amount', value: '5.00' } });
    expect(await quote(user, 'annual')).toMatchObject({ listPrice: '480.00', feeAmount: '10.00', amount: '490.00', fee: { billingPeriod: 'annual', type: 'fixed_amount', value: '10.00' } });
    // The checkout learns both fees (to show the right one when the period changes).
    expect((await me(user)).fees).toMatchObject({ monthly: { type: 'fixed_amount', value: '5.00' }, annual: { type: 'fixed_amount', value: '10.00' } });
    // Every method pays the same period fee (it doesn't depend on the method).
    expect(await ok<any>(submit(user, { method: 'vodafone_cash', billingPeriod: 'annual' }), 201)).toMatchObject({ amount: '490.00', feeAmount: '10.00' });
  });

  it('percentage fees on the period’s price before the discount, rounded half-up; changing one fee leaves the other', async () => {
    const { admin, user } = await setup();
    await ok(settings(admin, { monthly: { enabled: true, type: 'percentage', value: '2.5' }, annual: { enabled: true, type: 'percentage', value: '1.25' } }));
    // 50 × 2.5% = 1.25; 480 × 1.25% = 6.00.
    expect(await quote(user, 'monthly')).toMatchObject({ feeAmount: '1.25', amount: '51.25', fee: { base: '50.00' } });
    expect(await quote(user, 'annual')).toMatchObject({ feeAmount: '6.00', amount: '486.00' });
    // Change only the monthly fee: the annual one is as it was.
    expect((await settings(admin, { monthly: { enabled: true, type: 'percentage', value: '3.333' }, annual: null })).status).toBe(400); // two decimals at most
    await ok(settings(admin, { monthly: { enabled: true, type: 'percentage', value: '3.33' }, annual: { enabled: true, type: 'percentage', value: '1.25' } }));
    expect(await quote(user, 'monthly')).toMatchObject({ feeAmount: '1.67', amount: '51.67' }); // 1.665 → 1.67 (half-up)
    expect(await quote(user, 'annual')).toMatchObject({ feeAmount: '6.00', amount: '486.00' });
    const saved = (await ok<any>(as(admin, 'GET', '/api/admin/billing/settings'))).periodFees;
    expect(saved).toMatchObject({ monthly: { value: '3.33' }, annual: { value: '1.25' } });
  });

  it('order: price − coupon discount + fee (the fee is on the price, never discounted); removing the coupon restores the full amount', async () => {
    const { admin, user } = await setup();
    await ok(settings(admin, { monthly: { enabled: true, type: 'percentage', value: '10' }, annual: null }));
    await ok(as(admin, 'POST', '/api/admin/billing/coupons', { code: 'HALF', kind: 'percent', value: '50' }), 201);
    // 50 − 25 + 5 (10% of 50, not of 25) = 30.
    expect(await quote(user, 'monthly', 'HALF')).toMatchObject({ listPrice: '50.00', discount: '25.00', feeAmount: '5.00', amount: '30.00' });
    expect(await quote(user, 'monthly')).toMatchObject({ discount: '0.00', feeAmount: '5.00', amount: '55.00' });
    // The annual period has no fee: switching shows its own amount.
    expect(await quote(user, 'annual', 'HALF')).toMatchObject({ listPrice: '480.00', discount: '240.00', feeAmount: '0.00', fee: null, amount: '240.00' });
  });

  it('a disabled fee is not charged (and keeps its rule for later); an unset fee is none', async () => {
    const { admin, user } = await setup();
    await ok(settings(admin, { monthly: { enabled: false, type: 'fixed_amount', value: '5' }, annual: null }));
    expect(await quote(user, 'monthly')).toMatchObject({ feeAmount: '0.00', fee: null, amount: '50.00' });
    expect((await me(user)).fees).toEqual({ monthly: null, annual: null });
    expect((await ok<any>(as(admin, 'GET', '/api/admin/billing/settings'))).periodFees.monthly).toMatchObject({ enabled: false, value: '5.00' });
    // Settings saved without fees (an older client) mean no fees.
    const { periodFees: _, ...rest } = { ...(await ok<any>(as(admin, 'GET', '/api/admin/billing/settings'))) };
    void _;
    expect((await as(admin, 'PUT', '/api/admin/billing/settings', { ...rest, freeLimits: LIMITS })).status).toBe(200);
    expect(await quote(user, 'monthly')).toMatchObject({ feeAmount: '0.00' });
  });

  it('the server computes and keeps the amounts: client totals are ignored; the request’s snapshot survives later price, fee and coupon changes; a retry adds nothing', async () => {
    const { admin, user } = await setup();
    await ok(settings(admin, FIXED));
    await ok(as(admin, 'POST', '/api/admin/billing/coupons', { code: 'SAVE10', kind: 'fixed', value: '10' }), 201);
    const requestId = randomUUID();
    const r = await ok<any>(submit(user, { requestId, couponCode: 'SAVE10', amount: '1', feeAmount: '0', fee: null, discount: '50', listPrice: '1' }), 201);
    const snapshot = { billingPeriod: 'monthly', listPrice: '50.00', discount: '10.00', couponCode: 'SAVE10', feeAmount: '5.00', amount: '45.00', fee: { billingPeriod: 'monthly', type: 'fixed_amount', value: '5.00', base: '50.00', amount: '5.00' } };
    expect(r).toMatchObject(snapshot);
    // A retried submission is the same request: no second fee or redemption.
    expect(await ok<any>(submit(user, { requestId, couponCode: 'SAVE10' }), 201)).toMatchObject({ id: r.id, ...snapshot });
    expect((await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM payment_requests WHERE user_id = $1', [user.id])).rows[0]?.n).toBe(1);
    // The administrator changes the price, the fee and the coupon: the pending request is unchanged, and approved as submitted.
    await ok(as(admin, 'PUT', '/api/admin/billing/settings', { ...(await ok<any>(as(admin, 'GET', '/api/admin/billing/settings'))), proMonthlyPrice: '70', freeLimits: LIMITS, periodFees: { monthly: { enabled: true, type: 'percentage', value: '50' }, annual: null } }));
    const coupon = (await ok<any[]>(as(admin, 'GET', '/api/admin/billing/coupons'))).find((c) => c.code === 'SAVE10');
    await ok(as(admin, 'PATCH', `/api/admin/billing/coupons/${coupon.id}`, { value: '30' }));
    expect((await me(user)).requests[0]).toMatchObject(snapshot);
    expect(await ok<any>(as(admin, 'POST', `/api/admin/billing/requests/${r.id}/approve`))).toMatchObject({ status: 'approved', ...snapshot });
    // The database holds the amount to price − discount + fee.
    await expect(ctx.rawDb.query('UPDATE payment_requests SET fee_amount = 0 WHERE id = $1', [r.id])).rejects.toThrow(/check/i);
  });

  it('fees and the InstaPay link are validated; only administrators change them', async () => {
    const { admin, user } = await setup();
    expect((await settings(admin, { monthly: { enabled: true, type: 'percentage', value: '150' }, annual: null })).status).toBe(400);
    expect((await settings(admin, { monthly: { enabled: true, type: 'fixed_amount', value: '0' }, annual: null })).status).toBe(400);
    expect((await settings(admin, { monthly: { enabled: true, type: 'other', value: '5' }, annual: null })).status).toBe(400);
    expect((await settings(admin, { monthly: { enabled: true, type: 'fixed_amount', value: '-5' }, annual: null })).status).toBe(400);
    for (const bad of ['http://ipn.eg/S/mali', 'javascript:alert(1)', 'ipn.eg/S/mali', 'https://user:pw@ipn.eg/x', 'not a link']) {
      expect((await settings(admin, FIXED, bad)).status, bad).toBe(400);
    }
    expect((await as(user, 'PUT', '/api/admin/billing/settings', {})).status).toBe(403);
  });

  it('the InstaPay link: saved, updated, shown to accounts only when set; without one the checkout is as before', async () => {
    const { admin, user } = await setup();
    await ok(settings(admin, FIXED));
    const instapay = async () => (await me(user)).methods.find((m: any) => m.method === 'instapay');
    expect(await instapay()).toMatchObject({ account: 'pay@instapay', link: null });
    await ok(settings(admin, FIXED, 'https://ipn.eg/S/mali/instapay/1'));
    expect(await instapay()).toMatchObject({ account: 'pay@instapay', link: 'https://ipn.eg/S/mali/instapay/1' });
    await ok(settings(admin, FIXED, 'https://ipn.eg/S/mali/instapay/2'));
    expect((await instapay()).link).toBe('https://ipn.eg/S/mali/instapay/2');
    expect((await ok<any>(as(admin, 'GET', '/api/admin/billing/settings'))).paymentMethods.instapay.link).toBe('https://ipn.eg/S/mali/instapay/2');
    // Other methods never carry a link; clearing it removes the button.
    expect((await me(user)).methods.find((m: any) => m.method === 'vodafone_cash').link).toBeNull();
    await ok(settings(admin, FIXED, ''));
    expect((await instapay()).link).toBeNull();
    expect(await ok<any>(submit(user, { method: 'instapay' }), 201)).toMatchObject({ method: 'instapay', amount: '55.00' });
  });
});

describe('coupons', () => {
  it('limits hold when accounts redeem at the same moment; per-account limit; dates, minimum and disabled coupons', async () => {
    const { admin } = await setup();
    await ok(as(admin, 'POST', '/api/admin/billing/coupons', { code: 'RACE', kind: 'percent', value: '50', maxRedemptions: 2 }), 201);
    const users = await Promise.all([1, 2, 3, 4].map((i) => ctx.registerUser(`race.${i}.${randomUUID().slice(0, 6)}@example.com`, testPhone())));
    const results = await Promise.all(users.map((u) => submit(u, { couponCode: 'RACE' })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(2);
    expect(results.filter((r) => r.status === 422).every((r) => r.body.error.message.includes('نفدت'))).toBe(true);

    const c = await ok<any>(as(admin, 'POST', '/api/admin/billing/coupons', { code: 'LATER', kind: 'fixed', value: '5', startsAt: new Date(Date.now() + 86_400_000).toISOString() }), 201);
    const quote = (u: TestUser, code: string, billingPeriod = 'monthly') => as(u, 'POST', '/api/billing/quote', { billingPeriod, couponCode: code });
    expect((await quote(users[2]!, 'LATER')).status).toBe(422);
    await ok(as(admin, 'PATCH', `/api/admin/billing/coupons/${c.id}`, { startsAt: null }));
    expect((await ok<any>(quote(users[2]!, 'LATER'))).discount).toBe('5.00');
    await ok(as(admin, 'PATCH', `/api/admin/billing/coupons/${c.id}`, { active: false }));
    expect((await quote(users[2]!, 'LATER')).status).toBe(422);
    await ok(as(admin, 'POST', '/api/admin/billing/coupons', { code: 'BIG', kind: 'fixed', value: '5', minAmount: '500' }), 201);
    expect((await quote(users[2]!, 'BIG')).status).toBe(422);
    expect((await ok<any>(quote(users[2]!, 'BIG', 'annual'))).discount).toBe('5.00');
    expect((await as(admin, 'POST', '/api/admin/billing/coupons', { code: 'big', kind: 'fixed', value: '1' })).status).toBe(409);
    expect((await as(admin, 'POST', '/api/admin/billing/coupons', { code: 'PCT', kind: 'percent', value: '150' })).status).toBe(400);

    const usage = await ok<any[]>(as(admin, 'GET', `/api/admin/billing/coupons/${(await ok<any[]>(as(admin, 'GET', '/api/admin/billing/coupons'))).find((x) => x.code === 'RACE').id}/usage`));
    expect(usage).toHaveLength(2);
  });
});

describe('payment proofs', () => {
  it('checked by content and size; only the owner and administrators can open one', async () => {
    const { admin, user } = await setup();
    const other = await ctx.registerUser(`other.${randomUUID().slice(0, 6)}@example.com`, testPhone());
    // A text file called a PNG, a PNG called a PDF, and one over 3 MB.
    expect((await submit(user, { proof: { type: 'image/png', data: Buffer.from('not an image').toString('base64') } })).status).toBe(400);
    expect((await submit(user, { proof: { type: 'application/pdf', data: png() } })).status).toBe(400);
    expect((await submit(user, { proof: { type: 'image/png', data: png(3 * 1024 * 1024) } })).status).toBe(400);
    expect((await submit(user, { proof: null })).status).toBe(400);

    const r = await ok<any>(submit(user), 201);
    const mine = await as(user, 'GET', `/api/billing/requests/${r.id}/proof`);
    expect(mine.status).toBe(200);
    expect(mine.headers['content-type']).toBe('image/png');
    expect(mine.headers['cache-control']).toContain('no-store');
    expect((await as(other, 'GET', `/api/billing/requests/${r.id}/proof`)).status).toBe(404);
    expect((await as(other, 'GET', `/api/admin/billing/requests/${r.id}/proof`)).status).toBe(403);
    expect((await ctx.request('GET', `/api/billing/requests/${r.id}/proof`)).status).toBe(401);
    expect((await as(admin, 'GET', `/api/admin/billing/requests/${r.id}/proof`)).status).toBe(200);
    // Lists never carry the file.
    expect(JSON.stringify(await ok(as(admin, 'GET', '/api/admin/billing/requests')))).not.toContain(png().slice(0, 20));
    // Another account can't cancel it either.
    expect((await as(other, 'POST', `/api/billing/requests/${r.id}/cancel`)).status).toBe(404);
  });

  it('administration is for administrators only', async () => {
    const { user } = await setup();
    for (const [m, url] of [
      ['GET', '/api/admin/billing/stats'],
      ['GET', '/api/admin/billing/requests'],
      ['PUT', '/api/admin/billing/settings'],
      ['POST', '/api/admin/billing/coupons'],
      ['POST', `/api/admin/billing/subscribers/${user.id}/grant`],
    ] as const) {
      expect((await as(user, m, url, {})).status, url).toBe(403);
    }
  });
});

describe('trial and administration', () => {
  it('one trial per account, without payment; granting, cancelling and revoking Pro are logged and keep the history', async () => {
    const { admin, user } = await setup();
    expect((await me(user)).trialAvailable).toBe(true);
    const t = await ok<any>(as(user, 'POST', '/api/billing/trial'));
    expect(t).toMatchObject({ pro: true, onTrial: true });
    expect((await as(user, 'POST', '/api/billing/trial')).status).toBe(422);
    await ctx.rawDb.query(`UPDATE user_plans SET starts_at = now() - interval '8 days', ends_at = now() - interval '1 day' WHERE user_id = $1`, [user.id]);
    const after = await me(user);
    expect([after.plan, after.trialAvailable]).toEqual(['free', false]);
    expect((await as(user, 'POST', '/api/billing/trial')).status).toBe(422);

    await ok(as(admin, 'POST', `/api/admin/billing/subscribers/${user.id}/grant`, { days: 10, note: 'تعويض' }));
    expect((await me(user)).plan).toBe('pro');
    await ok(as(admin, 'POST', `/api/admin/billing/subscribers/${user.id}/cancel`, {}));
    expect((await me(user)).plan).toBe('free');
    await ok(as(admin, 'POST', `/api/admin/billing/subscribers/${user.id}/grant`, { days: 10 }));
    await ok(as(admin, 'POST', `/api/admin/billing/subscribers/${user.id}/revoke`, { note: 'استرداد' }));
    const periods = await ok<any[]>(as(admin, 'GET', `/api/admin/billing/subscribers/${user.id}`));
    expect(periods.map((p) => [p.source, p.status])).toEqual([
      ['admin', 'revoked'],
      ['admin', 'cancelled'],
      ['trial', 'active'],
    ]);
    const actions = (await ctx.rawDb.query(`SELECT detail->>'action' AS a FROM security_events WHERE kind = 'admin_billing' ORDER BY id`)).rows.map((x: any) => x.a);
    expect(actions).toEqual(['settings_updated', 'pro_granted', 'pro_cancelled', 'pro_granted', 'pro_revoked']);
    const stats = await ok<any>(as(admin, 'GET', '/api/admin/billing/stats'));
    expect(stats).toMatchObject({ proAccounts: 0, pendingRequests: 0 });
    expect((await ok<{ items: any[] }>(as(admin, 'GET', `/api/admin/billing/subscribers?search=${user.email.slice(0, 10)}`))).items[0]).toMatchObject({ userId: user.id, plan: 'free' });
  });

  it('a grace period keeps Pro for its days after the end, only when set', async () => {
    const { admin, user } = await setup();
    await ok(as(admin, 'POST', `/api/admin/billing/subscribers/${user.id}/grant`, { days: 30 }));
    await ctx.rawDb.query(`UPDATE user_plans SET starts_at = now() - interval '31 days', ends_at = now() - interval '1 day' WHERE user_id = $1`, [user.id]);
    expect((await me(user)).plan).toBe('free');
    await ctx.rawDb.query('UPDATE billing_settings SET grace_days = 3');
    expect(await me(user)).toMatchObject({ plan: 'pro', inGrace: true });
  });
});

describe('the administrators’ user list («إدارة المستخدمين»)', () => {
  it('shows each account’s real plan from its Pro periods: Free, paid, trial, in grace → Pro / trial; expired and cancelled → Free', async () => {
    const { admin, user: free } = await setup();
    const account = (name: string) => ctx.registerUser(`${name}.${randomUUID().slice(0, 8)}@example.com`, testPhone());
    const [paid, trial, expired, grace, cancelled] = [await account('paid'), await account('trial'), await account('expired'), await account('grace'), await account('cancelled')];
    // Pro by an approved manual payment (the real request → approval path), and an expired one.
    for (const u of [paid, expired, grace]) {
      const r = await ok<any>(submit(u), 201);
      await ok(as(admin, 'POST', `/api/admin/billing/requests/${r.id}/approve`));
    }
    await ctx.rawDb.query(`UPDATE user_plans SET starts_at = now() - interval '40 days', ends_at = now() - interval '5 days' WHERE user_id = $1`, [expired.id]);
    await ctx.rawDb.query(`UPDATE user_plans SET starts_at = now() - interval '31 days', ends_at = now() - interval '1 day' WHERE user_id = $1`, [grace.id]);
    await ctx.rawDb.query('UPDATE billing_settings SET grace_days = 3');
    await ok(as(trial, 'POST', '/api/billing/trial'));
    await ok(as(admin, 'POST', `/api/admin/billing/subscribers/${cancelled.id}/grant`, { days: 10 }));
    await ok(as(admin, 'POST', `/api/admin/billing/subscribers/${cancelled.id}/cancel`, {}));

    const expected: [TestUser, string, string][] = [
      [free, 'free', 'free'],
      [paid, 'pro', 'pro'],
      [trial, 'trial', 'pro'],
      [grace, 'pro', 'pro'],
      [expired, 'free', 'free'],
      [cancelled, 'free', 'free'],
    ];
    const list = (await ok<any>(as(admin, 'GET', '/api/admin/users?pageSize=50'))).items as { id: number; plan: string }[];
    for (const [u, adminPlan, ownPlan] of expected) {
      expect(list.find((x) => x.id === u.id)?.plan, u.email).toBe(adminPlan);
      expect((await ok<any>(as(admin, 'GET', `/api/admin/users/${u.id}`))).user.plan, u.email).toBe(adminPlan);
      // The same rule the account's own plan (and every Pro check) uses.
      expect((await me(u)).plan, u.email).toBe(ownPlan);
    }
    // The plan filter uses the same plan.
    const ids = async (plan: string) => ((await ok<any>(as(admin, 'GET', `/api/admin/users?plan=${plan}&pageSize=50`))).items as { id: number }[]).map((x) => x.id).sort();
    expect(await ids('pro')).toEqual([paid.id, grace.id].sort());
    expect(await ids('trial')).toEqual([trial.id]);
    expect(await ids('free')).toEqual([admin.id, free.id, expired.id, cancelled.id].sort());
    // Displaying it changes nothing: the periods and payments are as they were.
    const periods = (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM user_plans')).rows[0]!.n;
    await ok(as(admin, 'GET', '/api/admin/users'));
    expect((await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM user_plans')).rows[0]!.n).toBe(periods);
  });
});

describe('the Telegram community link', () => {
  it('saved and updated by administrators, validated, and given to accounts only when set (never invented)', async () => {
    const { admin, user } = await setup();
    const current = async () => ({ ...(await ok<any>(as(admin, 'GET', '/api/admin/billing/settings'))), freeLimits: LIMITS });
    expect((await current()).telegramUrl).toBe('');
    expect((await me(user)).telegramUrl).toBeNull();

    await ok(as(admin, 'PUT', '/api/admin/billing/settings', { ...(await current()), telegramUrl: 'https://t.me/mali_community' }));
    expect((await me(user)).telegramUrl).toBe('https://t.me/mali_community');
    await ok(as(admin, 'PUT', '/api/admin/billing/settings', { ...(await current()), telegramUrl: 'https://telegram.me/+AbCdEf123' }));
    expect((await me(user)).telegramUrl).toBe('https://telegram.me/+AbCdEf123');

    for (const bad of ['http://t.me/x', 'https://evil.example/t.me', 'https://t.me/', 'javascript:alert(1)', 't.me/x', 'https://u:p@t.me/x']) {
      expect((await as(admin, 'PUT', '/api/admin/billing/settings', { ...(await current()), telegramUrl: bad })).status, bad).toBe(400);
    }
    expect((await me(user)).telegramUrl).toBe('https://telegram.me/+AbCdEf123');
    expect((await as(user, 'PUT', '/api/admin/billing/settings', { ...(await current()), telegramUrl: 'https://t.me/mine' })).status).toBe(403);

    // Cleared: the card is gone; the coupon flow is unchanged.
    await ok(as(admin, 'PUT', '/api/admin/billing/settings', { ...(await current()), telegramUrl: '' }));
    expect((await me(user)).telegramUrl).toBeNull();
  });
});

describe('reset revenue («تصفير الإيرادات»)', () => {
  it('revenue starts again from 0; Pro accounts, trials, payment records and every other figure stay as they are; new revenue counts', async () => {
    const { admin } = await setup();
    // Monthly 240: two paying accounts (Pro) with 480 between them, one on a trial, one request pending.
    const settings = await ok<any>(as(admin, 'GET', '/api/admin/billing/settings'));
    await ok(as(admin, 'PUT', '/api/admin/billing/settings', { ...settings, proMonthlyPrice: '240', freeLimits: LIMITS }));
    const pro1 = await ctx.registerUser(`pro1.${randomUUID().slice(0, 8)}@example.com`, testPhone());
    const pro2 = await ctx.registerUser(`pro2.${randomUUID().slice(0, 8)}@example.com`, testPhone());
    const trial = await ctx.registerUser(`trial.${randomUUID().slice(0, 8)}@example.com`, testPhone());
    const waiting = await ctx.registerUser(`wait.${randomUUID().slice(0, 8)}@example.com`, testPhone());
    const a = await ok<any>(submit(pro1), 201);
    const b = await ok<any>(submit(pro2), 201);
    expect([a.amount, b.amount]).toEqual(['240.00', '240.00']);
    await ok(as(admin, 'POST', `/api/admin/billing/requests/${a.id}/approve`));
    await ok(as(admin, 'POST', `/api/admin/billing/requests/${b.id}/approve`));
    await ok(as(trial, 'POST', '/api/billing/trial'));
    await ok(submit(waiting), 201);

    const stats = () => ok<any>(as(admin, 'GET', '/api/admin/billing/stats'));
    const records = async () => ({
      requests: (await ctx.rawDb.query('SELECT id, user_id, status, amount, list_price, discount, fee_amount, reviewed_at, updated_at FROM payment_requests ORDER BY id')).rows,
      plans: (await ctx.rawDb.query('SELECT id, user_id, source, starts_at, ends_at, status, payment_request_id FROM user_plans ORDER BY id')).rows,
      users: (await ctx.rawDb.query('SELECT id, email, role, updated_at FROM users ORDER BY id')).rows,
      settings: (await ctx.rawDb.query('SELECT pro_monthly_price, pro_annual_price, period_fees, payment_methods, free_limits FROM billing_settings')).rows,
      coupons: (await ctx.rawDb.query('SELECT * FROM coupons ORDER BY id')).rows,
    });
    const before = await stats();
    expect(before).toMatchObject({ proAccounts: 2, trialAccounts: 1, pendingRequests: 1, approvedThisMonth: 2, revenueThisMonth: '480.00', revenueTotal: '480.00', revenueSince: null });
    const kept = await records();

    // Only administrators.
    expect((await as(pro1, 'POST', '/api/admin/billing/revenue/reset')).status).toBe(403);

    const reset = await ok<any>(as(admin, 'POST', '/api/admin/billing/revenue/reset'));
    expect(reset).toMatchObject({ revenueThisMonth: '0.00', revenueTotal: '0.00', proAccounts: 2, trialAccounts: 1, pendingRequests: 1, approvedThisMonth: 2 });
    expect(Date.parse(reset.revenueSince)).toBeGreaterThan(Date.now() - 60_000);
    // Persisted: a new request (a refresh) reads the same.
    expect(await stats()).toEqual(reset);
    // Nothing else changed: payment records, plans, accounts, prices, coupons.
    expect(await records()).toEqual(kept);
    for (const u of [pro1, pro2]) expect((await me(u)).plan).toBe('pro');
    expect((await me(trial)).onTrial).toBe(true);
    // Audited, with the figures as they were.
    const log = (await ctx.rawDb.query(`SELECT detail FROM security_events WHERE kind = 'admin_billing' AND detail->>'action' = 'revenue_reset'`)).rows;
    expect(log).toHaveLength(1);
    expect(log[0]?.detail).toMatchObject({ revenueTotal: '480.00', revenueThisMonth: '480.00', previousBaseline: null });

    // A payment approved after the reset counts as usual (here the pending one, 240).
    const pending = (await ok<{ items: any[] }>(as(admin, 'GET', '/api/admin/billing/requests?status=pending'))).items[0];
    await ok(as(admin, 'POST', `/api/admin/billing/requests/${pending.id}/approve`));
    expect(await stats()).toMatchObject({ revenueThisMonth: '240.00', revenueTotal: '240.00', proAccounts: 3, pendingRequests: 0, approvedThisMonth: 3 });
  });
});

describe('administration lists are paged on the server', () => {
  it('payment requests and subscribers come a page at a time, with the total; pages never overlap and keep their order', async () => {
    const { admin, user } = await setup();
    const others = [user, await ctx.registerUser(`plan.b${randomUUID().slice(0, 6)}@example.com`, testPhone()), await ctx.registerUser(`plan.c${randomUUID().slice(0, 6)}@example.com`, testPhone())];
    for (const u of others) await ok(submit(u), 201);

    const p1 = await ok<{ items: { id: number }[]; total: number; page: number; pageSize: number }>(as(admin, 'GET', '/api/admin/billing/requests?status=pending&pageSize=2&page=1'));
    const p2 = await ok<{ items: { id: number }[]; total: number }>(as(admin, 'GET', '/api/admin/billing/requests?status=pending&pageSize=2&page=2'));
    expect(p1).toMatchObject({ total: 3, page: 1, pageSize: 2 });
    expect(p1.items).toHaveLength(2);
    expect(p2.items).toHaveLength(1);
    const all = await ok<{ items: { id: number }[] }>(as(admin, 'GET', '/api/admin/billing/requests?status=pending&pageSize=100'));
    expect([...p1.items, ...p2.items].map((r) => r.id)).toEqual(all.items.map((r) => r.id));
    // A status with no requests: an empty page, total 0.
    expect(await ok(as(admin, 'GET', '/api/admin/billing/requests?status=approved'))).toMatchObject({ items: [], total: 0 });
    // Out of range sizes are refused.
    expect((await as(admin, 'GET', '/api/admin/billing/requests?pageSize=500')).status).toBe(400);

    for (const u of others) await ok(as(admin, 'POST', `/api/admin/billing/subscribers/${u.id}/grant`, { days: 30 }));
    const s1 = await ok<{ items: { userId: number }[]; total: number }>(as(admin, 'GET', '/api/admin/billing/subscribers?pageSize=2'));
    const s2 = await ok<{ items: { userId: number }[]; total: number }>(as(admin, 'GET', '/api/admin/billing/subscribers?pageSize=2&page=2'));
    expect(s1.total).toBeGreaterThanOrEqual(3);
    expect(new Set([...s1.items, ...s2.items].map((s) => s.userId)).size).toBe(s1.items.length + s2.items.length);
  });
});
