import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UserCache } from '../src/lib/user-cache';
import { TEST_CRON_SECRET, type TestContext, createTestContext, createWallet, idOf, testPhone } from './helpers';

describe('UserCache', () => {
  it('serves an answer only for the generation and lifetime it was kept under', () => {
    let now = 1000;
    const c = new UserCache(() => now);
    const gen = c.generation(1);
    c.set(1, 'k', gen, { a: 1 }, 100);
    expect(c.get(1, 'k')).toEqual({ hit: true, value: { a: 1 } });
    expect(c.get(2, 'k')).toEqual({ hit: false });
    now = 1100;
    expect(c.get(1, 'k')).toEqual({ hit: false });
  });

  it('a change of the account retires its answers, and an answer computed before it is never kept', () => {
    const c = new UserCache();
    const before = c.generation(1);
    c.set(1, 'k', before, 'old', 60_000);
    c.set(2, 'k', c.generation(2), 'other', 60_000);
    c.bump(1);
    expect(c.get(1, 'k').hit).toBe(false);
    expect(c.get(2, 'k')).toEqual({ hit: true, value: 'other' });
    c.set(1, 'k', before, 'computed during the write', 60_000);
    expect(c.get(1, 'k').hit).toBe(false);
  });

  it('clear() retires every account, answers computed before it included', () => {
    const c = new UserCache();
    const gen = c.generation(1);
    c.set(1, 'k', gen, 'x', 60_000);
    c.clear();
    expect(c.get(1, 'k').hit).toBe(false);
    c.set(1, 'k', gen, 'late', 60_000);
    expect(c.get(1, 'k').hit).toBe(false);
  });
});

describe('cached answers in requests', () => {
  let ctx: TestContext;
  let cash: number;
  let food: number;
  beforeEach(async () => {
    ctx = await createTestContext({ userCache: new UserCache() });
    cash = await createWallet(ctx, 'خزنة', '1000.00', '2025-01-01');
    food = await idOf(ctx, 'expense_categories', 'أكل');
  });
  afterEach(() => ctx.close());

  const balance = async () => (await ctx.get('/api/dashboard/overview?year=2026&month=3')).body.data.kpis.totalWalletBalance as string;
  // A change no request of the account made (as a job or another process could): the kept answer still shows.
  const changeBehindTheApi = () => ctx.rawDb.query('UPDATE wallets SET opening_balance = 5000 WHERE id = $1', [cash]);

  it('reuses the dashboard until the account changes something, then answers afresh', async () => {
    expect(await balance()).toBe('1000.00');
    await changeBehindTheApi();
    expect(await balance()).toBe('1000.00');
    const saved = await ctx.post('/api/expenses', { date: '2026-03-05', amount: '100.00', walletId: cash, categoryId: food });
    expect(saved.status).toBe(201);
    expect(await balance()).toBe('4900.00');
  });

  it('another account never gets the kept answer', async () => {
    expect(await balance()).toBe('1000.00');
    const other = await ctx.registerUser('user.b@example.com', testPhone());
    const theirs = await ctx.request('GET', '/api/dashboard/overview?year=2026&month=3', undefined, other.cookie);
    expect(theirs.status).toBe(200);
    expect(theirs.body.data.kpis.totalWalletBalance).not.toBe('1000.00');
  });

  it('the daily jobs retire every account', async () => {
    expect(await balance()).toBe('1000.00');
    await changeBehindTheApi();
    const job = await ctx.app.inject({ method: 'GET', url: '/api/internal/daily-jobs', headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } });
    expect(job.statusCode).toBe(200);
    expect(await balance()).toBe('5000.00');
  });

  it('the gamification summary is kept, and a saved change refreshes it', async () => {
    const first = (await ctx.get('/api/gamification')).body.data;
    expect((await ctx.get('/api/gamification')).body.data).toEqual(first);
    await ctx.post('/api/expenses', { date: '2026-03-05', amount: '100.00', walletId: cash, categoryId: food });
    const after = (await ctx.get('/api/gamification')).body.data;
    expect(after.level.totalXp).toBeGreaterThan(first.level.totalXp);
  });

  it('a validation error is never cached', async () => {
    expect((await ctx.get('/api/dashboard/overview?year=abc&month=3')).status).toBe(400);
    expect(await balance()).toBe('1000.00');
  });
});
