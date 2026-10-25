/**
 * The account's wallet order: creation order until the user arranges the
 * wallets; a saved custom order is what every wallet list returns (this
 * page, settings, pickers, the dashboard), survives signing out and in, and
 * isn't overwritten by choosing a predefined sort; new wallets join at the
 * end, deleted ones drop out; nothing financial changes; another account
 * can neither see nor use someone else's wallets in its order.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TEST_PASSWORD, type TestContext, balanceOf, count, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let a: number;
let b: number;
let c: number;

beforeEach(async () => {
  ctx = await createTestContext();
  a = await createWallet(ctx, 'محفظة الجيب', '1000.00', '2025-01-01');
  b = await createWallet(ctx, 'البنك', '50000.00', '2025-01-01');
  c = await createWallet(ctx, 'محفظة إلكترونية', '300.00', '2025-01-01');
});
afterEach(() => ctx.close());

const listed = async (cookie?: string) => ((await ctx.request('GET', '/api/wallets', undefined, cookie ?? ctx.user.cookie)).body.data as { id: number }[]).map((w) => w.id);
const order = async () => (await ctx.get('/api/wallets/order')).body.data;
const save = (body: unknown) => ctx.request('PUT', '/api/wallets/order', body, ctx.user.cookie);

describe('wallet order', () => {
  it('starts in creation order; a saved custom order is what every wallet list returns', async () => {
    // Wallets created with the account (if any) come first, in creation order.
    const initial = await listed();
    expect(initial.slice(-3)).toEqual([a, b, c]);
    expect(await order()).toEqual({ mode: 'custom', ids: initial });

    const res = await save({ mode: 'custom', ids: [c, a, b] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rest = initial.filter((id) => ![a, b, c].includes(id));
    expect(res.body.data).toEqual({ mode: 'custom', ids: [c, a, b, ...rest] });
    expect(await listed()).toEqual([c, a, b, ...rest]);
    expect((await ctx.get('/api/wallets?status=active')).body.data.map((w: { id: number }) => w.id).slice(0, 3)).toEqual([c, a, b]);
    // The dashboard's wallet list follows it too.
    const dash = (await ctx.get('/api/dashboard?year=2026&month=10')).body.data;
    expect(dash.wallets.map((w: { walletId: number }) => w.walletId).filter((id: number) => [a, b, c].includes(id))).toEqual([c, a, b]);
  });

  it('survives signing out and in again', async () => {
    await save({ mode: 'custom', ids: [b, c, a] });
    await ctx.request('POST', '/api/auth/logout', {}, ctx.user.cookie);
    const login = await ctx.request('POST', '/api/auth/login', { email: ctx.user.email, password: TEST_PASSWORD });
    expect(login.status).toBe(200);
    const cookie = String(login.headers['set-cookie']).split(';')[0]!;
    expect((await listed(cookie)).slice(0, 3)).toEqual([b, c, a]);
    expect((await ctx.request('GET', '/api/wallets/order', undefined, cookie)).body.data.ids.slice(0, 3)).toEqual([b, c, a]);
  });

  it('a predefined sort is saved without touching the custom order; custom brings it back', async () => {
    await save({ mode: 'custom', ids: [c, b, a] });
    for (const mode of ['name', 'balance_desc', 'balance_asc']) {
      const res = await save({ mode });
      expect(res.status).toBe(200);
      expect(res.body.data.mode).toBe(mode);
      expect(res.body.data.ids.slice(0, 3)).toEqual([c, b, a]);
      expect((await listed()).slice(0, 3)).toEqual([c, b, a]);
    }
    expect((await save({ mode: 'custom' })).body.data).toMatchObject({ mode: 'custom' });
    expect((await order()).ids.slice(0, 3)).toEqual([c, b, a]);
  });

  it('a new wallet joins at the end; a deleted one drops out; a partial order keeps the rest in place', async () => {
    await save({ mode: 'custom', ids: [c, b, a] });
    const d = await createWallet(ctx, 'محفظة جديدة', '0.00', '2025-01-01');
    expect((await listed()).at(-1)).toBe(d);
    const card = (await ctx.post('/api/credit-cards', { name: 'بطاقة', creditLimit: '1000', repaymentMode: 'purchase_days', repaymentDays: 30, openingDate: '2025-01-01' })).body.data;
    expect((await listed()).at(-1)).toBe(card.walletId);

    expect((await ctx.del(`/api/wallets/${d}`)).status).toBe(204);
    expect(await listed()).not.toContain(d);
    expect((await order()).ids).not.toContain(d);
    // Moving one wallet: the others keep their order.
    const before = await listed();
    expect((await save({ mode: 'custom', ids: [a] })).status).toBe(200);
    expect(await listed()).toEqual([a, ...before.filter((id) => id !== a)]);
  });

  it('refuses duplicates, a custom order with another mode, and unknown wallets', async () => {
    expect((await save({ mode: 'custom', ids: [a, a] })).status).toBe(400);
    expect((await save({ mode: 'name', ids: [a] })).status).toBe(400);
    expect((await save({ mode: 'random' })).status).toBe(400);
    expect((await save({ mode: 'custom', ids: [a, 999_999] })).status).toBe(404);
  });

  it('changes nothing financial: balances, opening balances and transaction rows stay', async () => {
    await ctx.post('/api/transfers', { fromWalletId: b, toWalletId: a, date: '2026-10-01', amount: '250' });
    const snapshot = async () => ({
      balances: [await balanceOf(ctx, a), await balanceOf(ctx, b), await balanceOf(ctx, c)],
      wallets: (await ctx.rawDb.query('SELECT id, opening_balance, opening_date, updated_at FROM wallets WHERE user_id = $1 ORDER BY id', [ctx.user.id])).rows,
      transfers: await count(ctx, 'wallet_transfers'),
      expenses: await count(ctx, 'expense_transactions'),
      incomes: await count(ctx, 'income_transactions'),
    });
    const before = await snapshot();
    await save({ mode: 'custom', ids: [c, b, a] });
    await save({ mode: 'balance_asc' });
    expect(await snapshot()).toEqual(before);
  });

  it('is per account: another account can’t order or see someone else’s wallets', async () => {
    await save({ mode: 'custom', ids: [c, a, b] });
    const other = await ctx.registerUser('wallet.order.b@example.com', testPhone());
    expect((await ctx.request('PUT', '/api/wallets/order', { mode: 'custom', ids: [a] }, other.cookie)).status).toBe(404);
    const theirs = (await ctx.request('GET', '/api/wallets/order', undefined, other.cookie)).body.data;
    expect(theirs.ids).not.toContain(a);
    expect(theirs.mode).toBe('custom');
    expect((await ctx.request('PUT', '/api/wallets/order', { mode: 'name' }, other.cookie)).status).toBe(200);
    // Mine is unchanged.
    expect(await order()).toMatchObject({ mode: 'custom' });
    expect((await listed()).slice(0, 3)).toEqual([c, a, b]);
  });
});
