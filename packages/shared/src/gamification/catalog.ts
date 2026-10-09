/**
 * Financial gamification catalog — the single place for levels, titles,
 * achievements, challenges, leagues and action labels.
 *
 * XP amounts, scopes and caps are NOT here: they live in the database table
 * xp_rules (seeded by migration 0018) and are enforced by award_xp(), so they
 * can be tuned without a deploy and can never be changed by a client. The
 * API serves them alongside this catalog.
 *
 * Product rule: XP rewards behaviour (tracking, planning, consistency,
 * organisation, using the tools) — never amounts of money.
 */

// ---------------------------------------------------------------- levels

export const MAX_LEVEL = 50;

/** Total XP needed to reach `level` (gradually harder: +100, +150, +200 … per level). */
export function xpForLevel(level: number): number {
  if (level <= 1) return 0;
  return 25 * (level - 1) * (level + 2);
}

/** Thresholds for levels 1..MAX_LEVEL (index 0 = level 1). */
export const LEVEL_THRESHOLDS: readonly number[] = Array.from({ length: MAX_LEVEL }, (_, i) => xpForLevel(i + 1));

/** Journey stages: the title of every level from `fromLevel` up to the next stage. */
export const JOURNEY_STAGES = [
  { fromLevel: 1, key: 'beginner', title: 'مبتدئ', english: 'Beginner', icon: 'sprout' },
  { fromLevel: 2, key: 'money_tracker', title: 'متتبّع الأموال', english: 'Money Tracker', icon: 'banknote' },
  { fromLevel: 5, key: 'organizer', title: 'المنظّم المالي', english: 'Financial Organizer', icon: 'layout' },
  { fromLevel: 10, key: 'goal_setter', title: 'واضع الأهداف', english: 'Goal Setter', icon: 'target' },
  { fromLevel: 15, key: 'planner', title: 'المخطّط المالي', english: 'Financial Planner', icon: 'brain' },
  { fromLevel: 20, key: 'investor', title: 'المستثمر', english: 'Investor', icon: 'trending' },
  { fromLevel: 30, key: 'wealth_builder', title: 'باني الثروة', english: 'Wealth Builder', icon: 'gem' },
  { fromLevel: 40, key: 'strategist', title: 'استراتيجي الثروة', english: 'Wealth Strategist', icon: 'landmark' },
  { fromLevel: 50, key: 'master', title: 'الخبير المالي', english: 'Financial Master', icon: 'crown' },
] as const;
export type JourneyStage = (typeof JOURNEY_STAGES)[number];

export function stageForLevel(level: number): JourneyStage {
  let stage: JourneyStage = JOURNEY_STAGES[0];
  for (const s of JOURNEY_STAGES) if (level >= s.fromLevel) stage = s;
  return stage;
}

export interface LevelInfo {
  level: number;
  title: string;
  stage: JourneyStage['key'];
  totalXp: number;
  /** XP at which the current level started. */
  levelStartXp: number;
  /** XP needed for the next level (null at the maximum level). */
  nextLevelXp: number | null;
  /** XP still needed (0 at the maximum level). */
  xpToNext: number;
  /** 0–100 within the current level. */
  progressPercent: number;
}

export function levelInfo(totalXp: number): LevelInfo {
  const xp = Math.max(0, Math.floor(totalXp));
  let level = 1;
  while (level < MAX_LEVEL && xp >= xpForLevel(level + 1)) level++;
  const start = xpForLevel(level);
  const next = level < MAX_LEVEL ? xpForLevel(level + 1) : null;
  const stage = stageForLevel(level);
  return {
    level,
    title: stage.title,
    stage: stage.key,
    totalXp: xp,
    levelStartXp: start,
    nextLevelXp: next,
    xpToNext: next === null ? 0 : next - xp,
    progressPercent: next === null ? 100 : Math.floor(((xp - start) / (next - start)) * 100),
  };
}

// ---------------------------------------------------------------- actions (labels for the XP ledger)

export const XP_CATEGORIES = ['onboarding', 'tracking', 'organizing', 'investing', 'planning', 'reports', 'consistency', 'challenges', 'achievements'] as const;
export type XpCategory = (typeof XP_CATEGORIES)[number];
export const XP_CATEGORY_LABELS: Record<XpCategory, string> = {
  onboarding: 'البداية',
  tracking: 'التسجيل',
  organizing: 'التنظيم',
  investing: 'الاستثمار',
  planning: 'التخطيط',
  reports: 'التقارير',
  consistency: 'الاستمرارية',
  challenges: 'التحديات',
  achievements: 'الإنجازات',
};

const ACTION_LABELS: Record<string, string> = {
  onboarding_completed: 'إكمال الإعداد الأول',
  daily_visit: 'زيارة يومية',
  income_created: 'تسجيل دخل',
  expense_created: 'تسجيل مصروف',
  transfer_created: 'تسجيل تحويل',
  loan_created: 'تسجيل سلفة',
  debt_created: 'تسجيل دين',
  import_completed: 'استيراد بيانات',
  wallet_created: 'إضافة محفظة',
  category_created: 'إضافة تصنيف',
  gold_created: 'إضافة ذهب',
  certificate_created: 'إضافة شهادة بنكية',
  budget_set: 'تحديد ميزانية',
  income_plan_set: 'تخطيط الدخل',
  association_created: 'إضافة جمعية',
  recurring_created: 'إضافة معاملة متكررة',
  goal_created: 'إنشاء هدف مالي',
  goal_milestone: 'مرحلة من هدف مالي',
  report_reviewed: 'مراجعة تقرير',
  data_exported: 'تصدير البيانات',
  streak_7: 'سلسلة 7 أيام',
  streak_14: 'سلسلة 14 يوماً',
  streak_30: 'سلسلة 30 يوماً',
  streak_60: 'سلسلة 60 يوماً',
  streak_100: 'سلسلة 100 يوم',
};

export function xpActionLabel(action: string): string {
  if (ACTION_LABELS[action]) return ACTION_LABELS[action];
  if (action.startsWith('challenge_')) return `تحدٍّ: ${CHALLENGES.find((c) => `challenge_${c.key}` === action)?.title ?? action}`;
  if (action.startsWith('achievement_')) return `إنجاز: ${ACHIEVEMENTS.find((a) => `achievement_${a.key}` === action)?.name ?? action}`;
  return action;
}

/** Streak milestones (days → xp_rules action). */
export const STREAK_MILESTONES = [7, 14, 30, 60, 100] as const;

// ---------------------------------------------------------------- achievements

export const RARITIES = ['common', 'uncommon', 'rare', 'epic', 'legendary'] as const;
export type Rarity = (typeof RARITIES)[number];
export const RARITY_LABELS: Record<Rarity, string> = { common: 'شائع', uncommon: 'غير شائع', rare: 'نادر', epic: 'ملحمي', legendary: 'أسطوري' };

/**
 * Behaviour metrics the server computes for a user (counts of their own
 * records and activity — never amounts). Achievements and one-time
 * challenges are "metric ≥ target".
 */
export type GamificationMetric =
  | 'records'
  | 'transactions'
  | 'budgets'
  | 'gold'
  | 'certificates'
  | 'incomePlans'
  | 'reportsReviewed'
  | 'bestStreak'
  | 'level'
  | 'positiveMonthsRun'
  | 'toolsUsed'
  | 'challengesCompleted'
  | 'assetSetup'
  | 'goalsCompleted';

export interface AchievementDef {
  key: string;
  name: string;
  description: string;
  /** Icon key (rendered by the web app). */
  icon: string;
  category: 'tracking' | 'planning' | 'investing' | 'consistency' | 'mastery';
  rarity: Rarity;
  metric: GamificationMetric;
  target: number;
  /** false: needs a feature the app doesn't have yet (kept for when it exists). */
  available?: boolean;
}

export const ACHIEVEMENTS: AchievementDef[] = [
  { key: 'first_step', name: 'الخطوة الأولى', description: 'سجّل أول عملية مالية.', icon: 'sprout', category: 'tracking', rarity: 'common', metric: 'records', target: 1 },
  { key: 'money_tracker', name: 'متتبّع الأموال', description: 'سجّل 50 عملية دخل أو مصروف.', icon: 'banknote', category: 'tracking', rarity: 'uncommon', metric: 'transactions', target: 50 },
  { key: 'organized', name: 'منظّم', description: 'حدّد أول ميزانية لتصنيف.', icon: 'layout', category: 'planning', rarity: 'common', metric: 'budgets', target: 1 },
  { key: 'gold_collector', name: 'جامع الذهب', description: 'أضف أول عملية شراء ذهب.', icon: 'coins', category: 'investing', rarity: 'common', metric: 'gold', target: 1 },
  { key: 'investor', name: 'مستثمر', description: 'أضف أول شهادة بنكية.', icon: 'scroll', category: 'investing', rarity: 'uncommon', metric: 'certificates', target: 1 },
  { key: 'on_a_roll', name: 'على الطريق', description: 'حافظ على نشاطك المالي 7 أيام متتالية.', icon: 'flame', category: 'consistency', rarity: 'uncommon', metric: 'bestStreak', target: 7 },
  { key: 'consistent', name: 'ملتزم', description: 'حافظ على نشاطك المالي 30 يوماً متتالياً.', icon: 'flame', category: 'consistency', rarity: 'epic', metric: 'bestStreak', target: 30 },
  { key: 'planner', name: 'المخطّط المالي', description: 'استخدم الميزانية وتخطيط الدخل والتقارير.', icon: 'brain', category: 'planning', rarity: 'rare', metric: 'toolsUsed', target: 3 },
  { key: 'wealth_builder', name: 'باني الثروة', description: 'دخلك أكبر من مصروفاتك 3 أشهر متتالية (نسبةً، لا حجماً).', icon: 'gem', category: 'mastery', rarity: 'epic', metric: 'positiveMonthsRun', target: 3 },
  { key: 'goal_setter', name: 'واضع الأهداف', description: 'وصلت إلى المستوى 10.', icon: 'target', category: 'mastery', rarity: 'rare', metric: 'level', target: 10 },
  { key: 'challenger', name: 'متحدٍّ', description: 'أكمل 10 تحديات.', icon: 'trophy', category: 'consistency', rarity: 'rare', metric: 'challengesCompleted', target: 10 },
  { key: 'financial_master', name: 'الخبير المالي', description: 'حافظ على نشاطك المالي 100 يوم متتالٍ.', icon: 'crown', category: 'mastery', rarity: 'legendary', metric: 'bestStreak', target: 100 },
  { key: 'goal_crusher', name: 'محقّق الأهداف', description: 'حقّق أول هدف مالي.', icon: 'target', category: 'planning', rarity: 'rare', metric: 'goalsCompleted', target: 1, available: false },
];

// ---------------------------------------------------------------- challenges

export type ChallengeKind = 'daily' | 'weekly' | 'monthly' | 'once';
export const CHALLENGE_KIND_LABELS: Record<ChallengeKind, string> = { daily: 'يومي', weekly: 'أسبوعي', monthly: 'شهري', once: 'مرة واحدة' };

/** Metrics measured inside the challenge's own period (day / week / month). */
export type ChallengeMetric =
  | 'transactionsLogged'
  | 'expenseDays'
  | 'transactionDays'
  | 'budgetReviewDays'
  | 'savingsRatePercent'
  | 'hasBudget'
  | 'assetSetup'
  | 'hasIncomePlan';

export interface ChallengeDef {
  key: string;
  kind: ChallengeKind;
  title: string;
  description: string;
  metric: ChallengeMetric;
  target: number;
  unit: string;
  /** Judged on the completed period (e.g. a month's savings rate is final only when the month ends). */
  settlesAfterPeriod?: boolean;
}

export const CHALLENGES: ChallengeDef[] = [
  { key: 'daily_log', kind: 'daily', title: 'سجّل يومك', description: 'سجّل معاملة واحدة على الأقل اليوم.', metric: 'transactionsLogged', target: 1, unit: 'معاملة' },
  { key: 'track_week', kind: 'weekly', title: 'تابع أسبوعك', description: 'سجّل مصروفاتك في 7 أيام مختلفة هذا الأسبوع.', metric: 'expenseDays', target: 7, unit: 'يوم' },
  { key: 'budget_review', kind: 'weekly', title: 'راجع ميزانيتك', description: 'افتح صفحة الميزانية وراجع صرفك هذا الأسبوع.', metric: 'budgetReviewDays', target: 1, unit: 'مراجعة' },
  { key: 'consistent_month', kind: 'monthly', title: 'شهر منتظم', description: 'سجّل معاملاتك في 15 يوماً مختلفاً هذا الشهر.', metric: 'transactionDays', target: 15, unit: 'يوم' },
  {
    key: 'savings_discipline',
    kind: 'monthly',
    title: 'انضباط الادخار',
    description: 'ادّخر 10% على الأقل من دخلك هذا الشهر. يُحتسب عند انتهاء الشهر.',
    metric: 'savingsRatePercent',
    target: 10,
    unit: '%',
    settlesAfterPeriod: true,
  },
  { key: 'first_budget', kind: 'once', title: 'ابنِ أول ميزانية', description: 'حدّد ميزانية شهرية لأحد التصنيفات.', metric: 'hasBudget', target: 1, unit: 'ميزانية' },
  { key: 'organize_assets', kind: 'once', title: 'نظّم أصولك', description: 'أضف حساباً بنكياً وسجّل استثماراً (ذهب أو شهادة).', metric: 'assetSetup', target: 2, unit: 'خطوة' },
  { key: 'plan_income', kind: 'once', title: 'خطّط لدخلك', description: 'حدّد الدخل المتوقع لشهر واحد على الأقل.', metric: 'hasIncomePlan', target: 1, unit: 'خطة' },
];

// ---------------------------------------------------------------- leagues

export const LEAGUES = ['bronze', 'silver', 'gold', 'diamond'] as const;
export type League = (typeof LEAGUES)[number];
export const LEAGUE_LABELS: Record<League, string> = { bronze: 'الدوري البرونزي', silver: 'الدوري الفضي', gold: 'الدوري الذهبي', diamond: 'الدوري الماسي' };

/**
 * Monthly leagues. At the end of each month, within each league:
 * - the top `promoteTopPercent`% move up, if they earned at least
 *   `promoteMinXp[league]` XP that month;
 * - the bottom `demoteBottomPercent`% move down (only in leagues with at
 *   least `minMembersForDemotion` members);
 * - members above bronze who earned nothing that month move down one league.
 */
export const LEAGUE_RULES = {
  promoteTopPercent: 20,
  demoteBottomPercent: 20,
  minMembersForDemotion: 5,
  promoteMinXp: { bronze: 300, silver: 600, gold: 1000 } as Record<Exclude<League, 'diamond'>, number>,
  demoteInactive: true,
} as const;

/**
 * How the user appears on the leaderboard: by display name (the default) or
 * as "عضو #XXXX". Only name, XP, level and league are ever shown — never any
 * financial data. (The former "hidden" choice was withdrawn; such users are
 * anonymous.)
 */
export const LEADERBOARD_VISIBILITIES = ['public', 'anonymous'] as const;
export type LeaderboardVisibility = (typeof LEADERBOARD_VISIBILITIES)[number];
export const DEFAULT_LEADERBOARD_VISIBILITY: LeaderboardVisibility = 'public';
export const VISIBILITY_LABELS: Record<LeaderboardVisibility, string> = {
  public: 'إظهار اسمي',
  anonymous: 'الظهور باسم مجهول',
};
