/**
 * Collecting an association turn in parts, each collection booked as income:
 * - a turn is received in one go or in several partial collections, never
 *   more than what is left of it; its collection state is pending → partial
 *   → received, and «استلام الجمعية» stays offered for what remains;
 * - every collection credits the chosen wallet with exactly the amount
 *   received through ONE linked income record (under «استلام جمعيات», named
 *   after the association, dated the collection) — never the full expected
 *   payout when only part was received — atomically with the payout;
 * - a retried request (same requestId) records nothing twice, even at once;
 * - the income is managed from the association (it can't be edited or
 *   deleted on its own; undoing the collection removes it);
 * - reports count each collection once: income history, the monthly report,
 *   the dashboard, and the financial reports (on the association-payout cash
 *   line, out of the corrected savings rate like the contributions);
 * - contributions stay expenses; collections recorded before this change
 *   keep no income and stay wallet movements, unchanged by migration 0093.
 */
import { addMonths, today } from '@pfm/shared';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { runMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import { TEST_PASSWORD, type TestContext, balanceOf, createTestContext, createWallet, openTestDatabase, testPhone } from './helpers';

let ctx: TestContext;
let cash: number;
let bank: number;
let assoc: number;
let turnId: number;
const TODAY = today();
/** Started two months ago: today is period 3, the member's turn. */
const START = addMonths(TODAY, -2);
const [YEAR, MONTH] = TODAY.split('-').map(Number) as [number, number];

beforeEach(async () => {
  ctx = await createTestContext();
  cash = await createWallet(ctx, 'خزنة', '50000.00', '2025-01-01');
  bank = await createWallet(ctx, 'البنك', '0.00', '2025-01-01');
  const a = await ctx.post('/api/associations', { name: 'جمعية العائلة', startDate: START, installmentsCount: 10, shareAmount: '1000', collectionTurns: [3] });
  expect(a.status).toBe(201);
  assoc = a.body.data.id;
  turnId = a.body.data.turns[0].id;
  // The three contributions so far: expenses under «جمعيات».
  for (const date of [START, addMonths(START, 1), TODAY]) expect((await ctx.post(`/api/associations/${assoc}/payments`, { date, walletId: cash })).status).toBe(201);
});
afterEach(() => ctx.close());

const data = async (url: string) => (await ctx.get(url)).body.data;
const collect = (extra: Record<string, unknown> = {}, id = assoc, turn = turnId) => ctx.post(`/api/associations/${id}/turns/${turn}/collect`, { date: TODAY, walletId: bank, ...extra });
const count = async (table: string) => (await ctx.rawDb.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]!.n;
const incomes = async () =>
  (await ctx.rawDb.query<{ amount: string; date: string; description: string; source: string; system: boolean; wallet_id: number }>(
    `SELECT t.amount::text, t.date::text, t.description, s.name AS source, s.is_system AS system, t.wallet_id
       FROM income_transactions t JOIN income_sources s ON s.id = t.income_source_id ORDER BY t.id`,
  )).rows;
const turnOf = (detail: { turns: { id: number }[] }) => detail.turns.find((t) => t.id === turnId) as unknown as { amount: string; receivedAmount: string; remainingAmount: string; collection: string; status: string };

describe('partial collections of a turn', () => {
  it('expected 10,000 → receive 2,000 → 8,000 remaining → receive 8,000 → fully received', async () => {
    const before = await data(`/api/associations/${assoc}`);
    expect(turnOf(before)).toMatchObject({ amount: '10000.00', receivedAmount: '0.00', remainingAmount: '10000.00', collection: 'pending', status: 'current' });
    expect(before.action).toMatchObject({ kind: 'collect', amount: '10000.00', turnId });

    const part = await collect({ amount: '2000' });
    expect(part.status).toBe(201);
    expect(turnOf(part.body.data)).toMatchObject({ receivedAmount: '2000.00', remainingAmount: '8000.00', collection: 'partial', status: 'current' });
    expect(part.body.data).toMatchObject({ receivedAmount: '2000.00' });
    // «استلام الجمعية» is still offered, for what remains.
    expect(part.body.data.action).toMatchObject({ kind: 'collect', amount: '8000.00', turnId });
    expect(await balanceOf(ctx, bank)).toBe('2000.00');
    // Only what was received is income — never the full expected payout.
    expect((await incomes()).map((i) => i.amount)).toEqual(['2000.00']);

    const rest = await collect({ amount: '8000' });
    expect(rest.status).toBe(201);
    expect(turnOf(rest.body.data)).toMatchObject({ receivedAmount: '10000.00', remainingAmount: '0.00', collection: 'received', status: 'collected' });
    expect(rest.body.data.action.kind).not.toBe('collect');
    expect(await balanceOf(ctx, bank)).toBe('10000.00');
    expect((await incomes()).map((i) => i.amount)).toEqual(['2000.00', '8000.00']);
    // Nothing more once it is fully received.
    expect((await collect({ amount: '0.01' })).status).toBe(422);
  });

  it('several partial collections into different wallets; without an amount, all of what is left', async () => {
    expect((await collect({ amount: '1500' })).status).toBe(201);
    expect((await collect({ amount: '3500', walletId: cash })).status).toBe(201);
    const last = await collect();
    expect(last.status).toBe(201);
    expect(last.body.data.payouts.map((p: { amount: string }) => p.amount)).toEqual(['1500.00', '3500.00', '5000.00']);
    expect(turnOf(last.body.data).collection).toBe('received');
    expect(await balanceOf(ctx, bank)).toBe('6500.00');
    // cash: 50,000 − 3 × 1,000 contributions + 3,500 collected.
    expect(await balanceOf(ctx, cash)).toBe('50500.00');
    expect((await incomes()).map((i) => [i.amount, i.wallet_id])).toEqual([
      ['1500.00', bank],
      ['3500.00', cash],
      ['5000.00', bank],
    ]);
  });

  it('invalid amounts are refused and record nothing', async () => {
    for (const amount of ['0', '-5', 'abc', '1.234']) expect((await collect({ amount })).status, amount).toBe(400);
    const over = await collect({ amount: '10000.01' });
    expect(over.status).toBe(422);
    expect(over.body.error.fields).toHaveProperty('amount');
    await collect({ amount: '9000' });
    expect((await collect({ amount: '1000.01' })).status).toBe(422);
    expect([await count('association_payouts'), await count('income_transactions'), await balanceOf(ctx, bank)]).toEqual([1, 1, '9000.00']);
    // A date before the association started, and a wallet that didn't exist yet: nothing either.
    expect((await collect({ amount: '100', date: addMonths(START, -1) })).status).toBe(422);
    const late = await createWallet(ctx, 'لاحقة', '0.00', addMonths(TODAY, 1));
    expect((await collect({ amount: '100', walletId: late })).status).toBe(422);
    expect([await count('association_payouts'), await count('income_transactions')]).toEqual([1, 1]);
  });
});

describe('every collection is one income record', () => {
  it('in the chosen wallet, under the system source «استلام جمعيات», named after the association, on the collection date', async () => {
    await collect({ amount: '2000', notes: 'دفعة أولى' });
    const [income] = await incomes();
    expect(income).toMatchObject({ amount: '2000.00', date: TODAY, source: 'استلام جمعيات', system: true, wallet_id: bank });
    expect(income!.description).toContain('جمعية العائلة');
    // The payout points at it.
    const payout = (await ctx.rawDb.query<{ income_transaction_id: number | null }>('SELECT income_transaction_id FROM association_payouts')).rows[0]!;
    expect(payout.income_transaction_id).not.toBeNull();
    // The second collection reuses the same source.
    await collect({ amount: '1000' });
    expect(await count(`income_sources WHERE name = 'استلام جمعيات'`)).toBe(1);
  });

  it('appears in income history, linked to the association: it can only be changed from there', async () => {
    await collect({ amount: '2000' });
    const list = await data(`/api/income?year=${YEAR}&month=${MONTH}`);
    expect(list.total).toBe(1);
    const row = list.items[0];
    expect(row).toMatchObject({ amount: '2000.00', linkedTo: 'association', incomeSourceName: 'استلام جمعيات' });
    const edit = await ctx.patch(`/api/income/${row.id}`, { amount: '2500' });
    expect([edit.status, edit.body.error.rule ?? edit.body.error.code]).toEqual([422, 'LINKED_RECORD']);
    expect((await ctx.del(`/api/income/${row.id}`)).status).toBe(422);
    expect(await count('income_transactions')).toBe(1);
  });

  it('undoing a collection removes its income and the wallet credit; deleting the association removes them all', async () => {
    const one = await collect({ amount: '2000' });
    await collect({ amount: '3000' });
    const payoutId = one.body.data.payouts[0].id;
    const undo = await ctx.del(`/api/associations/${assoc}/payouts/${payoutId}`);
    expect(undo.status).toBe(200);
    expect(turnOf(undo.body.data)).toMatchObject({ receivedAmount: '3000.00', remainingAmount: '7000.00', collection: 'partial' });
    expect((await incomes()).map((i) => i.amount)).toEqual(['3000.00']);
    expect(await balanceOf(ctx, bank)).toBe('3000.00');
    expect((await ctx.del(`/api/associations/${assoc}`)).status).toBe(204);
    expect([await count('association_payouts'), await count('income_transactions'), await balanceOf(ctx, bank)]).toEqual([0, 0, '0.00']);
  });

  it('a collection without a turn (the general form) is income too', async () => {
    const res = await ctx.post(`/api/associations/${assoc}/payouts`, { date: TODAY, amount: '4000', walletId: bank });
    expect(res.status).toBe(201);
    expect((await incomes()).map((i) => [i.amount, i.source])).toEqual([['4000.00', 'استلام جمعيات']]);
    expect(await balanceOf(ctx, bank)).toBe('4000.00');
  });
});

describe('retries never record twice', () => {
  it('the same requestId again: the same collection, one payout, one income, one wallet credit', async () => {
    const requestId = randomUUID();
    const first = await collect({ amount: '2000', requestId });
    const again = await collect({ amount: '2000', requestId });
    expect([first.status, again.status]).toEqual([201, 201]);
    expect(again.body.data.payouts).toEqual(first.body.data.payouts);
    expect([await count('association_payouts'), await count('income_transactions'), await balanceOf(ctx, bank)]).toEqual([1, 1, '2000.00']);
    // Also on the general form.
    const id2 = randomUUID();
    await ctx.post(`/api/associations/${assoc}/payouts`, { date: TODAY, amount: '1000', walletId: bank, requestId: id2 });
    await ctx.post(`/api/associations/${assoc}/payouts`, { date: TODAY, amount: '1000', walletId: bank, requestId: id2 });
    expect([await count('association_payouts'), await count('income_transactions'), await balanceOf(ctx, bank)]).toEqual([2, 2, '3000.00']);
  });

  it('two identical requests at the same moment record one collection', async () => {
    const requestId = randomUUID();
    const results = await Promise.all([collect({ amount: '2500', requestId }), collect({ amount: '2500', requestId })]);
    expect(results.map((r) => r.status)).toEqual([201, 201]);
    expect([await count('association_payouts'), await count('income_transactions'), await balanceOf(ctx, bank)]).toEqual([1, 1, '2500.00']);
  });

  it('two different collections at once can never take more than the turn has left', async () => {
    const results = await Promise.all([collect({ amount: '6000', requestId: randomUUID() }), collect({ amount: '6000', requestId: randomUUID() })]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
    expect([await count('association_payouts'), await count('income_transactions'), await balanceOf(ctx, bank)]).toEqual([1, 1, '6000.00']);
  });

  it('a failed attempt records nothing, so its retry records once; a key used for another association is refused', async () => {
    const requestId = randomUUID();
    expect((await collect({ amount: '10000.01', requestId })).status).toBe(422);
    expect((await collect({ amount: '2000', requestId })).status).toBe(201);
    expect(await count('association_payouts')).toBe(1);
    const other = await ctx.post('/api/associations', { name: 'جمعية أخرى', startDate: START, installmentsCount: 10, shareAmount: '1000', collectionTurns: [3] });
    const reused = await collect({ amount: '100', requestId }, other.body.data.id, other.body.data.turns[0].id);
    expect(reused.status).toBe(422);
    expect([await count('association_payouts'), await count('income_transactions')]).toEqual([1, 1]);
  });
});

describe('reports count each collection once', () => {
  it('income history, the monthly report and the dashboard: the collection is income once; contributions stay expenses', async () => {
    const monthly = async () => (await data(`/api/reports/monthly?year=${YEAR}&month=${MONTH}`)).summary;
    const dash = async () => (await data(`/api/dashboard/overview?year=${YEAR}&month=${MONTH}`)).kpis;
    const [r0, d0] = [await monthly(), await dash()];
    await collect({ amount: '2000' });
    await collect({ amount: '3000' });
    const [r1, d1] = [await monthly(), await dash()];
    expect(Number(r1.totalIncome) - Number(r0.totalIncome)).toBe(5000);
    expect(r1.totalExpenses).toBe(r0.totalExpenses);
    expect(Number(d1.monthlyIncome) - Number(d0.monthlyIncome)).toBe(5000);
    expect(d1.monthlyExpenses).toBe(d0.monthlyExpenses);
    expect(Number(d1.totalWalletBalance) - Number(d0.totalWalletBalance)).toBe(5000);
    // The contribution this month is still an expense of 1,000 under «جمعيات».
    expect((await data(`/api/expenses?year=${YEAR}&month=${MONTH}`)).totals).toEqual([{ currency: 'EGP', amount: '1000.00', count: 1 }]);
  });

  it('financial reports: on the association-payout cash line, not the income line; out of the corrected savings rate; reconciled', async () => {
    await ctx.post('/api/income', { date: TODAY, amount: '20000', walletId: cash, incomeSourceId: (await data('/api/income-sources'))[0].id });
    await collect({ amount: '2000' });
    const r = await data(`/api/reports/financial?year=${YEAR}&month=${MONTH}&scope=month`);
    const line = (name: string) => r.cashFlow.lines.find((l: { line: string }) => l.line === name);
    expect(line('association_payout')).toMatchObject({ inflow: '2000.00', count: 1 });
    expect(line('income')).toMatchObject({ inflow: '20000.00', count: 1 });
    expect(line('association_contribution')).toMatchObject({ outflow: '1000.00' });
    expect(r.cashFlow.reconciliation.difference).toBe('0.00');
    expect(r.savingsRate).toMatchObject({ income: '22000.00', correctedIncome: '20000.00', currentExpenses: '1000.00', correctedExpenses: '0.00' });
    expect(r.savingsRate.correctedPercent).toBe('100.00');
  });

  it('the wallet statement shows the collection once, as income', async () => {
    await collect({ amount: '2000' });
    const st = await data(`/api/wallets/${bank}/statement?year=${YEAR}&month=${MONTH}`);
    expect(st.statement.entries.filter((e: { kind: string }) => e.kind !== 'opening').map((e: { kind: string; amount: string }) => [e.kind, e.amount])).toEqual([['income', '2000.00']]);
  });
});

describe('collections recorded before they were income', () => {
  it('migration 0093 changes no balance or record; they stay wallet movements, not income, and new ones are income', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, migrations.filter((m) => m.id < '0093'));
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'm93@example.com', phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
    const cookie = String(reg.headers['set-cookie']).split(';')[0]!;
    const call = async (method: 'GET' | 'POST', url: string, payload?: object) => {
      const res = await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
      return { status: res.statusCode, body: res.json() };
    };
    const w = (await call('POST', '/api/wallets', { name: 'محفظة', type: 'cash', openingBalance: '0', openingDate: '2026-01-01' })).body.data.id;
    const user = (await db.query<{ id: number }>(`SELECT id FROM users WHERE email = 'm93@example.com'`)).rows[0]!.id;
    // A collection the way the code before 0093 wrote it: a payout, no income.
    const a = (await db.query<{ id: number }>(`INSERT INTO associations (user_id, name, installments_count, installment_amount, start_date) VALUES ($1, 'قديمة', 5, 2000, '2026-01-01') RETURNING id`, [user])).rows[0]!.id;
    await db.query(`INSERT INTO association_payouts (user_id, association_id, date, amount, wallet_id) VALUES ($1, $2, '2026-03-01', 6000, $3)`, [user, a, w]);
    const state = async () => ({
      balance: (await call('GET', `/api/wallets/${w}`)).body.data.balance.balance,
      payouts: (await db.query('SELECT id, date::text, amount::text, wallet_id FROM association_payouts ORDER BY id')).rows,
      incomes: (await db.query('SELECT count(*)::int AS n FROM income_transactions')).rows[0],
    });
    const before = await state();
    expect(before).toMatchObject({ balance: '6000.00', incomes: { n: 0 } });

    await runMigrations(db, migrations);
    expect(await state()).toEqual(before);
    const kinds = (await db.query<{ kind: string }>('SELECT kind FROM wallet_movements WHERE wallet_id = $1', [w])).rows.map((r) => r.kind);
    expect(kinds).toEqual(['association_payout']);

    // A new collection on the same association: income, and the wallet gains it once.
    expect((await call('POST', `/api/associations/${a}/payouts`, { date: '2026-04-01', amount: '1000', walletId: w })).status).toBe(201);
    expect((await call('GET', `/api/wallets/${w}`)).body.data.balance.balance).toBe('7000.00');
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM income_transactions')).rows[0]!.n).toBe(1);
    expect((await db.query<{ kind: string }>('SELECT kind FROM wallet_movements WHERE wallet_id = $1 ORDER BY kind', [w])).rows.map((r) => r.kind)).toEqual(['association_payout', 'income']);
    await app.close();
    await db.close();
  });
});
