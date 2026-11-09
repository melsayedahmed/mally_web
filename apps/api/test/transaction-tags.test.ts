/**
 * Transaction colour tags: the account's tags (create, rename, recolour,
 * delete, usage counts, names unique like every other name, suggested tags),
 * several tags on a record, filtering the income / expense lists by tags
 * together with the other filters (the count and totals follow), and that a
 * tag is only a label — records, categories, balances and totals never
 * change, and one account can never see or use another's tags or records.
 * Illustrative data only.
 */
import type { TagRef, TransactionTag } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, type TestUser, balanceOf, createTestContext, createWallet, idOf, testPhone } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(async () => {
  await ctx.close();
});

async function ok<T = any>(p: Promise<{ status: number; body: any }>): Promise<T> {
  const res = await p;
  if (res.status >= 300) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
  return res.body?.data as T;
}
const as = (u: TestUser) => ({
  get: (url: string) => ctx.request('GET', url, undefined, u.cookie),
  post: (url: string, body: unknown) => ctx.request('POST', url, body, u.cookie),
  put: (url: string, body: unknown) => ctx.request('PUT', url, body, u.cookie),
  del: (url: string) => ctx.request('DELETE', url, undefined, u.cookie),
});

const tagIdByName = (list: TransactionTag[], name: string) => list.find((t) => t.name === name)!.id;

async function scenario() {
  const food = await idOf(ctx, 'expense_categories', 'أكل');
  const salary = await idOf(ctx, 'income_sources', 'مرتب');
  const bank = await createWallet(ctx, 'بنك الوسوم', '10000.00', '2026-01-01');
  const cash = await createWallet(ctx, 'كاش الوسوم', '500.00', '2026-01-01');
  const e = async (date: string, amount: string, walletId = bank) => (await ok<{ id: number }>(ctx.post('/api/expenses', { date, amount, walletId, categoryId: food }))).id;
  const lunch = await e('2026-10-05', '120.00');
  const taxi = await e('2026-10-06', '80.00', cash);
  const laptop = await e('2026-10-20', '9000.00');
  const old = await e('2026-09-10', '50.00');
  const pay = (await ok<{ id: number }>(ctx.post('/api/income', { date: '2026-10-01', amount: '20000.00', walletId: bank, incomeSourceId: salary }))).id;
  let tags = await ok<TransactionTag[]>(ctx.post('/api/transaction-tags', { name: 'عمل', color: 'blue' }));
  tags = await ok<TransactionTag[]>(ctx.post('/api/transaction-tags', { name: 'قابل للاسترداد', color: 'amber' }));
  tags = await ok<TransactionTag[]>(ctx.post('/api/transaction-tags', { name: 'شخصي', color: 'violet' }));
  return { food, bank, cash, lunch, taxi, laptop, old, pay, work: tagIdByName(tags, 'عمل'), refund: tagIdByName(tags, 'قابل للاسترداد'), personal: tagIdByName(tags, 'شخصي') };
}

describe('the account’s tags', () => {
  it('create, rename, recolour and delete; listed by name with their usage', async () => {
    let tags = await ok<TransactionTag[]>(ctx.post('/api/transaction-tags', { name: '  عائلة ', color: 'pink' }));
    expect(tags).toEqual([expect.objectContaining({ name: 'عائلة', color: 'pink', usageCount: 0, incomeCount: 0, expenseCount: 0 })]);
    const id = tags[0]!.id;
    tags = await ok<TransactionTag[]>(ctx.put(`/api/transaction-tags/${id}`, { name: 'العائلة', color: 'teal' }));
    expect(tags[0]).toMatchObject({ id, name: 'العائلة', color: 'teal' });
    expect(await ok(ctx.del(`/api/transaction-tags/${id}`))).toEqual([]);
    expect((await ctx.del(`/api/transaction-tags/${id}`)).status).toBe(404);
  });

  it('names are unique per account, compared like every other name; colours only from the palette', async () => {
    await ok(ctx.post('/api/transaction-tags', { name: 'Work', color: 'blue' }));
    const dup = await ctx.post('/api/transaction-tags', { name: '  work ', color: 'red' });
    expect(dup.status).toBe(409);
    expect(JSON.stringify(dup.body)).toContain('يوجد وسم بنفس الاسم');
    expect((await ctx.post('/api/transaction-tags', { name: 'x', color: '#ff0000' })).status).toBe(400);
    expect((await ctx.post('/api/transaction-tags', { name: '', color: 'red' })).status).toBe(400);
    expect((await ctx.post('/api/transaction-tags', { name: 'ن'.repeat(31), color: 'red' })).status).toBe(400);
  });

  it('suggested tags: added once, never duplicating a name the account already has', async () => {
    await ok(ctx.post('/api/transaction-tags', { name: 'عمل', color: 'green' }));
    const tags = await ok<TransactionTag[]>(ctx.post('/api/transaction-tags/suggested', {}));
    expect(tags.map((t) => t.name).sort()).toEqual(['أساسي', 'شخصي', 'عائلة', 'عمل', 'قابل للاسترداد', 'مناسبة'].sort());
    expect(tags.find((t) => t.name === 'عمل')!.color).toBe('green'); // the user's own one is kept
    expect(await ok<TransactionTag[]>(ctx.post('/api/transaction-tags/suggested', {}))).toHaveLength(6);
    // In English, for an English-speaking user: the user's own text afterwards.
    const b = as(await ctx.registerUser('b.suggest@example.com', testPhone()));
    const en = (await b.post('/api/transaction-tags/suggested', { language: 'en' })).body.data as TransactionTag[];
    expect(en.map((t) => t.name).sort()).toEqual(['Essential', 'Family', 'Occasion', 'Personal', 'Reimbursable', 'Work']);
    expect((await ctx.post('/api/transaction-tags/suggested', { language: 'fr' })).status).toBe(400);
  });
});

describe('tags on records', () => {
  it('several tags on an existing record and on a new one; shown on the record and counted on the tag', async () => {
    const s = await scenario();
    const set = await ok<TagRef[]>(ctx.put(`/api/expenses/${s.lunch}/tags`, { tagIds: [s.work, s.refund] }));
    expect(set.map((t) => t.name)).toEqual(['عمل', 'قابل للاسترداد'].sort((a, b) => a.localeCompare(b, 'ar')));
    const fresh = (await ok<{ id: number }>(ctx.post('/api/expenses', { date: '2026-10-25', amount: '35.00', walletId: s.cash, categoryId: s.food }))).id;
    await ok(ctx.put(`/api/expenses/${fresh}/tags`, { tagIds: [s.work] }));
    await ok(ctx.put(`/api/income/${s.pay}/tags`, { tagIds: [s.work] }));
    const one = await ok<{ tags: TagRef[] }>(ctx.get(`/api/expenses/${s.lunch}`));
    expect(one.tags.map((t) => t.id).sort()).toEqual([s.work, s.refund].sort());
    expect((await ok<{ tags: TagRef[] }>(ctx.get(`/api/income/${s.pay}`))).tags).toEqual([{ id: s.work, name: 'عمل', color: 'blue' }]);
    const tags = await ok<TransactionTag[]>(ctx.get('/api/transaction-tags'));
    expect(tags.find((t) => t.id === s.work)).toMatchObject({ expenseCount: 2, incomeCount: 1, usageCount: 3 });
  });

  it('removing a tag from a record, or deleting the tag, leaves the record exactly as it was', async () => {
    const s = await scenario();
    const before = await ok(ctx.get(`/api/expenses/${s.lunch}`));
    await ok(ctx.put(`/api/expenses/${s.lunch}/tags`, { tagIds: [s.work, s.refund] }));
    await ok(ctx.put(`/api/expenses/${s.lunch}/tags`, { tagIds: [s.work] }));
    expect((await ok<{ tags: TagRef[] }>(ctx.get(`/api/expenses/${s.lunch}`))).tags.map((t) => t.id)).toEqual([s.work]);
    await ok(ctx.del(`/api/transaction-tags/${s.work}`));
    const after = await ok<Record<string, unknown>>(ctx.get(`/api/expenses/${s.lunch}`));
    expect(after.tags).toEqual([]);
    const { tags: _a, updatedAt: _b, ...rest } = after;
    const { tags: _c, updatedAt: _d, ...was } = before as Record<string, unknown>;
    expect(rest).toEqual(was);
    expect(after.updatedAt).toBe((before as Record<string, unknown>).updatedAt); // the record row was never written
  });

  it('editing a record keeps its tags; deleting a record removes only its links', async () => {
    const s = await scenario();
    await ok(ctx.put(`/api/expenses/${s.lunch}/tags`, { tagIds: [s.work] }));
    await ok(ctx.patch(`/api/expenses/${s.lunch}`, { amount: '130.00' }));
    expect((await ok<{ tags: TagRef[] }>(ctx.get(`/api/expenses/${s.lunch}`))).tags.map((t) => t.id)).toEqual([s.work]);
    expect((await ctx.del(`/api/expenses/${s.lunch}`)).status).toBe(204);
    expect((await ok<TransactionTag[]>(ctx.get('/api/transaction-tags'))).find((t) => t.id === s.work)!.usageCount).toBe(0);
  });

  it('at most 10 tags on a record; unknown tags and records are refused', async () => {
    const s = await scenario();
    const ids: number[] = [];
    for (let i = 0; i < 11; i++) ids.push(tagIdByName(await ok(ctx.post('/api/transaction-tags', { name: `وسم ${i}`, color: 'slate' })), `وسم ${i}`));
    expect((await ctx.put(`/api/expenses/${s.lunch}/tags`, { tagIds: ids })).status).toBe(400);
    expect((await ctx.put(`/api/expenses/${s.lunch}/tags`, { tagIds: [999999] })).status).toBe(422);
    expect((await ctx.put('/api/expenses/999999/tags', { tagIds: [s.work] })).status).toBe(404);
  });
});

describe('filtering by tags', () => {
  it('one tag, several tags (any of them), and with the date, wallet and category filters; the count and totals follow', async () => {
    const s = await scenario();
    await ok(ctx.put(`/api/expenses/${s.lunch}/tags`, { tagIds: [s.work, s.refund] }));
    await ok(ctx.put(`/api/expenses/${s.taxi}/tags`, { tagIds: [s.work] }));
    await ok(ctx.put(`/api/expenses/${s.laptop}/tags`, { tagIds: [s.personal] }));
    await ok(ctx.put(`/api/expenses/${s.old}/tags`, { tagIds: [s.work] }));
    const list = async (q: string) => ok<{ items: { id: number }[]; total: number; totals: { currency: string; amount: string; count: number }[] }>(ctx.get(`/api/expenses?${q}`));

    const work = await list(`from=2026-10-01&to=2026-10-31&tagIds=${s.work}`);
    expect(work.items.map((x) => x.id).sort()).toEqual([s.lunch, s.taxi].sort());
    expect(work.total).toBe(2);
    expect(work.totals).toEqual([{ currency: 'EGP', amount: '200.00', count: 2 }]);

    const either = await list(`from=2026-10-01&to=2026-10-31&tagIds=${s.refund},${s.personal}`);
    expect(either.items.map((x) => x.id).sort()).toEqual([s.lunch, s.laptop].sort());
    expect(either.totals[0]!.amount).toBe('9120.00');

    expect((await list(`from=2026-10-01&to=2026-10-31&tagIds=${s.work}&walletId=${s.cash}`)).items.map((x) => x.id)).toEqual([s.taxi]);
    expect((await list(`year=2026&tagIds=${s.work}&categoryId=${s.food}`)).total).toBe(3); // includes September's
    expect((await list(`from=2026-10-01&to=2026-10-31&tagIds=${s.work}&search=9000`)).total).toBe(0);
    // No tags filter (or only junk in it): every record.
    expect((await list('from=2026-10-01&to=2026-10-31')).total).toBe(3);
    expect((await list('from=2026-10-01&to=2026-10-31&tagIds=abc,,-1')).total).toBe(3);

    await ok(ctx.put(`/api/income/${s.pay}/tags`, { tagIds: [s.personal] }));
    const income = await ok<{ total: number }>(ctx.get(`/api/income?year=2026&tagIds=${s.personal}`));
    expect(income.total).toBe(1);
  });
});

describe('a label only', () => {
  it('balances, the monthly summary and the records are unchanged by tagging', async () => {
    const s = await scenario();
    const snapshot = async () => [
      await balanceOf(ctx, s.bank),
      await balanceOf(ctx, s.cash),
      JSON.stringify(await ok(ctx.get('/api/expenses/summary?year=2026&month=10'))),
      JSON.stringify(await ok(ctx.get('/api/income/summary?year=2026&month=10'))),
      JSON.stringify((await ctx.rawDb.query('SELECT id, amount, category_id, wallet_id, date, updated_at FROM expense_transactions ORDER BY id')).rows),
      JSON.stringify((await ctx.rawDb.query('SELECT coalesce(sum(xp), 0) AS xp FROM xp_transactions')).rows),
    ];
    const before = await snapshot();
    await ok(ctx.put(`/api/expenses/${s.lunch}/tags`, { tagIds: [s.work, s.refund, s.personal] }));
    await ok(ctx.put(`/api/income/${s.pay}/tags`, { tagIds: [s.work] }));
    await ok(ctx.put(`/api/transaction-tags/${s.work}`, { name: 'شغل', color: 'red' }));
    await ok(ctx.del(`/api/transaction-tags/${s.refund}`));
    expect(await snapshot()).toEqual(before);
  });
});

describe('isolation', () => {
  it('another account never sees, changes or uses this account’s tags or records', async () => {
    const s = await scenario();
    await ok(ctx.put(`/api/expenses/${s.lunch}/tags`, { tagIds: [s.work] }));
    const b = as(await ctx.registerUser('b.tags@example.com', testPhone()));
    expect((await b.get('/api/transaction-tags')).body.data).toEqual([]);
    expect((await b.put(`/api/transaction-tags/${s.work}`, { name: 'مسروق', color: 'red' })).status).toBe(404);
    expect((await b.del(`/api/transaction-tags/${s.work}`)).status).toBe(404);
    // B can't tag A's record, even with its own tag…
    const bTag = ((await b.post('/api/transaction-tags', { name: 'عمل', color: 'blue' })).body.data as TransactionTag[])[0]!.id; // same name: fine, it's B's own
    expect((await b.put(`/api/expenses/${s.lunch}/tags`, { tagIds: [bTag] })).status).toBe(404);
    // …nor put A's tag on its own record.
    const bWallet = (await b.post('/api/wallets', { name: 'محفظة ب', type: 'cash', openingBalance: '10.00', openingDate: '2026-01-01' })).body.data.id as number;
    const cats = (await b.get('/api/categories')).body.data;
    const bCat = ((cats.items ?? cats) as { id: number }[])[0]!.id;
    const bExp = (await b.post('/api/expenses', { date: '2026-10-05', amount: '1.00', walletId: bWallet, categoryId: bCat })).body.data.id as number;
    expect((await b.put(`/api/expenses/${bExp}/tags`, { tagIds: [s.work] })).status).toBe(422);
    // Filtering by A's tag finds nothing of A's for B.
    expect((await b.get(`/api/expenses?year=2026&tagIds=${s.work}`)).body.data.total).toBe(0);
    // A's tag and link are untouched.
    expect((await ok<TransactionTag[]>(ctx.get('/api/transaction-tags'))).find((t) => t.id === s.work)).toMatchObject({ name: 'عمل', usageCount: 1 });
  });
});
