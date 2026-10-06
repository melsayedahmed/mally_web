/**
 * Recurring transactions: creation and validation, idempotent server-side
 * generation, month-end schedules, catch-up of missed runs, confirm-first
 * schedules, failures, pause/resume/end, isolation between accounts and
 * gamification anti-farming.
 */
import { addMonths, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runAsTenant } from '../src/db/tenant';
import * as recurring from '../src/services/recurring.service';
import { TEST_CRON_SECRET, type TestContext, type TestUser, createTestContext, createWallet, idOf, testPhone } from './helpers';

let ctx: TestContext;
let wallet: number;
let wallet2: number;
let food: number;
let salary: number;
const TODAY = today();
const daysAgo = (n: number) => {
  const d = new Date(`${TODAY}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

beforeEach(async () => {
  ctx = await createTestContext();
  wallet = await createWallet(ctx, 'محفظة متكررة', '10000.00', '2024-01-01');
  wallet2 = await createWallet(ctx, 'حساب ادخار', '0.00', '2024-01-01');
  food = await idOf(ctx, 'expense_categories', 'أكل');
  salary = await idOf(ctx, 'income_sources', 'مرتب');
});
afterEach(async () => ctx.close());

const expenseRule = (extra: Record<string, unknown> = {}) => ({
  kind: 'expense',
  name: 'اشتراك النادي',
  amount: '250.00',
  walletId: wallet,
  categoryId: food,
  frequency: 'monthly',
  startDate: addMonths(TODAY, 1),
  ...extra,
});

/** Create a rule through the API, then move its schedule into the past (simulates missed runs). */
async function backdatedRule(startDate: string, extra: Record<string, unknown> = {}): Promise<number> {
  const res = await ctx.post('/api/recurring-transactions', expenseRule(extra));
  expect(res.status).toBe(201);
  await ctx.rawDb.query('UPDATE recurring_transactions SET start_date = $2, next_date = $2, next_index = 0 WHERE id = $1', [res.body.data.id, startDate]);
  return res.body.data.id as number;
}

const process = (on: string = TODAY, user: TestUser = ctx.user) => recurring.processDueForUser(ctx.rawDb, user.id, on);
const generated = async (ruleId: number) =>
  (
    await ctx.rawDb.query<{ date: string; amount: string; description: string; user_id: number }>(
      `SELECT e.date::text AS date, e.amount::text AS amount, e.description, e.user_id
         FROM recurring_occurrences o JOIN expense_transactions e ON e.id = o.transaction_id AND e.user_id = o.user_id
        WHERE o.recurring_id = $1 ORDER BY e.date`,
      [ruleId],
    )
  ).rows;

describe('creating schedules', () => {
  it('creates an expense schedule; one starting today records its first occurrence immediately', async () => {
    const res = await ctx.post('/api/recurring-transactions', expenseRule({ startDate: TODAY }));
    expect(res.status).toBe(201);
    const rule = res.body.data;
    expect(rule).toMatchObject({ kind: 'expense', status: 'active', occurrencesDone: 1, nextDate: addMonths(TODAY, 1), walletName: 'محفظة متكررة', categoryName: 'أكل' });
    expect(rule.occurrences).toHaveLength(1);
    expect(rule.occurrences[0]).toMatchObject({ date: TODAY, status: 'created' });
    const expense = await ctx.get(`/api/expenses/${rule.occurrences[0].transactionId}`);
    expect(expense.body.data).toMatchObject({ amount: '250.00', date: TODAY, description: 'اشتراك النادي', walletId: wallet, categoryId: food });
    expect(rule.upcoming[0]).toBe(addMonths(TODAY, 1));
  });

  it('creates income and transfer schedules', async () => {
    const income = await ctx.post('/api/recurring-transactions', { kind: 'income', name: 'المرتب', amount: '15000', walletId: wallet2, incomeSourceId: salary, frequency: 'monthly', startDate: TODAY });
    expect(income.status).toBe(201);
    expect((await ctx.get(`/api/income/${income.body.data.occurrences[0].transactionId}`)).body.data).toMatchObject({ amount: '15000.00', incomeSourceId: salary });
    const transfer = await ctx.post('/api/recurring-transactions', { kind: 'transfer', name: 'ادخار', amount: '1000', walletId: wallet2, toWalletId: wallet, frequency: 'weekly', startDate: TODAY });
    expect(transfer.status).toBe(201);
    expect((await ctx.get(`/api/transfers/${transfer.body.data.occurrences[0].transactionId}`)).body.data).toMatchObject({ amount: '1000.00', fromWalletId: wallet2, toWalletId: wallet });
  });

  it('rejects past start dates, missing or foreign references and unusable records', async () => {
    expect((await ctx.post('/api/recurring-transactions', expenseRule({ startDate: daysAgo(1) }))).status).toBe(422);
    expect((await ctx.post('/api/recurring-transactions', expenseRule({ startDate: addMonths(TODAY, 30) }))).status).toBe(422);
    expect((await ctx.post('/api/recurring-transactions', expenseRule({ categoryId: undefined }))).status).toBe(400);
    expect((await ctx.post('/api/recurring-transactions', { ...expenseRule(), kind: 'transfer', toWalletId: wallet })).status).toBe(400);
    expect((await ctx.post('/api/recurring-transactions', expenseRule({ walletId: 999999 }))).status).toBe(422);

    const b = await ctx.registerUser('b@example.com', testPhone());
    const bWallet = (await ctx.request('POST', '/api/wallets', { name: 'B', type: 'cash', openingBalance: '0.00', openingDate: '2024-01-01' }, b.cookie)).body.data.id;
    expect((await ctx.post('/api/recurring-transactions', expenseRule({ walletId: bWallet }))).status).toBe(422);
    expect((await ctx.post('/api/recurring-transactions', { ...expenseRule(), kind: 'transfer', toWalletId: bWallet })).status).toBe(422);

    await ctx.patch(`/api/wallets/${wallet2}`, { status: 'archived' });
    expect((await ctx.post('/api/recurring-transactions', expenseRule({ walletId: wallet2 }))).status).toBe(422);
    expect(await ctx.rawDb.query('SELECT 1 FROM recurring_transactions').then((r) => r.rows.length)).toBe(0);
  });

  it('a client cannot set the owner, status or position of a schedule', async () => {
    const b = await ctx.registerUser('b@example.com', testPhone());
    const res = await ctx.post('/api/recurring-transactions', expenseRule({ userId: b.id, user_id: b.id, status: 'ended', nextIndex: 50 }));
    expect(res.status).toBe(201);
    const { rows } = await ctx.rawDb.query<{ user_id: number; status: string; next_index: number }>('SELECT user_id, status, next_index FROM recurring_transactions');
    expect(rows[0]).toEqual({ user_id: ctx.user.id, status: 'active', next_index: 0 });
  });

  it('limits the number of schedules per account', async () => {
    const values = Array.from({ length: 100 }, (_, i) => `(${ctx.user.id}, 'expense', 'r${i}', 1, ${wallet}, ${food}, 'monthly', '${addMonths(TODAY, 1)}', '${addMonths(TODAY, 1)}')`).join(',');
    await ctx.rawDb.query(`INSERT INTO recurring_transactions (user_id, kind, name, amount, wallet_id, category_id, frequency, start_date, next_date) VALUES ${values}`);
    expect((await ctx.post('/api/recurring-transactions', expenseRule())).status).toBe(422);
  });
});

describe('generation', () => {
  it('month-end schedule: Jan 31 → Feb 28 → Mar 31 → Apr 30', async () => {
    const id = await backdatedRule('2026-01-31');
    const run = await process('2026-05-15');
    expect(run.created).toBe(4);
    expect((await generated(id)).map((e) => e.date)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
    const { rows } = await ctx.rawDb.query<{ next_date: string; next_index: number }>('SELECT next_date::text AS next_date, next_index FROM recurring_transactions WHERE id = $1', [id]);
    expect(rows[0]).toEqual({ next_date: '2026-05-31', next_index: 4 });
  });

  it('is idempotent: repeated and concurrent runs never create an occurrence twice', async () => {
    const id = await backdatedRule(daysAgo(5), { frequency: 'daily' });
    const [a, b] = await Promise.all([process(), process()]);
    expect(a.created + b.created).toBe(6);
    expect((await process()).created).toBe(0);
    expect(await generated(id)).toHaveLength(6);
    // The daily job and a sign-in on the same day add nothing either.
    const cron = await ctx.app.inject({ method: 'GET', url: '/api/internal/daily-jobs', headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } });
    expect(cron.statusCode).toBe(200);
    expect(cron.json().data.recurring.created).toBe(0);
    expect(await generated(id)).toHaveLength(6);
  });

  it('a deleted generated transaction is not recreated', async () => {
    const id = await backdatedRule(daysAgo(2), { frequency: 'daily' });
    await process();
    const first = (await ctx.rawDb.query<{ transaction_id: number }>('SELECT transaction_id FROM recurring_occurrences WHERE recurring_id = $1 ORDER BY occurrence_date LIMIT 1', [id])).rows[0]!;
    expect((await ctx.del(`/api/expenses/${first.transaction_id}`)).status).toBe(204);
    await process();
    expect(await generated(id)).toHaveLength(2);
  });

  it('catches up missed runs in bounded batches', async () => {
    const id = await backdatedRule(daysAgo(100), { frequency: 'daily' });
    expect((await process()).created).toBe(62);
    expect((await process()).created).toBe(39);
    expect((await process()).created).toBe(0);
    const rows = await generated(id);
    expect(rows).toHaveLength(101);
    expect(rows.at(-1)!.date).toBe(TODAY);
  });

  it('stops after the maximum number of occurrences or the end date', async () => {
    const counted = await backdatedRule(daysAgo(10), { frequency: 'daily', maxOccurrences: 3 });
    const dated = await backdatedRule(daysAgo(10), { frequency: 'daily' });
    await ctx.rawDb.query('UPDATE recurring_transactions SET end_date = $2 WHERE id = $1', [dated, daysAgo(8)]);
    await process();
    expect(await generated(counted)).toHaveLength(3);
    expect(await generated(dated)).toHaveLength(3);
    const { rows } = await ctx.rawDb.query<{ status: string; next_date: string | null }>('SELECT status, next_date FROM recurring_transactions ORDER BY id');
    expect(rows).toEqual([
      { status: 'ended', next_date: null },
      { status: 'ended', next_date: null },
    ]);
  });

  it('the daily job processes every account, each into its own records, and notifies', async () => {
    const b = await ctx.registerUser('b@example.com', testPhone());
    const bWallet = (await ctx.request('POST', '/api/wallets', { name: 'B', type: 'cash', openingBalance: '0.00', openingDate: '2024-01-01' }, b.cookie)).body.data.id;
    const bFood = (await ctx.rawDb.query<{ id: number }>(`SELECT id FROM expense_categories WHERE user_id = $1 AND name = 'أكل'`, [b.id])).rows[0]!.id;
    const bRule = await ctx.request('POST', '/api/recurring-transactions', { ...expenseRule(), walletId: bWallet, categoryId: bFood }, b.cookie);
    expect(bRule.status).toBe(201);
    const aRule = await backdatedRule(daysAgo(1), { frequency: 'daily' });
    await ctx.rawDb.query('UPDATE recurring_transactions SET start_date = $2, next_date = $2 WHERE id = $1', [bRule.body.data.id, daysAgo(2)]);
    await ctx.rawDb.query(`UPDATE recurring_transactions SET frequency = 'daily' WHERE id = $1`, [bRule.body.data.id]);

    const cron = await ctx.app.inject({ method: 'GET', url: '/api/internal/daily-jobs', headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } });
    expect(cron.json().data.recurring).toMatchObject({ created: 5, users: 2 });
    expect((await generated(aRule)).every((e) => e.user_id === ctx.user.id)).toBe(true);
    expect((await generated(bRule.body.data.id)).every((e) => e.user_id === b.id)).toBe(true);
    const notes = await ctx.rawDb.query<{ user_id: number; type: string }>(`SELECT user_id, type FROM notifications WHERE type LIKE 'recurring_%' ORDER BY user_id`);
    expect(notes.rows).toEqual([
      { user_id: ctx.user.id, type: 'recurring_created' },
      { user_id: b.id, type: 'recurring_created' },
    ]);
  });

  it('signing in brings the account’s schedules up to date', async () => {
    const id = await backdatedRule(daysAgo(3), { frequency: 'daily' });
    const res = await ctx.request('POST', '/api/auth/login', { email: ctx.user.email, password: 'test-password-1' });
    expect(res.status).toBe(200);
    expect(await generated(id)).toHaveLength(4);
  });
});

describe('confirm-first schedules', () => {
  it('due occurrences wait for confirmation, then are recorded on their own date or skipped', async () => {
    const id = await backdatedRule(daysAgo(2), { frequency: 'daily', autoCreate: false });
    const run = await process();
    expect(run).toMatchObject({ created: 0, pending: 3 });
    expect(await generated(id)).toHaveLength(0);
    const note = await ctx.rawDb.query<{ type: string }>(`SELECT type FROM notifications WHERE type = 'recurring_due'`);
    expect(note.rows).toHaveLength(1);

    const detail = (await ctx.get(`/api/recurring-transactions/${id}`)).body.data;
    expect(detail.pendingCount).toBe(3);
    const [newest, middle, oldest] = detail.occurrences;
    const confirmed = await ctx.post(`/api/recurring-transactions/occurrences/${oldest.id}/confirm`, {});
    expect(confirmed.status).toBe(200);
    expect((await generated(id)).map((e) => e.date)).toEqual([daysAgo(2)]);
    expect((await ctx.post(`/api/recurring-transactions/occurrences/${oldest.id}/confirm`, {})).status).toBe(422);
    expect((await ctx.post(`/api/recurring-transactions/occurrences/${middle.id}/skip`, {})).status).toBe(200);
    expect((await ctx.post(`/api/recurring-transactions/occurrences/${middle.id}/confirm`, {})).status).toBe(422);
    const after = (await ctx.get(`/api/recurring-transactions/${id}`)).body.data;
    expect(after.pendingCount).toBe(1);
    expect(after.occurrences.find((o: { id: number }) => o.id === newest.id).status).toBe('pending');
  });
});

describe('failures', () => {
  it('a deactivated wallet: the occurrence fails, the schedule pauses, the user is told; nothing is created', async () => {
    const id = await backdatedRule(daysAgo(1), { frequency: 'daily' });
    await ctx.patch(`/api/wallets/${wallet}`, { status: 'inactive' });
    const run = await process();
    expect(run).toMatchObject({ created: 0, failed: 1 });
    expect(await generated(id)).toHaveLength(0);
    const rule = (await ctx.get(`/api/recurring-transactions/${id}`)).body.data;
    expect(rule.status).toBe('paused');
    expect(rule.lastError).toContain('موقوف');
    expect(rule.occurrences[0]).toMatchObject({ status: 'failed', date: daysAgo(1) });
    expect((await ctx.rawDb.query(`SELECT 1 FROM notifications WHERE type = 'recurring_failed'`)).rows).toHaveLength(1);

    // Resuming needs a usable wallet; after fixing it, the failed occurrence can still be recorded.
    expect((await ctx.post(`/api/recurring-transactions/${id}/resume`, {})).status).toBe(422);
    await ctx.patch(`/api/wallets/${wallet}`, { status: 'active' });
    const resumed = await ctx.post(`/api/recurring-transactions/${id}/resume`, {});
    expect(resumed.status).toBe(200);
    expect(resumed.body.data.status).toBe('active');
    expect((await ctx.post(`/api/recurring-transactions/occurrences/${rule.occurrences[0].id}/confirm`, {})).status).toBe(200);
    expect((await generated(id)).map((e) => e.date)).toEqual([daysAgo(1), TODAY]);
  });
});

describe('pause, resume, edit, skip, end, delete', () => {
  it('a paused period is not caught up when resuming', async () => {
    const id = await backdatedRule(daysAgo(10), { frequency: 'daily' });
    await ctx.rawDb.query(`UPDATE recurring_transactions SET status = 'paused' WHERE id = $1`, [id]);
    expect((await process()).created).toBe(0);
    const res = await ctx.post(`/api/recurring-transactions/${id}/resume`, {});
    expect(res.body.data.status).toBe('active');
    expect((await generated(id)).map((e) => e.date)).toEqual([TODAY]);
  });

  it('pause and end stop generation; an ended schedule cannot be resumed', async () => {
    const id = (await ctx.post('/api/recurring-transactions', expenseRule())).body.data.id;
    expect((await ctx.post(`/api/recurring-transactions/${id}/pause`, {})).body.data.status).toBe('paused');
    expect((await ctx.post(`/api/recurring-transactions/${id}/pause`, {})).status).toBe(422);
    expect((await ctx.post(`/api/recurring-transactions/${id}/end`, {})).body.data).toMatchObject({ status: 'ended', nextDate: null });
    expect((await ctx.post(`/api/recurring-transactions/${id}/resume`, {})).status).toBe(422);
    expect((await ctx.post(`/api/recurring-transactions/${id}/explode`, {})).status).toBe(400);
  });

  it('edits apply to future occurrences only; a new schedule starts from its new start date', async () => {
    const id = await backdatedRule(daysAgo(1), { frequency: 'daily' });
    await process();
    const res = await ctx.patch(`/api/recurring-transactions/${id}`, { amount: '300', name: 'النادي' });
    expect(res.status).toBe(200);
    expect((await generated(id)).map((e) => e.amount)).toEqual(['250.00', '250.00']);
    const next = addMonths(TODAY, 1);
    const moved = await ctx.patch(`/api/recurring-transactions/${id}`, { frequency: 'monthly', startDate: next });
    expect(moved.body.data).toMatchObject({ frequency: 'monthly', startDate: next, nextDate: next, amount: '300.00', name: 'النادي' });
    expect((await ctx.patch(`/api/recurring-transactions/${id}`, { startDate: daysAgo(3) })).status).toBe(422);
    expect((await ctx.patch(`/api/recurring-transactions/${id}`, { kind: 'income' })).status).toBe(400);
  });

  it('skip the next occurrence', async () => {
    const created = (await ctx.post('/api/recurring-transactions', expenseRule())).body.data;
    const res = await ctx.post(`/api/recurring-transactions/${created.id}/skip-next`, {});
    expect(res.body.data.nextDate).toBe(addMonths(created.startDate, 1));
    expect(res.body.data.occurrences[0]).toMatchObject({ status: 'skipped', date: created.startDate });
  });

  it('deleting a schedule keeps the transactions it created; used wallets/categories can’t be deleted', async () => {
    const id = await backdatedRule(daysAgo(1), { frequency: 'daily' });
    await process();
    const ids = (await ctx.rawDb.query<{ transaction_id: number }>('SELECT transaction_id FROM recurring_occurrences WHERE recurring_id = $1', [id])).rows;
    const spare = await createWallet(ctx, 'احتياطي', '0.00', '2024-01-01');
    await ctx.post('/api/recurring-transactions', expenseRule({ walletId: spare }));
    const blocked = await ctx.del(`/api/wallets/${spare}`);
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.rule).toBe('IN_USE');

    expect((await ctx.del(`/api/recurring-transactions/${id}`)).status).toBe(204);
    expect((await ctx.get(`/api/recurring-transactions/${id}`)).status).toBe(404);
    for (const t of ids) expect((await ctx.get(`/api/expenses/${t.transaction_id}`)).status).toBe(200);
  });
});

describe('isolation', () => {
  it('another account can’t see, change, run or delete a schedule or its occurrences', async () => {
    const id = await backdatedRule(daysAgo(1), { frequency: 'daily', autoCreate: false });
    await process();
    const occ = (await ctx.get(`/api/recurring-transactions/${id}`)).body.data.occurrences[0].id;
    const b = await ctx.registerUser('b@example.com', testPhone());
    const as = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) => ctx.request(method, url, body, b.cookie);

    expect((await as('GET', '/api/recurring-transactions')).body.data).toEqual([]);
    expect((await as('GET', `/api/recurring-transactions/${id}`)).status).toBe(404);
    expect((await as('PATCH', `/api/recurring-transactions/${id}`, { amount: '1' })).status).toBe(404);
    for (const action of ['pause', 'end', 'skip-next']) expect((await as('POST', `/api/recurring-transactions/${id}/${action}`, {})).status).toBe(404);
    expect((await as('POST', `/api/recurring-transactions/occurrences/${occ}/confirm`, {})).status).toBe(404);
    expect((await as('POST', `/api/recurring-transactions/occurrences/${occ}/skip`, {})).status).toBe(404);
    expect((await as('DELETE', `/api/recurring-transactions/${id}`)).status).toBe(404);

    const { rows } = await ctx.rawDb.query<{ amount: string; status: string }>('SELECT amount::text AS amount, status FROM recurring_transactions WHERE id = $1', [id]);
    expect(rows[0]).toEqual({ amount: '250.00', status: 'active' });
    expect((await ctx.rawDb.query(`SELECT status FROM recurring_occurrences WHERE id = $1`, [occ])).rows[0]).toEqual({ status: 'pending' });

    // Directly in the database under B's scope: nothing of A's is visible or writable.
    await runAsTenant(ctx.rawDb, b.id, async (t) => {
      expect((await t.query('SELECT * FROM recurring_transactions')).rows).toHaveLength(0);
      expect((await t.query('SELECT * FROM recurring_occurrences')).rows).toHaveLength(0);
      expect((await t.query(`UPDATE recurring_transactions SET amount = 1 WHERE id = $1 RETURNING id`, [id])).rows).toHaveLength(0);
    });
    // B's run never touches A's schedules.
    expect(await recurring.processDueForUser(ctx.rawDb, b.id, TODAY)).toMatchObject({ rules: 0 });
  });

  it('a schedule can never point at another account’s records, even written directly', async () => {
    const b = await ctx.registerUser('b@example.com', testPhone());
    const bWallet = (await ctx.request('POST', '/api/wallets', { name: 'B', type: 'cash', openingBalance: '0.00', openingDate: '2024-01-01' }, b.cookie)).body.data.id;
    await expect(
      runAsTenant(ctx.rawDb, ctx.user.id, (t) =>
        t.query(`INSERT INTO recurring_transactions (kind, name, amount, wallet_id, category_id, frequency, start_date, next_date) VALUES ('expense', 'x', 1, $1, $2, 'daily', $3, $3)`, [bWallet, food, TODAY]),
      ),
    ).rejects.toThrow();
  });
});

describe('gamification', () => {
  it('setting up schedules earns XP once a month; generated transactions earn none', async () => {
    const xp = async () => (await ctx.rawDb.query<{ action: string }>('SELECT action FROM xp_transactions WHERE user_id = $1 ORDER BY id', [ctx.user.id])).rows.map((r) => r.action);
    const before = await xp();
    const first = await ctx.post('/api/recurring-transactions', expenseRule());
    await ctx.del(`/api/recurring-transactions/${first.body.data.id}`);
    await ctx.post('/api/recurring-transactions', expenseRule());
    await ctx.post('/api/recurring-transactions', expenseRule());
    const afterCreate = await xp();
    expect(afterCreate.filter((a) => a === 'recurring_created')).toHaveLength(1);

    await backdatedRule(daysAgo(20), { frequency: 'daily' });
    await process();
    const afterRun = await xp();
    expect(afterRun.filter((a) => a === 'expense_created')).toHaveLength(before.filter((a) => a === 'expense_created').length);
    expect(afterRun.length).toBe(afterCreate.length);
  });
});
