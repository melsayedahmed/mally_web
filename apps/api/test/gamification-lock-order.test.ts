/**
 * One lock order for an account's gamification (migration 0118): the account's XP lock (advisory 4711 + user
 * id) before its profile row. Production deadlocked twice when one transaction updated the profile (the
 * streak) and then waited for the XP lock while another held the XP lock and waited for that profile row.
 *
 * Here: every database function that writes the profile takes the lock first (checked on its definition);
 * with PostgreSQL (TEST_DATABASE_URL) and separate connections, the production scenario deadlocks with the old
 * functions and no longer with the new ones, the waiting transaction holds no lock on the profile while it
 * waits, bursts of concurrent requests of one account cause no deadlock (PostgreSQL's own counter) and award
 * nothing twice, other accounts are never blocked, a rolled back transaction leaves nothing and releases
 * the lock, and the progress page survives a lock error. Synthetic accounts only.
 */
import { todayIn } from '@pfm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { runAsTenant } from '../src/db/tenant';
import { evaluate, summary } from '../src/gamification/engine';
import { type TestContext, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext | undefined;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined;
});
const c = () => ctx!;
const PG = !!process.env.TEST_DATABASE_URL;
const TODAY = () => todayIn('Africa/Cairo');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wait (up to 10 s) until `check` is true. */
async function until(check: () => Promise<boolean>, what: string) {
  for (let i = 0; i < 500; i++) {
    if (await check()) return;
    await sleep(20);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** The lock a backend is waiting for (null: not waiting), and whether it holds any lock on gamification_profiles. */
async function lockState(pid: number) {
  const { rows } = await c().rawDb.query<{ waiting: string | null; on_profiles: boolean }>(
    `SELECT (SELECT locktype FROM pg_locks WHERE pid = $1 AND NOT granted LIMIT 1) AS waiting,
            EXISTS (SELECT 1 FROM pg_locks WHERE pid = $1 AND granted AND relation = 'gamification_profiles'::regclass) AS on_profiles`,
    [pid],
  );
  return rows[0]!;
}

const deadlocks = async () => Number((await c().rawDb.query<{ n: string }>('SELECT deadlocks::text AS n FROM pg_stat_database WHERE datname = current_database()')).rows[0]!.n);
const ledger = async (userId: number) =>
  (await c().rawDb.query<{ action: string; dedupe_key: string; xp: number }>('SELECT action, dedupe_key, xp FROM xp_transactions WHERE user_id = $1 ORDER BY id', [userId])).rows;
const profileOf = async (userId: number) =>
  (await c().rawDb.query<{ total_xp: number; streak_current: number; streak_last_day: string | null; level_seen: number; leaderboard_visibility: string }>(
    'SELECT total_xp, streak_current, streak_last_day::text, level_seen, leaderboard_visibility FROM gamification_profiles WHERE user_id = $1',
    [userId],
  )).rows[0]!;
/** The streak as it was yesterday, so today's first activity advances it (an UPDATE of the profile row). */
const streakFromYesterday = (userId: number) =>
  c().rawDb.query("UPDATE gamification_profiles SET streak_current = 3, streak_started = current_date - 3, streak_last_day = current_date - 1 WHERE user_id = $1", [userId]);

/** The functions before migration 0118 (as in production), to reproduce the deadlock. */
const OLD_FUNCTIONS = /* sql */ `
CREATE OR REPLACE FUNCTION gamification_profile() RETURNS SETOF gamification_profiles
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE uid INTEGER := gamification_require_user();
BEGIN
  INSERT INTO gamification_profiles (user_id) VALUES (uid) ON CONFLICT (user_id) DO NOTHING;
  RETURN QUERY SELECT * FROM gamification_profiles WHERE user_id = uid;
END
$$;
CREATE OR REPLACE FUNCTION record_financial_activity(p_feature TEXT)
RETURNS TABLE (streak INTEGER, started DATE, advanced BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  uid INTEGER := gamification_require_user();
  d   DATE := current_date;
  p   gamification_profiles;
BEGIN
  INSERT INTO gamification_activity (user_id, day, feature) VALUES (uid, d, p_feature) ON CONFLICT DO NOTHING;
  INSERT INTO gamification_profiles (user_id) VALUES (uid) ON CONFLICT (user_id) DO NOTHING;
  SELECT * INTO p FROM gamification_profiles WHERE user_id = uid FOR UPDATE;
  IF p.streak_last_day = d THEN
    RETURN QUERY SELECT p.streak_current, p.streak_started, false;
    RETURN;
  END IF;
  IF p.streak_last_day = d - 1 THEN
    p.streak_current := p.streak_current + 1;
  ELSE
    p.streak_current := 1;
    p.streak_started := d;
  END IF;
  UPDATE gamification_profiles
     SET streak_current = p.streak_current, streak_started = p.streak_started, streak_last_day = d,
         streak_best = greatest(streak_best, p.streak_current)
   WHERE user_id = uid;
  RETURN QUERY SELECT p.streak_current, p.streak_started, true;
END
$$;`;

/**
 * The production deadlock, step by step on two connections of one account:
 *   A: award_xp (takes the XP lock) … then gamification_profile()  — the progress page;
 *   B: record_financial_activity (the streak) … then award_xp       — a "review" page's activity.
 * B starts once A holds the lock; A goes on once B is waiting. Returns both outcomes and B's locks while waiting.
 */
async function productionScenario(userId: number) {
  const raw = c().rawDb;
  let aLocked!: () => void;
  const aHasLock = new Promise<void>((r) => (aLocked = r));
  let bPid = 0;
  let whileWaiting: { waiting: string | null; on_profiles: boolean } | null = null;
  const a = runAsTenant(raw, userId, async (t) => {
    await t.query("SET LOCAL lock_timeout = '20s'");
    await t.query("SELECT award_xp('daily_visit')");
    aLocked();
    await until(async () => bPid > 0 && (await lockState(bPid)).waiting !== null, 'B to wait');
    whileWaiting = await lockState(bPid);
    await t.query('SELECT * FROM gamification_profile()');
  });
  const b = aHasLock.then(() =>
    runAsTenant(raw, userId, async (t) => {
      await t.query("SET LOCAL lock_timeout = '20s'");
      bPid = (await t.query<{ p: number }>('SELECT pg_backend_pid() AS p')).rows[0]!.p;
      await t.query("SELECT * FROM record_financial_activity('debts_review')");
      await t.query("SELECT award_xp('daily_visit')");
    }),
  );
  const [ra, rb] = await Promise.allSettled([a, b]);
  return { a: ra, b: rb, whileWaiting: whileWaiting as { waiting: string | null; on_profiles: boolean } | null };
}

describe('every database function that writes an account\'s profile takes its XP lock first', () => {
  it('checked on the definitions in the database (the XP lock comes before the first write to gamification_profiles)', async () => {
    ctx = await createTestContext();
    const { rows } = await c().rawDb.query<{ name: string; src: string }>(
      `SELECT p.proname AS name, p.prosrc AS src FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosrc ~* '(INSERT INTO|UPDATE)\\s+gamification_profiles|FROM gamification_profiles[^;]*FOR UPDATE'`,
    );
    const writers = rows.map((r) => r.name).sort();
    // Every writer known today (a new one fails here until it is checked the same way).
    expect(writers).toEqual(['award_stock_points', 'award_xp', 'gamification_profile', 'record_financial_activity', 'xp_coverage_backfill', 'xp_grant_milestones', 'xp_price_backfill']);
    for (const r of rows) {
      if (r.name === 'xp_grant_milestones') continue; // the trigger on total_xp increases: only inside the writers above, which hold the lock
      const write = r.src.search(/(INSERT INTO|UPDATE)\s+gamification_profiles|FROM gamification_profiles[^;]*FOR UPDATE/i);
      const lock = r.src.search(/pg_advisory_xact_lock\(4711,/);
      expect(lock, `${r.name}: XP lock`).toBeGreaterThan(-1);
      expect(lock, `${r.name}: XP lock before the profile`).toBeLessThan(write);
    }
    // And the trigger fires only on total_xp increases, which only those writers make.
    const { rows: trig } = await c().rawDb.query<{ def: string }>("SELECT pg_get_triggerdef(oid) AS def FROM pg_trigger WHERE tgname = 'trg_gamification_profiles_xp_milestones'");
    expect(trig[0]!.def).toMatch(/AFTER UPDATE OF total_xp ON public\.gamification_profiles .*WHEN \(\(new\.total_xp > old\.total_xp\)\)/);
  });

  it('XP, streak, daily visit and level are unchanged in behaviour (serial)', async () => {
    ctx = await createTestContext();
    const walletId = await createWallet(c(), 'البنك', '0.00', '2025-01-01');
    const categoryId = (await c().get('/api/categories')).body.data.find((x: { name: string }) => x.name === 'أكل').id;
    for (let i = 0; i < 3; i++) expect((await c().get('/api/gamification')).status).toBe(200);
    expect((await c().post('/api/expenses', { date: TODAY(), amount: '40', walletId, categoryId, description: 'تجربة' })).status).toBe(201);
    const s = (await c().get('/api/gamification')).body.data;
    const rows = await ledger(c().user.id);
    expect(rows.filter((r) => r.action === 'daily_visit')).toHaveLength(1);
    expect(new Set(rows.map((r) => r.dedupe_key)).size).toBe(rows.length);
    expect(s.streak).toMatchObject({ current: 1, activeToday: true });
    expect((await profileOf(c().user.id)).total_xp).toBe(rows.reduce((n, r) => n + r.xp, 0));
    expect((await c().put('/api/gamification/settings', { leaderboardVisibility: 'public' })).status).toBe(200);
    expect((await c().post('/api/gamification/level-up/seen', {})).status).toBe(200);
    expect((await profileOf(c().user.id)).leaderboard_visibility).toBe('public');
  });
});

describe.runIf(PG)('PostgreSQL, separate connections', () => {
  it('the production scenario deadlocks with the old functions (reproduction)', async () => {
    ctx = await createTestContext({ poolMax: 6 });
    await c().get('/api/gamification');
    await c().rawDb.exec(OLD_FUNCTIONS);
    await streakFromYesterday(c().user.id);
    const before = await deadlocks();
    const r = await productionScenario(c().user.id);
    // B updated the profile before waiting (the opposite order), and one of the two was chosen as the victim.
    expect(r.whileWaiting).toMatchObject({ waiting: 'advisory', on_profiles: true });
    const failed = [r.a, r.b].filter((x) => x.status === 'rejected') as PromiseRejectedResult[];
    expect(failed).toHaveLength(1);
    expect((failed[0]!.reason as { code?: string }).code).toBe('40P01');
    expect(await deadlocks()).toBe(before + 1);
  });

  it('the same scenario with the new functions: B waits for the XP lock before touching the profile, both commit, nothing twice', async () => {
    ctx = await createTestContext({ poolMax: 6 });
    await c().get('/api/gamification');
    await streakFromYesterday(c().user.id);
    const before = await deadlocks();
    const xpBefore = await ledger(c().user.id);
    const r = await productionScenario(c().user.id);
    expect(r.a.status, String((r.a as PromiseRejectedResult).reason)).toBe('fulfilled');
    expect(r.b.status, String((r.b as PromiseRejectedResult).reason)).toBe('fulfilled');
    expect(r.whileWaiting).toEqual({ waiting: 'advisory', on_profiles: false });
    expect(await deadlocks()).toBe(before);
    // The streak advanced once; the daily visit was already given (no second one).
    expect(await profileOf(c().user.id)).toMatchObject({ streak_current: 4 });
    expect(await ledger(c().user.id)).toEqual(xpBefore);
  });

  it('award_xp and the streak at the same time, either one first: both commit, the streak advances once, XP once', async () => {
    ctx = await createTestContext({ poolMax: 6 });
    await c().get('/api/gamification');
    const raw = c().rawDb;
    const uid = c().user.id;
    for (const streakFirst of [true, false]) {
      await streakFromYesterday(uid);
      await raw.query("DELETE FROM gamification_activity WHERE user_id = $1 AND day = current_date AND feature = 'debts_review'", [uid]);
      const before = await deadlocks();
      let first!: () => void;
      const started = new Promise<void>((r) => (first = r));
      const streak = (hold: boolean) =>
        runAsTenant(raw, uid, async (t) => {
          await t.query("SELECT * FROM record_financial_activity('debts_review')");
          if (hold) first();
          await t.query("SELECT award_xp('report_reviewed')");
          if (hold) await sleep(300);
        });
      const award = (hold: boolean) =>
        runAsTenant(raw, uid, async (t) => {
          await t.query("SELECT award_xp('report_reviewed')");
          if (hold) first();
          await t.query('SELECT * FROM gamification_profile()');
          await t.query("SELECT * FROM record_financial_activity('debts_review')");
          if (hold) await sleep(300);
        });
      const results = await Promise.allSettled(streakFirst ? [streak(true), started.then(() => award(false))] : [award(true), started.then(() => streak(false))]);
      for (const x of results) expect(x.status, String((x as PromiseRejectedResult).reason)).toBe('fulfilled');
      expect(await deadlocks()).toBe(before);
      expect(await profileOf(uid)).toMatchObject({ streak_current: 4 });
    }
    const rows = await ledger(uid);
    expect(rows.filter((r) => r.action === 'report_reviewed')).toHaveLength(1);
    expect(new Set(rows.map((r) => r.dedupe_key)).size).toBe(rows.length);
  });

  it('an achievement unlocking in two evaluations at once (one already holding the XP lock): the other waits for the lock before writing, unlocked and paid once', async () => {
    ctx = await createTestContext({ poolMax: 6 });
    const walletId = await createWallet(c(), 'البنك', '0.00', '2025-01-01');
    const categoryId = (await c().get('/api/categories')).body.data.find((x: { name: string }) => x.name === 'أكل').id;
    expect((await c().post('/api/expenses', { date: TODAY(), amount: '25', walletId, categoryId, description: 'أول عملية' })).status).toBe(201);
    const raw = c().rawDb;
    const uid = c().user.id;
    // The first-record achievement as if not reached yet (its row and XP removed; the record stays): due again.
    const paid = (await raw.query<{ xp: number }>("DELETE FROM xp_transactions WHERE user_id = $1 AND action = 'achievement_first_step' RETURNING xp", [uid])).rows;
    expect(paid).toHaveLength(1);
    await raw.query('UPDATE gamification_profiles SET total_xp = total_xp - $2 WHERE user_id = $1', [uid, paid[0]!.xp]);
    await raw.query("DELETE FROM user_achievements WHERE user_id = $1 AND achievement = 'first_step'", [uid]);
    const before = await deadlocks();
    let aLocked!: () => void;
    const aHasLock = new Promise<void>((r) => (aLocked = r));
    let bPid = 0;
    let whileWaiting: { waiting: string | null; on_achievements: boolean } | null = null;
    const a = runAsTenant(raw, uid, async (t) => {
      await t.query("SET LOCAL lock_timeout = '20s'");
      await t.query("SELECT award_xp('daily_visit')");
      aLocked();
      await until(async () => bPid > 0 && (await lockState(bPid)).waiting !== null, 'B to wait');
      whileWaiting = (
        await raw.query<{ waiting: string | null; on_achievements: boolean }>(
          `SELECT (SELECT locktype FROM pg_locks WHERE pid = $1 AND NOT granted LIMIT 1) AS waiting,
                  EXISTS (SELECT 1 FROM pg_locks WHERE pid = $1 AND granted AND relation IN ('user_achievements'::regclass, 'user_challenges'::regclass)) AS on_achievements`,
          [bPid],
        )
      ).rows[0]!;
      await evaluate(t);
    });
    const b = aHasLock.then(() =>
      runAsTenant(raw, uid, async (t) => {
        await t.query("SET LOCAL lock_timeout = '20s'");
        bPid = (await t.query<{ p: number }>('SELECT pg_backend_pid() AS p')).rows[0]!.p;
        await evaluate(t);
      }),
    );
    const results = await Promise.allSettled([a, b]);
    for (const x of results) expect(x.status, String((x as PromiseRejectedResult).reason)).toBe('fulfilled');
    expect(whileWaiting).toEqual({ waiting: 'advisory', on_achievements: false });
    expect(await deadlocks()).toBe(before);
    expect((await raw.query("SELECT count(*)::int AS n FROM user_achievements WHERE user_id = $1 AND achievement = 'first_step'", [uid])).rows[0]).toEqual({ n: 1 });
    expect((await ledger(uid)).filter((r) => r.action === 'achievement_first_step')).toHaveLength(1);
    expect((await profileOf(uid)).total_xp).toBe((await ledger(uid)).reduce((n, r) => n + r.xp, 0));
  });

  it('challenge and achievement evaluation at the same time as awards and the streak (one account, many rounds): no deadlock, nothing twice', async () => {
    ctx = await createTestContext({ poolMax: 8 });
    const walletId = await createWallet(c(), 'البنك', '0.00', '2025-01-01');
    const categoryId = (await c().get('/api/categories')).body.data.find((x: { name: string }) => x.name === 'أكل').id;
    const raw = c().rawDb;
    const uid = c().user.id;
    const before = await deadlocks();
    for (let round = 0; round < 6; round++) {
      await streakFromYesterday(uid);
      const jobs: Promise<unknown>[] = [
        runAsTenant(raw, uid, (t) => evaluate(t)),
        runAsTenant(raw, uid, async (t) => {
          await t.query("SELECT award_xp('daily_visit')");
          await evaluate(t);
        }),
        runAsTenant(raw, uid, (t) => summary(t)),
        c().get('/api/gamification'),
        c().get('/api/debts'),
        c().get(`/api/budgets?year=${Number(TODAY().slice(0, 4))}&month=${Number(TODAY().slice(5, 7))}`),
        c().post('/api/expenses', { date: TODAY(), amount: String(10 + round), walletId, categoryId, description: `جولة ${round}` }),
        c().put('/api/gamification/settings', { leaderboardVisibility: 'public' }),
        c().post('/api/gamification/level-up/seen', {}),
      ];
      const results = await Promise.allSettled(jobs);
      for (const x of results) {
        expect(x.status, String((x as PromiseRejectedResult).reason)).toBe('fulfilled');
        const v = (x as PromiseFulfilledResult<{ status?: number }>).value;
        if (v && typeof v === 'object' && 'status' in v) expect([200, 201], JSON.stringify(v).slice(0, 300)).toContain(v.status);
      }
    }
    expect(await deadlocks()).toBe(before);
    const rows = await ledger(uid);
    expect(new Set(rows.map((r) => r.dedupe_key)).size).toBe(rows.length);
    expect(rows.filter((r) => r.action === 'daily_visit')).toHaveLength(1);
    const ach = (await raw.query<{ n: number; d: number }>('SELECT count(*)::int AS n, count(DISTINCT achievement)::int AS d FROM user_achievements WHERE user_id = $1', [uid])).rows[0]!;
    expect(ach.n).toBe(ach.d);
    expect(ach.n).toBeGreaterThan(0);
    const ch = (await raw.query<{ n: number; d: number }>("SELECT count(*)::int AS n, count(DISTINCT challenge || ':' || period_key)::int AS d FROM user_challenges WHERE user_id = $1", [uid])).rows[0]!;
    expect(ch.n).toBe(ch.d);
    expect((await profileOf(uid)).total_xp).toBe(rows.reduce((n, r) => n + r.xp, 0));
  });

  it('ten progress pages at once: one daily visit, the same XP total', async () => {
    ctx = await createTestContext({ poolMax: 8 });
    const before = await deadlocks();
    const pages = await Promise.all(Array.from({ length: 10 }, () => c().get('/api/gamification')));
    for (const p of pages) expect(p.status).toBe(200);
    const rows = await ledger(c().user.id);
    expect(rows.filter((r) => r.action === 'daily_visit')).toHaveLength(1);
    expect((await profileOf(c().user.id)).total_xp).toBe(rows.reduce((n, r) => n + r.xp, 0));
    expect(await deadlocks()).toBe(before);
  });

  it('another account is never blocked by this one\'s XP lock', async () => {
    ctx = await createTestContext({ poolMax: 6 });
    const other = await c().registerUser('lock-other@example.test', testPhone());
    const raw = c().rawDb;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const holding = new Promise<void>((r) => (held = r));
    const holder = runAsTenant(raw, c().user.id, async (t) => {
      await t.query('SELECT gamification_lock()');
      held();
      await gate;
    });
    await holding;
    const started = Date.now();
    await runAsTenant(raw, other.id, async (t) => {
      await t.query("SET LOCAL lock_timeout = '2s'");
      await t.query("SELECT * FROM record_financial_activity('debts_review')");
      await t.query("SELECT award_xp('daily_visit')");
      await evaluate(t);
    });
    expect(Date.now() - started).toBeLessThan(2000);
    release();
    await holder;
    expect((await ledger(other.id)).filter((r) => r.action === 'daily_visit')).toHaveLength(1);
  });

  it('a rolled back transaction leaves no streak, XP or activity, and releases the lock at once', async () => {
    ctx = await createTestContext({ poolMax: 6 });
    await c().get('/api/gamification');
    const raw = c().rawDb;
    const uid = c().user.id;
    await streakFromYesterday(uid);
    const before = { profile: await profileOf(uid), xp: await ledger(uid) };
    await expect(
      runAsTenant(raw, uid, async (t) => {
        await t.query("SELECT * FROM record_financial_activity('debts_review')");
        await t.query("SELECT award_xp('report_reviewed')");
        throw new Error('the request failed');
      }),
    ).rejects.toThrow('the request failed');
    expect(await profileOf(uid)).toEqual(before.profile);
    expect(await ledger(uid)).toEqual(before.xp);
    expect((await raw.query("SELECT count(*)::int AS n FROM gamification_activity WHERE user_id = $1 AND day = current_date AND feature = 'debts_review'", [uid])).rows[0]).toEqual({ n: 0 });
    const t0 = Date.now();
    await runAsTenant(raw, uid, async (t) => {
      await t.query("SET LOCAL lock_timeout = '1s'");
      await t.query('SELECT gamification_lock()');
    });
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it('the progress page runs its writes again after a lock error (the first run undone), and fails only on a second one', async () => {
    ctx = await createTestContext({ poolMax: 6 });
    const raw = c().rawDb;
    const uid = c().user.id;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const holding = new Promise<void>((r) => (held = r));
    // The lock held for 600 ms; the page waits at most 400 ms per run: the first run times out, the second succeeds.
    const holder = runAsTenant(raw, uid, async (t) => {
      await t.query('SELECT gamification_lock()');
      held();
      await gate;
    });
    await holding;
    setTimeout(release, 600);
    const s = await runAsTenant(raw, uid, async (t) => {
      await t.query("SET LOCAL lock_timeout = '400ms'");
      return summary(t);
    });
    await holder;
    expect(s.level.level).toBeGreaterThanOrEqual(1);
    expect((await ledger(uid)).filter((r) => r.action === 'daily_visit')).toHaveLength(1);
    // Held longer than both runs: the page fails (a lock error is never hidden), and nothing of it is saved.
    const xpBefore = await ledger(uid);
    let release2!: () => void;
    const gate2 = new Promise<void>((r) => (release2 = r));
    let held2!: () => void;
    const holding2 = new Promise<void>((r) => (held2 = r));
    const holder2 = runAsTenant(raw, uid, async (t) => {
      await t.query('SELECT gamification_lock()');
      held2();
      await gate2;
    });
    await holding2;
    await expect(
      runAsTenant(raw, uid, async (t) => {
        await t.query("SET LOCAL lock_timeout = '200ms'");
        return summary(t);
      }),
    ).rejects.toMatchObject({ code: '55P03' });
    release2();
    await holder2;
    expect(await ledger(uid)).toEqual(xpBefore);
  });
});
