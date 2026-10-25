/**
 * Referrals: codes, attribution, rewards and the referral leaderboard (the
 * rules are in @pfm/shared referrals.ts).
 *
 * Runs with the API's rights (outside any account's row-level-security
 * scope) and always filters by the signed-in account; another account is
 * only ever seen as a count, or on the leaderboard as a public name.
 *
 * Rewards are granted in the same transaction as the event that earns them
 * (the referred account confirming its email, or its paid request being
 * approved), under the referrer's Pro-time lock (billing LIMIT_LOCK); the
 * ledger's unique (account, milestone, number) key makes a retry or a race
 * grant nothing twice. A reward is one month of Pro time (user_plans, source
 * 'referral'): from the end of the account's latest active Pro time, or from
 * now — never a payment, invoice or payment request.
 */
import { randomBytes } from 'node:crypto';
import {
  type AdminReferralStats,
  type MyReferrals,
  REFERRAL_PAID_PER_REWARD,
  REFERRAL_REGISTRATIONS_PER_REWARD,
  REFERRAL_REWARD_MONTHS,
  type ReferralLeaderboard,
  type ReferralLeaderboardEntry,
  type ReferralMilestone,
  type ReferralReward,
  normalizeReferralCode,
  referralProgress,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { mapRows } from '../lib/rows';
import { LIMIT_LOCK, NEXT_START, planState } from './billing.service';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from(randomBytes(8), (b) => ALPHABET[b % ALPHABET.length]).join('');

/** The account's referral profile (its code), created if it has none yet. */
export async function ensureProfile(q: Queryable, userId: number): Promise<{ code: string; leaderboardHidden: boolean }> {
  for (let attempt = 0; ; attempt++) {
    const found = await q.query<{ code: string; leaderboard_hidden: boolean }>('SELECT code, leaderboard_hidden FROM referral_profiles WHERE user_id = $1', [userId]);
    if (found.rows[0]) return { code: found.rows[0].code, leaderboardHidden: found.rows[0].leaderboard_hidden };
    try {
      // A code already taken (1 in 10^12) raises on the unique code: another one.
      await q.query('INSERT INTO referral_profiles (user_id, code) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING', [userId, newCode()]);
    } catch (e) {
      if ((e as { code?: string }).code !== '23505' || attempt > 2) throw e;
    }
  }
}

/**
 * At sign-up (inside the registration transaction): the new account's code,
 * and its referrer when it came with a valid code of another active account.
 * An unknown, malformed or own code is ignored — the sign-up goes on.
 */
export async function onRegistered(q: Queryable, userId: number, referralCode: string | null | undefined): Promise<void> {
  // The new account's own code is made on first read (ensureProfile); a sign-up without a code touches no referral table.
  const code = normalizeReferralCode(referralCode);
  if (!code) return;
  const { rows } = await q.query<{ user_id: number }>(
    `SELECT p.user_id FROM referral_profiles p JOIN users u ON u.id = p.user_id WHERE p.code = $1 AND u.status = 'active' AND p.user_id <> $2`,
    [code, userId],
  );
  if (!rows[0]) return;
  await q.query('INSERT INTO referrals (referrer_id, referred_id) VALUES ($1, $2) ON CONFLICT (referred_id) DO NOTHING', [rows[0].user_id, userId]);
}

/** The referred account confirmed its email: a successful registration (once). */
export async function onEmailVerified(q: Queryable, userId: number): Promise<void> {
  const { rows } = await q.query<{ referrer_id: number }>(
    'UPDATE referrals SET qualified_at = now() WHERE referred_id = $1 AND qualified_at IS NULL RETURNING referrer_id',
    [userId],
  );
  if (rows[0]) await grantEarnedRewards(q, rows[0].referrer_id);
}

/** A payment request was approved: the referred account's first paid one (amount > 0) makes it a paid subscriber (once). */
export async function onPaymentApproved(q: Queryable, userId: number, paymentRequestId: number): Promise<void> {
  const { rows } = await q.query<{ referrer_id: number }>(
    `UPDATE referrals SET paid_at = now(), payment_request_id = $2
      WHERE referred_id = $1 AND paid_at IS NULL
        AND EXISTS (SELECT 1 FROM payment_requests WHERE id = $2 AND user_id = $1 AND status = 'approved' AND amount > 0)
      RETURNING referrer_id`,
    [userId, paymentRequestId],
  );
  if (rows[0]) await grantEarnedRewards(q, rows[0].referrer_id);
}

const PER: Record<ReferralMilestone, number> = { registrations: REFERRAL_REGISTRATIONS_PER_REWARD, paid: REFERRAL_PAID_PER_REWARD };

/**
 * Grant every reward the referrer has reached and not received yet (both
 * milestones). Idempotent: computed from the counts and the ledger under the
 * referrer's lock. Returns how many rewards it granted.
 */
export async function grantEarnedRewards(q: Queryable, referrerId: number): Promise<number> {
  await q.query('SELECT pg_advisory_xact_lock($1, $2)', [LIMIT_LOCK, referrerId]);
  const { rows } = await q.query<{ registrations: number; paid: number; reg_granted: number; paid_granted: number }>(
    `SELECT (SELECT count(*)::int FROM referrals WHERE referrer_id = $1 AND qualified_at IS NOT NULL) AS registrations,
            (SELECT count(*)::int FROM referrals WHERE referrer_id = $1 AND paid_at IS NOT NULL) AS paid,
            (SELECT coalesce(max(milestone_number), 0)::int FROM referral_rewards WHERE user_id = $1 AND milestone = 'registrations') AS reg_granted,
            (SELECT coalesce(max(milestone_number), 0)::int FROM referral_rewards WHERE user_id = $1 AND milestone = 'paid') AS paid_granted`,
    [referrerId],
  );
  const c = rows[0]!;
  let granted = 0;
  for (const [milestone, count, have] of [
    ['registrations', c.registrations, c.reg_granted],
    ['paid', c.paid, c.paid_granted],
  ] as const) {
    const earned = Math.floor(count / PER[milestone]);
    for (let n = have + 1; n <= earned; n++) {
      // One calendar month (interval arithmetic in the app's time zone: 31 Jan → 28/29 Feb), after the latest Pro time.
      const plan = await q.query<{ id: number }>(
        `INSERT INTO user_plans (user_id, source, starts_at, ends_at, note)
         SELECT $1, 'referral', s, s + make_interval(months => $2), $3 FROM (SELECT ${NEXT_START} AS s) x RETURNING id`,
        [referrerId, REFERRAL_REWARD_MONTHS, milestone === 'registrations' ? `referral: ${n * PER.registrations} registrations` : `referral: ${n * PER.paid} paid subscribers`],
      );
      await q.query('INSERT INTO referral_rewards (user_id, milestone, milestone_number, threshold, months, user_plan_id) VALUES ($1, $2, $3, $4, $5, $6)', [
        referrerId,
        milestone,
        n,
        n * PER[milestone],
        REFERRAL_REWARD_MONTHS,
        plan.rows[0]!.id,
      ]);
      granted++;
    }
  }
  return granted;
}

// ---------------------------------------------------------------- the account

const NAME = `coalesce(nullif(btrim(u.display_name), ''), nullif(split_part(btrim(coalesce(u.full_name, '')), ' ', 1), ''), 'عضو #' || upper(substr(md5('pfm-leaderboard:' || u.id), 1, 4)))`;

/** Ranked referrers: successful registrations, ties by who reached the count first, then account number. Active accounts only. */
const RANKED = `
  SELECT r.referrer_id AS user_id,
         count(*) FILTER (WHERE r.qualified_at IS NOT NULL)::int AS registrations,
         count(*) FILTER (WHERE r.paid_at IS NOT NULL)::int AS paid,
         max(r.qualified_at) AS reached_at
    FROM referrals r JOIN users u ON u.id = r.referrer_id AND u.status = 'active'
   GROUP BY r.referrer_id
  HAVING count(*) FILTER (WHERE r.qualified_at IS NOT NULL) > 0`;

export async function myReferrals(db: Database, userId: number, appUrl: string): Promise<MyReferrals> {
  const profile = await ensureProfile(db, userId);
  const [list, rewards, rank, state] = await Promise.all([
    db.query<{ joined_at: Date; qualified_at: Date | null; paid_at: Date | null }>(
      'SELECT created_at AS joined_at, qualified_at, paid_at FROM referrals WHERE referrer_id = $1 ORDER BY created_at, id',
      [userId],
    ),
    db.query(
      `SELECT w.milestone, w.milestone_number, w.threshold, w.months, w.granted_at, p.starts_at, p.ends_at
         FROM referral_rewards w JOIN user_plans p ON p.id = w.user_plan_id WHERE w.user_id = $1 ORDER BY w.granted_at DESC, w.id DESC`,
      [userId],
    ),
    db.query<{ rank: number }>(
      `SELECT rank FROM (SELECT user_id, row_number() OVER (ORDER BY registrations DESC, reached_at, user_id)::int AS rank FROM (${RANKED}) c) x WHERE user_id = $1`,
      [userId],
    ),
    planState(db, userId),
  ]);
  const registrations = list.rows.filter((r) => r.qualified_at).length;
  const paid = list.rows.filter((r) => r.paid_at).length;
  const ledger = mapRows<ReferralReward>(rewards.rows);
  return {
    code: profile.code,
    link: `${appUrl}/register?ref=${encodeURIComponent(profile.code)}`,
    registrations,
    paid,
    awaitingEmail: list.rows.length - registrations,
    registrationProgress: referralProgress(registrations, REFERRAL_REGISTRATIONS_PER_REWARD),
    paidProgress: referralProgress(paid, REFERRAL_PAID_PER_REWARD),
    rewardMonths: ledger.reduce((m, r) => m + r.months, 0),
    rewards: ledger.map((r) => ({ ...r, grantedAt: new Date(r.grantedAt).toISOString(), startsAt: new Date(r.startsAt).toISOString(), endsAt: new Date(r.endsAt).toISOString() })),
    referrals: list.rows.map((r, i) => ({ n: i + 1, status: r.paid_at ? 'paid' : r.qualified_at ? 'registered' : 'awaiting_email', joinedAt: new Date(r.joined_at).toISOString() })),
    proUntil: state.proUntil,
    leaderboardHidden: profile.leaderboardHidden,
    rank: rank.rows[0]?.rank ?? null,
  };
}

/** Appear on the referral leaderboard by name, or as an anonymous member (rank, counts and rewards unchanged). */
export async function setLeaderboardHidden(db: Database, userId: number, hidden: boolean): Promise<void> {
  await ensureProfile(db, userId);
  await db.query('UPDATE referral_profiles SET leaderboard_hidden = $2 WHERE user_id = $1', [userId, hidden]);
}

/** The top referrers (public names only: never an email, phone or anything financial) and the account's own place. */
export async function leaderboard(db: Queryable, userId: number, limit = 10): Promise<ReferralLeaderboard> {
  const { rows } = await db.query<{ rank: number; name: string; hidden: boolean; registrations: number; paid: number; is_me: boolean; participants: number }>(
    `WITH ranked AS (SELECT c.*, row_number() OVER (ORDER BY registrations DESC, reached_at, user_id)::int AS rank, count(*) OVER ()::int AS participants FROM (${RANKED}) c)
     SELECT x.rank, ${NAME} AS name, coalesce(p.leaderboard_hidden, false) AS hidden, x.registrations, x.paid, x.user_id = $1 AS is_me, x.participants
       FROM ranked x JOIN users u ON u.id = x.user_id LEFT JOIN referral_profiles p ON p.user_id = x.user_id
      WHERE x.rank <= $2 OR x.user_id = $1
      ORDER BY x.rank`,
    [userId, limit],
  );
  const entry = (r: (typeof rows)[number]): ReferralLeaderboardEntry => ({
    rank: r.rank,
    name: r.hidden ? null : r.name,
    anonymous: r.hidden || r.name.startsWith('عضو #'),
    registrations: r.registrations,
    paid: r.paid,
    isMe: r.is_me,
  });
  const entries = rows.filter((r) => r.rank <= limit).map(entry);
  const mine = rows.find((r) => r.is_me && r.rank > limit);
  return { entries, me: mine ? entry(mine) : null, participants: rows[0]?.participants ?? 0 };
}

// ---------------------------------------------------------------- administration

/** A referred account's email, shortened for the overview ("ah***@example.com"). */
const MASKED = (col: string) => `CASE WHEN ${col} IS NULL THEN NULL ELSE left(split_part(${col}, '@', 1), 2) || '***@' || split_part(${col}, '@', 2) END`;

export async function adminStats(db: Queryable): Promise<AdminReferralStats> {
  const [totals, referrers, recent] = await Promise.all([
    db.query(
      `SELECT count(*)::int AS referrals,
              count(*) FILTER (WHERE qualified_at IS NOT NULL)::int AS registrations,
              count(*) FILTER (WHERE qualified_at IS NULL)::int AS awaiting_email,
              count(*) FILTER (WHERE paid_at IS NOT NULL)::int AS paid,
              (SELECT count(*)::int FROM referral_rewards WHERE milestone = 'registrations') AS rewards_registrations,
              (SELECT count(*)::int FROM referral_rewards WHERE milestone = 'paid') AS rewards_paid,
              (SELECT coalesce(sum(months), 0)::int FROM referral_rewards) AS months_granted
         FROM referrals`,
    ),
    db.query(
      `SELECT r.referrer_id AS user_id, u.email,
              count(*) FILTER (WHERE r.qualified_at IS NOT NULL)::int AS registrations,
              count(*) FILTER (WHERE r.qualified_at IS NULL)::int AS awaiting_email,
              count(*) FILTER (WHERE r.paid_at IS NOT NULL)::int AS paid,
              (SELECT count(*)::int FROM referral_rewards w WHERE w.user_id = r.referrer_id AND w.milestone = 'registrations') AS rewards_registrations,
              (SELECT count(*)::int FROM referral_rewards w WHERE w.user_id = r.referrer_id AND w.milestone = 'paid') AS rewards_paid,
              max(r.created_at) AS last_referral_at
         FROM referrals r JOIN users u ON u.id = r.referrer_id
        GROUP BY r.referrer_id, u.email
        ORDER BY registrations DESC, max(r.created_at) DESC LIMIT 100`,
    ),
    db.query(
      `SELECT r.id, a.email AS referrer, ${MASKED('b.email')} AS referred, r.created_at, r.qualified_at, r.paid_at
         FROM referrals r JOIN users a ON a.id = r.referrer_id LEFT JOIN users b ON b.id = r.referred_id
        ORDER BY r.created_at DESC, r.id DESC LIMIT 100`,
    ),
  ]);
  const t = totals.rows[0] as Record<string, number>;
  return {
    totals: {
      referrals: t.referrals!,
      registrations: t.registrations!,
      awaitingEmail: t.awaiting_email!,
      paid: t.paid!,
      rewardsRegistrations: t.rewards_registrations!,
      rewardsPaid: t.rewards_paid!,
      monthsGranted: t.months_granted!,
    },
    referrers: mapRows<Omit<AdminReferralStats['referrers'][number], 'pending'>>(referrers.rows).map((r) => ({
      ...r,
      lastReferralAt: new Date(r.lastReferralAt).toISOString(),
      pending:
        Math.floor(r.registrations / REFERRAL_REGISTRATIONS_PER_REWARD) - r.rewardsRegistrations + (Math.floor(r.paid / REFERRAL_PAID_PER_REWARD) - r.rewardsPaid),
    })),
    recent: mapRows<AdminReferralStats['recent'][number]>(recent.rows).map((r) => ({
      ...r,
      createdAt: new Date(r.createdAt).toISOString(),
      qualifiedAt: r.qualifiedAt ? new Date(r.qualifiedAt).toISOString() : null,
      paidAt: r.paidAt ? new Date(r.paidAt).toISOString() : null,
    })),
  };
}

/** Grant any reward an account reached but didn't receive (idempotent: nothing when all are granted). */
export function reprocess(db: Database, userId: number): Promise<number> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query('SELECT 1 FROM users WHERE id = $1', [userId]);
    if (!rows[0]) throw new NotFoundError('الحساب غير موجود');
    return grantEarnedRewards(tx, userId);
  });
}
