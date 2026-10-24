/**
 * Budget threshold notifications: 25%, 50%, 75% and 100% of a month's
 * budget, from the budget engine's own numbers, once per budget, threshold
 * and month — however the spending gets there (new, edited, deleted
 * expenses), however often it is recalculated, and never because of a
 * display preference. Illustrative amounts.
 */
import { todayIn } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let wallet: number;
let food: number;
let fuel: number;
const TODAY = () => todayIn('Africa/Cairo');
const Y = () => Number(TODAY().slice(0, 4));
const M = () => Number(TODAY().slice(5, 7));

beforeEach(async () => {
  ctx = await createTestContext();
  wallet = await createWallet(ctx, 'البنك', '100000.00', '2025-01-01');
  const cats = (await ctx.get('/api/categories')).body.data as { id: number; name: string }[];
  food = cats.find((c) => c.name === 'أكل')!.id;
  fuel = cats.find((c) => c.name !== 'أكل')!.id;
});
afterEach(() => ctx.close());

const setBudget = async (categoryId: number, amount: string | null, period = { year: Y(), month: M() }) => {
  const res = await ctx.put(`/api/budgets/${categoryId}`, { ...period, scope: 'month', amount });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
const spend = async (amount: string, categoryId = food, date = TODAY()) => {
  const res = await ctx.post('/api/expenses', { date, amount, walletId: wallet, categoryId });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as number;
};
const alerts = async (userId = ctx.user.id) =>
  (
    await ctx.rawDb.query<{ scope_key: string; threshold: number; period: string }>(
      'SELECT scope_key, threshold, period FROM budget_threshold_alerts WHERE user_id = $1 ORDER BY period, scope_key, threshold',
      [userId],
    )
  ).rows;
const notices = async (userId = ctx.user.id) =>
  (
    await ctx.rawDb.query<{ title: string; message: string; metadata: Record<string, unknown>; dedupe_key: string }>(
      "SELECT title, message, metadata, dedupe_key FROM notifications WHERE user_id = $1 AND type = 'budget_threshold' ORDER BY id",
      [userId],
    )
  ).rows;
const thresholdsOf = async (scope: string) => (await alerts()).filter((a) => a.scope_key === scope).map((a) => a.threshold);

describe('thresholds', () => {
  it('each threshold is reached exactly at its percentage (cents, no rounding) and notified once', async () => {
    await setBudget(food, '1000');
    await spend('249.99');
    expect(await alerts()).toEqual([]);
    await spend('0.01'); // exactly 25%
    expect(await thresholdsOf(`category:${food}`)).toEqual([25]);
    await spend('250'); // 50%
    await spend('250'); // 75%
    await spend('249.99'); // 99.999%: not 100 yet
    expect(await thresholdsOf(`category:${food}`)).toEqual([25, 50, 75]);
    await spend('0.01'); // exactly the budget
    expect(await thresholdsOf(`category:${food}`)).toEqual([25, 50, 75, 100]);
    await spend('500'); // beyond: nothing new
    const n = await notices();
    expect(n.map((x) => x.metadata.threshold)).toEqual([25, 50, 75, 100]);
    expect(n[0]).toMatchObject({ title: 'ميزانية «أكل»: 25%' });
    expect(n[0]!.message).toBe('استهلكت 25% من ميزانيتك. الصرف 250.00 ج.م من 1,000.00 ج.م.');
    expect(n[2]!.message).toContain('خليك منتبه لمصاريفك');
    expect(n[3]!.message).toContain('وصلت للحد الأقصى لميزانيتك أو تجاوزته.');
  });

  it('a jump past several thresholds records each of them and notifies the highest once', async () => {
    await setBudget(food, '1000');
    await spend('800');
    expect(await thresholdsOf(`category:${food}`)).toEqual([25, 50, 75]);
    const n = await notices();
    expect(n).toHaveLength(1);
    expect(n[0]!.metadata).toMatchObject({ threshold: 75, thresholds: [25, 50, 75] });
  });

  it('a category without a budget, or no budget at all, notifies nothing', async () => {
    await spend('5000');
    await ctx.get('/api/budgets');
    expect(await alerts()).toEqual([]);
  });
});

describe('no duplicates', () => {
  it('reloading, recalculating and reading the budget never notify again', async () => {
    await setBudget(food, '1000');
    await spend('600');
    for (let i = 0; i < 3; i++) {
      await ctx.get(`/api/budgets?year=${Y()}&month=${M()}`);
      await ctx.get('/api/dashboard');
    }
    expect(await notices()).toHaveLength(1);
  });

  it('spending that drops below a threshold and rises again in the same month is not a new crossing', async () => {
    await setBudget(food, '1000');
    const id = await spend('600'); // 25, 50
    expect((await ctx.del(`/api/expenses/${id}`)).status).toBe(204);
    await spend('300'); // 25 again: already recorded
    await spend('300'); // 50 again: already recorded
    expect(await thresholdsOf(`category:${food}`)).toEqual([25, 50]);
    expect(await notices()).toHaveLength(1);
  });

  it('an edit that raises spending crosses thresholds; one that lowers it notifies nothing', async () => {
    await setBudget(food, '1000');
    const id = await spend('100');
    expect(await alerts()).toEqual([]);
    expect((await ctx.patch(`/api/expenses/${id}`, { amount: '510' })).status).toBe(200);
    expect(await thresholdsOf(`category:${food}`)).toEqual([25, 50]);
    expect((await ctx.patch(`/api/expenses/${id}`, { amount: '10' })).status).toBe(200);
    expect(await thresholdsOf(`category:${food}`)).toEqual([25, 50]);
    // Moving the expense to another category moves the spending (the engine's own rule).
    await setBudget(fuel, '100');
    expect((await ctx.patch(`/api/expenses/${id}`, { categoryId: fuel })).status).toBe(200);
    expect(await thresholdsOf(`category:${fuel}`)).toEqual([]); // 10 of 100 = 10%
    expect((await ctx.patch(`/api/expenses/${id}`, { amount: '100' })).status).toBe(200);
    expect(await thresholdsOf(`category:${fuel}`)).toEqual([25, 50, 75, 100]);
  });

  it('concurrent requests record each threshold once', async () => {
    await setBudget(food, '1000');
    await Promise.all(Array.from({ length: 6 }, () => ctx.post('/api/expenses', { date: TODAY(), amount: '100', walletId: wallet, categoryId: food })));
    expect(await thresholdsOf(`category:${food}`)).toEqual([25, 50]);
    expect((await notices()).length).toBeLessThanOrEqual(2);
    expect(new Set((await notices()).map((n) => n.dedupe_key)).size).toBe((await notices()).length);
  });

  it('a new month starts afresh (the key includes the month)', async () => {
    await setBudget(food, '1000');
    await spend('300');
    // The same thresholds of an earlier month are recorded separately, never confused with this one.
    await ctx.rawDb.query(
      "INSERT INTO budget_threshold_alerts (user_id, period, scope_key, threshold, spent, budget) VALUES ($1, '2020-01', $2, 50, 600, 1000)",
      [ctx.user.id, `category:${food}`],
    );
    await spend('300');
    const mine = await alerts();
    expect(mine.filter((a) => a.period === TODAY().slice(0, 7)).map((a) => a.threshold)).toEqual([25, 50]);
    expect(mine.filter((a) => a.period === '2020-01').map((a) => a.threshold)).toEqual([50]);
  });
});

describe('budgets of the month', () => {
  it('the overall budget (two or more budgeted categories) has its own thresholds', async () => {
    await setBudget(food, '1000');
    await setBudget(fuel, '1000');
    await spend('600', food); // food 60%, overall 30%
    expect(await thresholdsOf('overall')).toEqual([25]);
    expect(await thresholdsOf(`category:${food}`)).toEqual([25, 50]);
    const overall = (await notices()).find((n) => n.metadata.scope === 'overall')!;
    expect(overall.title).toBe('الميزانية الإجمالية: 25%');
  });

  it('a month budget overrides the category default, as on the budget screen', async () => {
    expect((await ctx.put(`/api/budgets/${food}`, { year: Y(), month: M(), scope: 'default', amount: '10000' })).status).toBe(200);
    await spend('3000'); // 30% of the default
    expect(await thresholdsOf(`category:${food}`)).toEqual([25]);
    await setBudget(food, '4000'); // this month: 4000 → 75%
    await spend('0.01');
    expect(await thresholdsOf(`category:${food}`)).toEqual([25, 50, 75]);
  });

  it('expenses dated in another month do not count toward this month', async () => {
    await setBudget(food, '1000');
    await spend('900', food, '2025-06-15');
    expect(await alerts()).toEqual([]);
  });

  it('transfers between the user’s own wallets are not spending', async () => {
    await setBudget(food, '1000');
    const other = await createWallet(ctx, 'محفظة التوفير', '0.00', '2025-01-01');
    expect((await ctx.post('/api/transfers', { date: TODAY(), amount: '5000', fromWalletId: wallet, toWalletId: other })).status).toBe(201);
    expect(await alerts()).toEqual([]);
  });

  it('nothing here changes money', async () => {
    await setBudget(food, '1000');
    await spend('100');
    const before = await balanceOf(ctx, wallet);
    await spend('900');
    expect(await thresholdsOf(`category:${food}`)).toEqual([25, 50, 75, 100]);
    expect(await balanceOf(ctx, wallet)).toBe((Number(before) - 900).toFixed(2));
  });
});

describe('settings, language and accounts', () => {
  it('switching budget notices off still records thresholds (no replay later) but shows nothing', async () => {
    const prefs = (await ctx.get('/api/notifications/preferences')).body.data;
    const { channels: _c, ...p } = prefs;
    expect((await ctx.put('/api/notifications/preferences', { ...p, inAppBudget: false })).status).toBe(200);
    await setBudget(food, '1000');
    await spend('600');
    expect(await thresholdsOf(`category:${food}`)).toEqual([25, 50]);
    expect(await notices()).toEqual([]);
    expect((await ctx.put('/api/notifications/preferences', { ...p, inAppBudget: true })).status).toBe(200);
    await ctx.get('/api/budgets');
    expect(await notices()).toEqual([]); // turning it on again does not replay old crossings
  });

  it('notices are written in the account’s language', async () => {
    await ctx.rawDb.query("UPDATE settings SET language = 'en' WHERE user_id = $1", [ctx.user.id]);
    await setBudget(food, '1000');
    await spend('1000');
    const [n] = await notices();
    expect(n!.title).toBe('Budget “أكل”: 100%');
    expect(n!.message).toBe("You've reached or exceeded your budget limit. Spent EGP 1,000.00 of EGP 1,000.00.");
  });

  it('each account has its own budgets and thresholds', async () => {
    const b = await ctx.registerUser('budget.b@example.com', '01055500123');
    await setBudget(food, '1000');
    await spend('900');
    expect((await ctx.rawDb.query('SELECT count(*)::int AS n FROM budget_threshold_alerts WHERE user_id = $1', [b.id])).rows[0]).toEqual({ n: 0 });
    // B sees none of A's notices.
    const theirs = (await ctx.request('GET', '/api/notifications', undefined, b.cookie)).body.data.items as { type: string }[];
    expect(theirs.filter((n) => n.type === 'budget_threshold')).toEqual([]);
    expect((await notices()).length).toBeGreaterThan(0);
  });

  it('the app role can only add and read its own alerts', async () => {
    await setBudget(food, '1000');
    await spend('600');
    await expect(ctx.db.query('DELETE FROM budget_threshold_alerts')).rejects.toMatchObject({ code: '42501' });
    await expect(ctx.db.query('UPDATE budget_threshold_alerts SET threshold = 25')).rejects.toMatchObject({ code: '42501' });
  });
});
