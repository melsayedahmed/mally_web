import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import { TEST_PASSWORD, type TestContext, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

const state = async (cookie = ctx.user.cookie) => (await ctx.request('GET', '/api/onboarding', undefined, cookie)).body.data;
const put = (body: unknown, cookie = ctx.user.cookie) => ctx.request('PUT', '/api/onboarding', body, cookie);

describe('onboarding state', () => {
  it('a new account starts at step 1, not completed (the app sends it to /onboarding)', async () => {
    const session = (await ctx.get('/api/auth/session')).body.data;
    expect(session.user.onboarding).toEqual({ completed: false, step: 1 });
    expect(await state()).toMatchObject({ step: 1, completed: false, completedAt: null, tracking: [], initialPositionSaved: false });
  });

  it('progress is stored server-side and survives refresh, sign-out and a new sign-in', async () => {
    await put({ step: 2 });
    await put({ step: 3, profile: { fullName: 'محاب محمد', displayName: 'محاب', country: 'EG' } });
    await put({ step: 4, tracking: ['cash', 'gold', 'certificates'] });

    await ctx.request('POST', '/api/auth/logout', {}, ctx.user.cookie);
    const login = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: ctx.user.email, password: TEST_PASSWORD } });
    const cookie = String(login.headers['set-cookie']).split(';')[0]!;
    expect(login.json().data.user.onboarding).toEqual({ completed: false, step: 4 });
    expect(await state(cookie)).toMatchObject({
      step: 4,
      profile: { fullName: 'محاب محمد', displayName: 'محاب', country: 'EG' },
      tracking: ['cash', 'gold', 'certificates'],
    });
  });

  it('validates input', async () => {
    expect((await put({ step: 9 })).status).toBe(400);
    expect((await put({ step: 4, tracking: ['crypto'] })).status).toBe(400);
    expect((await put({ step: 3, profile: { fullName: 'x'.repeat(101), country: 'EG' } })).status).toBe(400);
  });

  it('completion is stored once; the wizard state is then frozen', async () => {
    const done = (await ctx.post('/api/onboarding/complete', {})).body.data;
    expect(done.completed).toBe(true);
    expect(done.step).toBe(6);
    const { rows } = await ctx.rawDb.query<{ at: Date | null }>('SELECT onboarding_completed_at AS at FROM users WHERE id = $1', [ctx.user.id]);
    expect(rows[0]!.at).toBeInstanceOf(Date);
    await put({ step: 2 });
    expect((await state()).step).toBe(6);
    expect((await ctx.get('/api/auth/session')).body.data.user.onboarding).toEqual({ completed: true, step: 6 });
  });
});

describe('starting balances', () => {
  const walletCount = async () => (await ctx.db.query<{ n: number }>('SELECT count(*)::int AS n FROM wallets')).rows[0]!.n;

  it('"skip for now" creates nothing', async () => {
    const before = await walletCount();
    await put({ step: 5, initialPositionSkipped: true });
    expect(await walletCount()).toBe(before);
    expect((await ctx.get('/api/gold')).body.data.transactions).toHaveLength(0);
    expect(await state()).toMatchObject({ initialPositionSkipped: true, initialPositionSaved: false });
  });

  it('entered values become real records owned by the user, created only once', async () => {
    const res = await ctx.post('/api/onboarding/initial-position', { cash: '1500', bank: '20000.50', goldGrams: '5', goldValue: '36685' });
    expect(res.status).toBe(200);
    expect(res.body.data.created).toEqual(['cash', 'bank', 'gold']);
    const wallets = (await ctx.get('/api/wallets')).body.data;
    const list = wallets.items ?? wallets;
    const cash = list.find((w: { name: string }) => w.name === 'كاش');
    const bank = list.find((w: { name: string }) => w.name === 'البنك');
    expect(cash.balance.balance).toBe('1500.00');
    expect(bank).toMatchObject({ type: 'bank' });
    expect(bank.balance.balance).toBe('20000.50');
    const gold = (await ctx.get('/api/gold')).body.data;
    expect(gold.transactions).toHaveLength(1);
    expect(gold.summary.totalGrams).toBe('5.000');
    const { rows } = await ctx.rawDb.query<{ user_id: number }>(`SELECT user_id FROM wallets WHERE name = 'البنك'`);
    expect(rows).toEqual([{ user_id: ctx.user.id }]);

    const again = await ctx.post('/api/onboarding/initial-position', { cash: '1' });
    expect(again.status).toBe(409);
    expect((await ctx.get('/api/gold')).body.data.transactions).toHaveLength(1);
  });

  it('gold needs both weight and value; amounts must be valid', async () => {
    expect((await ctx.post('/api/onboarding/initial-position', { goldGrams: '5' })).status).toBe(400);
    expect((await ctx.post('/api/onboarding/initial-position', { cash: '-5' })).status).toBe(400);
    expect((await state()).initialPositionSaved).toBe(false);
  });

  it('another user\'s onboarding is untouched', async () => {
    const other = await ctx.registerUser('other@example.com', testPhone());
    await put({ step: 4, tracking: ['gold'] });
    await ctx.post('/api/onboarding/initial-position', { cash: '100' });
    expect(await state(other.cookie)).toMatchObject({ step: 1, tracking: [], initialPositionSaved: false });
    const otherWallets = (await ctx.request('GET', '/api/wallets', undefined, other.cookie)).body.data;
    expect((otherWallets.items ?? otherWallets).find((w: { name: string }) => w.name === 'كاش').balance.balance).toBe('0.00');
  });
});

describe('existing accounts', () => {
  it('accounts that existed before onboarding are marked completed (never sent to the wizard)', async () => {
    const db = await openDatabase();
    await runMigrations(db, migrations.filter((m) => m.id < '0016'));
    await db.query(`INSERT INTO users (email, password_hash) VALUES ('old@example.com', 'x')`);
    await runMigrations(db);
    const { rows } = await db.query<{ step: number; done: boolean }>(
      `SELECT onboarding_step AS step, onboarding_completed_at IS NOT NULL AS done FROM users WHERE email = 'old@example.com'`,
    );
    expect(rows[0]).toEqual({ step: 6, done: true });
    await db.close();
  });
});
