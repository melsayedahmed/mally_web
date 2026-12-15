/**
 * «عم فلوس»: a short comment on each expense, a few minutes after it is recorded, written by rules (no AI) from the
 * expense and the month. Off by default; one comment per expense at most; never for the past, an import, a deleted
 * expense or a late turn; a daily cap; nothing financial changes. Illustrative numbers.
 */
import { UNCLE_MONEY_DAILY_CAP, today } from '@pfm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { runUncleMoney } from '../src/services/uncle-money.service';
import { type TestContext, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let opened = false;
afterEach(async () => {
  if (opened) await ctx.close();
  opened = false;
});

const ok = async <T = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<T> => {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body?.data as T;
};

let wallet: number;
let food: number;
async function open() {
  ctx = await createTestContext();
  opened = true;
  wallet = await createWallet(ctx, 'الكاش', '10000.00', '2024-01-01');
  food = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
}
const turnOn = async (tone = 'ruthless') => {
  await ok(ctx.put('/api/uncle-money', { enabled: true, tone }));
  // Turned on an hour ago, so the expenses below come after it.
  await ctx.rawDb.query(`UPDATE uncle_money_settings SET enabled_at = now() - interval '1 hour'`);
};
const expense = async (amount = '350', minutesAgo = 4) => {
  const e = await ok<{ id: number }>(ctx.post('/api/expenses', { date: today(), amount, walletId: wallet, categoryId: food, description: 'دليفري' }), 201);
  await ctx.rawDb.query(`UPDATE expense_transactions SET created_at = now() - make_interval(mins => $2) WHERE id = $1`, [e.id, minutesAgo]);
  return e.id;
};
const run = () => runUncleMoney({ db: ctx.rawDb, fcm: null, vapid: null, timezone: 'Africa/Cairo' });
const comments = async () => (await ctx.rawDb.query<{ expense_id: number; status: string; reason: string | null }>('SELECT expense_id, status, reason FROM uncle_money_comments ORDER BY id')).rows;
const notes = async () => (await ctx.get('/api/notifications')).body.data.items.filter((n: { type: string }) => n.type === 'uncle_money');

describe('uncle money: settings', () => {
  it('off by default; on and off with a tone; unknown tones are refused', async () => {
    await open();
    expect(await ok(ctx.get('/api/uncle-money'))).toEqual({ enabled: false, tone: 'honest', delayMinutes: 3, dailyCap: UNCLE_MONEY_DAILY_CAP, sentToday: 0 });
    expect(await ok(ctx.put('/api/uncle-money', { tone: 'gentle' }))).toMatchObject({ enabled: false, tone: 'gentle' });
    expect(await ok(ctx.put('/api/uncle-money', { enabled: true }))).toMatchObject({ enabled: true, tone: 'gentle' });
    expect((await ctx.put('/api/uncle-money', { tone: 'savage' })).status).toBe(400);
  });
});

describe('uncle money: the comment', () => {
  it('3 minutes after the expense: one notification in the chosen tone, with the real figures; never twice', async () => {
    await open();
    await turnOn('ruthless');
    const id = await expense('350');
    const young = await expense('20', 1); // its turn hasn't come yet
    const balance = (await ctx.get('/api/wallets')).body.data[0].balance.balance;

    expect(await run()).toEqual({ sent: 1, skipped: 0 });
    const [n] = await notes();
    expect(n).toMatchObject({ title: 'عم فلوس', category: 'financial' });
    expect(n.message).toMatch(/350 ج\.م|أكل/);
    expect(await comments()).toEqual([{ expense_id: id, status: 'sent', reason: null }]);
    expect((await ok(ctx.get('/api/uncle-money'))).sentToday).toBe(1);

    // Again: nothing new; the young one waits for its turn.
    expect(await run()).toEqual({ sent: 0, skipped: 0 });
    await ctx.rawDb.query(`UPDATE expense_transactions SET created_at = now() - interval '3 minutes 5 seconds' WHERE id = $1`, [young]);
    expect(await run()).toEqual({ sent: 1, skipped: 0 });
    expect(await notes()).toHaveLength(2);
    // Nothing financial changed.
    expect((await ctx.get('/api/wallets')).body.data[0].balance.balance).toBe(balance);
  });

  it('over the category budget: says so with the figures', async () => {
    await open();
    // A 300 budget for «أكل» this month; the 350 expense goes 50 over it.
    await ctx.rawDb.query(`INSERT INTO budgets (user_id, year, month, category_id, amount) SELECT user_id, $1, $2, $3, 300 FROM wallets WHERE id = $4`, [Number(today().slice(0, 4)), Number(today().slice(5, 7)), food, wallet]);
    await turnOn('honest');
    await expense('350');
    await run();
    const [n] = await notes();
    expect(n.message).toContain('«أكل»');
    expect(n.message).toMatch(/50 ج\.م|300 ج\.م|350 ج\.م/);
  });

  it('never for the past, a deleted expense, a late turn or an import; off means off', async () => {
    await open();
    const before = await expense('100', 120); // recorded before it was turned on
    await turnOn();
    await ctx.rawDb.query(`UPDATE expense_transactions SET created_at = now() - interval '2 hours' WHERE id = $1`, [before]);
    const gone = await expense('50');
    expect((await ctx.del(`/api/expenses/${gone}`)).status).toBe(204);
    const late = await expense('60', 45); // the server was down at its turn
    expect(await run()).toEqual({ sent: 0, skipped: 0 });
    expect(await comments()).toEqual([{ expense_id: late, status: 'skipped', reason: 'stale' }]);

    // An import: many expenses in the same minute.
    for (let i = 0; i < 6; i++) await expense(String(10 + i));
    expect(await run()).toEqual({ sent: 0, skipped: 6 });

    await ok(ctx.put('/api/uncle-money', { enabled: false }));
    await expense('70');
    expect(await run()).toEqual({ sent: 0, skipped: 0 });
    expect(await notes()).toHaveLength(0);
  });

  it('the daily cap stops it', async () => {
    await open();
    await turnOn();
    const { rows } = await ctx.rawDb.query<{ user_id: number }>('SELECT user_id FROM wallets WHERE id = $1', [wallet]);
    for (let i = 0; i < UNCLE_MONEY_DAILY_CAP; i++) {
      await ctx.rawDb.query(`INSERT INTO uncle_money_comments (user_id, expense_id, status) VALUES ($1, $2, 'sent')`, [rows[0]!.user_id, 900000 + i]);
    }
    const b = await expense('90');
    expect(await run()).toEqual({ sent: 0, skipped: 1 });
    expect((await comments()).find((c) => c.expense_id === b)).toMatchObject({ status: 'skipped', reason: 'daily_cap' });
    expect(await notes()).toHaveLength(0);
  });
});
