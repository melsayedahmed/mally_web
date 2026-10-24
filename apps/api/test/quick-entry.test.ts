/**
 * The home-screen widget: linked devices and quick entry.
 *
 * A device token is issued once to a signed-in account, stored only as a
 * hash, accepted only on the quick-entry routes (never the cookie there,
 * never the token elsewhere), and ends when revoked or when the password
 * changes. An entry goes through the app's own expense / income services:
 * the wallet balance, the month's spending and budget follow it, a retry with
 * the same requestId adds nothing, and a refused entry saves nothing.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hashToken } from '../src/lib/auth';
import { type TestContext, TEST_PASSWORD, balanceOf, count, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let wallet: number;
let food: number;
let salary: number;

beforeEach(async () => {
  ctx = await createTestContext();
  wallet = await createWallet(ctx, 'محفظة الويدجت', '5000.00', '2026-01-01');
  food = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
  salary = (await ctx.get('/api/income-sources')).body.data[0].id;
});
afterEach(() => ctx.close());

const link = async (cookie = ctx.user.cookie, name = 'Pixel 8') => {
  const res = await ctx.request('POST', '/api/account/devices', { name, platform: 'android' }, cookie);
  expect(res.status).toBe(201);
  return res.body.data as { token: string; device: { id: number } };
};

/** A widget request: the device token only, no cookie (like the native app). */
const device = async (token: string | null, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: unknown) => {
  const res = await ctx.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  return { status: res.statusCode, body: res.body ? res.json() : null };
};

const expense = (extra: Record<string, unknown> = {}) => ({ kind: 'expense', amount: '150', walletId: wallet, categoryId: food, requestId: randomUUID(), ...extra });

describe('linking a device', () => {
  it('shows the token once, stores only its hash and never lists it', async () => {
    const { token, device: d } = await link();
    expect(token).toMatch(/^pfmd_[A-Za-z0-9_-]{43}$/);
    const { rows } = await ctx.rawDb.query<{ token_hash: string }>('SELECT token_hash FROM device_tokens WHERE id = $1', [d.id]);
    expect(rows[0]!.token_hash).toBe(hashToken(token));
    expect(rows[0]!.token_hash).not.toContain(token);
    const list = await ctx.get('/api/account/devices');
    expect(list.body.data).toEqual([expect.objectContaining({ id: d.id, name: 'Pixel 8', platform: 'android' })]);
    expect(JSON.stringify(list.body)).not.toContain(token);
  });

  it('needs a signed-in account and a valid name and platform', async () => {
    expect((await ctx.request('POST', '/api/account/devices', { name: 'x', platform: 'android' })).status).toBe(401);
    expect((await ctx.post('/api/account/devices', { name: '', platform: 'android' })).status).toBe(400);
    expect((await ctx.post('/api/account/devices', { name: 'x', platform: 'windows' })).status).toBe(400);
  });

  it('a device token is not a session: it works only on the quick-entry routes', async () => {
    const { token } = await link();
    expect((await device(token, 'GET', '/api/wallets')).status).toBe(401);
    expect((await device(token, 'GET', '/api/account')).status).toBe(401);
    expect((await device(token, 'POST', '/api/expenses', { date: '2026-10-01', amount: '1', walletId: wallet, categoryId: food })).status).toBe(401);
    expect((await device(token, 'POST', '/api/account/devices', { name: 'y', platform: 'ios' })).status).toBe(401);
    // …and the cookie does not open the quick-entry routes.
    expect((await ctx.get('/api/quick-entry')).status).toBe(401);
    expect((await device(null, 'GET', '/api/quick-entry')).status).toBe(401);
    expect((await device('pfmd_' + 'a'.repeat(43), 'GET', '/api/quick-entry')).status).toBe(401);
    expect((await device(token, 'GET', '/api/quick-entry')).status).toBe(200);
  });
});

describe('quick entry', () => {
  it('offers the active wallets, categories and income sources in the account language and currency', async () => {
    const { token } = await link();
    const archived = await createWallet(ctx, 'قديمة', '0.00');
    expect((await ctx.patch(`/api/wallets/${archived}`, { status: 'archived' })).status).toBe(200);
    const res = await device(token, 'GET', '/api/quick-entry');
    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data).toMatchObject({ language: 'ar', currencyCode: 'EGP' });
    expect(data.wallets.map((w: { id: number }) => w.id)).toContain(wallet);
    expect(data.wallets.map((w: { id: number }) => w.id)).not.toContain(archived);
    expect(data.wallets.find((w: { id: number }) => w.id === wallet)).toMatchObject({ balance: '5000.00', feeEnabled: false });
    expect(data.categories.map((c: { id: number }) => c.id)).toContain(food);
    expect(data.incomeSources.map((s: { id: number }) => s.id)).toContain(salary);
  });

  it('saves an expense through the app\'s own rules: balance, spending and budget follow it', async () => {
    const { token } = await link();
    expect((await ctx.patch(`/api/categories/${food}`, { monthlyBudget: '1000' })).status).toBe(200);
    const res = await device(token, 'POST', '/api/quick-entry', expense({ notes: 'غداء' }));
    expect(res.status).toBe(201);
    const data = res.body.data;
    expect(data).toMatchObject({ created: true, kind: 'expense', amount: '150.00', fee: '0.00' });
    expect(data.message).toContain('تم تسجيل المصروف');
    expect(data.summary).toMatchObject({ todayExpenses: '150.00', monthExpenses: '150.00', monthBudget: '1000.00', monthBudgetRemaining: '850.00' });
    expect(await balanceOf(ctx, wallet)).toBe('4850.00');
    // The app sees the same record.
    const saved = (await ctx.get(`/api/expenses/${data.id}`)).body.data;
    expect(saved).toMatchObject({ amount: '150.00', walletId: wallet, categoryId: food, notes: 'غداء', date: data.summary.today });
  });

  it('a retried entry (same requestId) is saved once', async () => {
    const { token } = await link();
    const body = expense();
    const first = await device(token, 'POST', '/api/quick-entry', body);
    const again = await device(token, 'POST', '/api/quick-entry', body);
    expect(first.body.data.created).toBe(true);
    expect(again.status).toBe(201);
    expect(again.body.data).toMatchObject({ created: false, id: first.body.data.id });
    expect(await count(ctx, 'expense_transactions')).toBe(1);
    expect(await balanceOf(ctx, wallet)).toBe('4850.00');
  });

  it('saves an income once per requestId (also from the app\'s own form)', async () => {
    const { token } = await link();
    const body = { kind: 'income', amount: '1000', walletId: wallet, incomeSourceId: salary, requestId: randomUUID() };
    expect((await device(token, 'POST', '/api/quick-entry', body)).body.data.created).toBe(true);
    expect((await device(token, 'POST', '/api/quick-entry', body)).body.data.created).toBe(false);
    expect(await balanceOf(ctx, wallet)).toBe('6000.00');
    const requestId = randomUUID();
    const form = { date: '2026-10-01', amount: '200', walletId: wallet, incomeSourceId: salary, requestId };
    const a = await ctx.post('/api/income', form);
    const b = await ctx.post('/api/income', form);
    expect(a.status).toBe(201);
    expect(b.body.data.id).toBe(a.body.data.id);
    expect(await count(ctx, 'income_transactions')).toBe(2);
    expect(await balanceOf(ctx, wallet)).toBe('6200.00');
  });

  it('applies the wallet\'s fee like the app (and only when asked)', async () => {
    const { token } = await link();
    const fee = { transferFeeEnabled: true, transferFeeMethod: 'per_unit', transferFeePerUnit: '1', transferFeeUnitAmount: '1000', transferFeeMin: '0.5', transferFeeMax: '20' };
    expect((await ctx.patch(`/api/wallets/${wallet}`, fee)).status).toBe(200);
    expect((await device(token, 'GET', '/api/quick-entry')).body.data.wallets.find((w: { id: number }) => w.id === wallet).feeEnabled).toBe(true);
    const withFee = await device(token, 'POST', '/api/quick-entry', expense({ amount: '2000' }));
    expect(withFee.body.data).toMatchObject({ amount: '2000.00', fee: '2.00' });
    expect(await balanceOf(ctx, wallet)).toBe('2998.00');
    await device(token, 'POST', '/api/quick-entry', expense({ amount: '1000', applyFee: false }));
    expect(await balanceOf(ctx, wallet)).toBe('1998.00');
  });

  it('a refused entry saves nothing and says why', async () => {
    const { token } = await link();
    expect((await ctx.patch(`/api/categories/${food}`, { status: 'archived' })).status).toBe(200);
    const archived = await device(token, 'POST', '/api/quick-entry', expense());
    expect(archived.status).toBe(422);
    expect(archived.body.error.message).toBeTruthy();
    expect((await device(token, 'POST', '/api/quick-entry', { ...expense(), requestId: undefined })).status).toBe(400);
    expect((await device(token, 'POST', '/api/quick-entry', expense({ amount: '0' }))).status).toBe(400);
    expect((await device(token, 'POST', '/api/quick-entry', expense({ kind: 'transfer' }))).status).toBe(400);
    expect((await device(token, 'POST', '/api/quick-entry', expense({ date: '2025-12-31' }))).status).toBe(422);
    expect(await count(ctx, 'expense_transactions')).toBe(0);
    expect(await balanceOf(ctx, wallet)).toBe('5000.00');
  });

  it('reaches only its own account', async () => {
    const other = await ctx.registerUser('user.b@example.com', testPhone());
    const otherWallet = (await ctx.request('POST', '/api/wallets', { name: 'B', type: 'cash', openingBalance: '100', openingDate: '2026-01-01' }, other.cookie)).body.data.id;
    const { token } = await link();
    const ctxList = (await device(token, 'GET', '/api/quick-entry')).body.data;
    expect(ctxList.wallets.map((w: { id: number }) => w.id)).not.toContain(otherWallet);
    expect((await device(token, 'POST', '/api/quick-entry', expense({ walletId: otherWallet }))).status).toBe(422);
    // The other account can't unlink this account's device.
    const mine = (await ctx.get('/api/account/devices')).body.data[0].id;
    expect((await ctx.request('DELETE', `/api/account/devices/${mine}`, undefined, other.cookie)).status).toBe(404);
    expect((await device(token, 'GET', '/api/quick-entry')).status).toBe(200);
  });

  it('speaks the account language', async () => {
    expect((await ctx.patch('/api/settings', { language: 'en' })).status).toBe(200);
    const { token } = await link();
    expect((await device(token, 'GET', '/api/quick-entry')).body.data.language).toBe('en');
    const res = await device(token, 'POST', '/api/quick-entry', expense());
    expect(res.body.data.message).toMatch(/^Expense recorded: /);
    expect(res.body.data.message).not.toMatch(/[؀-ۿ]/);
  });
});

describe('ending a device link', () => {
  it('stops working when unlinked from the app or by the widget itself', async () => {
    const a = await link();
    expect((await ctx.del(`/api/account/devices/${a.device.id}`)).status).toBe(204);
    expect((await device(a.token, 'GET', '/api/quick-entry')).status).toBe(401);
    const b = await link();
    expect((await device(b.token, 'DELETE', '/api/quick-entry/device')).status).toBe(204);
    expect((await device(b.token, 'GET', '/api/quick-entry')).status).toBe(401);
    expect((await ctx.get('/api/account/devices')).body.data).toEqual([]);
  });

  it('stops working when the password changes, and when it expires or idles', async () => {
    const a = await link();
    const res = await ctx.post('/api/account/change-password', { currentPassword: TEST_PASSWORD, password: 'new-pass-77', confirmPassword: 'new-pass-77' });
    expect(res.status).toBe(200);
    expect((await device(a.token, 'GET', '/api/quick-entry')).status).toBe(401);
    const b = await link();
    await ctx.rawDb.query("UPDATE device_tokens SET last_used_at = now() - interval '91 days'");
    expect((await device(b.token, 'GET', '/api/quick-entry')).status).toBe(401);
    const c = await link();
    await ctx.rawDb.query("UPDATE device_tokens SET expires_at = now() - interval '1 second'");
    expect((await device(c.token, 'GET', '/api/quick-entry')).status).toBe(401);
  });

  it('caps the number of linked devices', async () => {
    for (let i = 0; i < 10; i++) await link(ctx.user.cookie, `Phone ${i}`);
    const res = await ctx.post('/api/account/devices', { name: 'one too many', platform: 'ios' });
    expect(res.status).toBe(409);
  });

  it('is unreachable from user data access (account table)', async () => {
    await link();
    await expect(ctx.db.query('SELECT * FROM device_tokens')).rejects.toThrow();
  });
});
