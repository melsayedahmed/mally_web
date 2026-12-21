/**
 * Stock-market tasks, challenges, achievements and points.
 *
 * - History: records that existed before the feature (backdated here) are
 *   recognised with their own dates and marked historical.
 * - Once only: repeated reads, repeated views and concurrent evaluations
 *   never award twice; the bulk backfill is idempotent and its dry run
 *   writes nothing.
 * - Exclusions: reversed trades, short or copied journal entries and views
 *   of empty analyses earn nothing.
 * - Windows: weekly (Saturday – Friday) and monthly challenges count only
 *   evidence inside their own window.
 * - Security: no client path writes points; the app role can't write the
 *   ledger or the rules; other accounts see nothing.
 * - Points never change money, holdings or portfolio figures.
 */
import { STOCK_REWARD_IDS, todayIn } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { weekStart } from '../src/gamification/engine';
import { backfillAll } from '../src/services/stock-rewards.service';
import { type TestContext, type TestUser, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
const TODAY = () => todayIn('Africa/Cairo');
const NO_PROVIDER = { prices: false, news: false };

beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

const ok = async (p: Promise<{ status: number; body: any }>) => {
  const res = await p;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
};
const as = (u: TestUser) => ({
  get: (url: string) => ctx.request('GET', url, undefined, u.cookie),
  post: (url: string, body: unknown) => ctx.request('POST', url, body, u.cookie),
  put: (url: string, body: unknown) => ctx.request('PUT', url, body, u.cookie),
});
type Api = ReturnType<typeof as> | TestContext;
const rewards = async (api: Api = ctx) => ok((api as TestContext).get('/api/investments/rewards'));
const ledger = async (userId = ctx.user.id) =>
  (await ctx.rawDb.query<{ rule: string; award_key: string; points: number; occurred_at: Date; awarded_at: Date }>('SELECT rule, award_key, points, occurred_at, awarded_at FROM stock_points_awards WHERE user_id = $1 ORDER BY id', [userId])).rows;
const backdate = (table: string, id: number, at: string) => ctx.rawDb.query(`UPDATE ${table} SET created_at = $2 WHERE id = $1`, [id, at]);

/** A portfolio with two stocks, a buy, a sale and a dividend (each a record with its own time). */
async function portfolio(api: Api = ctx) {
  const a = api as TestContext;
  const p = (await ok(a.post('/api/investments/portfolios', { name: `محفظة ${Math.random().toString(36).slice(2, 6)}`, initialCapital: '50000', initialDate: '2025-01-02' }))).portfolio.id as number;
  const s1 = (await ok(a.post(`/api/investments/portfolios/${p}/assets`, { name: 'سهم أ', symbol: 'RWA' }))).assetId as number;
  const s2 = (await ok(a.post(`/api/investments/portfolios/${p}/assets`, { name: 'سهم ب', symbol: 'RWB' }))).assetId as number;
  const buy = (await ok(a.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', assetId: s1, quantity: '100', unitPrice: '50', tradeDate: '2025-02-01' }))).transactionId as number;
  const sell = (await ok(a.post(`/api/investments/portfolios/${p}/transactions`, { type: 'sell', assetId: s1, quantity: '40', unitPrice: '60', tradeDate: '2025-03-01' }))).transactionId as number;
  const div = (await ok(a.post(`/api/investments/portfolios/${p}/transactions`, { type: 'dividend', assetId: s1, amount: '120', tradeDate: '2025-04-01' }))).transactionId as number;
  return { p, s1, s2, buy, sell, div };
}
const journal = (p: number, title: string, thesis: string, extra: Record<string, unknown> = {}) =>
  ok(ctx.post(`/api/investments/portfolios/${p}/journal`, { entryDate: '2025-02-01', kind: 'buy', title, thesis, ...extra }));

describe('history before launch', () => {
  it('recognises past trades, dividends, journal entries and targets with their own dates', async () => {
    const { p, s1, buy, sell, div } = await portfolio();
    await backdate('investment_transactions', buy, '2025-02-01T09:00:00Z');
    await backdate('investment_transactions', sell, '2025-03-01T09:00:00Z');
    await backdate('investment_transactions', div, '2025-04-01T09:00:00Z');
    const j = (await journal(p, 'لماذا اشتريت', 'أطروحة الشراء: نمو الأرباح المتوقع خلال عامين')).journal[0].id;
    await backdate('investment_journal_entries', j, '2025-02-02T09:00:00Z');
    await ok(ctx.put(`/api/investments/portfolios/${p}/rebalance`, { targets: [{ assetId: s1, percent: '50' }] }));
    await ctx.rawDb.query(`UPDATE investment_rebalance_plans SET created_at = '2025-05-01T09:00:00Z'`);

    const v = await rewards();
    const task = (id: string) => v.tasks.find((t: { id: string }) => t.id === id);
    expect(task('t_record_buy')).toMatchObject({ status: 'completed', award: { points: 10, historical: true, dateBasis: 'record' } });
    expect(task('t_record_buy').award.occurredAt).toBe('2025-02-01T09:00:00.000Z');
    expect(task('t_record_sell').award.occurredAt).toBe('2025-03-01T09:00:00.000Z');
    expect(task('t_record_dividend').award.occurredAt).toBe('2025-04-01T09:00:00.000Z');
    expect(task('t_journal_entry').status).toBe('completed');
    expect(task('t_set_targets').award.occurredAt).toBe('2025-05-01T09:00:00.000Z');
    const ach = (id: string) => v.achievements.find((a: { id: string }) => a.id === id);
    expect(ach('a_first_trade')).toMatchObject({ earned: true, award: { occurredAt: '2025-02-01T09:00:00.000Z', historical: true } });
    expect(ach('a_first_dividend').earned).toBe(true);
    expect(ach('a_first_rebalance').earned).toBe(true);
    // Five verified activities (buy, sale, dividend, journal, targets, the initial price-free records…): the milestone date is the 5th activity's own date.
    const five = ach('a_activities_5');
    expect(five.earned).toBe(true);
    expect(new Date(five.award.occurredAt) < new Date(v.launchedAt) || five.award.historical === false).toBe(true);
    // Views were never recorded before launch: nothing is invented for them.
    expect(task('t_review_holdings').status).toBe('not_started');
    expect(task('t_risk_review').status).toBe('not_started');
    // The ledger keeps the activity date apart from when it was awarded.
    const rows = await ledger();
    const buyRow = rows.find((r) => r.rule === 't_record_buy')!;
    expect(new Date(buyRow.occurred_at).toISOString()).toBe('2025-02-01T09:00:00.000Z');
    expect(new Date(buyRow.awarded_at).getTime()).toBeGreaterThan(new Date(buyRow.occurred_at).getTime());
    expect(v.summary.totalPoints).toBe(rows.reduce((s, r) => s + r.points, 0));
  });

  it('excludes reversed trades, short journal notes and copies of an earlier note', async () => {
    const { p, buy, sell, div } = await portfolio();
    for (const id of [div, sell, buy]) await ok(ctx.post(`/api/investments/transactions/${id}/reverse`, { reason: 'خطأ إدخال' }));
    await journal(p, 'قصير', 'نمو');
    await journal(p, 'نسخة', 'أطروحة طويلة بما يكفي لتُحسب ملاحظة مفيدة');
    await journal(p, 'نسخة', 'أطروحة طويلة بما يكفي لتُحسب ملاحظة مفيدة');
    const v = await rewards();
    const task = (id: string) => v.tasks.find((t: { id: string }) => t.id === id);
    expect(task('t_record_buy').status).toBe('not_started');
    expect(task('t_record_sell').status).toBe('not_started');
    expect(task('t_record_dividend').status).toBe('not_started');
    expect(v.achievements.find((a: { id: string }) => a.id === 'a_first_trade').earned).toBe(false);
    expect(v.challenges.find((c: { id: string }) => c.id === 'c_journal_three').progress).toBe(1);
  });
});

describe('once only', () => {
  it('repeated reads, repeated views and concurrent evaluations award nothing twice', async () => {
    const { p, s1 } = await portfolio();
    await ok(ctx.put(`/api/investments/assets/${s1}/price`, { price: '55', priceDate: TODAY() }));
    await ok(ctx.get(`/api/investments/assets/${s1}/price-history`));
    await ok(ctx.get(`/api/investments/assets/${s1}/price-history`));
    await ok(ctx.get(`/api/investments/portfolios/${p}`));
    const first = await rewards();
    expect(first.tasks.find((t: { id: string }) => t.id === 't_price_chart')).toMatchObject({ status: 'completed', award: { dateBasis: 'interaction', historical: false } });
    expect(first.tasks.find((t: { id: string }) => t.id === 't_review_holdings').status).toBe('completed');
    expect(first.newlyAwarded.length).toBeGreaterThan(0);
    const before = await ledger();
    const all = await Promise.all([rewards(), rewards(), ok(ctx.get('/api/investments/rewards/summary'))]);
    expect(all.every((x) => x.newlyAwarded.length === 0)).toBe(true);
    await ok(ctx.get(`/api/investments/assets/${s1}/price-history`));
    await rewards();
    const after = await ledger();
    expect(after).toEqual(before);
    expect(new Set(after.map((r) => r.award_key)).size).toBe(after.length);
    // One interaction row per kind, reference and day however often it is opened.
    const { rows } = await ctx.rawDb.query<{ n: number }>(`SELECT count(*)::int AS n FROM stock_interactions WHERE user_id = $1 AND kind = 'price_chart'`, [ctx.user.id]);
    expect(rows[0]!.n).toBe(1);
  });

  it('analysis tools with real data are recorded and complete their tasks and the explorer challenge', async () => {
    const { p, s1, s2 } = await portfolio();
    await ok(ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', assetId: s2, quantity: '10', unitPrice: '100', tradeDate: '2025-02-10' }));
    await ok(ctx.put(`/api/investments/assets/${s1}/price`, { price: '52', priceDate: '2025-06-01' }));
    await ok(ctx.put(`/api/investments/assets/${s1}/price`, { price: '58', priceDate: TODAY() }));
    await ok(ctx.put(`/api/investments/assets/${s2}/price`, { price: '110', priceDate: TODAY() }));
    await ok(ctx.put(`/api/investments/portfolios/${p}/rebalance`, { targets: [{ assetId: s1, percent: '50' }] }));
    for (const path of ['/analysis', '/concentration', '/rebalance']) await ok(ctx.get(`/api/investments/portfolios/${p}${path}`));
    await ok(ctx.get('/api/investments/realized'));
    await ok(ctx.get(`/api/investments/assets/${s1}/price-history`));
    const { rows } = await ctx.rawDb.query<{ kind: string }>('SELECT DISTINCT kind FROM stock_interactions WHERE user_id = $1 ORDER BY 1', [ctx.user.id]);
    expect(rows.map((r) => r.kind)).toEqual(expect.arrayContaining(['allocation_review', 'performance_review', 'pl_review', 'price_chart', 'rebalance_review', 'risk_review']));
    const v = await rewards();
    for (const id of ['t_performance_review', 't_risk_review', 't_review_allocation', 't_rebalance_analysis', 't_review_pl', 't_price_chart']) expect(v.tasks.find((t: { id: string }) => t.id === id).status, id).toBe('completed');
    const explorer = v.challenges.find((c: { id: string }) => c.id === 'c_analysis_explorer');
    expect(explorer).toMatchObject({ status: 'completed', target: 5 });
    expect(v.achievements.find((x: { id: string }) => x.id === 'a_first_analysis').earned).toBe(true);
    // Without a licensed provider the benchmark, indices and news tasks are unavailable, not "not started".
    expect(v.tasks.find((t: { id: string }) => t.id === 't_benchmark').status).toBe('unavailable');
    expect(v.tasks.find((t: { id: string }) => t.id === 't_news').status).toBe('unavailable');
  });

  it('an empty analysis is not an interaction', async () => {
    const p = (await ok(ctx.post('/api/investments/portfolios', { name: 'فارغة', initialCapital: '1000', initialDate: TODAY() }))).portfolio.id;
    for (const path of ['', '/analysis', '/dividends', '/rebalance', '/reinvestment', '/concentration']) await ok(ctx.get(`/api/investments/portfolios/${p}${path}`));
    await ok(ctx.get('/api/investments/realized'));
    const { rows } = await ctx.rawDb.query<{ kind: string }>('SELECT kind FROM stock_interactions WHERE user_id = $1', [ctx.user.id]);
    expect(rows.map((r) => r.kind)).toEqual([]);
  });

  it('the bulk backfill is idempotent and its dry run writes nothing', async () => {
    const other = await ctx.registerUser('rewards.backfill@example.com', testPhone());
    await portfolio(as(other));
    const dry = await backfillAll(ctx.rawDb, TODAY(), NO_PROVIDER, { dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(dry.awards.task).toBeGreaterThanOrEqual(3);
    expect(await ledger(other.id)).toEqual([]);
    const real = await backfillAll(ctx.rawDb, TODAY(), NO_PROVIDER);
    expect(real).toMatchObject({ dryRun: false, failed: 0, awards: dry.awards, points: dry.points });
    expect((await ledger(other.id)).length).toBeGreaterThan(0);
    const again = await backfillAll(ctx.rawDb, TODAY(), NO_PROVIDER);
    expect(again).toMatchObject({ accountsAwarded: 0, points: 0, awards: { task: 0, challenge: 0, achievement: 0 } });
    // Concurrent runs (e.g. two deploys) still award nothing twice.
    const [x, y] = await Promise.all([backfillAll(ctx.rawDb, TODAY(), NO_PROVIDER), backfillAll(ctx.rawDb, TODAY(), NO_PROVIDER)]);
    expect(x.points + y.points).toBe(0);
    // What the backfill awarded is what the user then sees.
    const v = await rewards(as(other));
    expect(v.summary.totalPoints).toBe(real.points);
    expect(v.newlyAwarded).toEqual([]);
  });
});

describe('weekly and monthly windows', () => {
  const insertInteraction = (kind: string, day: string, ref = '1') =>
    ctx.rawDb.query('INSERT INTO stock_interactions (user_id, kind, ref, day, created_at) VALUES ($1, $2, $3, $4, ($4::date + time \'12:00\') AT TIME ZONE \'Africa/Cairo\')', [ctx.user.id, kind, ref, day]);
  const plus = (day: string, n: number) => {
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };

  it('a week runs Saturday to Friday: reviews on both sides of the boundary do not combine', async () => {
    const sat = weekStart('2026-08-12');
    expect(new Date(`${sat}T00:00:00Z`).getUTCDay()).toBe(6);
    await insertInteraction('holdings_review', plus(sat, -1)); // the Friday before
    await insertInteraction('pl_review', sat); // Saturday: a new week
    await rewards();
    expect((await ledger()).filter((r) => r.rule === 'c_weekly_review')).toEqual([]);
    await insertInteraction('allocation_review', plus(sat, 6)); // Friday of the same week
    await rewards();
    const weekly = (await ledger()).filter((r) => r.rule === 'c_weekly_review');
    expect(weekly.map((r) => r.award_key)).toEqual([`c_weekly_review:${sat}`]);
    expect(new Date(weekly[0]!.occurred_at).toISOString()).toBe(new Date(`${plus(sat, 6)}T09:00:00Z`).toISOString()); // 12:00 Cairo
  });

  it('a month needs all three reviews inside the same calendar month', async () => {
    await insertInteraction('performance_review', '2026-08-31');
    await insertInteraction('pl_review', '2026-09-01');
    await insertInteraction('allocation_review', '2026-09-01');
    await rewards();
    expect((await ledger()).filter((r) => r.rule === 'c_monthly_review')).toEqual([]);
    await insertInteraction('risk_review', '2026-09-30');
    const v = await rewards();
    expect((await ledger()).filter((r) => r.rule === 'c_monthly_review').map((r) => r.award_key)).toEqual(['c_monthly_review:2026-09']);
    // Past windows are listed: completed or expired.
    const monthly = v.challenges.find((c: { id: string }) => c.id === 'c_monthly_review');
    if (TODAY().slice(0, 7) !== '2026-09') expect(monthly.past.find((w: { startsOn: string }) => w.startsOn === '2026-09-01')).toMatchObject({ status: 'completed', points: 50 });
  });

  it('four consecutive completed weeks earn the streak achievement (dated by the fourth week)', async () => {
    const first = weekStart('2026-06-03');
    for (let w = 0; w < 4; w++) {
      await insertInteraction('holdings_review', plus(first, 7 * w));
      await insertInteraction('pl_review', plus(first, 7 * w + 1));
    }
    const v = await rewards();
    const streak = v.achievements.find((a: { id: string }) => a.id === 'a_review_streak_4');
    expect(streak.earned).toBe(true);
    expect(streak.award.occurredAt).toBe(new Date(`${plus(first, 22)}T09:00:00Z`).toISOString());
  });

  it("an interaction's day is the app timezone's date", async () => {
    await ctx.db.transaction((tx) => tx.query(`SELECT record_stock_interaction('pl_review', '')`));
    const { rows } = await ctx.rawDb.query<{ ok: boolean }>(`SELECT day = (now() AT TIME ZONE 'Africa/Cairo')::date AS ok FROM stock_interactions WHERE user_id = $1`, [ctx.user.id]);
    expect(rows[0]!.ok).toBe(true);
  });
});

describe('one points system', () => {
  it('stock rewards appear in the global points history and total, labelled, next to the app\'s other points — counted once', async () => {
    await portfolio();
    // Opening the global page may award its own daily-visit points first; read both totals after everything is awarded.
    await ctx.get('/api/gamification');
    await rewards();
    const g = (await ctx.get('/api/gamification')).body.data;
    const v = await rewards();
    expect(v.summary.totalPoints).toBeGreaterThan(0);
    const history = (await ctx.get('/api/gamification/xp?limit=100')).body.data;
    const items = (Array.isArray(history) ? history : history.items) as { action: string; label: string; xp: number }[];
    const stock = items.filter((i) => i.action.startsWith('stock_'));
    expect(stock.length).toBe((await ledger()).length);
    expect(stock.find((i) => i.action === 'stock_t_record_buy')).toMatchObject({ label: 'البورصة — مهمة: سجّل عملية شراء', xp: 10 });
    // The other activity of the same session (e.g. creating the portfolio's wallet records) and the stock points share one total.
    expect(v.summary.globalPoints).toBe(g.level.totalXp ?? g.profile?.totalXp ?? g.totalXp);
    expect(v.summary.globalPoints).toBe(items.reduce((s, i) => s + i.xp, 0));
    // Evaluating again changes nothing anywhere.
    await rewards();
    expect((await ctx.get('/api/gamification/xp?limit=100')).body.data).toEqual(history);
  });
});

describe('security and separation from money', () => {
  it('only the server awards points; the app role cannot write the ledger or the rules', async () => {
    await expect(
      ctx.db.query(`INSERT INTO xp_transactions (user_id, action, category, cap_group, xp, dedupe_key) VALUES ($1, 'stock_t_record_buy', 'investing', 'x', 1000, 'stock:t_record_buy')`, [ctx.user.id]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(ctx.db.query(`UPDATE xp_rules SET xp = 1000 WHERE action = 'stock_t_record_buy'`)).rejects.toMatchObject({ code: '42501' });
    // The previous system's tables stay read-only records.
    await expect(ctx.db.query(`INSERT INTO stock_points_ledger (user_id, rule, award_key, points, occurred_at, date_basis) VALUES ($1, 't_record_buy', 't_record_buy', 1000, now(), 'record')`, [ctx.user.id])).rejects.toMatchObject({ code: '42501' });
    await expect(ctx.db.query(`UPDATE stock_point_rules SET points = 1000`)).rejects.toMatchObject({ code: '42501' });
    await expect(ctx.db.query(`INSERT INTO stock_interactions (kind) VALUES ('pl_review')`)).rejects.toMatchObject({ code: '42501' });
    // The award function takes a rule, never an amount, and only for the current user.
    const r = await ctx.db.transaction((tx) => tx.query<{ p: number }>(`SELECT award_stock_points('t_record_buy', 't_record_buy', now(), 'record') AS p`));
    expect(r.rows[0]!.p).toBe(10);
    const again = await ctx.db.transaction((tx) => tx.query<{ p: number }>(`SELECT award_stock_points('t_record_buy', 't_record_buy', now(), 'record') AS p`));
    expect(again.rows[0]!.p).toBe(0);
    await expect(ctx.db.transaction((tx) => tx.query(`SELECT award_stock_points('t_record_buy', 'a_first_trade', now(), 'record')`))).rejects.toThrow();
    // No endpoint accepts points.
    for (const method of ['POST', 'PUT', 'PATCH'] as const) expect((await ctx.request(method, '/api/investments/rewards', { points: 1000 }, ctx.user.cookie)).status).toBe(404);
  });

  it("another account sees none of the user's points or progress", async () => {
    await portfolio();
    expect((await rewards()).summary.totalPoints).toBeGreaterThan(0);
    const other = await ctx.registerUser('rewards.other@example.com', testPhone());
    const v = await rewards(as(other));
    expect(v.summary.totalPoints).toBe(0);
    expect(v.recent).toEqual([]);
    expect((await ok(as(other).get('/api/investments/rewards/history'))).items).toEqual([]);
    expect((await ctx.request('GET', '/api/investments/rewards', undefined, undefined)).status).toBe(401);
  });

  it('points never change balances, holdings or portfolio figures — and they are the global points (one ledger, one balance)', async () => {
    const bank = await createWallet(ctx, 'بنك المكافآت', '10000.00', '2025-01-01');
    const { p } = await portfolio();
    const snapshot = async () => ({ wallets: (await ok(ctx.get('/api/wallets'))).map((w: { id: number; balance: { balance: string } }) => [w.id, w.balance.balance]), detail: await ok(ctx.get(`/api/investments/portfolios/${p}`)) });
    const before = await snapshot();
    expect((await rewards()).summary.totalPoints).toBeGreaterThan(0);
    const after = await snapshot();
    expect(after.wallets).toEqual(before.wallets);
    expect(after.detail.figures).toEqual(before.detail.figures);
    expect(after.detail.holdings).toEqual(before.detail.holdings);
    expect(before.wallets.some(([id]: [number]) => id === bank)).toBe(true);
    // Every stock award is a row of the global ledger, and the global total is the sum of that one ledger.
    const xp = await ctx.rawDb.query<{ n: number; points: number }>(`SELECT count(*)::int AS n, coalesce(sum(xp), 0)::int AS points FROM xp_transactions WHERE user_id = $1 AND action LIKE 'stock\\_%'`, [ctx.user.id]);
    expect(xp.rows[0]!.n).toBe((await ledger()).length);
    expect(xp.rows[0]!.points).toBe((await rewards()).summary.totalPoints);
    const total = await ctx.rawDb.query<{ profile: number; ledger: number }>(
      `SELECT (SELECT total_xp FROM gamification_profiles WHERE user_id = $1) AS profile, (SELECT sum(xp)::int FROM xp_transactions WHERE user_id = $1) AS ledger`,
      [ctx.user.id],
    );
    expect(total.rows[0]!.profile).toBe(total.rows[0]!.ledger);
    expect((await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM stock_points_ledger')).rows[0]!.n).toBe(0);
  });
});

describe('configuration', () => {
  it('every task, challenge and achievement has exactly one points rule, and the rules table is read-only for the app', async () => {
    // The points are configured with every other reward, in xp_rules (stock_<id>).
    const { rows } = await ctx.rawDb.query<{ rule: string }>(`SELECT substring(action FROM 7) AS rule FROM xp_rules WHERE action LIKE 'stock\\_%' ORDER BY substring(action FROM 7) COLLATE "C"`);
    expect(rows.map((r) => r.rule)).toEqual([...STOCK_REWARD_IDS].sort());
    const grants = await ctx.rawDb.query<{ t: string; p: string }>(
      `SELECT table_name AS t, privilege_type AS p FROM information_schema.role_table_grants WHERE grantee = 'pfm_app' AND table_name IN ('stock_point_rules', 'stock_rewards_settings', 'stock_points_ledger', 'stock_interactions', 'stock_points_awards', 'xp_rules', 'xp_transactions') ORDER BY 1, 2`,
    );
    expect(grants.rows).toEqual([
      { t: 'stock_interactions', p: 'SELECT' },
      { t: 'stock_point_rules', p: 'SELECT' },
      { t: 'stock_points_awards', p: 'SELECT' },
      { t: 'stock_points_ledger', p: 'SELECT' },
      { t: 'stock_rewards_settings', p: 'SELECT' },
      { t: 'xp_rules', p: 'SELECT' },
      { t: 'xp_transactions', p: 'SELECT' },
    ]);
  });

  it('a disabled rule awards nothing', async () => {
    await ctx.rawDb.query(`UPDATE xp_rules SET enabled = false WHERE action = 'stock_t_record_buy'`);
    await portfolio();
    const v = await rewards();
    expect(v.tasks.find((t: { id: string }) => t.id === 't_record_buy')).toMatchObject({ status: 'completed', award: null, points: 0 });
    expect((await ledger()).some((r) => r.rule === 't_record_buy')).toBe(false);
  });
});
