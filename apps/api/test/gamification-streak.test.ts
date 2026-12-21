/**
 * «السلسلة» (GET /api/gamification/streak): the streak as the summary counts it, the goals with the points each
 * milestone awards, and the active days of one month — read from gamification_activity, never from another
 * account, and without writing anything.
 */
import { todayIn } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(async () => {
  await ctx.close();
});

const TODAY = () => todayIn('Africa/Cairo');
const DB_TODAY = async () => (await ctx.rawDb.query<{ d: string }>("SELECT to_char(current_date, 'YYYY-MM-DD') AS d")).rows[0]!.d;
const activity = (userId: number, day: string, feature = 'expense') =>
  ctx.rawDb.query('INSERT INTO gamification_activity (user_id, day, feature) VALUES ($1, $2::date, $3) ON CONFLICT DO NOTHING', [userId, day, feature]);
const plus = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

describe('streak page', () => {
  it('a new account: no streak, every goal ahead with its points (3 days has none), nothing active', async () => {
    const res = await ctx.get('/api/gamification/streak');
    expect(res.status).toBe(200);
    const s = res.body.data;
    expect(s.current).toBe(0);
    expect(s.best).toBe(0);
    expect(s.startedOn).toBeNull();
    expect(s.goals.map((g: { days: number }) => g.days)).toEqual([3, 7, 14, 30, 60, 100]);
    expect(s.goals.every((g: { reached: boolean }) => !g.reached)).toBe(true);
    expect(s.goals[0].xp).toBeNull();
    expect(s.goals.slice(1).every((g: { xp: number | null }) => typeof g.xp === 'number' && g.xp > 0)).toBe(true);
    expect(s.month).toBe(TODAY().slice(0, 7));
  });

  it('the run as the summary counts it, its start, the goals reached, and the month’s active days (each day once, other accounts never)', async () => {
    const day = await DB_TODAY();
    await ctx.rawDb.query('INSERT INTO gamification_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [ctx.user.id]);
    await ctx.rawDb.query('UPDATE gamification_profiles SET streak_current = 8, streak_best = 12, streak_started = $2::date, streak_last_day = $3::date WHERE user_id = $1', [ctx.user.id, plus(day, -8), plus(day, -1)]);
    const month = day.slice(0, 7);
    await activity(ctx.user.id, `${month}-01`);
    await activity(ctx.user.id, `${month}-01`, 'report');
    await activity(ctx.user.id, `${month}-02`);
    const prev = plus(`${month}-01`, -1);
    await activity(ctx.user.id, prev);
    const other = await ctx.registerUser('streak-other@example.com', testPhone());
    await activity(other.id, `${month}-03`);

    const s = (await ctx.get('/api/gamification/streak')).body.data;
    expect(s.current).toBe(8);
    expect(s.best).toBe(12);
    expect(s.activeToday).toBe(false);
    expect(s.startedOn).toBe(plus(day, -8));
    expect(s.nextMilestone).toBe(14);
    expect(s.goals.filter((g: { reached: boolean }) => g.reached).map((g: { days: number }) => g.days)).toEqual([3, 7]);
    expect(s.activeDays).toEqual([`${month}-01`, `${month}-02`]);
    expect(s.totalActiveDays).toBe(3);
    expect(s.firstActiveDay).toBe(prev);

    const before = (await ctx.get(`/api/gamification/streak?month=${prev.slice(0, 7)}`)).body.data;
    expect(before.month).toBe(prev.slice(0, 7));
    expect(before.activeDays).toEqual([prev]);
  });

  it('a run that ended before yesterday shows 0 now (the best stays); a bad month is refused; reading writes nothing', async () => {
    const day = await DB_TODAY();
    await ctx.rawDb.query('INSERT INTO gamification_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [ctx.user.id]);
    await ctx.rawDb.query('UPDATE gamification_profiles SET streak_current = 5, streak_best = 5, streak_started = $2::date, streak_last_day = $3::date WHERE user_id = $1', [ctx.user.id, plus(day, -7), plus(day, -3)]);
    const xpBefore = (await ctx.rawDb.query('SELECT count(*)::int AS n FROM xp_transactions WHERE user_id = $1', [ctx.user.id])).rows[0];
    const s = (await ctx.get('/api/gamification/streak')).body.data;
    expect(s.current).toBe(0);
    expect(s.best).toBe(5);
    expect(s.startedOn).toBeNull();
    expect((await ctx.get('/api/gamification/streak?month=2026-13')).status).toBe(400);
    expect((await ctx.get('/api/gamification/streak?month=abc')).status).toBe(400);
    expect((await ctx.rawDb.query('SELECT count(*)::int AS n FROM xp_transactions WHERE user_id = $1', [ctx.user.id])).rows[0]).toEqual(xpBefore);
  });
});
