/**
 * Global search, the activity log and the getting-started checklist:
 * - search finds the account's own records of every kind, matches Arabic
 *   loosely (hamza, alef maqsura, ta marbuta, diacritics) and amounts, filters
 *   by kind, links each result into the app — and never another account's;
 * - the activity log lists additions, edits and deletions of financial records
 *   and the account's own security events, newest first, filtered and paged
 *   without repeats; it never shows another account's activity, edits only the
 *   app makes, or anything sensitive (whole rows, hashes, tokens, addresses);
 * - getting started reads its progress from the records, hides and shows the
 *   checklist, and runs the tour once for a new account (replayable).
 */
import type { ActivityEntry, SearchResult } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TEST_PASSWORD, type TestContext, type TestUser, createTestContext, createWallet, idOf, testPhone } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

const as = (u: TestUser) => ({
  get: (url: string) => ctx.request('GET', url, undefined, u.cookie),
  post: (url: string, body: unknown) => ctx.request('POST', url, body, u.cookie),
});
async function ok<T = any>(p: Promise<{ status: number; body: any }>): Promise<T> {
  const res = await p;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data as T;
}
const find = async (q: string, types?: string) =>
  (await ok<{ results: SearchResult[] }>(ctx.get(`/api/search?q=${encodeURIComponent(q)}${types ? `&types=${types}` : ''}`))).results;

describe('global search', () => {
  it('finds the account’s records of every kind, each with where it opens', async () => {
    const bank = await createWallet(ctx, 'بنك القاهرة', '50000');
    const food = await idOf(ctx, 'expense_categories', 'أكل');
    const salary = await idOf(ctx, 'income_sources', 'مرتب');
    const income = await ok(ctx.post('/api/income', { date: '2026-10-01', amount: '12000', walletId: bank, incomeSourceId: salary, description: 'مرتب أكتوبر' }));
    const expense = await ok(ctx.post('/api/expenses', { date: '2026-10-02', amount: '345.50', walletId: bank, categoryId: food, description: 'عشاء مطعم الأمير' }));
    await ok(ctx.post('/api/certificates', { certificateNumber: 'CD-777', bankName: 'بنك مصر', principal: '100000', annualRatePercent: '20', maturityDate: '2029-01-15', durationYears: 3, walletId: bank }));
    await ok(ctx.post('/api/associations', { name: 'جمعية العائلة', installmentAmount: '1000', installmentsCount: 10, startDate: '2026-01-01', myTurnNumber: 5 }));
    await ok(ctx.post('/api/loans', { date: '2026-10-04', borrowerName: 'أحمد علي', walletId: bank, principal: '500' }));

    expect((await find('مطعم')).map((r) => [r.type, r.id, r.url])).toEqual([['expense', expense.id, `/expenses?open=${expense.id}`]]);
    expect((await find('اكتوبر')).map((r) => r.type)).toEqual(['income']); // «أكتوبر» typed without the hamza
    expect((await find('CD-777'))[0]).toMatchObject({ type: 'certificate', url: '/certificates', amount: '100000.00' });
    expect((await find('بنك مصر')).map((r) => r.type)).toContain('certificate');
    expect((await find('العائله'))[0]).toMatchObject({ type: 'association', title: 'جمعية العائلة' }); // ta marbuta typed as ha
    expect((await find('احمد'))[0]).toMatchObject({ type: 'loan', title: 'أحمد علي' });
    expect((await find('بنك القاهرة')).map((r) => r.type)).toContain('wallet');
    // A number finds amounts; the result has its date and currency.
    expect((await find('345.50'))[0]).toMatchObject({ type: 'expense', amount: '345.50', currency: 'EGP', date: '2026-10-02' });
    expect((await find('12000'))[0]).toMatchObject({ type: 'income', id: income.id, url: `/income?open=${income.id}` });
  });

  it('filters by kind; a too-short query is refused; wildcards are plain text', async () => {
    const bank = await createWallet(ctx, 'محفظة الاختبار', '100');
    const food = await idOf(ctx, 'expense_categories', 'أكل');
    await ok(ctx.post('/api/expenses', { date: '2026-10-02', amount: '10', walletId: bank, categoryId: food, description: 'اختبار' }));
    expect((await find('اختبار')).map((r) => r.type).sort()).toEqual(['expense', 'wallet']);
    expect((await find('اختبار', 'wallet')).map((r) => r.type)).toEqual(['wallet']);
    expect((await ctx.get('/api/search?q=a')).status).toBe(400);
    expect(await find('%%')).toEqual([]);
    expect(await find('__')).toEqual([]);
  });

  it('never finds another account’s records', async () => {
    const b = await ctx.registerUser('b.search@example.com', testPhone());
    await createWallet(ctx, 'سري جداً', '100');
    const res = await ok<{ results: SearchResult[] }>(as(b).get(`/api/search?q=${encodeURIComponent('سري جداً')}`));
    expect(res.results).toEqual([]);
    expect((await ctx.request('GET', '/api/search?q=abc')).status).toBe(401);
  });
});

const log = async (query = '', u?: TestUser) => ok<{ entries: ActivityEntry[]; next: string | null }>(u ? as(u).get(`/api/activity${query}`) : ctx.get(`/api/activity${query}`));

describe('activity log', () => {
  it('lists additions, edits and deletions, newest first, with what was touched', async () => {
    const bank = await createWallet(ctx, 'بنك النشاط', '1000');
    const food = await idOf(ctx, 'expense_categories', 'أكل');
    const e = await ok(ctx.post('/api/expenses', { date: '2026-10-02', amount: '50', walletId: bank, categoryId: food, description: 'قهوة' }));
    await ok(ctx.patch(`/api/expenses/${e.id}`, { amount: '60' }));
    expect((await ctx.del(`/api/expenses/${e.id}`)).status).toBe(204);

    const { entries } = await log('?subject=expense');
    expect(entries.map((x) => [x.action, x.label, x.amount])).toEqual([
      ['deleted', 'قهوة', '60.00'],
      ['updated', 'قهوة', '60.00'],
      ['created', 'قهوة', '50.00'],
    ]);
    // A deleted record no longer opens; the others had their place in the app.
    expect(entries[0]).toMatchObject({ url: null, recordId: null, currency: 'EGP' });
    const all = await log();
    expect(all.entries.some((x) => x.subject === 'wallet' && x.action === 'created' && x.label === 'بنك النشاط')).toBe(true);
    const times = all.entries.map((x) => x.at);
    expect([...times].sort().reverse()).toEqual(times);
  });

  it('shows the account’s own sign-ins and password changes — never addresses, hashes or tokens', async () => {
    await ctx.request('POST', '/api/auth/login', { email: ctx.user.email, password: TEST_PASSWORD });
    await ok(ctx.post('/api/account/change-password', { currentPassword: TEST_PASSWORD, password: 'another-pass-2', confirmPassword: 'another-pass-2' }));
    const { entries } = await log('?subject=account');
    const events = entries.map((x) => x.event);
    expect(events).toContain('login_succeeded');
    expect(events).toContain('password_changed');
    expect(events).toContain('registered');
    expect(entries.every((x) => x.action === 'security' && x.subject === 'account')).toBe(true);
    const raw = JSON.stringify(await log());
    expect(raw).not.toMatch(/password_hash|token|client_hash|subject_hash|"ip"|old_data|new_data/i);
    expect(raw).not.toContain('login_failed');
  });

  it('leaves out edits only the app makes (a schedule moving on), and imported rows one by one', async () => {
    const bank = await createWallet(ctx, 'محفظة', '100');
    const food = await idOf(ctx, 'expense_categories', 'أكل');
    const r = await ok(ctx.post('/api/recurring-transactions', { kind: 'expense', name: 'اشتراك', amount: '100', walletId: bank, categoryId: food, frequency: 'monthly', intervalCount: 1, startDate: '2027-01-05', autoCreate: false }));
    await ctx.rawDb.query(`UPDATE recurring_transactions SET next_date = next_date + 30, next_index = next_index + 1, last_run_at = now() WHERE id = $1`, [r.id]);
    expect((await log('?subject=recurring')).entries.map((x) => x.action)).toEqual(['created']);
    await ctx.rawDb.query(`UPDATE recurring_transactions SET name = 'اشتراك جديد' WHERE id = $1`, [r.id]);
    expect((await log('?subject=recurring')).entries.map((x) => [x.action, x.label])).toEqual([
      ['updated', 'اشتراك جديد'],
      ['created', 'اشتراك'], // what was added, before the rename
    ]);
  });

  it('filters by kind of record, action and dates; pages without repeating or skipping', async () => {
    const bank = await createWallet(ctx, 'محفظة الصفحات', '100');
    const food = await idOf(ctx, 'expense_categories', 'أكل');
    for (let i = 0; i < 7; i++) await ok(ctx.post('/api/expenses', { date: '2026-10-02', amount: String(i + 1), walletId: bank, categoryId: food, description: `بند ${i}` }));
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { entries: ActivityEntry[]; next: string | null } = await log(`?subject=expense&limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      expect(page.entries.length).toBeLessThanOrEqual(3);
      seen.push(...page.entries.map((x) => x.key));
      cursor = page.next;
    } while (cursor);
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
    expect((await log('?action=deleted')).entries).toEqual([]);
    expect((await log('?from=2000-01-01&to=2000-01-31')).entries).toEqual([]);
    expect((await ctx.get('/api/activity?cursor=bad')).status).toBe(400);
  });

  it('one account never sees another’s activity', async () => {
    const b = await ctx.registerUser('b.activity@example.com', testPhone());
    await createWallet(ctx, 'خاصة بالحساب أ', '100');
    await ctx.request('POST', '/api/auth/login', { email: ctx.user.email, password: TEST_PASSWORD });
    const theirs = JSON.stringify(await log('?limit=100', b));
    expect(theirs).not.toContain('خاصة بالحساب أ');
    const accountA = (await log('?subject=account')).entries.length;
    const accountB = (await log('?subject=account', b)).entries.length;
    expect(accountB).toBeLessThan(accountA);
    expect((await ctx.request('GET', '/api/activity')).status).toBe(401);
  });
});

describe('getting started', () => {
  const state = async () => ok(ctx.get('/api/getting-started'));

  it('reads progress from the records; shows the checklist and the tour only after setup', async () => {
    const before = await state();
    expect(before).toMatchObject({ done: 0, total: 5, showChecklist: false, showTour: false });
    await ok(ctx.post('/api/onboarding/complete', {}));
    expect(await state()).toMatchObject({ done: 0, showChecklist: true, showTour: true, tourSeen: false });

    const bank = await createWallet(ctx, 'بنك', '1000');
    const food = await idOf(ctx, 'expense_categories', 'أكل');
    const salary = await idOf(ctx, 'income_sources', 'مرتب');
    await ok(ctx.post('/api/income', { date: '2026-10-01', amount: '100', walletId: bank, incomeSourceId: salary }));
    await ok(ctx.post('/api/expenses', { date: '2026-10-02', amount: '10', walletId: bank, categoryId: food }));
    expect((await state()).steps).toEqual({ wallet: true, income: true, expense: true, budget: false, record: false });
    await ok(ctx.put(`/api/budgets/${food}`, { year: 2026, month: 10, scope: 'month', amount: '1000' }));
    await ok(ctx.post('/api/associations', { name: 'جمعية', installmentAmount: '100', installmentsCount: 5, startDate: '2026-01-01', myTurnNumber: 2 }));
    expect(await state()).toMatchObject({ done: 5, complete: true, showChecklist: false });
  });

  it('hides and shows the checklist; the tour is marked seen and can be replayed', async () => {
    await ok(ctx.post('/api/onboarding/complete', {}));
    expect(await ok(ctx.patch('/api/getting-started', { dismissed: true }))).toMatchObject({ dismissed: true, showChecklist: false });
    expect(await ok(ctx.patch('/api/getting-started', { dismissed: false }))).toMatchObject({ dismissed: false, showChecklist: true });
    expect(await ok(ctx.patch('/api/getting-started', { tourSeen: true }))).toMatchObject({ tourSeen: true, showTour: false });
    expect(await ok(ctx.patch('/api/getting-started', { tourSeen: false }))).toMatchObject({ tourSeen: false, showTour: true });
    expect((await ctx.patch('/api/getting-started', {})).status).toBe(400);
    // The wizard's own data is untouched.
    expect((await ok(ctx.get('/api/onboarding'))).completed).toBe(true);
  });

  it('is per account', async () => {
    const b = await ctx.registerUser('b.start@example.com', testPhone());
    await ok(ctx.post('/api/onboarding/complete', {}));
    await ok(ctx.patch('/api/getting-started', { dismissed: true }));
    expect((await ok(as(b).get('/api/getting-started'))).dismissed).toBe(false);
  });

  it('remembers first-use hints once each, per account, keeping the other choices; only known ids', async () => {
    expect((await state()).hintsSeen).toEqual([]);
    await ok(ctx.patch('/api/getting-started', { dismissed: true }));
    expect(await ok(ctx.patch('/api/getting-started', { hintSeen: 'wallets' }))).toMatchObject({ hintsSeen: ['wallets'], dismissed: true });
    await ok(ctx.patch('/api/getting-started', { hintSeen: 'wallets' })); // shown twice (another tab): stored once
    expect((await ok(ctx.patch('/api/getting-started', { hintSeen: 'strategy-lab' }))).hintsSeen).toEqual(['wallets', 'strategy-lab']);
    const { rows } = await ctx.rawDb.query<{ d: { hintsSeen: string[] } }>(`SELECT onboarding_data AS d FROM users WHERE email = $1`, [ctx.user.email]);
    expect(rows[0]!.d.hintsSeen).toEqual(['wallets', 'strategy-lab']); // ids only
    expect((await ctx.patch('/api/getting-started', { hintSeen: 'balance:5000' })).status).toBe(400);

    const b = await ctx.registerUser('b.hints@example.com', testPhone());
    expect((await ok(as(b).get('/api/getting-started'))).hintsSeen).toEqual([]);
    expect((await state()).hintsSeen).toEqual(['wallets', 'strategy-lab']);

    // A damaged stored value is read as nothing seen, and the next hint repairs it.
    await ctx.rawDb.query(`UPDATE users SET onboarding_data = onboarding_data || '{"hintsSeen": "x"}'::jsonb WHERE email = $1`, [ctx.user.email]);
    expect((await state()).hintsSeen).toEqual([]);
    expect((await ok(ctx.patch('/api/getting-started', { hintSeen: 'reports' }))).hintsSeen).toEqual(['reports']);
  });
});
