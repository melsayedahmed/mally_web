/**
 * XP coverage (migration 0066): the features added after the gamification
 * launch award XP through the one global ledger, by the same rules as every
 * other record (once per record, monthly caps); paying or collecting against
 * something already recorded earns none. The historical backfill credits each
 * account what it earned before the rules existed — once, by the same caps,
 * never a record already rewarded or one it cannot verify — and changes
 * nothing else: no money, achievements, challenges, leagues or notices.
 */
import { randomUUID } from 'node:crypto';
import { todayIn } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { backfillXpCoverage } from '../src/gamification/backfill';
import { type TestContext, balanceOf, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let bank: number;
let food: number;
const TODAY = () => todayIn('Africa/Cairo');

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '500000.00', '2025-01-01');
  food = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
});
afterEach(() => ctx.close());

const NEW_RULES = ['freelance_client_created', 'freelance_project_created', 'installment_plan_created', 'gold_sale_recorded', 'cloud_created', 'income_source_created', 'zakat_calculated'];

const ledger = async (userId = ctx.user.id) =>
  (
    await ctx.rawDb.query<{ action: string; xp: number; dedupe_key: string; day: string; metadata: Record<string, unknown> }>(
      'SELECT action, xp, dedupe_key, day::text AS day, metadata FROM xp_transactions WHERE user_id = $1 ORDER BY id',
      [userId],
    )
  ).rows;
const totalXp = async (userId = ctx.user.id) =>
  (await ctx.rawDb.query<{ total_xp: number }>('SELECT total_xp FROM gamification_profiles WHERE user_id = $1', [userId])).rows[0]?.total_xp ?? 0;
const awarded = async (action: string, userId = ctx.user.id) => (await ledger(userId)).filter((r) => r.action === action);
const ok = async (res: Promise<{ status: number; body: any }>, status = 201) => {
  const r = await res;
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body.data;
};

const card = () => ok(ctx.post('/api/credit-cards', { name: `بطاقة ${randomUUID().slice(0, 4)}`, creditLimit: '50000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2025-01-01' }));
const purchase = (cardId: number, extra: Record<string, unknown> = {}) =>
  ok(ctx.post(`/api/credit-cards/${cardId}/purchases`, { date: TODAY(), amount: '100', categoryId: food, ...extra }));
const plan = async (cardId: number) =>
  (await ok(ctx.post(`/api/credit-cards/${cardId}/installments`, { description: 'ثلاجة', amount: '6000', date: TODAY(), categoryId: food, count: 3, firstDueDate: '2027-01-10', method: 'interest_free' }))).plan;
const client = (name = `عميل ${randomUUID().slice(0, 4)}`) => ok(ctx.post('/api/freelance/clients', { name }));
const project = async (clientId: number) => ok(ctx.post('/api/freelance/projects', { clientId, name: 'موقع', agreedAmount: '20000' }));
const goldSale = async () => {
  const p = await ok(ctx.post('/api/gold', { date: '2026-05-07', karat: 24, weightGrams: '10', purchasePrice: '70000', walletId: bank }));
  return ok(ctx.post('/api/gold/sales', { date: '2026-06-01', sourcePurchaseId: p.id, weightGrams: '2', grossProceeds: '12000', walletId: bank }));
};
const portfolio = async () => (await ok(ctx.post('/api/investments/portfolios', { name: `محفظة ${randomUUID().slice(0, 4)}`, initialDate: '2026-01-01', initialCapital: '5000' }))).portfolio.id as number;
const cloud = async (p: number) => ok(ctx.post('/api/investments/clouds', { portfolioId: p, name: `سحابة ${randomUUID().slice(0, 6)}`, apy: '0', startDate: '2026-02-01', returnMode: 'recorded' }));
const source = (name = `مصدر ${randomUUID().slice(0, 4)}`) => ok(ctx.post('/api/income-sources', { name }));
const zakat = () => ok(ctx.post('/api/zakat/calculations', { date: TODAY() }));

const setRules = (enabled: boolean) => ctx.rawDb.query('UPDATE xp_rules SET enabled = $1 WHERE action = ANY($2)', [enabled, NEW_RULES]);
/** Stands for "before this implementation": the record exists, no rule rewarded it. */
const historically = async <T>(fn: () => Promise<T>): Promise<T> => {
  await setRules(false);
  await ctx.rawDb.query("UPDATE xp_rules SET enabled = false WHERE action IN ('wallet_created', 'expense_created')");
  try {
    return await fn();
  } finally {
    await setRules(true);
    await ctx.rawDb.query("UPDATE xp_rules SET enabled = true WHERE action IN ('wallet_created', 'expense_created')");
  }
};
const backdate = (table: string, id: number, at: string) => ctx.rawDb.query(`UPDATE ${table} SET created_at = $2::timestamptz WHERE id = $1`, [id, at]);

/** Everything a backfill must leave exactly as it was. */
async function snapshot(userId = ctx.user.id) {
  const q = async (sql: string) => (await ctx.rawDb.query(sql, [userId])).rows;
  const wallets = (await q('SELECT id FROM wallets WHERE user_id = $1 ORDER BY id')) as { id: number }[];
  return {
    balances: await Promise.all(wallets.map((w) => balanceOf(ctx, w.id))),
    money: await q(`SELECT (SELECT count(*) FROM income_transactions WHERE user_id = $1)::int AS income, (SELECT count(*) FROM expense_transactions WHERE user_id = $1)::int AS expenses,
                           (SELECT count(*) FROM wallet_transfers WHERE user_id = $1)::int AS transfers, (SELECT coalesce(sum(amount), 0)::text FROM expense_transactions WHERE user_id = $1) AS spent`),
    achievements: await q('SELECT achievement FROM user_achievements WHERE user_id = $1 ORDER BY 1'),
    challenges: await q('SELECT challenge, period_key, progress, completed_at FROM user_challenges WHERE user_id = $1 ORDER BY 1, 2'),
    leagues: await q('SELECT period, league, xp FROM league_memberships WHERE user_id = $1 ORDER BY 1'),
    notifications: await q('SELECT count(*)::int AS n FROM notifications WHERE user_id = $1'),
    streak: await q('SELECT streak_current, streak_best, level_seen FROM gamification_profiles WHERE user_id = $1'),
  };
}

describe('new activities award XP once, through the global ledger', () => {
  it('each newly covered record earns its rule once; a retry of the same request earns nothing more', async () => {
    const before = await totalXp();
    const c = await client();
    await project(c.id);
    const k = await card();
    const requestId = randomUUID();
    const p1 = await purchase(k.id, { requestId });
    const p2 = await purchase(k.id, { requestId }); // the same submission again
    expect(p2.expenseId).toBe(p1.expenseId);
    await plan(k.id);
    await goldSale();
    await cloud(await portfolio());
    await source();
    await zakat();
    await zakat(); // a second calculation the same month

    const got: Record<string, number> = {};
    for (const r of await ledger()) got[r.action] = (got[r.action] ?? 0) + r.xp;
    expect(got).toMatchObject({
      freelance_client_created: 5,
      freelance_project_created: 15,
      installment_plan_created: 15,
      gold_sale_recorded: 15,
      cloud_created: 20,
      income_source_created: 5,
      zakat_calculated: 30,
    });
    // The card is a wallet (wallet_created for the card's own wallet), its purchase an expense — once each.
    expect((await awarded('wallet_created')).map((r) => r.dedupe_key)).toContain(`wallet_created:wallets:${k.walletId}`);
    expect((await awarded('expense_created')).map((r) => r.dedupe_key)).toEqual([`expense_created:expense_transactions:${p1.expenseId}`]);
    // An installment purchase earns its plan's XP only, not also the expense behind it.
    expect((await awarded('expense_created')).length).toBe(1);
    expect(await totalXp()).toBeGreaterThan(before);
    expect(await totalXp()).toBe((await ledger()).reduce((s, r) => s + r.xp, 0));
  });

  it('the total always equals the ledger', async () => {
    await client();
    await zakat();
    const k = await card();
    await purchase(k.id);
    expect(await totalXp()).toBe((await ledger()).reduce((s, r) => s + r.xp, 0));
  });

  it('monthly caps bound create / delete farming (5 clients a month)', async () => {
    for (let i = 0; i < 7; i++) await client(`عميل ${i}`);
    expect((await awarded('freelance_client_created')).length).toBe(5);
  });

  it('paying, collecting, previewing and reading earn no XP (activity only)', async () => {
    const c = await client();
    const p = await project(c.id);
    const o = (await ok(ctx.post(`/api/freelance/projects/${p.id}/obligations`, { description: 'دفعة', amount: '1000', dueDate: TODAY() }))).obligations[0];
    const k = await card();
    const pl = await plan(k.id);
    const calc = await zakat();
    const xp = await totalXp();
    await ok(ctx.post(`/api/freelance/projects/${p.id}/receipts`, { obligationId: o.id, date: TODAY(), amount: '400', method: 'no_wallet' }));
    await ok(ctx.post(`/api/credit-cards/installment-lines/${pl.lines[0].id}/pay`, { method: 'external', date: TODAY() }));
    await ok(ctx.post('/api/zakat/payments', { date: TODAY(), amount: '100', calculationId: calc.id }));
    await ctx.get('/api/freelance/projects');
    await ctx.get('/api/zakat');
    await ctx.post(`/api/credit-cards/${k.id}/installments/preview`, { description: 'x', amount: '100', date: TODAY(), categoryId: food, count: 2, firstDueDate: '2027-01-10', method: 'interest_free' });
    expect(await totalXp()).toBe(xp);
    // …but a receipt is a meaningful action for the day (streak, challenges).
    const { rows } = await ctx.rawDb.query<{ feature: string }>('SELECT feature FROM gamification_activity WHERE user_id = $1', [ctx.user.id]);
    expect(rows.map((r) => r.feature)).toContain('transactions');
  });

  it('concurrent identical purchases (same request id) record one expense and one award', async () => {
    const k = await card();
    const requestId = randomUUID();
    const results = await Promise.all(Array.from({ length: 4 }, () => ctx.post(`/api/credit-cards/${k.id}/purchases`, { date: TODAY(), amount: '75', categoryId: food, requestId })));
    expect(new Set(results.map((r) => r.body.data?.expenseId)).size).toBe(1);
    expect((await awarded('expense_created')).length).toBe(1);
  });

  it('a record of another account can never be referenced for XP', async () => {
    const other = await ctx.registerUser('xp.other@example.com', '01055500011');
    const theirs = (await ctx.request('POST', '/api/freelance/clients', { name: 'عميلهم' }, other.cookie)).body.data.id;
    const { rows } = await ctx.db.query<{ xp: number }>("SELECT award_xp('freelance_client_created', 'freelance_clients', $1) AS xp", [String(theirs)]);
    expect(rows[0]!.xp).toBe(0);
    expect(await awarded('freelance_client_created')).toEqual([]);
  });
});

describe('historical backfill', () => {
  async function history() {
    return historically(async () => {
      const c = await client('عميل قديم');
      const pr = await project(c.id);
      const k = await card();
      const verified = await purchase(k.id, { requestId: randomUUID() });
      const unverified = await purchase(k.id); // no request id: cannot be shown to be a purchase
      const pl = await plan(k.id);
      const sale = await goldSale();
      const cl = await cloud(await portfolio());
      const src = await source('مصدر قديم');
      await zakat();
      return { c, pr, k, verified, unverified, pl, sale, cl, src };
    });
  }

  it('dry run reports, writes nothing; apply credits exactly once with the records’ own days', async () => {
    const h = await history();
    await backdate('freelance_clients', h.c.id, '2026-03-04T10:00:00+02:00');
    const xpBefore = await totalXp();
    const rowsBefore = (await ledger()).length;

    const dry = await backfillXpCoverage(ctx.rawDb);
    expect(await totalXp()).toBe(xpBefore);
    expect((await ledger()).length).toBe(rowsBefore);
    const would = dry.perAccount.get(ctx.user.id);
    expect(would).toBe(5 + 15 + 20 + 5 + 15 + 15 + 20 + 5 + 30);
    expect(dry.rows.find((r) => r.action === 'expense_created' && r.status === 'unverifiable')?.records).toBe(1);

    const run = await backfillXpCoverage(ctx.rawDb, { apply: true });
    expect(run.perAccount.get(ctx.user.id)).toBe(would);
    expect(await totalXp()).toBe(xpBefore + would!);
    const back = (await ledger()).filter((r) => r.metadata.backfill === '0066_xp_coverage');
    expect(back.map((r) => r.dedupe_key).sort()).toEqual(
      [
        `freelance_client_created:freelance_clients:${h.c.id}`,
        `freelance_project_created:freelance_projects:${h.pr.id}`,
        `wallet_created:wallets:${h.k.walletId}`,
        `expense_created:expense_transactions:${h.verified.expenseId}`,
        `installment_plan_created:credit_card_installment_plans:${h.pl.id}`,
        `gold_sale_recorded:gold_transactions:${h.sale.id}`,
        `cloud_created:investment_clouds:${h.cl.cloudId}`,
        `income_source_created:income_sources:${h.src.id}`,
        `zakat_calculated:${TODAY().slice(0, 7)}`,
      ].sort(),
    );
    // The record's own day, marked historical, outside the monthly league.
    expect(back.find((r) => r.action === 'freelance_client_created')).toMatchObject({ day: '2026-03-04', metadata: { historical: true, league: false } });

    // Again (and dry): nothing more.
    const again = await backfillXpCoverage(ctx.rawDb, { apply: true });
    expect(again.perAccount.size).toBe(0);
    expect(again.rows.filter((r) => r.status === 'credited')).toEqual([]);
    expect(await totalXp()).toBe(xpBefore + would!);
    // A live award afterwards for the same record is a duplicate (same key).
    const { rows } = await ctx.db.query<{ xp: number }>("SELECT award_xp('freelance_client_created', 'freelance_clients', $1) AS xp", [String(h.c.id)]);
    expect(rows[0]!.xp).toBe(0);
  });

  it('records already rewarded are left out — by key or by any award for the same record', async () => {
    const c = await client(); // rewarded live
    const k = await card();
    // An expense on the card through the expenses screen: rewarded live as an expense.
    const e = await ok(ctx.post('/api/expenses', { date: TODAY(), amount: '50', walletId: k.walletId, categoryId: food }));
    // Mark it as if it were a purchase (a request id): still left out, because it was rewarded.
    await ctx.get(`/api/credit-cards/${k.id}`); // the card's charges are brought up to date when it is read
    await ctx.rawDb.query("UPDATE credit_card_charges SET request_id = gen_random_uuid() WHERE source_id = $1 AND movement_kind = 'expense'", [e.id]);
    // A record rewarded under another action is not counted again either.
    const src = await historically(() => source());
    await ctx.rawDb.query(
      "INSERT INTO xp_transactions (user_id, action, category, cap_group, xp, reference_type, reference_id, dedupe_key) VALUES ($1, 'category_created', 'organizing', 'categories', 5, 'income_sources', $2, 'legacy:income_sources:' || $2)",
      [ctx.user.id, String(src.id)],
    );
    const dry = await backfillXpCoverage(ctx.rawDb);
    const status = (action: string) => dry.rows.filter((r) => r.action === action).map((r) => r.status);
    expect(status('freelance_client_created')).toEqual(['already_rewarded']);
    expect(status('wallet_created')).toEqual(['already_rewarded']);
    // (the four starter sources of the account are 'seeded')
    expect(status('income_source_created')).toEqual(['already_rewarded', 'seeded']);
    expect(dry.rows.find((r) => r.action === 'expense_created')?.status).toBe('already_rewarded');
    expect(dry.perAccount.size).toBe(0);
    expect(e.id).toBeGreaterThan(0);
    expect(c.id).toBeGreaterThan(0);
  });

  it('cancelled installment purchases and default (system) income sources earn nothing', async () => {
    const pl = await historically(async () => plan((await card()).id));
    await ok(ctx.post(`/api/credit-cards/installments/${pl.id}/cancel?date=${TODAY()}`, { reason: 'أُلغي' }), 200);
    const dry = await backfillXpCoverage(ctx.rawDb);
    expect(dry.rows.filter((r) => r.action === 'installment_plan_created')).toEqual([{ action: 'installment_plan_created', status: 'cancelled', records: 1, xp: 0 }]);
    // The starter income sources every account gets (most not is_system) are never credited.
    expect(dry.rows.filter((r) => r.action === 'income_source_created')).toEqual([{ action: 'income_source_created', status: 'seeded', records: 4, xp: 0 }]);
  });

  it('the monthly cap of the record’s month applies, counting the awards already in that month', async () => {
    const ids = await historically(async () => {
      const out: number[] = [];
      for (let i = 0; i < 7; i++) out.push((await client(`عميل ${i}`)).id);
      return out;
    });
    // All seven in March 2026, where one client award already exists.
    for (const id of ids) await backdate('freelance_clients', id, '2026-03-10T12:00:00+02:00');
    await ctx.rawDb.query(
      "INSERT INTO xp_transactions (user_id, action, category, cap_group, xp, dedupe_key, day, period) VALUES ($1, 'freelance_client_created', 'organizing', 'freelance_clients', 5, 'test:march', '2026-03-02', '2026-03')",
      [ctx.user.id],
    );
    const run = await backfillXpCoverage(ctx.rawDb, { apply: true });
    const row = (s: string) => run.rows.find((r) => r.action === 'freelance_client_created' && r.status === s)?.records;
    expect(row('credited')).toBe(4);
    expect(row('over_cap')).toBe(3);
    // The earliest records are the ones credited.
    const credited = (await awarded('freelance_client_created')).filter((r) => r.metadata.backfill).map((r) => Number(r.dedupe_key.split(':')[2]));
    expect(credited).toEqual(ids.slice(0, 4));
  });

  it('each account is credited its own records only', async () => {
    await history();
    const other = await ctx.registerUser('xp.b@example.com', '01055500022');
    await ctx.rawDb.query("UPDATE xp_rules SET enabled = false WHERE action = 'freelance_client_created'");
    for (const n of ['أ', 'ب']) expect((await ctx.request('POST', '/api/freelance/clients', { name: `عميل ${n}` }, other.cookie)).status).toBe(201);
    await ctx.rawDb.query("UPDATE xp_rules SET enabled = true WHERE action = 'freelance_client_created'");
    const otherBefore = await totalXp(other.id);
    const run = await backfillXpCoverage(ctx.rawDb, { apply: true });
    expect(run.perAccount.get(other.id)).toBe(10);
    expect(await totalXp(other.id)).toBe(otherBefore + 10);
    for (const r of await ledger(other.id)) if (r.metadata.backfill) expect(r.action).toBe('freelance_client_created');
    const mine = (await ledger()).filter((r) => r.metadata.backfill).length;
    expect(mine).toBe(9);
  });

  it('money, achievements, challenges, leagues, streaks and notices stay exactly as they were', async () => {
    await history();
    await ctx.get('/api/gamification'); // evaluate achievements / challenges first
    const before = await snapshot();
    const bankBefore = await balanceOf(ctx, bank);
    await backfillXpCoverage(ctx.rawDb, { apply: true });
    expect(await snapshot()).toEqual(before);
    expect(await balanceOf(ctx, bank)).toBe(bankBefore);
  });

  it('a failure rolls the account back completely; running again then credits it once', async () => {
    await history();
    const xp = await totalXp();
    const rows = (await ledger()).length;
    await expect(
      ctx.rawDb.transaction(async (tx) => {
        await tx.query('SELECT * FROM xp_coverage_backfill($1, true)', [ctx.user.id]);
        throw new Error('interrupted');
      }),
    ).rejects.toThrow('interrupted');
    expect(await totalXp()).toBe(xp);
    expect((await ledger()).length).toBe(rows);
    const run = await backfillXpCoverage(ctx.rawDb, { apply: true });
    expect(await totalXp()).toBe(xp + run.perAccount.get(ctx.user.id)!);
  });

  it('two runs at once credit once', async () => {
    await history();
    const xp = await totalXp();
    const [a, b] = await Promise.all([backfillXpCoverage(ctx.rawDb, { apply: true }), backfillXpCoverage(ctx.rawDb, { apply: true })]);
    const credited = (a.perAccount.get(ctx.user.id) ?? 0) + (b.perAccount.get(ctx.user.id) ?? 0);
    expect(await totalXp()).toBe(xp + credited);
    expect(credited).toBe(5 + 15 + 20 + 5 + 15 + 15 + 20 + 5 + 30);
  });

  it('the app role cannot run the backfill', async () => {
    await expect(ctx.db.query('SELECT * FROM xp_coverage_backfill($1, true)', [ctx.user.id])).rejects.toMatchObject({ code: '42501' });
  });
});
