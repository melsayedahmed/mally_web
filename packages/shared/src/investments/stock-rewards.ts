/**
 * Stock-market tasks, challenges and achievements — the catalog.
 *
 * Points are NOT here: they live in the database table stock_point_rules
 * (seeded by migration 0048) and are read by award_stock_points(), so they
 * can be tuned without a deploy and are never sent by a client. Every id
 * below has exactly one rule row (checked by a test).
 *
 * Product rules
 * - Points reward learning, analysis, record-keeping and regular reviews —
 *   never money: not amounts invested, trading volume, profit or loss.
 * - Every reward needs evidence the server can verify: a stored record
 *   (transactions, dividends, journal entries, saved scenarios, targets,
 *   alerts, prices, goals, corporate actions — with their own timestamps,
 *   so history before launch counts), or an interaction the API recorded
 *   when it actually served that analysis with real data (from launch on;
 *   past views were never stored and are not invented).
 * - Each task and achievement is awarded once; lifetime challenges once;
 *   weekly / monthly challenges once per window. Repeating a view, or
 *   creating duplicate records, adds nothing.
 * - Points are a separate ledger: never money, never part of balances,
 *   holdings, returns or the app's XP leagues.
 */
import { t as tl } from '../i18n';

// ---------------------------------------------------------------- interactions (recorded by the API)

/** Analyses and reviews the API records when it serves them with real data (once per kind, reference and day). */
export const STOCK_INTERACTIONS = [
  'holdings_review',
  'pl_review',
  'allocation_review',
  'performance_review',
  'risk_review',
  'volatility_review',
  'benchmark_compare',
  'rebalance_review',
  'price_chart',
  'dividend_history',
  'reinvestment_sim',
  'indices_review',
  'news_review',
  'corporate_action_review',
  'offering_review',
] as const;
export type StockInteraction = (typeof STOCK_INTERACTIONS)[number];

/** The analysis tools (the "explore" challenges and the learning path count these). */
export const ANALYSIS_INTERACTIONS: readonly StockInteraction[] = [
  'pl_review',
  'allocation_review',
  'performance_review',
  'risk_review',
  'volatility_review',
  'benchmark_compare',
  'rebalance_review',
  'price_chart',
  'dividend_history',
  'reinvestment_sim',
];
/** Reviews that count toward the weekly review. */
export const REVIEW_INTERACTIONS: readonly StockInteraction[] = ['holdings_review', 'pl_review', 'allocation_review', 'performance_review', 'risk_review', 'dividend_history', 'rebalance_review'];
/** Need a licensed market-data provider (prices) or news source. */
export const PROVIDER_INTERACTIONS: readonly StockInteraction[] = ['benchmark_compare', 'indices_review'];
export const NEWS_INTERACTIONS: readonly StockInteraction[] = ['news_review'];

// ---------------------------------------------------------------- record evidence

/** Stored records that prove an activity (each has its own creation time). */
export type StockRecordEvidence =
  | 'buy'
  | 'sell'
  | 'dividend'
  | 'journal'
  | 'decision_review'
  | 'scenario'
  | 'targets'
  | 'alert'
  | 'price'
  | 'goal'
  | 'corporate_action'
  // Subscriptions: an offering you follow, a rights entitlement, an eligibility check, an application you submitted,
  // a final allocation result, an application completed with every amount reconciled, and its outcome review.
  | 'offering'
  | 'rights_entitlement'
  | 'eligibility_review'
  | 'application'
  | 'allocation_result'
  | 'subscription_reconciled'
  | 'subscription_review';

export type StockTaskGroup = 'portfolio' | 'analysis' | 'dividends' | 'market' | 'subscriptions' | 'records';
export const STOCK_TASK_GROUPS: Readonly<Record<StockTaskGroup, string>> = {
  portfolio: tl('إدارة المحفظة'),
  analysis: tl('التحليل والمعرفة'),
  dividends: tl('التوزيعات'),
  market: tl('متابعة السوق'),
  subscriptions: tl('الاكتتابات وحقوق الاكتتاب'),
  records: tl('السجلات'),
};

export interface StockTaskDef {
  id: string;
  group: StockTaskGroup;
  title: string;
  description: string;
  /** What proves it (shown to the user). */
  evidence: { kind: 'record'; record: StockRecordEvidence } | { kind: 'interaction'; interaction: StockInteraction };
  /** Where to do it (a page in the app). */
  href: string;
}

export const STOCK_TASKS: readonly StockTaskDef[] = [
  // Portfolio
  { id: 't_record_buy', group: 'portfolio', title: tl('سجّل عملية شراء'), description: tl('أول عملية شراء أسهم مسجلة في أي محفظة.'), evidence: { kind: 'record', record: 'buy' }, href: '/investments' },
  { id: 't_record_sell', group: 'portfolio', title: tl('سجّل عملية بيع'), description: tl('أول عملية بيع مسجلة — تُحسب منها الأرباح المحققة.'), evidence: { kind: 'record', record: 'sell' }, href: '/investments' },
  { id: 't_review_holdings', group: 'portfolio', title: tl('راجع أسهمك الحالية'), description: tl('افتح محفظة فيها أسهم مملوكة واطّلع على جدول الأسهم.'), evidence: { kind: 'interaction', interaction: 'holdings_review' }, href: '/investments' },
  { id: 't_review_pl', group: 'portfolio', title: tl('راجع أرباحك وخسائرك المحققة'), description: tl('افتح تقرير الأرباح المحققة وفيه عمليات بيع أو توزيعات.'), evidence: { kind: 'interaction', interaction: 'pl_review' }, href: '/investments/realized' },
  { id: 't_review_allocation', group: 'portfolio', title: tl('راجع توزيع المحفظة'), description: tl('اطّلع على أوزان الأسهم والتركّز في محفظة فيها أسهم.'), evidence: { kind: 'interaction', interaction: 'allocation_review' }, href: '/investments' },
  { id: 't_set_targets', group: 'portfolio', title: tl('حدّد أوزاناً مستهدفة'), description: tl('احفظ نسباً مستهدفة للأسهم أو النقدية في «إعادة التوازن».'), evidence: { kind: 'record', record: 'targets' }, href: '/investments' },
  { id: 't_rebalance_analysis', group: 'portfolio', title: tl('حلّل إعادة التوازن'), description: tl('افتح «إعادة التوازن» بعد حفظ أوزان مستهدفة لترى الفرق والصفقات التقديرية.'), evidence: { kind: 'interaction', interaction: 'rebalance_review' }, href: '/investments' },
  { id: 't_benchmark', group: 'portfolio', title: tl('قارن محفظتك بالمؤشر'), description: tl('قارن أداء المحفظة بمؤشر السوق في «الأداء والمخاطر» (يتطلب مزود أسعار مرخصاً).'), evidence: { kind: 'interaction', interaction: 'benchmark_compare' }, href: '/investments' },
  // Analysis
  { id: 't_price_chart', group: 'analysis', title: tl('افتح رسم سعر سهم'), description: tl('اطّلع على تاريخ أسعار سهم مسجل له سعر واحد على الأقل.'), evidence: { kind: 'interaction', interaction: 'price_chart' }, href: '/investments' },
  { id: 't_performance_review', group: 'analysis', title: tl('راجع الأداء عبر الوقت'), description: tl('افتح «الأداء والمخاطر» لمحفظة لها قيم مسجلة في تاريخين أو أكثر.'), evidence: { kind: 'interaction', interaction: 'performance_review' }, href: '/investments' },
  { id: 't_risk_review', group: 'analysis', title: tl('راجع مخاطر المحفظة'), description: tl('اطّلع على تحليل المخاطر والعائد الشهري لمحفظة لها بيانات كافية.'), evidence: { kind: 'interaction', interaction: 'risk_review' }, href: '/investments' },
  { id: 't_volatility_review', group: 'analysis', title: tl('راجع التذبذب أو أقصى تراجع'), description: tl('يُحسب عند توفر بيانات كافية (20 قراءة منتظمة على الأقل للتذبذب).'), evidence: { kind: 'interaction', interaction: 'volatility_review' }, href: '/investments' },
  { id: 't_what_if', group: 'analysis', title: tl('احفظ سيناريو «ماذا لو؟»'), description: tl('جرّب تغيّر الأسعار واحفظ السيناريو.'), evidence: { kind: 'record', record: 'scenario' }, href: '/investments' },
  { id: 't_journal_entry', group: 'analysis', title: tl('اكتب ملاحظة قرار'), description: tl('ملاحظة في سجل القرارات فيها أطروحة أو مخاطر أو افتراضات (20 حرفاً على الأقل).'), evidence: { kind: 'record', record: 'journal' }, href: '/investments' },
  { id: 't_decision_review', group: 'analysis', title: tl('راجع قراراً سابقاً'), description: tl('أضف النتيجة أو الدروس المستفادة إلى ملاحظة قرار.'), evidence: { kind: 'record', record: 'decision_review' }, href: '/investments' },
  // Dividends
  { id: 't_record_dividend', group: 'dividends', title: tl('سجّل توزيعات مستلمة'), description: tl('أول توزيعات نقدية مستلمة مسجلة.'), evidence: { kind: 'record', record: 'dividend' }, href: '/investments' },
  { id: 't_dividend_history', group: 'dividends', title: tl('راجع سجل التوزيعات'), description: tl('افتح تبويب التوزيعات لمحفظة فيها توزيعات مسجلة (المجاميع بالشهر والسنة).'), evidence: { kind: 'interaction', interaction: 'dividend_history' }, href: '/investments' },
  { id: 't_reinvestment_sim', group: 'dividends', title: tl('جرّب محاكاة إعادة الاستثمار'), description: tl('محاكاة إعادة استثمار توزيعات مستلمة فعلاً.'), evidence: { kind: 'interaction', interaction: 'reinvestment_sim' }, href: '/investments' },
  // Market
  { id: 't_indices', group: 'market', title: tl('اطّلع على مؤشرات السوق'), description: tl('مؤشرات البورصة في لوحة التحكم (يتطلب مزود أسعار مرخصاً).'), evidence: { kind: 'interaction', interaction: 'indices_review' }, href: '/' },
  { id: 't_news', group: 'market', title: tl('اطّلع على أخبار أسهمك'), description: tl('عناوين الأخبار المرتبطة بأسهمك (يتطلب مصدر أخبار مرخصاً).'), evidence: { kind: 'interaction', interaction: 'news_review' }, href: '/investments' },
  { id: 't_corporate_action', group: 'market', title: tl('راجع إجراءً مؤسسياً'), description: tl('افتح تفاصيل إجراء مؤسسي مسجل (توزيع مجاني، تجزئة، اكتتاب…).'), evidence: { kind: 'interaction', interaction: 'corporate_action_review' }, href: '/investments/actions' },
  { id: 't_price_alert', group: 'market', title: tl('أنشئ تنبيه سعر'), description: tl('تنبيه عند وصول سهم لسعر تحدده.'), evidence: { kind: 'record', record: 'alert' }, href: '/investments' },
  // Subscriptions — points for following the process carefully, never for the amount applied for or allocated.
  { id: 't_offering_review', group: 'subscriptions', title: tl('راجع إعلاناً رسمياً لطرح'), description: tl('افتح تفاصيل طرح له رابط إعلان رسمي أو نشرة اكتتاب.'), evidence: { kind: 'interaction', interaction: 'offering_review' }, href: '/investments/subscriptions' },
  { id: 't_record_offering', group: 'subscriptions', title: tl('تابع فرصة اكتتاب'), description: tl('أضف طرحاً من تقويم الطروحات أو سجّله من الإعلان الرسمي.'), evidence: { kind: 'record', record: 'offering' }, href: '/investments/subscriptions?tab=opportunities' },
  { id: 't_rights_entitlement', group: 'subscriptions', title: tl('سجّل حق اكتتاب'), description: tl('سجّل حقوق الاكتتاب المستحقة لك عن سهم تملكه.'), evidence: { kind: 'record', record: 'rights_entitlement' }, href: '/investments/subscriptions?tab=rights' },
  { id: 't_eligibility_review', group: 'subscriptions', title: tl('راجع أحقيتك في الاكتتاب'), description: tl('احسب الأحقية من رصيدك في تاريخ الاستحقاق أو أكدها من كشف السمسار.'), evidence: { kind: 'record', record: 'eligibility_review' }, href: '/investments/subscriptions?tab=rights' },
  { id: 't_track_application', group: 'subscriptions', title: tl('تابع طلب اكتتاب'), description: tl('سجّل طلب اكتتاب قدّمته فعلاً.'), evidence: { kind: 'record', record: 'application' }, href: '/investments/subscriptions?tab=applications' },
  { id: 't_record_allocation', group: 'subscriptions', title: tl('سجّل نتيجة التخصيص'), description: tl('سجّل النتيجة النهائية الرسمية لتخصيص طلب (حتى لو لم يُخصَّص لك شيء).'), evidence: { kind: 'record', record: 'allocation_result' }, href: '/investments/subscriptions?tab=applications' },
  { id: 't_reconcile_subscription', group: 'subscriptions', title: tl('طابق مدفوعات اكتتاب'), description: tl('أكمل طلباً تطابقت فيه المدفوعات مع الأسهم المستلمة والاسترداد والرسوم.'), evidence: { kind: 'record', record: 'subscription_reconciled' }, href: '/investments/subscriptions?tab=applications' },
  { id: 't_subscription_review', group: 'subscriptions', title: tl('راجع نتيجة اكتتاب'), description: tl('اكتب مراجعة لطلب مكتمل: ماذا حدث وماذا ستفعل في المرة القادمة.'), evidence: { kind: 'record', record: 'subscription_review' }, href: '/investments/subscriptions?tab=applications' },
  // Records
  { id: 't_manual_price', group: 'records', title: tl('سجّل سعراً'), description: tl('أول سعر سهم تسجله بنفسك.'), evidence: { kind: 'record', record: 'price' }, href: '/investments' },
  { id: 't_investment_goal', group: 'records', title: tl('ضع هدفاً استثمارياً'), description: tl('هدف لقيمة المحفظة أو التوزيعات أو غيره.'), evidence: { kind: 'record', record: 'goal' }, href: '/investments/goals' },
];

// ---------------------------------------------------------------- challenges

export type StockChallengeCadence = 'lifetime' | 'weekly' | 'monthly';
export const STOCK_CHALLENGE_CADENCE_LABELS: Readonly<Record<StockChallengeCadence, string>> = { lifetime: tl('مرة واحدة'), weekly: tl('أسبوعي'), monthly: tl('شهري') };

export interface StockChallengeDef {
  id: string;
  cadence: StockChallengeCadence;
  title: string;
  description: string;
  /** What is counted, in plain words. */
  requirement: string;
}

export const STOCK_CHALLENGES: readonly StockChallengeDef[] = [
  { id: 'c_analysis_explorer', cadence: 'lifetime', title: tl('مستكشف التحليل'), description: tl('استخدم خمس أدوات تحليل مختلفة.'), requirement: tl('5 أدوات تحليل مختلفة') },
  { id: 'c_three_stocks', cadence: 'lifetime', title: tl('ثلاثة أسهم تحت المجهر'), description: tl('افتح رسم أسعار ثلاثة أسهم مختلفة.'), requirement: tl('رسم أسعار 3 أسهم مختلفة') },
  { id: 'c_journal_three', cadence: 'lifetime', title: tl('مدوّن القرارات'), description: tl('ثلاث ملاحظات قرار مفيدة (غير مكررة).'), requirement: tl('3 ملاحظات قرار') },
  { id: 'c_dividend_cycle', cadence: 'lifetime', title: tl('دورة التوزيعات'), description: tl('سجّل توزيعات مستلمة ثم راجع سجل التوزيعات.'), requirement: tl('توزيعات مسجلة + مراجعة السجل') },
  { id: 'c_simulations', cadence: 'lifetime', title: tl('مختبر السيناريوهات'), description: tl('ثلاث محاكاة: سيناريوهات «ماذا لو؟» محفوظة أو محاكاة إعادة الاستثمار (أيام مختلفة).'), requirement: tl('3 محاكاة') },
  { id: 'c_allocation_plan', cadence: 'lifetime', title: tl('خطة التوزيع'), description: tl('راجع توزيع المحفظة واحفظ أوزاناً مستهدفة.'), requirement: tl('مراجعة التوزيع + أوزان مستهدفة') },
  { id: 'c_all_tools', cadence: 'lifetime', title: tl('كل أدوات التحليل'), description: tl('استخدم كل أدوات التحليل المتاحة في حسابك.'), requirement: tl('كل أدوات التحليل المتاحة') },
  { id: 'c_record_keeping', cadence: 'lifetime', title: tl('سجل منضبط'), description: tl('خمسة وعشرون سجلاً استثمارياً موثقاً (عمليات، توزيعات، أسعار، ملاحظات…).'), requirement: tl('25 سجلاً موثقاً') },
  { id: 'c_weekly_review', cadence: 'weekly', title: tl('مراجعة الأسبوع'), description: tl('نوعان مختلفان على الأقل من المراجعة خلال الأسبوع (السبت – الجمعة).'), requirement: tl('مراجعتان مختلفتان في الأسبوع') },
  { id: 'c_monthly_review', cadence: 'monthly', title: tl('مراجعة الشهر'), description: tl('خلال الشهر: الأداء أو المخاطر، والأرباح المحققة، والتوزيع أو إعادة التوازن.'), requirement: tl('3 مراجعات في الشهر') },
];

// ---------------------------------------------------------------- achievements

export interface StockAchievementDef {
  id: string;
  title: string;
  description: string;
  /** lucide icon name used by the UI. */
  icon: 'flag' | 'notebook' | 'coins' | 'search' | 'scale' | 'shield' | 'flask' | 'sliders' | 'medal' | 'trophy' | 'crown' | 'calendar' | 'flame' | 'graduation' | 'ticket';
}

export const STOCK_ACHIEVEMENTS: readonly StockAchievementDef[] = [
  { id: 'a_first_trade', title: tl('أول صفقة'), description: tl('أول عملية شراء أو بيع مسجلة.'), icon: 'flag' },
  { id: 'a_first_journal', title: tl('أول ملاحظة قرار'), description: tl('أول ملاحظة مفيدة في سجل القرارات.'), icon: 'notebook' },
  { id: 'a_first_dividend', title: tl('أول توزيعات'), description: tl('أول توزيعات نقدية مستلمة مسجلة.'), icon: 'coins' },
  { id: 'a_first_analysis', title: tl('أول تحليل'), description: tl('أول استخدام لأداة تحليل.'), icon: 'search' },
  { id: 'a_first_benchmark', title: tl('أول مقارنة بالمؤشر'), description: tl('أول مقارنة لأداء المحفظة بمؤشر السوق.'), icon: 'scale' },
  { id: 'a_first_risk', title: tl('أول مراجعة مخاطر'), description: tl('أول مراجعة لتحليل المخاطر.'), icon: 'shield' },
  { id: 'a_first_simulation', title: tl('أول محاكاة'), description: tl('أول سيناريو «ماذا لو؟» أو محاكاة إعادة استثمار.'), icon: 'flask' },
  { id: 'a_first_rebalance', title: tl('أول خطة توازن'), description: tl('أول أوزان مستهدفة محفوظة لإعادة التوازن.'), icon: 'sliders' },
  { id: 'a_activities_5', title: tl('5 أنشطة موثقة'), description: tl('خمسة أنشطة استثمارية موثقة (سجلات أو تحليلات مختلفة).'), icon: 'medal' },
  { id: 'a_activities_10', title: tl('10 أنشطة موثقة'), description: tl('عشرة أنشطة استثمارية موثقة.'), icon: 'trophy' },
  { id: 'a_activities_20', title: tl('20 نشاطاً موثقاً'), description: tl('عشرون نشاطاً استثمارياً موثقاً.'), icon: 'crown' },
  { id: 'a_review_streak_4', title: tl('أربعة أسابيع متتالية'), description: tl('أكمل مراجعة الأسبوع أربعة أسابيع متتالية.'), icon: 'flame' },
  { id: 'a_monthly_regular', title: tl('مراجع منتظم'), description: tl('أكمل مراجعة الشهر في ثلاثة أشهر.'), icon: 'calendar' },
  { id: 'a_learning_path', title: tl('مسار التعلم'), description: tl('أكمل كل مهام التحليل والمعرفة المتاحة.'), icon: 'graduation' },
  { id: 'a_subscription_cycle', title: tl('دورة اكتتاب كاملة'), description: tl('طلب اكتتاب مكتمل بمدفوعات متطابقة ومراجعة لنتيجته.'), icon: 'ticket' },
];

/** Thresholds behind the counted achievements and challenges (kept here so the UI can show progress). */
export const STOCK_REWARD_TARGETS = {
  activities: { a_activities_5: 5, a_activities_10: 10, a_activities_20: 20 },
  analysisExplorer: 5,
  threeStocks: 3,
  journalThree: 3,
  simulations: 3,
  recordKeeping: 25,
  weeklyKinds: 2,
  reviewStreakWeeks: 4,
  monthlyRegular: 3,
  /** A journal entry is "meaningful" when one of its text fields has at least this many characters. */
  journalMinChars: 20,
} as const;

export const STOCK_REWARD_IDS: readonly string[] = [...STOCK_TASKS.map((t) => t.id), ...STOCK_CHALLENGES.map((c) => c.id), ...STOCK_ACHIEVEMENTS.map((a) => a.id)];

// ---------------------------------------------------------------- API types

export type StockRewardStatus = 'not_started' | 'in_progress' | 'completed' | 'expired' | 'unavailable';
/** How the activity date of an award was established. */
export type StockDateBasis = 'record' | 'record_updated' | 'interaction' | 'period';

export interface StockRewardAward {
  points: number;
  /** When the qualifying activity happened (the record's own time, or the recorded interaction). */
  occurredAt: string;
  /** When the points were written to the ledger. */
  awardedAt: string;
  /** The qualifying activity happened before the feature was launched (recognised from history). */
  historical: boolean;
  dateBasis: StockDateBasis;
}

export interface StockTaskView extends Omit<StockTaskDef, 'evidence'> {
  evidence: StockTaskDef['evidence'];
  points: number;
  status: StockRewardStatus;
  award: StockRewardAward | null;
}

export interface StockChallengeView extends StockChallengeDef {
  points: number;
  status: StockRewardStatus;
  progress: number;
  target: number;
  /** The window (weekly / monthly), in the app's timezone; null for lifetime. */
  startsOn: string | null;
  endsOn: string | null;
  award: StockRewardAward | null;
  /** Recent past windows (weekly / monthly): completed or expired. */
  past: { startsOn: string; endsOn: string; status: 'completed' | 'expired'; points: number }[];
}

export interface StockAchievementView extends StockAchievementDef {
  points: number;
  earned: boolean;
  award: StockRewardAward | null;
  /** How far along (counted achievements); null when it is a yes / no. */
  progress: { current: number; target: number } | null;
  /** In plain words, how it was earned or is earned. */
  how: string;
}

export interface StockPointsEntry {
  id: number;
  rule: string;
  kind: 'task' | 'challenge' | 'achievement';
  title: string;
  /** Window of a recurring challenge (e.g. the week's Saturday or the month). */
  period: string | null;
  points: number;
  occurredAt: string;
  awardedAt: string;
  historical: boolean;
  dateBasis: StockDateBasis;
}

export interface StockRewardsView {
  asOf: string;
  timezone: string;
  launchedAt: string;
  summary: {
    /** Points earned for stock-market activity — part of the global points total, never a separate balance. */
    totalPoints: number;
    /** The user's global points total (every activity in the app, stock market included). */
    globalPoints: number;
    pointsThisMonth: number;
    tasksCompleted: number;
    tasksAvailable: number;
    activeChallenges: number;
    challengesCompleted: number;
    achievementsEarned: number;
    achievementsTotal: number;
    verifiedActivities: number;
    /** The closest achievement not yet earned that has a count. */
    next: { id: string; title: string; current: number; target: number } | null;
  };
  tasks: StockTaskView[];
  challenges: StockChallengeView[];
  achievements: StockAchievementView[];
  /** Latest ledger entries (the full history is paged separately). */
  recent: StockPointsEntry[];
  /** Awarded by this request (for a toast); empty on most visits. */
  newlyAwarded: StockPointsEntry[];
}

export interface StockPointsHistory {
  items: StockPointsEntry[];
  /** Pass as ?before= for the next page (null at the end). */
  nextBefore: number | null;
}
