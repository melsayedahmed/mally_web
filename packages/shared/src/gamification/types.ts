/** Gamification API contract. */
import { z } from 'zod';
import { isoDate, month, nonNegativeMoney, year } from '../validation/primitives';
import { type AchievementCategory, type ChallengeCategory, type ChallengeDifficulty, type ChallengeKind, type League, type LevelInfo, type Rarity, type XpCategory, XP_CATEGORIES, LEADERBOARD_VISIBILITIES, type LeaderboardVisibility } from './catalog';
import { t } from '../i18n';

export interface XpEntry {
  id: number;
  action: string;
  label: string;
  category: XpCategory;
  xp: number;
  day: string;
  createdAt: string;
}

export interface XpPage {
  items: XpEntry[];
  nextCursor: number | null;
  /** XP of all entries matching the filters. */
  totalXp: number;
}

export interface StreakInfo {
  /** Current run (0 when the last active day was before yesterday). */
  current: number;
  best: number;
  activeToday: boolean;
  lastDay: string | null;
  nextMilestone: number | null;
}

/** «السلسلة» page: the streak, its goals, and the active days of one month (GET /api/gamification/streak). */
export interface StreakDetail extends StreakInfo {
  /** The day the current run started (null when there is none). */
  startedOn: string | null;
  /** The goals on the way, in days: reached once the current run gets there; xp = the points the server awards (null: no points). */
  goals: { days: number; reached: boolean; xp: number | null }[];
  /** The month shown (YYYY-MM) and the days of it you were active. */
  month: string;
  activeDays: string[];
  /** Every active day so far, and the first one (the calendar goes back no further). */
  totalActiveDays: number;
  firstActiveDay: string | null;
}

export interface LeagueInfo {
  league: League;
  label: string;
  period: string;
  periodLabel: string;
  periodXp: number;
  /** Rank within the league this month (null before earning XP this month). */
  rank: number | null;
  members: number;
  endsOn: string;
}

export interface ChallengeState {
  key: string;
  kind: ChallengeKind;
  title: string;
  description: string;
  category: ChallengeCategory;
  difficulty: ChallengeDifficulty;
  /** First day of the challenge's period (null for long-term challenges). */
  startsOn: string | null;
  progress: number;
  target: number;
  unit: string;
  xp: number;
  periodKey: string;
  endsOn: string | null;
  daysLeft: number | null;
  completed: boolean;
  completedAt: string | null;
  settlesAfterPeriod: boolean;
}

export interface AchievementState {
  key: string;
  name: string;
  description: string;
  icon: string;
  category: AchievementCategory;
  rarity: Rarity;
  xp: number;
  progress: number;
  target: number;
  unlockedAt: string | null;
  /** Share of active users who have it (0–100), for rarity context. */
  unlockedPercent: number | null;
}

/** A challenge the user can't take yet, and why. */
export interface LockedChallenge {
  key: string;
  kind: ChallengeKind;
  title: string;
  description: string;
  category: ChallengeCategory;
  difficulty: ChallengeDifficulty;
  xp: number;
  reason: string;
}

/** A past period's challenge: completed, or ended without being completed. */
export interface ChallengeHistoryEntry {
  key: string;
  kind: ChallengeKind;
  title: string;
  category: ChallengeCategory;
  periodKey: string;
  status: 'completed' | 'expired';
  completedAt: string | null;
  progress: number;
  target: number;
  xp: number;
}

/**
 * The user's own savings targets for challenges (private: shown only to the
 * user, never on the leaderboard). Savings = money added to wallets marked as
 * savings wallets, net of what left them to other wallets or as expenses;
 * moving money between two savings wallets is not new saving.
 */
export interface SavingsGoalsState {
  savingsWallets: number;
  monthlySavingsTarget: string | null;
  /** A changed monthly target applies from this month ("YYYY-MM"). */
  monthlyTargetNext: { amount: string | null; from: string } | null;
  savedThisMonth: string;
  emergencyFundTarget: string | null;
  emergencySaved: string;
  emergencyPercent: number | null;
  emergencyStartedAt: string | null;
}

/** The next XP milestone (a bonus granted once when the total reaches it) and the progress toward it. */
export interface XpMilestoneProgress {
  /** The milestone reached before (0 before the first). */
  previous: number;
  next: number;
  bonus: number;
  /** 0–100 from the previous milestone to the next. */
  progressPercent: number;
}

export interface GamificationSummary {
  level: LevelInfo;
  /** Null only if no milestone is configured above the total. */
  milestone: XpMilestoneProgress | null;
  streak: StreakInfo;
  league: LeagueInfo;
  visibility: LeaderboardVisibility;
  /** A level reached since the user last saw the level-up screen. */
  pendingLevelUp: { level: number; title: string; previousLevel: number; xpSinceLevelSeen: number } | null;
  recentXp: XpEntry[];
  challenges: ChallengeState[];
  lockedChallenges: LockedChallenge[];
  challengeHistory: ChallengeHistoryEntry[];
  achievements: AchievementState[];
  goals: SavingsGoalsState;
  /** Months ("YYYY-MM") whose monthly review the user completed (last 12 months). */
  reviewedMonths: string[];
  rules: { action: string; label: string; xp: number; category: XpCategory; scope: string; monthlyCap: number | null; dailyCap: number | null }[];
}

export interface LeaderboardEntry {
  rank: number;
  name: string;
  anonymous: boolean;
  isMe: boolean;
  xp: number;
  level: number;
  title: string;
  league: League;
  /** The member's photo (GET /api/avatars/:key), null without one. */
  avatarKey: string | null;
}

export interface LeaderboardResponse {
  period: string;
  periodLabel: string;
  scope: 'all' | 'league';
  league: League | null;
  entries: LeaderboardEntry[];
  me: LeaderboardEntry | null;
  members: number;
  visibility: LeaderboardVisibility;
}

export const gamificationSettingsSchema = z.object({
  leaderboardVisibility: z.enum(LEADERBOARD_VISIBILITIES, { error: t('اختيار غير صالح') }),
});
export type GamificationSettings = z.infer<typeof gamificationSettingsSchema>;

/** Minimums keep targets meaningful (a tiny target would make the challenge trivial). */
export const SAVINGS_TARGET_LIMITS = { monthlyMin: '100.00', emergencyMin: '1000.00' } as const;

const targetAmount = (min: string, message: string) =>
  z
    .union([nonNegativeMoney, z.literal(''), z.null()])
    .transform((v) => (v === '' ? null : v))
    .refine((v) => v === null || Number(v) >= Number(min), { error: message });

export const savingsGoalsSchema = z
  .object({
    monthlySavingsTarget: targetAmount(SAVINGS_TARGET_LIMITS.monthlyMin, t('الهدف الشهري لا يقل عن 100 ج.م')),
    emergencyFundTarget: targetAmount(SAVINGS_TARGET_LIMITS.emergencyMin, t('صندوق الطوارئ لا يقل عن 1,000 ج.م')),
  })
  .strict();
export type SavingsGoalsInput = z.output<typeof savingsGoalsSchema>;

/** Completing the review of a month (the current one or one of the last 12). */
export const monthlyReviewSchema = z.object({ year, month }).strict();

export const xpHistoryQuerySchema = z
  .object({
    category: z.enum(XP_CATEGORIES).optional(),
    action: z.string().regex(/^[a-z0-9_]{1,60}$/).optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
    before: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(30),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { error: t('تاريخ البداية يجب أن يسبق تاريخ النهاية'), path: ['to'] });
export type XpHistoryQuery = z.infer<typeof xpHistoryQuerySchema>;

/** The month whose active days the streak page shows (this month by default). */
export const streakQuerySchema = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, { error: t('الشهر غير صالح') }).optional() }).strict();
export type StreakQuery = z.infer<typeof streakQuerySchema>;

export const leaderboardQuerySchema = z.object({
  scope: z.enum(['all', 'league']).default('league'),
  period: z.string().regex(/^\d{4}-\d{2}$/).optional(),
});

/** Admin analytics. */
export interface GamificationAdminStats {
  totals: { xpAwarded: number; xpToday: number; profiles: number; activeUsers30d: number; avgXpPerActiveUser: number };
  challenges: { activeNow: number; completedThisMonth: number; byChallenge: { key: string; title: string; completions: number }[] };
  topAchievements: { key: string; name: string; rarity: Rarity; unlocked: number }[];
  levels: { level: number; title: string; users: number }[];
  streaks: { active: number; averageActive: number; longestCurrent: number };
  leagues: { league: League; label: string; users: number }[];
  participation: { visibility: LeaderboardVisibility; users: number }[];
  /** Flags for review — never acted on automatically. */
  flags: {
    xpSpikes: { userId: number; email: string; xpToday: number; avgDaily: number }[];
    capHits: { userId: number; email: string; action: string; attempts: number }[];
    duplicateAttempts: { userId: number; email: string; action: string; attempts: number }[];
    heavyRecordCreation: { userId: number; email: string; created: number }[];
  };
}
