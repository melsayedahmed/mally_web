/** Gamification API contract. */
import { z } from 'zod';
import { isoDate } from '../validation/primitives';
import { type ChallengeKind, type League, type LevelInfo, type Rarity, type XpCategory, XP_CATEGORIES, LEADERBOARD_VISIBILITIES, type LeaderboardVisibility } from './catalog';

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
  category: string;
  rarity: Rarity;
  xp: number;
  progress: number;
  target: number;
  unlockedAt: string | null;
  /** Share of active users who have it (0–100), for rarity context. */
  unlockedPercent: number | null;
}

export interface GamificationSummary {
  level: LevelInfo;
  streak: StreakInfo;
  league: LeagueInfo;
  visibility: LeaderboardVisibility;
  /** A level reached since the user last saw the level-up screen. */
  pendingLevelUp: { level: number; title: string; previousLevel: number; xpSinceLevelSeen: number } | null;
  recentXp: XpEntry[];
  challenges: ChallengeState[];
  achievements: AchievementState[];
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
  leaderboardVisibility: z.enum(LEADERBOARD_VISIBILITIES, { error: 'اختيار غير صالح' }),
});
export type GamificationSettings = z.infer<typeof gamificationSettingsSchema>;

export const xpHistoryQuerySchema = z
  .object({
    category: z.enum(XP_CATEGORIES).optional(),
    action: z.string().regex(/^[a-z0-9_]{1,60}$/).optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
    before: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(30),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { error: 'تاريخ البداية يجب أن يسبق تاريخ النهاية', path: ['to'] });
export type XpHistoryQuery = z.infer<typeof xpHistoryQuerySchema>;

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
