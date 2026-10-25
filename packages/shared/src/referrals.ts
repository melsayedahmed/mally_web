/**
 * Referrals («ادعُ أصدقاءك»). Every account has its own code and link.
 *
 * Eligibility (enforced by the server, from its own records):
 * - attribution happens once, when an account is created with a valid code
 *   of another active account (never its own, never changed afterwards; an
 *   invalid or unknown code is ignored and the sign-up goes on);
 * - a referral counts as a successful registration when the referred
 *   account confirms its email (clicks and unconfirmed sign-ups never count;
 *   each account counts once);
 * - it counts as a paid subscriber when the referred account's first payment
 *   request with an amount above zero is approved (pending, rejected,
 *   cancelled, free (100% coupon), trial, granted and reward Pro never count).
 *   An approval is final in this app (there are no refunds); if an
 *   administrator later revokes that Pro, rewards already granted stay.
 *
 * Rewards (independent, repeatable): one month of Pro for every
 * REFERRAL_REGISTRATIONS_PER_REWARD successful registrations, and one more
 * for every REFERRAL_PAID_PER_REWARD paid subscribers. A reward is Pro time
 * (added after the current Pro end, or from now), never a payment.
 *
 * The leaderboard ranks by successful registrations (ties: who reached the
 * count first, then the account number) and grants nothing by itself.
 */
import { z } from 'zod';
import { t } from './i18n';

export const REFERRAL_REGISTRATIONS_PER_REWARD = 5;
export const REFERRAL_PAID_PER_REWARD = 2;
export const REFERRAL_REWARD_MONTHS = 1;
/** How long a referral code from a link is kept on the device before sign-up (days). */
export const REFERRAL_LINK_DAYS = 30;

export const REFERRAL_MILESTONES = ['registrations', 'paid'] as const;
export type ReferralMilestone = (typeof REFERRAL_MILESTONES)[number];
export const REFERRAL_MILESTONE_LABELS: Record<ReferralMilestone, string> = {
  registrations: t('تسجيلات ناجحة'),
  paid: t('اشتراكات Pro مدفوعة'),
};

/** A referred account's progress, without anything that identifies it. */
export type ReferralStatus = 'awaiting_email' | 'registered' | 'paid';
export const REFERRAL_STATUS_LABELS: Record<ReferralStatus, string> = {
  awaiting_email: t('بانتظار تأكيد البريد'),
  registered: t('تسجيل ناجح'),
  paid: t('اشترك في Pro'),
};

/** Codes: the app's are 8 characters from an unambiguous alphabet; older ones 10 hex. */
export const REFERRAL_CODE_PATTERN = /^[A-Z0-9]{8,12}$/;

/** A code as typed or found in a link, normalised; null when it can't be one. */
export function normalizeReferralCode(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const c = v.trim().toUpperCase();
  return REFERRAL_CODE_PATTERN.test(c) ? c : null;
}

/** Rewards earned for a count, and the progress toward the next one ("3 / 5"). */
export function referralProgress(count: number, per: number): { earned: number; current: number; per: number } {
  const n = Math.max(0, Math.floor(count));
  return { earned: Math.floor(n / per), current: n % per, per };
}

export interface ReferralReward {
  milestone: ReferralMilestone;
  milestoneNumber: number;
  /** The referrals counted when it was reached (5, 10, … / 2, 4, …). */
  threshold: number;
  months: number;
  grantedAt: string;
  /** The Pro period it added. */
  startsAt: string;
  endsAt: string;
}

export interface MyReferrals {
  code: string;
  /** Built from the app's configured public address. */
  link: string;
  registrations: number;
  paid: number;
  /** Signed up with the code, email not confirmed yet (not counted). */
  awaitingEmail: number;
  registrationProgress: { earned: number; current: number; per: number };
  paidProgress: { earned: number; current: number; per: number };
  rewardMonths: number;
  rewards: ReferralReward[];
  /** One line per referred account: its order, status and dates — never who it is. */
  referrals: { n: number; status: ReferralStatus; joinedAt: string }[];
  proUntil: string | null;
  leaderboardHidden: boolean;
  /** Rank on the referral leaderboard (null with no successful registration yet). */
  rank: number | null;
}

export interface ReferralLeaderboardEntry {
  rank: number;
  /** Display name, else first name; null when hidden by the account (shown as an anonymous member). */
  name: string | null;
  anonymous: boolean;
  registrations: number;
  paid: number;
  isMe: boolean;
}
export interface ReferralLeaderboard {
  entries: ReferralLeaderboardEntry[];
  /** The signed-in account when outside the shown top (null when it's shown or has no rank). */
  me: ReferralLeaderboardEntry | null;
  participants: number;
}

export interface AdminReferralStats {
  totals: { referrals: number; registrations: number; awaitingEmail: number; paid: number; rewardsRegistrations: number; rewardsPaid: number; monthsGranted: number };
  referrers: {
    userId: number;
    email: string;
    registrations: number;
    awaitingEmail: number;
    paid: number;
    rewardsRegistrations: number;
    rewardsPaid: number;
    /** Rewards reached but not granted (should be 0; reprocess grants them). */
    pending: number;
    lastReferralAt: string;
  }[];
  recent: { id: number; referrer: string; referred: string | null; createdAt: string; qualifiedAt: string | null; paidAt: string | null }[];
}

export const referralSettingsSchema = z.object({ leaderboardHidden: z.boolean({ error: t('قيمة غير صالحة') }) });
