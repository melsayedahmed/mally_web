/**
 * Challenges & achievements built on real financial records: assignment and
 * rotation, savings without double counting, emergency fund milestones,
 * month-settled savings and budget challenges, debt repayments, monthly
 * reviews, idempotency, the reversal policy, preservation of existing
 * progress, isolation and leaderboard privacy.
 */
import { addMonths, todayIn } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import { evaluate, weekStart } from '../src/gamification/engine';
import { type TestContext, type TestUser, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let bank: number;
let savings: number;
let category: number;
const TODAY = () => todayIn('Africa/Cairo');
const MONTH = () => TODAY().slice(0, 7);
const PREV = () => addMonths(`${MONTH()}-01`, -1).slice(0, 7);

beforeEach(async () => {
  ctx = await createTestContext();
  await ctx.post('/api/onboarding/complete', {});
  bank = await createWallet(ctx, 'البنك', '50000.00', '2025-01-01');
  savings = await createWallet(ctx, 'الادخار', '0.00', '2025-01-01');
  category = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
});
afterEach(() => ctx.close());

const summary = async () => (await ctx.get('/api/gamification')).body.data;
const ledger = async (action?: string) =>
  (await ctx.rawDb.query<{ action: string; xp: number; dedupe_key: string }>('SELECT action, xp, dedupe_key FROM xp_transactions WHERE user_id = $1 ORDER BY id', [ctx.user.id])).rows.filter(
    (r) => !action || r.action === action,
  );
const transfer = (from: number, to: number, amount: string, date = TODAY()) => ctx.post('/api/transfers', { date, amount, fromWalletId: from, toWalletId: to });
const markSavings = (id: number) => ctx.patch(`/api/wallets/${id}`, { isSavings: true });
const challenge = (s: { challenges: { key: string }[] }, key: string) => s.challenges.find((c) => c.key === key) as Record<string, unknown> | undefined;

describe('assignment', () => {
  it('core challenges every period plus one rotating pick, stable across refreshes, never duplicated', async () => {
    const first = await summary();
    const daily = first.challenges.filter((c: { kind: string }) => c.kind === 'daily').map((c: { key: string }) => c.key);
    const weekly = first.challenges.filter((c: { kind: string }) => c.kind === 'weekly').map((c: { key: string }) => c.key);
    expect(daily).toHaveLength(2);
    expect(daily).toContain('daily_log');
    expect(weekly).toHaveLength(3);
    expect(weekly).toEqual(expect.arrayContaining(['track_week', 'budget_review']));
    // Without a savings wallet the savings challenges are locked, with the reason — never assigned.
    expect(weekly).not.toContain('weekly_saving');
    expect(first.lockedChallenges.find((c: { key: string }) => c.key === 'weekly_saving').reason).toMatch(/محفظة ادخار/);

    const rows = async () => (await ctx.rawDb.query('SELECT challenge, period_key FROM user_challenges WHERE user_id = $1 ORDER BY 1, 2', [ctx.user.id])).rows;
    const before = await rows();
    await Promise.all([summary(), summary(), summary()]);
    const again = await summary();
    expect(again.challenges.map((c: { key: string }) => c.key)).toEqual(first.challenges.map((c: { key: string }) => c.key));
    expect(await rows()).toEqual(before);

    // The pick is kept for the period even when the eligible pool changes.
    await markSavings(savings);
    expect((await summary()).challenges.filter((c: { kind: string }) => c.kind === 'weekly').map((c: { key: string }) => c.key)).toEqual(weekly);
  });

  it('every card carries category, difficulty, period dates and reward; weeks start on Saturday', async () => {
    const s = await summary();
    const week = s.challenges.find((c: { key: string }) => c.key === 'track_week');
    expect(week).toMatchObject({ category: 'spending', difficulty: 'hard', startsOn: weekStart(TODAY()), xp: 150, target: 7 });
    expect(new Date(`${week.startsOn}T00:00:00Z`).getUTCDay()).toBe(6);
    expect(week.endsOn > week.startsOn).toBe(true);
    expect(s.challenges.find((c: { key: string }) => c.key === 'setup_payday')).toMatchObject({ kind: 'once', startsOn: null, endsOn: null });
  });

  it('a different day can rotate a different daily challenge, chosen the same way for the same day', async () => {
    const picks = new Set<string>();
    for (const day of ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07']) {
      const ev = await evaluate(ctx.db, day);
      const rotating = ev.challenges.find((c) => c.kind === 'daily' && c.key !== 'daily_log')!.key;
      expect((await evaluate(ctx.db, day)).challenges.find((c) => c.kind === 'daily' && c.key !== 'daily_log')!.key).toBe(rotating);
      picks.add(rotating);
    }
    expect([...picks].every((k) => ['daily_expense', 'daily_obligations'].includes(k))).toBe(true);
  });
});

describe('savings', () => {
  it('money moved into a savings wallet is saving; between savings wallets, or out and back in, it is not counted twice', async () => {
    await markSavings(savings);
    const savings2 = await createWallet(ctx, 'ادخار 2', '0.00', '2025-01-01');
    await markSavings(savings2);
    expect((await transfer(bank, savings, '1000')).status).toBe(201);
    await ctx.rawDb.query("UPDATE wallet_transfers SET created_at = now() - interval '2 days' WHERE user_id = $1", [ctx.user.id]);
    let s = await summary();
    expect(challenge(s, 'first_savings')).toMatchObject({ completed: true, progress: 1 });
    expect(s.achievements.find((a: { key: string }) => a.key === 'savings_beginner').unlockedAt).not.toBeNull();
    expect(await ledger('challenge_first_savings')).toHaveLength(1);

    // Between savings wallets: no new saving. Out and back in on later days: no new high, no new contribution day.
    await transfer(savings, savings2, '500');
    await transfer(savings, bank, '500');
    await ctx.rawDb.query("UPDATE wallet_transfers SET created_at = now() - interval '1 day' WHERE user_id = $1 AND created_at > now() - interval '1 hour'", [ctx.user.id]);
    await transfer(bank, savings, '500');
    s = await summary();
    expect(challenge(s, 'savings_consistency')).toMatchObject({ progress: 1, completed: false });
    expect(s.goals).toMatchObject({ savingsWallets: 2, savedThisMonth: '1000.00' });
  });

  it('seven contribution days complete the consistency challenge; income received in a savings wallet counts', async () => {
    await markSavings(savings);
    const salary = (await ctx.get('/api/income-sources')).body.data[0].id;
    for (let i = 0; i < 7; i++) {
      if (i % 2) await ctx.post('/api/income', { date: TODAY(), amount: '100', walletId: savings, incomeSourceId: salary });
      else await transfer(bank, savings, '100');
      await ctx.rawDb.query(
        `UPDATE ${i % 2 ? 'income_transactions' : 'wallet_transfers'} SET created_at = now() - ($2 || ' days')::interval WHERE user_id = $1 AND created_at > now() - interval '1 hour'`,
        [ctx.user.id, String(7 - i)],
      );
    }
    const s = await summary();
    expect(challenge(s, 'savings_consistency')).toMatchObject({ completed: true });
    expect(await ledger('challenge_savings_consistency')).toEqual([expect.objectContaining({ xp: 150, dedupe_key: 'challenge_savings_consistency:once' })]);
  });

  it('emergency fund: only savings after it is set count; each milestone pays once; 100% unlocks Goal Crusher', async () => {
    await markSavings(savings);
    await transfer(bank, savings, '3000'); // before the target: not part of the fund
    await ctx.rawDb.query("UPDATE wallet_transfers SET created_at = now() - interval '1 hour' WHERE user_id = $1", [ctx.user.id]);
    const goals = (await ctx.put('/api/gamification/goals', { monthlySavingsTarget: null, emergencyFundTarget: '10000' })).body.data;
    expect(goals).toMatchObject({ emergencyFundTarget: '10000.00', emergencySaved: '0.00', emergencyPercent: 0 });
    await transfer(bank, savings, '2600');
    let s = await summary();
    expect(s.goals.emergencyPercent).toBe(26);
    expect(challenge(s, 'emergency_25')).toMatchObject({ completed: true });
    expect(challenge(s, 'emergency_50')).toMatchObject({ completed: false, progress: 26 });
    await transfer(bank, savings, '7400');
    await Promise.all([summary(), summary()]);
    s = await summary();
    expect(['emergency_25', 'emergency_50', 'emergency_75'].map((k) => challenge(s, k)!.completed)).toEqual([true, true, true]);
    expect(s.achievements.find((a: { key: string }) => a.key === 'goal_crusher').unlockedAt).not.toBeNull();
    for (const a of ['challenge_emergency_25', 'challenge_emergency_50', 'challenge_emergency_75', 'achievement_goal_crusher']) expect(await ledger(a), a).toHaveLength(1);
    // Changing the amount later keeps the start; milestones already paid are never paid again.
    await ctx.put('/api/gamification/goals', { monthlySavingsTarget: null, emergencyFundTarget: '50000' });
    await summary();
    expect(await ledger('challenge_emergency_25')).toHaveLength(1);
  });

  it('targets must be meaningful, and a monthly target in force can only change from next month', async () => {
    expect((await ctx.put('/api/gamification/goals', { monthlySavingsTarget: '50', emergencyFundTarget: null })).status).toBe(400);
    expect((await ctx.put('/api/gamification/goals', { monthlySavingsTarget: '2000', emergencyFundTarget: '999' })).status).toBe(400);
    let g = (await ctx.put('/api/gamification/goals', { monthlySavingsTarget: '2000', emergencyFundTarget: null })).body.data;
    expect(g).toMatchObject({ monthlySavingsTarget: '2000.00', monthlyTargetNext: null });
    g = (await ctx.put('/api/gamification/goals', { monthlySavingsTarget: '500', emergencyFundTarget: null })).body.data;
    expect(g).toMatchObject({ monthlySavingsTarget: '2000.00', monthlyTargetNext: { amount: '500.00', from: addMonths(`${MONTH()}-01`, 1).slice(0, 7) } });
    // Back to the current value cancels the pending change.
    g = (await ctx.put('/api/gamification/goals', { monthlySavingsTarget: '2000', emergencyFundTarget: null })).body.data;
    expect(g.monthlyTargetNext).toBeNull();
  });
});

describe('challenges judged on a completed month', () => {
  const prevDate = () => `${PREV()}-10`;

  it('Monthly Saver: last month’s net savings reached last month’s target', async () => {
    await markSavings(savings);
    await ctx.rawDb.query('INSERT INTO savings_monthly_targets (user_id, period, amount) VALUES ($1, $2, 1000)', [ctx.user.id, PREV()]);
    await transfer(bank, savings, '1200', prevDate());
    await transfer(savings, bank, '100', prevDate());
    await summary();
    expect(await ledger('challenge_monthly_saver')).toEqual([expect.objectContaining({ xp: 200, dedupe_key: `challenge_monthly_saver:${PREV()}` })]);
    await summary();
    expect(await ledger('challenge_monthly_saver')).toHaveLength(1);
  });

  it('Monthly Saver is not won when last month fell short', async () => {
    await markSavings(savings);
    await ctx.rawDb.query('INSERT INTO savings_monthly_targets (user_id, period, amount) VALUES ($1, $2, 1000)', [ctx.user.id, PREV()]);
    await transfer(bank, savings, '999.99', prevDate());
    await summary();
    expect(await ledger('challenge_monthly_saver')).toEqual([]);
  });

  const budgetLastMonth = async () => {
    const [y, m] = PREV().split('-').map(Number);
    await ctx.put(`/api/budgets/${category}`, { year: y, month: m, scope: 'month', amount: '1000' });
    // Set during last month (before it ended).
    await ctx.rawDb.query('UPDATE budgets SET created_at = $2::date WHERE user_id = $1', [ctx.user.id, `${PREV()}-02`]);
    await ctx.rawDb.query("UPDATE xp_transactions SET day = $2::date WHERE user_id = $1 AND action = 'budget_set'", [ctx.user.id, `${PREV()}-02`]);
  };

  it('Budget Guardian: every budget held last month; exceeding one loses it', async () => {
    await budgetLastMonth();
    await ctx.post('/api/expenses', { date: prevDate(), amount: '400', walletId: bank, categoryId: category });
    expect(challenge(await summary(), 'budget_guardian')).toBeDefined();
    expect(await ledger('challenge_budget_guardian')).toEqual([expect.objectContaining({ xp: 200, dedupe_key: `challenge_budget_guardian:${PREV()}` })]);
  });

  it('Budget Guardian is refused for a month over budget, without spending, or with a budget set only afterwards', async () => {
    const [y, m] = PREV().split('-').map(Number);
    // Set after the month ended: a past month can't be won.
    await ctx.put(`/api/budgets/${category}`, { year: y, month: m, scope: 'month', amount: '1000' });
    await ctx.post('/api/expenses', { date: prevDate(), amount: '400', walletId: bank, categoryId: category });
    await summary();
    expect(await ledger('challenge_budget_guardian')).toEqual([]);
    await ctx.rawDb.query('DELETE FROM expense_transactions WHERE user_id = $1', [ctx.user.id]);
    await budgetLastMonth();
    // No spending recorded that month.
    await summary();
    expect(await ledger('challenge_budget_guardian')).toEqual([]);
    await ctx.post('/api/expenses', { date: prevDate(), amount: '1000.01', walletId: bank, categoryId: category });
    await summary();
    expect(await ledger('challenge_budget_guardian')).toEqual([]);
  });
});

describe('debts', () => {
  it('a repayment counts only for a debt recorded on an earlier day; clearing it unlocks Debt Fighter; borrowing earns no challenge', async () => {
    const debt = (await ctx.post('/api/debts', { date: '2026-01-01', lenderName: 'أحمد', principal: '1000', affectsWallet: false })).body.data;
    expect(challenge(await summary(), 'first_repayment')).toMatchObject({ completed: false });
    await ctx.post(`/api/debts/${debt.id}/repayments`, { date: TODAY(), amount: '1000', walletId: bank });
    let s = await summary();
    expect(challenge(s, 'first_repayment')).toMatchObject({ completed: false, progress: 0 });
    expect(s.achievements.find((a: { key: string }) => a.key === 'debt_fighter').unlockedAt).toBeNull();
    // The debt was really recorded earlier.
    await ctx.rawDb.query("UPDATE debts SET created_at = now() - interval '3 days' WHERE id = $1", [debt.id]);
    s = await summary();
    expect(challenge(s, 'first_repayment')).toMatchObject({ completed: true });
    expect(s.achievements.find((a: { key: string }) => a.key === 'debt_fighter').unlockedAt).not.toBeNull();
    expect((await ledger()).filter((r) => /debt|repayment/.test(r.action)).map((r) => r.action).sort()).toEqual(['achievement_debt_fighter', 'challenge_first_repayment', 'debt_created']);
  });
});

describe('monthly review', () => {
  it('completing a review completes the monthly challenge once; only this or last month; Financial Reviewer needs 3 different months', async () => {
    const [y, m] = MONTH().split('-').map(Number);
    expect((await ctx.post('/api/gamification/reviews/monthly', { year: y, month: m })).status).toBe(200);
    expect((await ctx.post('/api/gamification/reviews/monthly', { year: y, month: m })).status).toBe(200);
    let s = await summary();
    expect(challenge(s, 'monthly_review')).toMatchObject({ completed: true });
    expect(s.reviewedMonths).toEqual([MONTH()]);
    expect(await ledger('challenge_monthly_review')).toHaveLength(1);
    const old = addMonths(`${MONTH()}-01`, -3);
    expect((await ctx.post('/api/gamification/reviews/monthly', { year: Number(old.slice(0, 4)), month: Number(old.slice(5, 7)) })).status).toBe(422);
    const [py, pm] = PREV().split('-').map(Number);
    await ctx.post('/api/gamification/reviews/monthly', { year: py, month: pm });
    s = await summary();
    expect(s.achievements.find((a: { key: string }) => a.key === 'financial_reviewer').progress).toBe(1); // both reviewed this month
    await ctx.rawDb.query("UPDATE financial_reviews SET reviewed_at = now() - interval '35 days' WHERE period = $1 AND user_id = $2", [PREV(), ctx.user.id]);
    await ctx.rawDb.query('INSERT INTO financial_reviews (user_id, period, reviewed_at) VALUES ($1, $2, now() - interval \'70 days\')', [ctx.user.id, old.slice(0, 7)]);
    s = await summary();
    expect(s.achievements.find((a: { key: string }) => a.key === 'financial_reviewer').unlockedAt).not.toBeNull();
  });
});

describe('integrity', () => {
  it('the client can’t write rewards, progress, reviews of other months or targets through the database', async () => {
    for (const sql of [
      "UPDATE user_challenges SET completed_at = now() WHERE challenge = 'track_week'",
      "INSERT INTO user_challenges (user_id, challenge, period_key, progress, target, completed_at) VALUES (app_user_id(), 'monthly_saver', '2020-01', 1, 1, now())",
      "UPDATE financial_reviews SET reviewed_at = now() - interval '90 days'",
    ]) {
      await expect(ctx.db.query(sql), sql).rejects.toThrow(/permission denied/);
    }
  });

  it('a completed challenge stays completed (and paid once) after its record is deleted — the ledger is never rewritten', async () => {
    await markSavings(savings);
    const t = (await transfer(bank, savings, '1000')).body.data;
    await summary();
    expect(await ledger('challenge_first_savings')).toHaveLength(1);
    expect((await ctx.del(`/api/transfers/${t.id}`)).status).toBe(204);
    const s = await summary();
    expect(challenge(s, 'first_savings')).toMatchObject({ completed: true });
    expect(s.goals.savedThisMonth).toBe('0.00');
    // Doing it again can't earn it twice.
    await transfer(bank, savings, '1000');
    await summary();
    expect(await ledger('challenge_first_savings')).toHaveLength(1);
  });

  it('XP total always equals the ledger; history lists completed and expired periods', async () => {
    await ctx.post('/api/expenses', { date: TODAY(), amount: '20', walletId: bank, categoryId: category });
    await ctx.rawDb.query(
      "INSERT INTO user_challenges (user_id, challenge, period_key, progress, target) VALUES ($1, 'track_week', '2026-01-03', 3, 7), ($1, 'daily_log', '2026-01-04', 1, 1)",
      [ctx.user.id],
    );
    await ctx.rawDb.query("UPDATE user_challenges SET completed_at = now() - interval '200 days' WHERE user_id = $1 AND period_key = '2026-01-04'", [ctx.user.id]);
    const s = await summary();
    const total = (await ledger()).reduce((n, r) => n + r.xp, 0);
    expect(s.level.totalXp).toBe(total);
    expect(s.challengeHistory).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'track_week', periodKey: '2026-01-03', status: 'expired', progress: 3, target: 7 }),
        expect.objectContaining({ key: 'daily_log', periodKey: '2026-01-04', status: 'completed' }),
      ]),
    );
  });
});

describe('existing users', () => {
  it('the migration keeps XP, levels, challenges and achievements; wallets are not savings wallets', async () => {
    const db = await openDatabase();
    try {
      await runMigrations(db, migrations.filter((m) => m.id < '0033'));
      const user = (await db.query<{ id: number }>("INSERT INTO users (email) VALUES ('old.journey@example.com') RETURNING id")).rows[0]!.id;
      await db.query("INSERT INTO wallets (user_id, name, type, opening_balance, opening_date) VALUES ($1, 'A', 'bank', 100, '2026-01-01')", [user]);
      await db.query("INSERT INTO gamification_profiles (user_id, total_xp, league, streak_best) VALUES ($1, 4321, 'gold', 30)", [user]);
      await db.query("INSERT INTO user_achievements (user_id, achievement) VALUES ($1, 'consistent')", [user]);
      await db.query("INSERT INTO user_challenges (user_id, challenge, period_key, progress, target, completed_at) VALUES ($1, 'track_week', '2026-01-03', 7, 7, now())", [user]);
      await db.query("INSERT INTO xp_transactions (user_id, action, category, cap_group, xp, dedupe_key) VALUES ($1, 'streak_30', 'consistency', 'streak_30', 300, 'streak_30:2026-01-01')", [user]);
      const snap = async () =>
        Promise.all(
          ['gamification_profiles', 'user_achievements', 'user_challenges', 'xp_transactions'].map(async (t) => (await db.query(`SELECT * FROM ${t} ORDER BY 1`)).rows),
        );
      const before = await snap();
      await runMigrations(db);
      expect(await snap()).toEqual(before);
      expect((await db.query('SELECT is_savings FROM wallets')).rows).toEqual([{ is_savings: false }]);
      expect((await db.query("SELECT enabled FROM xp_rules WHERE action = 'achievement_goal_crusher'")).rows).toEqual([{ enabled: true }]);
    } finally {
      await db.close();
    }
  });
});

describe('privacy and isolation', () => {
  it('another account sees none of the targets, reviews or savings; the leaderboard shows no amounts', async () => {
    await markSavings(savings);
    await ctx.put('/api/gamification/goals', { monthlySavingsTarget: '7777', emergencyFundTarget: '55555' });
    await transfer(bank, savings, '3333');
    const [y, m] = MONTH().split('-').map(Number);
    await ctx.post('/api/gamification/reviews/monthly', { year: y, month: m });
    await ctx.rawDb.query('UPDATE users SET display_name = $2 WHERE id = $1', [ctx.user.id, 'أحمد']);
    await summary();

    const b: TestUser = await ctx.registerUser('b.ch@example.com', testPhone());
    const bs = (await ctx.request('GET', '/api/gamification', undefined, b.cookie)).body.data;
    expect(bs.goals).toMatchObject({ savingsWallets: 0, monthlySavingsTarget: null, emergencyFundTarget: null, savedThisMonth: '0.00' });
    expect(bs.reviewedMonths).toEqual([]);
    const board = (await ctx.request('GET', '/api/gamification/leaderboard?scope=all', undefined, b.cookie)).body.data;
    expect(board.entries.some((e: { name: string }) => e.name === 'أحمد')).toBe(true);
    expect(JSON.stringify(board)).not.toMatch(/7777|55555|3333|savings|goal|review/i);
    expect((await ctx.rawDb.query('SELECT count(*)::int AS n FROM savings_goals WHERE user_id = $1', [b.id])).rows[0]).toEqual({ n: 0 });
  });
});
