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
import { STOCK_ACHIEVEMENTS, STOCK_CHALLENGES, STOCK_TASKS } from '../investments/stock-rewards';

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
  freelance_client_created: 'إضافة عميل فريلانس',
  freelance_project_created: 'إضافة مشروع فريلانس',
  installment_plan_created: 'تسجيل شراء بالتقسيط',
  gold_sale_recorded: 'تسجيل بيع ذهب',
  cloud_created: 'إنشاء سحابة',
  income_source_created: 'إضافة مصدر دخل',
  zakat_calculated: 'حساب الزكاة',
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
  // Stock-market tasks, challenges and achievements (rules stock_<id>).
  if (action.startsWith('stock_')) {
    const id = action.slice(6);
    const t = STOCK_TASKS.find((x) => x.id === id);
    if (t) return `البورصة — مهمة: ${t.title}`;
    const c = STOCK_CHALLENGES.find((x) => x.id === id);
    if (c) return `البورصة — تحدٍّ: ${c.title}`;
    const a = STOCK_ACHIEVEMENTS.find((x) => x.id === id);
    if (a) return `البورصة — إنجاز: ${a.title}`;
  }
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
  | 'savingsContributionDays'
  | 'emergencyPercent'
  | 'budgetMonthsRun'
  | 'debtsCleared'
  | 'monthlyReviews'
  | 'longTermChallenges'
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
  | 'assetSetup';

export interface AchievementDef {
  key: string;
  name: string;
  description: string;
  /** Icon key (rendered by the web app). */
  icon: string;
  category: AchievementCategory;
  rarity: Rarity;
  metric: GamificationMetric;
  target: number;
}

export const ACHIEVEMENT_CATEGORIES = ['tracking', 'savings', 'planning', 'consistency', 'debt', 'investing', 'mastery'] as const;
export type AchievementCategory = (typeof ACHIEVEMENT_CATEGORIES)[number];
export const ACHIEVEMENT_CATEGORY_LABELS: Record<AchievementCategory, string> = {
  tracking: 'التسجيل',
  savings: 'الادخار',
  planning: 'التخطيط والميزانية',
  consistency: 'الاستمرارية',
  debt: 'إدارة الديون',
  investing: 'الاستثمار',
  mastery: 'محطات الرحلة',
};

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
  { key: 'goal_crusher', name: 'محقّق الأهداف', description: 'أكمل هدف صندوق الطوارئ (100% من المبلغ الذي حددته).', icon: 'target', category: 'savings', rarity: 'epic', metric: 'emergencyPercent', target: 100 },
  { key: 'savings_beginner', name: 'بداية الادخار', description: 'أضف مالاً إلى محفظة ادخار لأول مرة.', icon: 'piggy', category: 'savings', rarity: 'common', metric: 'savingsContributionDays', target: 1 },
  { key: 'budget_master', name: 'سيد الميزانية', description: 'التزم بكل ميزانياتك 3 أشهر مكتملة متتالية.', icon: 'shield', category: 'planning', rarity: 'epic', metric: 'budgetMonthsRun', target: 3 },
  { key: 'debt_fighter', name: 'محارب الديون', description: 'سدّد ديناً بالكامل عبر دفعات مسجلة.', icon: 'landmark', category: 'debt', rarity: 'rare', metric: 'debtsCleared', target: 1 },
  { key: 'financial_reviewer', name: 'المراجع المالي', description: 'أكمل 3 مراجعات شهرية لأموالك.', icon: 'clipboard', category: 'planning', rarity: 'rare', metric: 'monthlyReviews', target: 3 },
  { key: 'journey_explorer', name: 'مستكشف الرحلة', description: 'أكمل 5 تحديات طويلة المدى.', icon: 'compass', category: 'mastery', rarity: 'uncommon', metric: 'longTermChallenges', target: 5 },
];

// ---------------------------------------------------------------- challenges

export type ChallengeKind = 'daily' | 'weekly' | 'monthly' | 'once';
export const CHALLENGE_KIND_LABELS: Record<ChallengeKind, string> = { daily: 'يومي', weekly: 'أسبوعي', monthly: 'شهري', once: 'طويل المدى' };

export const CHALLENGE_CATEGORIES = ['savings', 'spending', 'consistency', 'debt', 'planning'] as const;
export type ChallengeCategory = (typeof CHALLENGE_CATEGORIES)[number];
export const CHALLENGE_CATEGORY_LABELS: Record<ChallengeCategory, string> = {
  savings: 'الادخار',
  spending: 'المصروفات',
  consistency: 'الاستمرارية',
  debt: 'الديون',
  planning: 'التخطيط',
};

export const CHALLENGE_DIFFICULTIES = ['easy', 'medium', 'hard'] as const;
export type ChallengeDifficulty = (typeof CHALLENGE_DIFFICULTIES)[number];
export const CHALLENGE_DIFFICULTY_LABELS: Record<ChallengeDifficulty, string> = { easy: 'سهل', medium: 'متوسط', hard: 'صعب' };

/**
 * What a challenge needs before it is offered. A challenge that can't apply
 * to the user is shown as locked with this explanation, never assigned.
 */
export type ChallengeRequirement = 'savingsWallet' | 'monthlySavingsTarget' | 'emergencyFund' | 'debts' | 'openDebts' | 'budgets';
export const CHALLENGE_REQUIREMENT_LABELS: Record<ChallengeRequirement, string> = {
  savingsWallet: 'يتاح عندما تحدد محفظة ادخار (المحافظ ← تعديل المحفظة).',
  monthlySavingsTarget: 'يتاح عندما تحدد هدف ادخار شهري.',
  emergencyFund: 'يتاح عندما تحدد مبلغ صندوق الطوارئ.',
  debts: 'يتاح عندما يكون لديك دين مسجّل.',
  openDebts: 'يتاح عندما يكون لديك دين لم يُسدَّد بالكامل.',
  budgets: 'يتاح عندما تحدد ميزانية لتصنيف واحد على الأقل.',
};

/**
 * Metrics measured inside the challenge's own period (day / week / month),
 * or over all time for long-term challenges. Every one is computed by the
 * server from the user's own records, never reported by the client.
 */
export type ChallengeMetric =
  | 'expensesLogged'
  | 'featureDays'
  | 'savingsDays'
  | 'reviews'
  | 'activeDays'
  | 'hasSalarySchedule'
  | 'emergencyPercent'
  | 'verifiedRepayments'
  | 'savingsVsTarget'
  | 'withinBudget'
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
  category: ChallengeCategory;
  difficulty: ChallengeDifficulty;
  /**
   * Daily / weekly challenges: 'core' ones are assigned every period; one
   * 'rotating' challenge per period is picked from the eligible pool
   * (deterministically per user and period, then stored for the period).
   */
  rotation?: 'core' | 'rotating';
  requires?: ChallengeRequirement;
  /** featureDays: the activity feature counted (see gamification/actions on the API). */
  feature?: string;
}

export const CHALLENGES: ChallengeDef[] = [
  // ---- daily
  { key: 'daily_log', kind: 'daily', title: 'سجّل يومك', description: 'سجّل معاملة واحدة على الأقل اليوم.', metric: 'transactionsLogged', target: 1, unit: 'معاملة', category: 'consistency', difficulty: 'easy', rotation: 'core' },
  { key: 'daily_expense', kind: 'daily', title: 'لا تنسَ مصروفاً', description: 'سجّل مصروفات اليوم، حتى الصغيرة منها.', metric: 'expensesLogged', target: 1, unit: 'مصروف', category: 'spending', difficulty: 'easy', rotation: 'rotating' },
  { key: 'daily_obligations', kind: 'daily', title: 'راجع التزاماتك القادمة', description: 'افتح تخطيط يوم القبض وراجع ما هو مستحق قبل القبض التالي.', metric: 'featureDays', feature: 'payday_review', target: 1, unit: 'مراجعة', category: 'planning', difficulty: 'easy', rotation: 'rotating' },
  // ---- weekly
  { key: 'track_week', kind: 'weekly', title: 'تابع أسبوعك', description: 'سجّل مصروفاتك في 7 أيام مختلفة هذا الأسبوع.', metric: 'expenseDays', target: 7, unit: 'يوم', category: 'spending', difficulty: 'hard', rotation: 'core' },
  { key: 'budget_review', kind: 'weekly', title: 'راجع ميزانيتك', description: 'افتح صفحة الميزانية وراجع صرفك هذا الأسبوع.', metric: 'budgetReviewDays', target: 1, unit: 'مراجعة', category: 'planning', difficulty: 'easy', rotation: 'core' },
  { key: 'weekly_recurring_review', kind: 'weekly', title: 'راجع اشتراكاتك', description: 'افتح المعاملات المتكررة وتأكد من الاشتراكات والمدفوعات القادمة.', metric: 'featureDays', feature: 'recurring_review', target: 1, unit: 'مراجعة', category: 'planning', difficulty: 'easy', rotation: 'rotating' },
  { key: 'weekly_spending_review', kind: 'weekly', title: 'راجع تقاريرك', description: 'افتح التقرير السنوي أو صدّر تقرير الشهر وراجع صرفك.', metric: 'featureDays', feature: 'report', target: 1, unit: 'مراجعة', category: 'spending', difficulty: 'easy', rotation: 'rotating' },
  { key: 'weekly_saving', kind: 'weekly', title: 'ادّخر هذا الأسبوع', description: 'أضف مالاً إلى محفظة ادخار (تحويل من محفظة أخرى أو دخل فيها) مرة على الأقل.', metric: 'savingsDays', target: 1, unit: 'إيداع', category: 'savings', difficulty: 'medium', rotation: 'rotating', requires: 'savingsWallet' },
  // ---- monthly
  { key: 'consistent_month', kind: 'monthly', title: 'شهر منتظم', description: 'سجّل معاملاتك في 15 يوماً مختلفاً هذا الشهر.', metric: 'transactionDays', target: 15, unit: 'يوم', category: 'consistency', difficulty: 'hard' },
  {
    key: 'savings_discipline',
    kind: 'monthly',
    title: 'انضباط الادخار',
    description: 'ادّخر 10% على الأقل من دخلك هذا الشهر. يُحتسب عند انتهاء الشهر.',
    metric: 'savingsRatePercent',
    target: 10,
    unit: '%',
    settlesAfterPeriod: true,
    category: 'savings',
    difficulty: 'hard',
  },
  { key: 'monthly_review', kind: 'monthly', title: 'المراجعة الشهرية', description: 'أنهِ مراجعة شهر من التقرير الشهري (زر «أنهيت مراجعة الشهر»).', metric: 'reviews', target: 1, unit: 'مراجعة', category: 'planning', difficulty: 'medium' },
  { key: 'planner_pro', kind: 'monthly', title: 'المخطّط المحترف', description: 'حدّث تخطيط يوم القبض هذا الشهر: الجدول أو الخصومات أو تأكيد استلام أو دفع.', metric: 'featureDays', feature: 'payday', target: 1, unit: 'تحديث', category: 'planning', difficulty: 'easy' },
  { key: 'debt_review', kind: 'monthly', title: 'راجع ديونك', description: 'افتح صفحة الديون وراجع ما تبقى منها.', metric: 'featureDays', feature: 'debts_review', target: 1, unit: 'مراجعة', category: 'debt', difficulty: 'easy', requires: 'openDebts' },
  {
    key: 'budget_guardian',
    kind: 'monthly',
    title: 'حارس الميزانية',
    description: 'لا تتجاوز أي ميزانية حددتها هذا الشهر. يُحتسب عند انتهاء الشهر من مصروفاتك الفعلية.',
    metric: 'withinBudget',
    target: 1,
    unit: 'شهر',
    settlesAfterPeriod: true,
    category: 'spending',
    difficulty: 'hard',
    requires: 'budgets',
  },
  {
    key: 'monthly_saver',
    kind: 'monthly',
    title: 'المدّخر الشهري',
    description: 'أضف إلى محافظ الادخار هذا الشهر صافي مبلغ لا يقل عن هدفك الشهري. يُحتسب عند انتهاء الشهر.',
    metric: 'savingsVsTarget',
    target: 100,
    unit: '%',
    settlesAfterPeriod: true,
    category: 'savings',
    difficulty: 'hard',
    requires: 'monthlySavingsTarget',
  },
  // ---- long-term
  { key: 'first_budget', kind: 'once', title: 'ابنِ أول ميزانية', description: 'حدّد ميزانية شهرية لأحد التصنيفات.', metric: 'hasBudget', target: 1, unit: 'ميزانية', category: 'planning', difficulty: 'easy' },
  { key: 'organize_assets', kind: 'once', title: 'نظّم أصولك', description: 'أضف حساباً بنكياً وسجّل استثماراً (ذهب أو شهادة).', metric: 'assetSetup', target: 2, unit: 'خطوة', category: 'planning', difficulty: 'medium' },
  { key: 'plan_income', kind: 'once', title: 'خطّط لدخلك', description: 'حدّد الدخل المتوقع لشهر واحد على الأقل.', metric: 'hasIncomePlan', target: 1, unit: 'خطة', category: 'planning', difficulty: 'easy' },
  { key: 'first_week', kind: 'once', title: 'أسبوعك الأول', description: 'سجّل نشاطاً مالياً في 7 أيام مختلفة (ليس بالضرورة متتالية).', metric: 'activeDays', target: 7, unit: 'يوم', category: 'consistency', difficulty: 'easy' },
  { key: 'setup_payday', kind: 'once', title: 'اضبط يوم القبض', description: 'احفظ جدول مرتبك في تخطيط يوم القبض.', metric: 'hasSalarySchedule', target: 1, unit: 'جدول', category: 'planning', difficulty: 'easy' },
  { key: 'first_savings', kind: 'once', title: 'الخطوة الأولى للادخار', description: 'أضف مالاً إلى محفظة ادخار لأول مرة.', metric: 'savingsDays', target: 1, unit: 'إيداع', category: 'savings', difficulty: 'easy', requires: 'savingsWallet' },
  { key: 'savings_consistency', kind: 'once', title: 'الاستمرار سر النجاح', description: 'أضف مالاً إلى محافظ الادخار في 7 أيام مختلفة.', metric: 'savingsDays', target: 7, unit: 'يوم', category: 'savings', difficulty: 'medium', requires: 'savingsWallet' },
  { key: 'emergency_25', kind: 'once', title: 'صندوق الطوارئ 25%', description: 'ادّخر ربع مبلغ صندوق الطوارئ الذي حددته.', metric: 'emergencyPercent', target: 25, unit: '%', category: 'savings', difficulty: 'medium', requires: 'emergencyFund' },
  { key: 'emergency_50', kind: 'once', title: 'صندوق الطوارئ 50%', description: 'ادّخر نصف مبلغ صندوق الطوارئ.', metric: 'emergencyPercent', target: 50, unit: '%', category: 'savings', difficulty: 'hard', requires: 'emergencyFund' },
  { key: 'emergency_75', kind: 'once', title: 'صندوق الطوارئ 75%', description: 'ادّخر ثلاثة أرباع مبلغ صندوق الطوارئ.', metric: 'emergencyPercent', target: 75, unit: '%', category: 'savings', difficulty: 'hard', requires: 'emergencyFund' },
  { key: 'first_repayment', kind: 'once', title: 'أول سداد', description: 'سجّل دفعة سداد لدين سجّلته في يوم سابق.', metric: 'verifiedRepayments', target: 1, unit: 'دفعة', category: 'debt', difficulty: 'medium', requires: 'debts' },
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
 * How users appear on the leaderboard: by display name (else the first word
 * of the full name). The former "anonymous" and "hidden" choices were
 * withdrawn (migrations 0030, 0032). Only name, XP, level and league are ever
 * shown — never any financial data.
 */
export const LEADERBOARD_VISIBILITIES = ['public'] as const;
export type LeaderboardVisibility = (typeof LEADERBOARD_VISIBILITIES)[number];
export const DEFAULT_LEADERBOARD_VISIBILITY: LeaderboardVisibility = 'public';
export const VISIBILITY_LABELS: Record<LeaderboardVisibility, string> = {
  public: 'إظهار اسمي',
};
