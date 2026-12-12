import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readMemo, withReadMemo, withoutReadMemo } from '../src/lib/read-memo';
import { type TestContext, count, createTestContext } from './helpers';

describe('readMemo', () => {
  it('runs every call outside a memo', async () => {
    let runs = 0;
    const read = () => readMemo('k', async () => ++runs);
    expect([await read(), await read()]).toEqual([1, 2]);
  });

  it('runs a key once inside a memo, concurrent callers included', async () => {
    let runs = 0;
    const got = await withReadMemo(async () => {
      const read = () => readMemo('k', async () => ({ n: ++runs }));
      return [...(await Promise.all([read(), read()])), await read(), await readMemo('other', async () => ({ n: ++runs }))];
    });
    expect(got.map((g) => g.n)).toEqual([1, 1, 1, 2]);
  });

  it('gives every caller its own copy', async () => {
    await withReadMemo(async () => {
      const first = await readMemo('list', async () => ({ items: [1, 2] }));
      first.items.push(3);
      expect(await readMemo('list', async () => ({ items: [9] }))).toEqual({ items: [1, 2] });
    });
  });

  it('keeps no failed read', async () => {
    await withReadMemo(async () => {
      await expect(readMemo('k', async () => Promise.reject(new Error('down')))).rejects.toThrow('down');
      expect(await readMemo('k', async () => 'ok')).toBe('ok');
    });
  });

  it('a fresh memo per run, none inside withoutReadMemo', async () => {
    let runs = 0;
    const read = () => readMemo('k', async () => ++runs);
    expect(await withReadMemo(read)).toBe(1);
    expect(await withReadMemo(read)).toBe(2);
    expect(await withReadMemo(() => withoutReadMemo(async () => [await read(), await read()]))).toEqual([3, 4]);
  });
});

describe('read memo and review days in requests', () => {
  let ctx: TestContext;
  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(() => ctx.close());

  it('a GET never sees what an earlier request read', async () => {
    const before = await ctx.get('/api/associations');
    expect(before.status).toBe(200);
    const wallets = await ctx.get<{ data: { id: number }[] }>('/api/wallets');
    const created = await ctx.post('/api/associations', {
      name: 'جمعية الحي',
      startDate: '2026-01-01',
      installmentAmount: '1000',
      installmentsCount: 10,
      membersCount: 10,
      payoutOrder: 5,
      defaultWalletId: wallets.body.data[0]!.id,
    });
    expect(created.status).toBe(201);
    const after = await ctx.get<{ data: unknown[] }>('/api/associations');
    expect(after.body.data).toHaveLength((before.body as { data: unknown[] }).data.length + 1);
  });

  it('opening a review page again the same day does not evaluate the challenges again', async () => {
    const uid = ctx.user.id;
    const challenges = () => ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM user_challenges WHERE user_id = $1', [uid]).then((r) => r.rows[0]!.n);
    expect((await ctx.get('/api/debts')).status).toBe(200);
    expect(await count(ctx, 'gamification_activity')).toBeGreaterThan(0);
    expect(await challenges()).toBeGreaterThan(0);

    // Today's review day is recorded: the next view changes nothing, so it evaluates nothing.
    await ctx.rawDb.query('DELETE FROM user_challenges WHERE user_id = $1', [uid]);
    expect((await ctx.get('/api/debts')).status).toBe(200);
    expect(await challenges()).toBe(0);

    // A new day (no review recorded yet) is evaluated as before.
    await ctx.rawDb.query("DELETE FROM gamification_activity WHERE user_id = $1 AND day = current_date AND feature = 'debts_review'", [uid]);
    expect((await ctx.get('/api/debts')).status).toBe(200);
    expect(await challenges()).toBeGreaterThan(0);
  });
});
