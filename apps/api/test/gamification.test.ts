import { todayIn } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import { databaseForUser } from '../src/db/tenant';
import { evaluate, weekStart } from '../src/gamification/engine';
import { finalizeLeagues } from '../src/gamification/platform';
import { type TestContext, type TestUser, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let walletId: number;
let categoryId: number;
let sourceId: number;
const TODAY = () => todayIn('Africa/Cairo');
const shift = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

beforeEach(async () => {
  ctx = await createTestContext();
  walletId = await createWallet(ctx, 'البنك', '0.00', '2025-01-01');
  categoryId = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
  sourceId = (await ctx.get('/api/income-sources')).body.data.find((s: { name: string }) => s.name === 'مرتب').id;
});
afterEach(() => ctx.close());

const as = (u: TestUser) => ({
  get: (url: string) => ctx.request('GET', url, undefined, u.cookie),
  post: (url: string, body: unknown = {}) => ctx.request('POST', url, body, u.cookie),
  put: (url: string, body: unknown) => ctx.request('PUT', url, body, u.cookie),
});
const ledger = async (userId = ctx.user.id) =>
  (await ctx.rawDb.query<{ action: string; xp: number; dedupe_key: string }>('SELECT action, xp, dedupe_key FROM xp_transactions WHERE user_id = $1 ORDER BY id', [userId])).rows;
const totalXp = async (userId = ctx.user.id) =>
  (await ctx.rawDb.query<{ total_xp: number }>('SELECT total_xp FROM gamification_profiles WHERE user_id = $1', [userId])).rows[0]?.total_xp ?? 0;
const sumLedger = async (userId = ctx.user.id) => (await ledger(userId)).reduce((s, r) => s + r.xp, 0);
const expense = (amount = '50', description = 'مصروف') => ctx.post('/api/expenses', { date: TODAY(), amount, walletId, categoryId, description });
const count = async (action: string, userId = ctx.user.id) => (await ledger(userId)).filter((r) => r.action === action).length;

describe('XP awards', () => {
  it('onboarding completion awards +100 exactly once (refreshes and repeats never add more)', async () => {
    await ctx.post('/api/onboarding/complete', {});
    await ctx.post('/api/onboarding/complete', {});
    for (let i = 0; i < 3; i++) await ctx.get('/api/gamification');
    expect(await count('onboarding_completed')).toBe(1);
    expect((await ledger()).find((r) => r.action === 'onboarding_completed')!.xp).toBe(100);
    expect(await count('daily_visit')).toBe(1);
    expect(await totalXp()).toBe(await sumLedger());
  });

  it('onboarding XP is refused while onboarding is not complete (checked in the database)', async () => {
    await ctx.get('/api/gamification');
    expect(await count('onboarding_completed')).toBe(0);
    const { rows } = await ctx.rawDb.query<{ reason: string }>("SELECT reason FROM xp_denials WHERE action = 'onboarding_completed'");
    expect(rows[0]?.reason).toBe('condition');
  });

  it('adding income (+10) and an expense (+5) award XP tied to the record; reading never awards', async () => {
    const inc = await ctx.post('/api/income', { date: TODAY(), amount: '1000', walletId, incomeSourceId: sourceId });
    const exp = await expense();
    const l = await ledger();
    expect(l.find((r) => r.action === 'income_created')).toMatchObject({ xp: 10, dedupe_key: `income_created:income_transactions:${inc.body.data.id}` });
    expect(l.find((r) => r.action === 'expense_created')).toMatchObject({ xp: 5, dedupe_key: `expense_created:expense_transactions:${exp.body.data.id}` });
    const before = await totalXp();
    for (const url of ['/api/income', '/api/expenses', '/api/wallets', '/api/dashboard/overview?year=2026&month=10']) await ctx.get(url);
    expect(await totalXp()).toBe(before);
    // Editing counts as activity but earns no XP.
    await ctx.patch(`/api/expenses/${exp.body.data.id}`, { description: 'تعديل' });
    expect(await totalXp()).toBe(before);
  });

  it('only the first 20 transactions of a month earn XP (income, expenses and transfers share the cap)', async () => {
    for (let i = 0; i < 25; i++) await expense(String(10 + i));
    const tx = (await ledger()).filter((r) => ['income_created', 'expense_created', 'transfer_created'].includes(r.action));
    expect(tx).toHaveLength(20);
    const { rows } = await ctx.rawDb.query<{ attempts: number }>("SELECT attempts FROM xp_denials WHERE action = 'expense_created' AND reason = 'monthly_cap'");
    expect(rows[0]!.attempts).toBe(5);
  });

  it('create → delete → create can never farm beyond the cap; deleted records cannot be referenced', async () => {
    let lastId = 0;
    for (let i = 0; i < 30; i++) {
      const r = await expense('50', 'نفس المصروف');
      lastId = r.body.data.id;
      await ctx.del(`/api/expenses/${lastId}`);
    }
    expect(await count('expense_created')).toBe(20);
    // The server itself can't award XP for a record that no longer exists.
    const { rows } = await ctx.db.query<{ xp: number }>("SELECT award_xp('expense_created', 'expense_transactions', $1) AS xp", [String(lastId)]);
    expect(rows[0]!.xp).toBe(0);
  });

  it('report reviews earn XP once a week, exports once a month', async () => {
    for (let i = 0; i < 3; i++) await ctx.get('/api/reports/annual?year=2026');
    for (let i = 0; i < 2; i++) await ctx.app.inject({ method: 'GET', url: '/api/exports?format=csv&scope=income', headers: { cookie: ctx.user.cookie } });
    expect(await count('report_reviewed')).toBe(1);
    expect(await count('data_exported')).toBe(1);
  });
});

describe('the client can never set XP, levels, achievements, challenges or leagues', () => {
  it('no endpoint accepts them; extra fields are ignored', async () => {
    for (const [method, url] of [
      ['POST', '/api/gamification/xp'],
      ['POST', '/api/gamification/achievements'],
      ['PUT', '/api/gamification/level'],
      ['POST', '/api/gamification/challenges/daily_log/complete'],
    ] as const) {
      expect((await ctx.request(method, url, { xp: 99999 }, ctx.user.cookie)).status).toBe(404);
    }
    const res = await ctx.put('/api/gamification/settings', { leaderboardVisibility: 'public', totalXp: 99999, level: 50, league: 'diamond' });
    expect(res.status).toBe(200);
    expect(await totalXp()).toBeLessThan(1000);
    const { rows } = await ctx.rawDb.query<{ league: string }>('SELECT league FROM gamification_profiles WHERE user_id = $1', [ctx.user.id]);
    expect(rows[0]!.league).toBe('bronze');
  });

  it('the user database role cannot write gamification tables directly (only the reward functions can)', async () => {
    await ctx.get('/api/gamification');
    const attempts = [
      "INSERT INTO xp_transactions (user_id, action, category, cap_group, xp, dedupe_key) VALUES (app_user_id(), 'x', 'tracking', 'x', 5000, 'hack')",
      'UPDATE gamification_profiles SET total_xp = 99999',
      'UPDATE gamification_profiles SET league = $$diamond$$',
      "INSERT INTO user_achievements (user_id, achievement) VALUES (app_user_id(), 'financial_master')",
      "INSERT INTO user_challenges (user_id, challenge, period_key, progress, target, completed_at) VALUES (app_user_id(), 'track_week', 'x', 7, 7, now())",
      "UPDATE league_memberships SET xp = 99999",
      "UPDATE xp_rules SET xp = 10000",
      'DELETE FROM xp_transactions',
    ];
    for (const sql of attempts) await expect(ctx.db.query(sql), sql).rejects.toThrow(/permission denied/);
    // award_xp takes an action, never an amount; unknown or disabled actions give nothing.
    for (const action of ['nonexistent', 'goal_created']) {
      expect((await ctx.db.query<{ xp: number }>('SELECT award_xp($1) AS xp', [action])).rows[0]!.xp).toBe(0);
    }
  });
});

describe('levels', () => {
  it('level-up: notified once, shown once until acknowledged', async () => {
    await ctx.post('/api/onboarding/complete', {}); // 100 XP → level 2
    const s = (await ctx.get('/api/gamification')).body.data;
    expect(s.level).toMatchObject({ level: 2, title: 'متتبّع الأموال' });
    expect(s.pendingLevelUp).toMatchObject({ level: 2, previousLevel: 1 });
    await ctx.get('/api/gamification');
    const notes = (await ctx.get('/api/notifications?category=progress&limit=50')).body.data.items.filter((n: { type: string }) => n.type === 'level_up');
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toContain('المستوى 2');
    await ctx.post('/api/gamification/level-up/seen', {});
    expect((await ctx.get('/api/gamification')).body.data.pendingLevelUp).toBeNull();
  });
});

describe('achievements', () => {
  it('unlock from real records, once, with their XP', async () => {
    await ctx.post('/api/gold', { date: TODAY(), karat: 21, weightGrams: '5', purchasePrice: '20000' });
    await ctx.post('/api/gold', { date: TODAY(), karat: 21, weightGrams: '2', purchasePrice: '8000' });
    await ctx.get('/api/gamification');
    const { rows } = await ctx.rawDb.query<{ achievement: string }>('SELECT achievement FROM user_achievements WHERE user_id = $1 ORDER BY 1', [ctx.user.id]);
    expect(rows.map((r) => r.achievement)).toEqual(['first_step', 'gold_collector']);
    expect(await count('achievement_gold_collector')).toBe(1);
    expect((await ledger()).find((r) => r.action === 'achievement_gold_collector')!.xp).toBe(30);
    expect(await count('gold_created')).toBe(2);
    const a = (await ctx.get('/api/gamification')).body.data.achievements.find((x: { key: string }) => x.key === 'gold_collector');
    expect(a).toMatchObject({ rarity: 'common', unlockedAt: expect.any(String) });
    expect((await ctx.get('/api/notifications?category=progress&limit=50')).body.data.items.filter((n: { type: string }) => n.type === 'achievement')).toHaveLength(2);
  });
});

describe('challenges', () => {
  it('daily challenge completes from real activity, rewards once, and recurs the next day', async () => {
    await expense();
    await expense('60');
    expect(await count('challenge_daily_log')).toBe(1);
    const state = (await ctx.get('/api/gamification')).body.data.challenges.find((c: { key: string }) => c.key === 'daily_log');
    expect(state).toMatchObject({ completed: true, progress: 1, target: 1, xp: 15 });
    // Next day: a new period of the same challenge.
    const tomorrow = shift(TODAY(), 1);
    const r = await expense('70');
    await ctx.rawDb.query('UPDATE expense_transactions SET created_at = $1::date + interval \'12 hours\' WHERE id = $2', [tomorrow, r.body.data.id]);
    await evaluate(ctx.db, tomorrow);
    const keys = (await ledger()).filter((x) => x.action === 'challenge_daily_log').map((x) => x.dedupe_key);
    expect(keys).toEqual([`challenge_daily_log:${TODAY()}`, `challenge_daily_log:${tomorrow}`]);
  });

  it('weekly "track your week" needs expenses on 7 different days; progress and the near-complete notice', async () => {
    const week = weekStart(TODAY());
    // Every new expense is recorded today first, so today must be one of the six counted days: the missing day is another one.
    const todayIdx = [0, 1, 2, 3, 4, 5, 6].find((i) => shift(week, i) === TODAY())!;
    const missing = todayIdx === 6 ? 0 : 6;
    const counted = [0, 1, 2, 3, 4, 5, 6].filter((i) => i !== missing);
    for (const [k, i] of counted.entries()) {
      const r = await expense(String(10 + k));
      await ctx.rawDb.query("UPDATE expense_transactions SET created_at = $1::date + interval '10 hours' WHERE id = $2", [shift(week, i), r.body.data.id]);
    }
    let s = (await ctx.get('/api/gamification')).body.data.challenges.find((c: { key: string }) => c.key === 'track_week');
    expect(s).toMatchObject({ progress: 6, target: 7, completed: false, periodKey: week });
    expect((await ctx.get('/api/notifications?category=progress&limit=50')).body.data.items.some((n: { type: string }) => n.type === 'challenge_near')).toBe(true);
    // A second expense on an already-counted day doesn't help.
    const dup = await expense('99');
    await ctx.rawDb.query("UPDATE expense_transactions SET created_at = $1::date + interval '11 hours' WHERE id = $2", [shift(week, counted[0]!), dup.body.data.id]);
    s = (await ctx.get('/api/gamification')).body.data.challenges.find((c: { key: string }) => c.key === 'track_week');
    expect(s.completed).toBe(false);
    const last = await expense('77');
    await ctx.rawDb.query("UPDATE expense_transactions SET created_at = $1::date + interval '10 hours' WHERE id = $2", [shift(week, missing), last.body.data.id]);
    await ctx.get('/api/gamification');
    expect(await count('challenge_track_week')).toBe(1);
    expect((await ledger()).find((r) => r.action === 'challenge_track_week')!.xp).toBe(150);
  });

  it('one-time "first budget" completes when a budget is set; savings discipline is judged on the finished month', async () => {
    await ctx.put(`/api/budgets/${categoryId}`, { year: 2026, month: 10, scope: 'default', amount: '2000' });
    expect(await count('challenge_first_budget')).toBe(1);
    expect(await count('budget_set')).toBe(1);
    // Last month: income 10,000, expenses 8,000 → 20% saved (target 10%).
    const prev = shift(`${TODAY().slice(0, 7)}-01`, -1);
    await ctx.post('/api/income', { date: prev, amount: '10000', walletId, incomeSourceId: sourceId });
    await ctx.post('/api/expenses', { date: prev, amount: '8000', walletId, categoryId });
    await ctx.get('/api/gamification');
    await ctx.get('/api/gamification');
    const sd = (await ledger()).filter((r) => r.action === 'challenge_savings_discipline');
    expect(sd).toEqual([expect.objectContaining({ xp: 250, dedupe_key: `challenge_savings_discipline:${prev.slice(0, 7)}` })]);
  });
});

describe('streaks', () => {
  it('advances once per day on meaningful actions, rewards milestones once, resets after a missed day', async () => {
    await expense();
    await expense('20');
    let p = (await ctx.rawDb.query<{ streak_current: number; streak_last_day: string }>('SELECT streak_current, streak_last_day FROM gamification_profiles WHERE user_id = $1', [ctx.user.id])).rows[0]!;
    expect(p).toEqual({ streak_current: 1, streak_last_day: TODAY() });
    // "Today" in the database is the Africa/Cairo calendar date.
    expect((await ctx.rawDb.query<{ d: string }>('SELECT current_date::text AS d')).rows[0]!.d).toBe(TODAY());

    // Six days in a row before today → today makes 7.
    await ctx.rawDb.query('UPDATE gamification_profiles SET streak_current = 6, streak_started = $2, streak_last_day = $3 WHERE user_id = $1', [ctx.user.id, shift(TODAY(), -6), shift(TODAY(), -1)]);
    await expense('30');
    await expense('40');
    p = (await ctx.rawDb.query<{ streak_current: number; streak_last_day: string }>('SELECT streak_current, streak_last_day FROM gamification_profiles WHERE user_id = $1', [ctx.user.id])).rows[0]!;
    expect(p.streak_current).toBe(7);
    expect((await ledger()).filter((r) => r.action === 'streak_7')).toEqual([expect.objectContaining({ xp: 50, dedupe_key: `streak_7:${shift(TODAY(), -6)}` })]);
    expect((await ctx.get('/api/gamification')).body.data.streak).toMatchObject({ current: 7, activeToday: true, nextMilestone: 14 });

    // Missed days → the next action starts a new streak.
    await ctx.rawDb.query('UPDATE gamification_profiles SET streak_last_day = $2 WHERE user_id = $1', [ctx.user.id, shift(TODAY(), -3)]);
    expect((await ctx.get('/api/gamification')).body.data.streak.current).toBe(0);
    await expense('50');
    p = (await ctx.rawDb.query<{ streak_current: number; streak_last_day: string }>('SELECT streak_current, streak_last_day FROM gamification_profiles WHERE user_id = $1', [ctx.user.id])).rows[0]!;
    expect(p.streak_current).toBe(1);
  });

  it('visiting or reading does not count as activity', async () => {
    const yesterday = shift(TODAY(), -1);
    await ctx.rawDb.query('UPDATE gamification_profiles SET streak_current = 3, streak_last_day = $2 WHERE user_id = $1', [ctx.user.id, yesterday]);
    await ctx.rawDb.query('DELETE FROM gamification_activity WHERE user_id = $1', [ctx.user.id]);
    for (const url of ['/api/gamification', '/api/dashboard/overview?year=2026&month=10', '/api/expenses', '/api/reports/monthly?year=2026&month=10']) await ctx.get(url);
    const { rows } = await ctx.rawDb.query<{ streak_current: number; streak_last_day: string }>('SELECT streak_current, streak_last_day FROM gamification_profiles WHERE user_id = $1', [ctx.user.id]);
    expect(rows[0]).toEqual({ streak_current: 3, streak_last_day: yesterday });
    expect((await ctx.rawDb.query('SELECT 1 FROM gamification_activity WHERE user_id = $1', [ctx.user.id])).rows).toEqual([]);
  });
});

describe('leaderboards and leagues', () => {
  async function seed() {
    const b = await ctx.registerUser('b@example.com', testPhone());
    const c = await ctx.registerUser('c@example.com', testPhone());
    await ctx.rawDb.query("UPDATE users SET display_name = CASE email WHEN 'user.a@example.com' THEN 'أحمد' WHEN 'b@example.com' THEN 'سارة' ELSE 'محمد' END");
    const month = TODAY().slice(0, 7);
    for (const [u, xp] of [[ctx.user, 300], [b, 900], [c, 600]] as const) {
      await ctx.rawDb.query('INSERT INTO gamification_profiles (user_id, total_xp) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET total_xp = $2', [u.id, xp]);
      await ctx.rawDb.query("INSERT INTO league_memberships (user_id, period, league, xp) VALUES ($1, $2, 'bronze', $3) ON CONFLICT (user_id, period) DO UPDATE SET xp = $3", [u.id, month, xp]);
    }
    // Last month doesn't count for this month's board.
    await ctx.rawDb.query("INSERT INTO league_memberships (user_id, period, league, xp) VALUES ($1, '2000-01', 'bronze', 99999)", [ctx.user.id]);
    return { b, c };
  }

  it('ranks this month by XP earned, everyone by name; no financial data', async () => {
    const { c } = await seed();
    const board = (await ctx.get('/api/gamification/leaderboard?scope=all')).body.data;
    expect(board.entries.map((e: { rank: number; name: string; xp: number; anonymous: boolean }) => [e.rank, e.name, e.xp, e.anonymous])).toEqual([
      [1, 'سارة', 900, false],
      [2, 'محمد', 600, false],
      [3, 'أحمد', 300, false],
    ]);
    expect(board.me).toMatchObject({ rank: 3, isMe: true });
    const keys = new Set(board.entries.flatMap((e: object) => Object.keys(e)));
    expect([...keys].sort()).toEqual(['anonymous', 'avatarKey', 'isMe', 'league', 'level', 'name', 'rank', 'title', 'xp']);
    // Even with financial records, the board carries none of them.
    await ctx.post('/api/expenses', { date: TODAY(), amount: '4321.09', walletId, categoryId, description: 'سري جداً' });
    const after = (await ctx.get('/api/gamification/leaderboard?scope=all')).body.data;
    expect(JSON.stringify(after)).not.toMatch(/@example\.com|balance|amount|income|expense|4321|سري|البنك/);

    // The withdrawn "anonymous" and "hidden" choices are refused and change nothing.
    for (const v of ['anonymous', 'hidden']) {
      expect((await as(c).put('/api/gamification/settings', { leaderboardVisibility: v })).status).toBe(400);
    }
    expect((await as(c).get('/api/gamification')).body.data.visibility).toBe('public');
    expect((await ctx.get('/api/gamification/leaderboard?scope=all')).body.data.entries[1].name).toBe('محمد');
    // The database itself only stores "public".
    await expect(ctx.rawDb.query("UPDATE gamification_profiles SET leaderboard_visibility = 'anonymous' WHERE user_id = $1", [c.id])).rejects.toThrow();
  });

  it('name fallback: display name, else the first word of the full name, else a member number', async () => {
    const { b, c } = await seed();
    await ctx.rawDb.query("UPDATE users SET display_name = NULL, full_name = '  منى   علي  ' WHERE id = $1", [b.id]);
    await ctx.rawDb.query("UPDATE users SET display_name = '   ', full_name = NULL WHERE id = $1", [c.id]);
    const board = (await ctx.get('/api/gamification/leaderboard?scope=all')).body.data;
    expect(board.entries.map((e: { name: string; anonymous: boolean }) => [e.name, e.anonymous])).toEqual([
      ['منى', false],
      [expect.stringMatching(/^عضو #[0-9A-F]{4}$/), true],
      ['أحمد', false],
    ]);
  });

  it('shows names by default, using the display name (or first name) and never financial data', async () => {
    const b = await ctx.registerUser('named@example.com', testPhone());
    await ctx.rawDb.query("UPDATE users SET display_name = 'ليلى' WHERE id = $1", [b.id]);
    expect((await as(b).get('/api/gamification')).body.data.visibility).toBe('public');
    await ctx.rawDb.query("INSERT INTO league_memberships (user_id, period, league, xp) VALUES ($1, $2, 'bronze', 50) ON CONFLICT (user_id, period) DO UPDATE SET xp = 50", [b.id, TODAY().slice(0, 7)]);
    await ctx.post('/api/wallets', { name: 'سري', type: 'cash', openingBalance: '123456.78', openingDate: '2026-01-01' });
    const board = (await ctx.get('/api/gamification/leaderboard?scope=all')).body.data;
    expect(board.entries.find((e: { name: string }) => e.name === 'ليلى')).toMatchObject({ anonymous: false, xp: 50 });
    expect(JSON.stringify(board)).not.toMatch(/123456|named@example\.com/);
  });

  it('month end: top of the league promoted (with enough XP), bottom demoted, inactive demoted; runs once', async () => {
    const prev = shift(`${TODAY().slice(0, 7)}-01`, -1).slice(0, 7);
    const users: number[] = [];
    for (let i = 0; i < 6; i++) users.push((await ctx.registerUser(`l${i}@example.com`, testPhone())).id);
    for (const [i, id] of users.entries()) {
      await ctx.rawDb.query('INSERT INTO gamification_profiles (user_id, league) VALUES ($1, $2)', [id, i < 5 ? 'silver' : 'gold']);
      if (i < 5) await ctx.rawDb.query("INSERT INTO league_memberships (user_id, period, league, xp) VALUES ($1, $2, 'silver', $3)", [id, prev, [1000, 700, 500, 300, 100][i]]);
    }
    await ctx.rawDb.query("UPDATE gamification_profiles SET created_at = now() - interval '90 days'");
    // Some already earned XP this month before the month was closed (their row has the old league).
    const month = TODAY().slice(0, 7);
    for (const id of [users[0]!, users[4]!, users[5]!]) {
      await ctx.rawDb.query('INSERT INTO league_memberships (user_id, period, league, xp) SELECT user_id, $2, league, 15 FROM gamification_profiles WHERE user_id = $1', [id, month]);
    }
    const res = await finalizeLeagues(ctx.rawDb, TODAY());
    expect(res).toMatchObject({ period: prev, promoted: 1, demoted: 2 });
    const { rows } = await ctx.rawDb.query<{ user_id: number; league: string }>('SELECT user_id, league FROM gamification_profiles WHERE user_id = ANY($1) ORDER BY user_id', [users]);
    expect(rows.map((r) => r.league)).toEqual(['gold', 'silver', 'silver', 'silver', 'bronze', 'silver']);
    // This month's rows moved with them (promoted silver → gold, demoted silver → bronze, inactive gold → silver), XP kept.
    const current = await ctx.rawDb.query<{ user_id: number; league: string; xp: number }>('SELECT user_id, league, xp FROM league_memberships WHERE period = $1 AND user_id = ANY($2) ORDER BY user_id', [month, users]);
    expect(current.rows.map((r) => [r.user_id, r.league, r.xp])).toEqual([
      [users[0], 'gold', 15],
      [users[4], 'bronze', 15],
      [users[5], 'silver', 15],
    ]);
    // Last month's rows (its ranks and outcomes) are untouched.
    const closed = await ctx.rawDb.query<{ league: string; xp: number }>('SELECT league, xp FROM league_memberships WHERE period = $1 ORDER BY xp DESC', [prev]);
    expect(closed.rows.map((r) => [r.league, r.xp])).toEqual([['silver', 1000], ['silver', 700], ['silver', 500], ['silver', 300], ['silver', 100]]);
    expect(await finalizeLeagues(ctx.rawDb, TODAY())).toBeNull();
  });

  describe('Bronze → Silver: «رحلتي المالية» shows the league the account was promoted to', () => {
    const prev = () => shift(`${TODAY().slice(0, 7)}-01`, -1).slice(0, 7);
    /** Last month in Bronze with `xp`, alone in its league (so at its top), and XP already earned this month before the month was closed. */
    async function lastMonthInBronze(xp: number) {
      await ctx.get('/api/gamification'); // today's visit: creates this month's row while still in Bronze
      await ctx.rawDb.query("INSERT INTO league_memberships (user_id, period, league, xp) VALUES ($1, $2, 'bronze', $3)", [ctx.user.id, prev(), xp]);
      const before = await ctx.rawDb.query<{ league: string; xp: number }>('SELECT league, xp FROM league_memberships WHERE user_id = $1 AND period = $2', [ctx.user.id, TODAY().slice(0, 7)]);
      expect(before.rows[0]?.league).toBe('bronze');
      return { monthXp: before.rows[0]!.xp, totalXp: await totalXp(), ledger: await ledger() };
    }
    const shown = async () => {
      const s = (await ctx.get('/api/gamification')).body.data;
      const board = (await ctx.get('/api/gamification/leaderboard?scope=league')).body.data;
      return { league: s.league.league, label: s.league.label, board: board.league, me: board.entries.find((e: { isMe: boolean }) => e.isMe)?.league };
    };

    it('at the promotion minimum (300 XP) the account moves to Silver, and the summary and its league board show Silver at once; XP is kept', async () => {
      const before = await lastMonthInBronze(300);
      expect((await shown()).league).toBe('bronze');
      expect(await finalizeLeagues(ctx.rawDb, TODAY())).toMatchObject({ period: prev(), promoted: 1 });
      expect(await shown()).toEqual({ league: 'silver', label: 'الدوري الفضي', board: 'silver', me: 'silver' });
      const row = await ctx.rawDb.query<{ xp: number }>('SELECT xp FROM league_memberships WHERE user_id = $1 AND period = $2', [ctx.user.id, TODAY().slice(0, 7)]);
      expect(row.rows[0]!.xp).toBe(before.monthXp);
      expect(await totalXp()).toBe(before.totalXp);
      expect(await ledger()).toEqual(before.ledger);
    });

    it('one XP below the minimum (299) it stays in Bronze', async () => {
      await lastMonthInBronze(299);
      expect(await finalizeLeagues(ctx.rawDb, TODAY())).toMatchObject({ promoted: 0 });
      expect((await shown()).league).toBe('bronze');
    });

    it('XP earned after the promotion keeps the account in Silver and adds to its month', async () => {
      const before = await lastMonthInBronze(2115);
      await finalizeLeagues(ctx.rawDb, TODAY());
      await expense();
      const after = (await ctx.get('/api/gamification')).body.data.league;
      expect(after.league).toBe('silver');
      expect(after.periodXp).toBeGreaterThan(before.monthXp);
    });

    it('a row left in Bronze after an earlier close (before this fix) is corrected by the next daily run, which closes nothing again', async () => {
      await lastMonthInBronze(2115);
      // As it was: the month closed and the account promoted, but this month's row left in Bronze.
      await ctx.rawDb.query('INSERT INTO league_periods (period) VALUES ($1)', [prev()]);
      await ctx.rawDb.query("UPDATE gamification_profiles SET league = 'silver' WHERE user_id = $1", [ctx.user.id]);
      expect((await shown()).league).toBe('bronze');
      expect(await finalizeLeagues(ctx.rawDb, TODAY())).toBeNull();
      expect((await shown()).league).toBe('silver');
      const closed = await ctx.rawDb.query<{ league: string; xp: number }>('SELECT league, xp FROM league_memberships WHERE user_id = $1 AND period = $2', [ctx.user.id, prev()]);
      expect(closed.rows[0]).toEqual({ league: 'bronze', xp: 2115 });
    });
  });
});

describe('existing users (migration 0032)', () => {
  it('legacy anonymous / hidden profiles appear by name; nothing else changes; safe to run again', async () => {
    const db = await openDatabase();
    try {
      await runMigrations(db, migrations.filter((m) => m.id < '0032'));
      const month = TODAY().slice(0, 7);
      const users = (
        await db.query<{ id: number }>(
          `INSERT INTO users (email, display_name, full_name) VALUES
             ('old.anon@example.com', 'كريم', 'كريم حسن'),
             ('old.first@example.com', NULL, 'هالة محمود'),
             ('old.public@example.com', 'نور', NULL),
             ('old.noname@example.com', NULL, NULL)
           RETURNING id`,
        )
      ).rows.map((r) => r.id);
      // Profiles from before 0030 were stored as 'anonymous' (the old default).
      for (const [i, id] of users.entries()) {
        await db.query(
          `INSERT INTO gamification_profiles (user_id, leaderboard_visibility, total_xp, league, streak_current, streak_best, level_seen)
           VALUES ($1, $2, $3, 'silver', $4, $5, 2)`,
          [id, i === 2 ? 'public' : 'anonymous', 100 * (i + 1), i, i + 3],
        );
        await db.query("INSERT INTO league_memberships (user_id, period, league, xp) VALUES ($1, $2, 'silver', $3)", [id, month, 10 * (i + 1)]);
      }
      const others = async () =>
        (await db.query<Record<string, unknown>>('SELECT * FROM gamification_profiles ORDER BY user_id')).rows.map(({ leaderboard_visibility: _v, updated_at: _u, ...rest }) => rest);
      const userRows = async () => (await db.query('SELECT id, email, display_name, full_name, status FROM users ORDER BY id')).rows;
      const [profilesBefore, usersBefore] = [await others(), await userRows()];

      // Up to 0032 itself: its SQL is re-run below, and later migrations (0112) change leaderboard()'s result type.
      await runMigrations(db, migrations.filter((m) => m.id <= '0032_leaderboard_names'));
      expect((await db.query('SELECT leaderboard_visibility AS v FROM gamification_profiles ORDER BY user_id')).rows).toEqual(users.map(() => ({ v: 'public' })));
      expect(await others()).toEqual(profilesBefore);
      expect(await userRows()).toEqual(usersBefore);

      const board = (await databaseForUser(db, users[0]!).query<{ name: string; anonymous: boolean; xp: number }>('SELECT name, anonymous, xp FROM leaderboard($1, NULL, 20)', [month])).rows;
      expect(board.map((r) => [r.name, r.anonymous])).toEqual([
        [expect.stringMatching(/^عضو #[0-9A-F]{4}$/), true], // no name saved at all
        ['نور', false],
        ['هالة', false], // first word of the full name
        ['كريم', false],
      ]);

      // Idempotent: running the migration's SQL again changes nothing.
      await db.exec(migrations.find((m) => m.id === '0032_leaderboard_names')!.sql);
      expect(await others()).toEqual(profilesBefore);
      expect((await db.query("SELECT count(*)::int AS n FROM gamification_profiles WHERE leaderboard_visibility = 'public'")).rows[0]).toEqual({ n: 4 });

      // A new profile (also one created on demand, with no preference given) shows the name.
      const fresh = (await db.query<{ id: number }>(`INSERT INTO users (email, display_name) VALUES ('fresh.g@example.com', 'جديد') RETURNING id`)).rows[0]!.id;
      await db.query('INSERT INTO gamification_profiles (user_id) VALUES ($1)', [fresh]);
      expect((await db.query('SELECT leaderboard_visibility FROM gamification_profiles WHERE user_id = $1', [fresh])).rows[0]).toEqual({ leaderboard_visibility: 'public' });
      await expect(db.query('UPDATE gamification_profiles SET leaderboard_visibility = NULL WHERE user_id = $1', [fresh])).rejects.toThrow();
    } finally {
      await db.close();
    }
  });

  it('a new user’s profile shows their name by default', async () => {
    const n = await ctx.registerUser('brand.new@example.com', testPhone());
    expect((await as(n).get('/api/gamification')).body.data.visibility).toBe('public');
    const { rows } = await ctx.rawDb.query<{ leaderboard_visibility: string }>('SELECT leaderboard_visibility FROM gamification_profiles WHERE user_id = $1', [n.id]);
    expect(rows[0]?.leaderboard_visibility ?? 'public').toBe('public');
  });
});

describe('isolation', () => {
  it("user B never sees or changes user A's gamification data", async () => {
    await ctx.post('/api/onboarding/complete', {});
    await expense();
    const b = await ctx.registerUser('b@example.com', testPhone());
    const aXp = await totalXp();
    expect((await as(b).get('/api/gamification/xp')).body.data.items).toEqual([]);
    const bs = (await as(b).get('/api/gamification')).body.data;
    expect(bs.level.totalXp).toBeLessThan(aXp);
    expect(bs.recentXp.every((e: { action: string }) => e.action !== 'onboarding_completed')).toBe(true);
    // B's database scope can't reach A's rows, and B's actions don't touch A.
    const bdb = databaseForUser(ctx.rawDb, b.id);
    expect((await bdb.query<{ n: number }>('SELECT count(*)::int AS n FROM xp_transactions')).rows[0]!.n).toBe(bs.recentXp.length);
    expect((await bdb.query('SELECT * FROM gamification_profiles WHERE user_id = $1', [ctx.user.id])).rows).toEqual([]);
    await as(b).put('/api/gamification/settings', { leaderboardVisibility: 'public' });
    expect(await totalXp()).toBe(aXp);
    const { rows } = await ctx.rawDb.query<{ leaderboard_visibility: string }>('SELECT leaderboard_visibility FROM gamification_profiles WHERE user_id = $1', [ctx.user.id]);
    expect(rows[0]!.leaderboard_visibility).toBe('public');
  });

  it('XP history filters by category and date and pages by cursor', async () => {
    await ctx.post('/api/onboarding/complete', {});
    for (let i = 0; i < 5; i++) await expense(String(10 + i));
    const all = (await ctx.get('/api/gamification/xp?limit=3')).body.data;
    expect(all.items).toHaveLength(3);
    const next = (await ctx.get(`/api/gamification/xp?limit=3&before=${all.nextCursor}`)).body.data;
    expect(next.items[0].id).toBeLessThan(all.items[2].id);
    const tracking = (await ctx.get('/api/gamification/xp?category=tracking')).body.data;
    expect(tracking.items.every((e: { category: string }) => e.category === 'tracking')).toBe(true);
    expect(tracking.totalXp).toBe(25);
    expect((await ctx.get('/api/gamification/xp?from=2000-01-01&to=2000-01-02')).body.data.items).toEqual([]);
  });
});

describe('admin analytics', () => {
  it('admins get aggregates and abuse flags; others get 403', async () => {
    for (let i = 0; i < 22; i++) await expense(String(10 + i));
    expect((await ctx.get('/api/admin/analytics/gamification')).status).toBe(403);
    await ctx.rawDb.query("UPDATE users SET role = 'admin' WHERE id = $1", [ctx.user.id]);
    const s = (await ctx.get('/api/admin/analytics/gamification')).body.data;
    expect(s.totals.xpAwarded).toBeGreaterThan(0);
    expect(s.totals.xpToday).toBe(s.totals.xpAwarded);
    expect(s.flags.capHits[0]).toMatchObject({ action: 'expense_created', attempts: 2 });
    expect(s.leagues.find((l: { league: string }) => l.league === 'bronze').users).toBe(1);
    expect(s.levels.reduce((n: number, l: { users: number }) => n + l.users, 0)).toBe(1);
  });
});

describe('configuration', () => {
  it('every challenge and achievement has an enabled reward rule in xp_rules', async () => {
    const { ACHIEVEMENTS, CHALLENGES } = await import('@pfm/shared');
    const { rows } = await ctx.rawDb.query<{ action: string; enabled: boolean }>('SELECT action, enabled FROM xp_rules');
    const enabled = new Set(rows.filter((r) => r.enabled).map((r) => r.action));
    for (const c of CHALLENGES) expect(enabled.has(`challenge_${c.key}`), c.key).toBe(true);
    for (const a of ACHIEVEMENTS) expect(enabled.has(`achievement_${a.key}`), a.key).toBe(true);
    // Rules for features that don't exist yet stay disabled until they do (goal_crusher is reached through the emergency fund),
    // and the daily XP for typing gold (0144) and stock (0145) prices is off: those prices now arrive automatically.
    expect(rows.filter((r) => !r.enabled).map((r) => r.action).sort()).toEqual(['daily_gold_prices', 'daily_stock_prices', 'goal_created', 'goal_milestone']);
  });
});
