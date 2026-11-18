/** Domain enumerations with Arabic labels. Values mirror database CHECK constraints. */
import { t } from './i18n';

export const WALLET_TYPES = ['cash', 'bank', 'e_wallet', 'card', 'other'] as const;
export type WalletType = (typeof WALLET_TYPES)[number];
export const WALLET_TYPE_LABELS: Record<WalletType, string> = {
  cash: t('نقدي'),
  bank: t('حساب بنكي'),
  e_wallet: t('محفظة إلكترونية'),
  card: t('بطاقة'),
  other: t('أخرى'),
};

export const INCOME_SOURCE_TYPES = [
  'salary',
  'freelance',
  'family',
  'business',
  'investment',
  'rental',
  'other',
] as const;
export type IncomeSourceType = (typeof INCOME_SOURCE_TYPES)[number];
export const INCOME_SOURCE_TYPE_LABELS: Record<IncomeSourceType, string> = {
  salary: t('مرتب'),
  freelance: t('عمل حر'),
  family: t('من الأهل'),
  business: t('نشاط تجاري'),
  investment: t('عائد استثمار'),
  rental: t('إيجار'),
  other: t('أخرى'),
};

/**
 * Lifecycle shared by all master data (categories, wallets, income sources).
 * - active:   usable everywhere
 * - inactive: kept and still counted, but cannot be used for new transactions
 * - archived: retired and hidden by default; history stays intact; can be restored
 */
export const MASTER_STATUSES = ['active', 'inactive', 'archived'] as const;
export type MasterStatus = (typeof MASTER_STATUSES)[number];
export const MASTER_STATUS_LABELS: Record<MasterStatus, string> = {
  active: t('نشط'),
  inactive: t('موقوف'),
  archived: t('مؤرشف'),
};

export const CATEGORY_KINDS = ['essential', 'lifestyle', 'obligation', 'other'] as const;
export type CategoryKind = (typeof CATEGORY_KINDS)[number];
export const CATEGORY_KIND_LABELS: Record<CategoryKind, string> = {
  essential: t('أساسي'),
  lifestyle: t('نمط حياة'),
  obligation: t('التزامات'),
  other: t('أخرى'),
};

/**
 * Business status of a settlement-type record (loan given / debt received).
 * Partial repayment is not a separate status: the record stays `open` and its
 * progress is expressed by the settled / remaining amounts.
 */
export const SETTLEMENT_STATUSES = ['open', 'settled'] as const;
export type SettlementStatus = (typeof SETTLEMENT_STATUSES)[number];
export const LOAN_STATUS_LABELS: Record<SettlementStatus, string> = {
  open: t('لم تُرد'),
  settled: t('تم ردها'),
};
export const DEBT_STATUS_LABELS: Record<SettlementStatus, string> = {
  open: t('لسه عليا'),
  settled: t('اتسددت'),
};

export const ASSOCIATION_STATUSES = ['active', 'completed'] as const;
export type AssociationStatus = (typeof ASSOCIATION_STATUSES)[number];
export const ASSOCIATION_STATUS_LABELS: Record<AssociationStatus, string> = {
  active: t('نشطة'),
  completed: t('منتهية'),
};

/** How often an association's installments fall due (one installment per period). */
export const ASSOCIATION_FREQUENCIES = ['monthly', 'semimonthly', 'biweekly', 'weekly'] as const;
export type AssociationFrequency = (typeof ASSOCIATION_FREQUENCIES)[number];
/** «نظام الجمعية» */
export const ASSOCIATION_FREQUENCY_LABELS: Record<AssociationFrequency, string> = {
  monthly: t('شهري'),
  semimonthly: t('مرتين شهريًا'),
  biweekly: t('كل أسبوعين'),
  weekly: t('أسبوعي'),
};
/** "1,000 ج.م شهرياً" */
export const ASSOCIATION_FREQUENCY_ADVERBS: Record<AssociationFrequency, string> = {
  monthly: t('شهرياً'),
  semimonthly: t('مرتين شهريًا'),
  biweekly: t('كل أسبوعين'),
  weekly: t('أسبوعياً'),
};
/** What one period is called: «الشهر 3», «الفترة 3» (twice a month, two weeks), «الأسبوع 3». */
export const ASSOCIATION_PERIOD_NOUNS: Record<AssociationFrequency, string> = {
  monthly: t('الشهر'),
  semimonthly: t('الفترة'),
  biweekly: t('الفترة'),
  weekly: t('الأسبوع'),
};

export type StatusTone = 'success' | 'warning' | 'danger' | 'neutral' | 'info';

export interface StatusDefinition {
  value: string;
  label: string;
  tone: StatusTone;
  description: string;
}

/**
 * Single catalogue of every status shown in the app. UI badges, filters and
 * the settings "statuses" section all read from here so labels and colours are
 * identical everywhere.
 */
export const STATUS_CATALOG = {
  loan: {
    title: t('السلف'),
    statuses: [
      { value: 'open', label: LOAN_STATUS_LABELS.open, tone: 'warning', description: t('سلفة أعطيتها ولم تُسترد بالكامل بعد (حتى لو استُرد جزء منها).') },
      { value: 'settled', label: LOAN_STATUS_LABELS.settled, tone: 'success', description: t('تم استرداد كامل مبلغ السلفة.') },
    ],
  },
  debt: {
    title: t('الديون'),
    statuses: [
      { value: 'open', label: DEBT_STATUS_LABELS.open, tone: 'danger', description: t('دين عليك لم يُسدد بالكامل بعد (حتى لو سُدد جزء منه).') },
      { value: 'settled', label: DEBT_STATUS_LABELS.settled, tone: 'success', description: t('تم سداد كامل مبلغ الدين.') },
    ],
  },
  association: {
    title: t('الجمعيات'),
    statuses: [
      { value: 'active', label: ASSOCIATION_STATUS_LABELS.active, tone: 'info', description: t('جمعية جارية ما زالت لها أقساط.') },
      { value: 'completed', label: ASSOCIATION_STATUS_LABELS.completed, tone: 'neutral', description: t('تم دفع كل أقساط الجمعية.') },
    ],
  },
  incomePlan: {
    title: t('تخطيط الدخل'),
    statuses: [
      { value: 'no_plan', label: t('لا يوجد خطة'), tone: 'neutral', description: t('لم يُحدد دخل متوقع لهذا الشهر.') },
      { value: 'matched', label: t('مطابق'), tone: 'success', description: t('الدخل الفعلي يساوي المتوقع تماماً.') },
      { value: 'above', label: t('أعلى من المتوقع'), tone: 'info', description: t('الدخل الفعلي أكبر من المتوقع.') },
      { value: 'below', label: t('أقل من المتوقع'), tone: 'warning', description: t('الدخل الفعلي أقل من المتوقع.') },
    ],
  },
  certificate: {
    title: t('الشهادات البنكية'),
    statuses: [
      { value: 'active', label: t('نشطة'), tone: 'success', description: t('متبقٍ على الاستحقاق أكثر من 90 يوماً.') },
      { value: 'near_maturity', label: t('قريبة الاستحقاق'), tone: 'warning', description: t('متبقٍ 90 يوماً أو أقل على الاستحقاق.') },
      { value: 'matured', label: t('مستحقة'), tone: 'info', description: t('حلّ تاريخ الاستحقاق ولم يُسجَّل استلام الأصل بعد.') },
      { value: 'redeemed', label: t('مستردة'), tone: 'neutral', description: t('استُلم أصل الشهادة في محفظة؛ لم تعد أصلاً قائماً. الاسترداد يخص الأصل: قد تبقى عوائد مستحقة لم تُستلم بعد.') },
    ],
  },
  certificateReturn: {
    title: t('عوائد الشهادات'),
    statuses: [
      { value: 'expected', label: t('متوقع'), tone: 'neutral', description: t('عائد مجدول لم يُستلم بعد.') },
      { value: 'received', label: t('تم الاستلام'), tone: 'success', description: t('استُلم العائد وسُجل دخلاً تحت «عائد شهادات».') },
    ],
  },
  master: {
    title: t('البيانات الأساسية'),
    statuses: [
      { value: 'active', label: MASTER_STATUS_LABELS.active, tone: 'success', description: t('متاح للاستخدام في كل العمليات.') },
      { value: 'inactive', label: MASTER_STATUS_LABELS.inactive, tone: 'warning', description: t('محفوظ ويُحتسب في الأرصدة والتقارير، لكن لا يمكن استخدامه في عمليات جديدة.') },
      { value: 'archived', label: MASTER_STATUS_LABELS.archived, tone: 'neutral', description: t('مخفي افتراضياً، وكل العمليات السابقة المرتبطة به محفوظة كما هي. يمكن استعادته.') },
    ],
  },
} as const satisfies Record<string, { title: string; statuses: readonly StatusDefinition[] }>;

export type StatusDomain = keyof typeof STATUS_CATALOG;

export function statusDefinition(domain: StatusDomain, value: string): StatusDefinition | undefined {
  return (STATUS_CATALOG[domain].statuses as readonly StatusDefinition[]).find((s) => s.value === value);
}

export const GOLD_KARATS = [18, 21, 22, 24] as const;
export type GoldKarat = (typeof GOLD_KARATS)[number];

/** The precious metals of the gold & silver page. Gold and silver are held, priced and valued apart. */
export const METALS = ['gold', 'silver'] as const;
export type Metal = (typeof METALS)[number];
export const METAL_LABELS: Record<Metal, string> = { gold: t('الذهب'), silver: t('الفضة') };
/** Silver fineness, parts per thousand (999 pure, 925 sterling, …): silver's «karat». Never one of the gold karats. */
export const SILVER_FINENESS = [999, 925, 900, 800] as const;
export type SilverFineness = (typeof SILVER_FINENESS)[number];
/** A piece's purity: a gold karat or a silver fineness (stored in the same column; the metal says which). */
export type MetalPurity = GoldKarat | SilverFineness;
export const METAL_PURITIES: Record<Metal, readonly MetalPurity[]> = { gold: GOLD_KARATS, silver: SILVER_FINENESS };
/** The purity a new entry starts from: 24K gold, 999 silver. */
export const DEFAULT_PURITY: Record<Metal, MetalPurity> = { gold: 24, silver: 999 };
export const isPurityOf = (metal: Metal, purity: number): purity is MetalPurity => (METAL_PURITIES[metal] as readonly number[]).includes(purity);
/** «عيار 21» for gold, «عيار 925» for silver (fineness in parts per thousand). */
export const purityLabel = (metal: Metal, purity: number): string => (metal === 'gold' ? t('عيار {0}', [purity]) : t('فضة {0}', [purity]));

export const GOLD_TRANSACTION_TYPES = ['buy', 'sell'] as const;
export type GoldTransactionType = (typeof GOLD_TRANSACTION_TYPES)[number];
export const GOLD_TRANSACTION_TYPE_LABELS: Record<GoldTransactionType, string> = {
  buy: t('شراء'),
  sell: t('بيع'),
};

export const PAYOUT_FREQUENCIES = [
  'monthly',
  'quarterly',
  'semi_annual',
  'annual',
  'at_maturity',
] as const;
export type PayoutFrequency = (typeof PAYOUT_FREQUENCIES)[number];
export const PAYOUT_FREQUENCY_LABELS: Record<PayoutFrequency, string> = {
  monthly: t('شهري'),
  quarterly: t('ربع سنوي'),
  semi_annual: t('نصف سنوي'),
  annual: t('سنوي'),
  at_maturity: t('في نهاية المدة'),
};
/** Months per payout; null for at-maturity. */
export const PAYOUT_FREQUENCY_MONTHS: Record<PayoutFrequency, number | null> = {
  monthly: 1,
  quarterly: 3,
  semi_annual: 6,
  annual: 12,
  at_maturity: null,
};

/**
 * How a certificate's interest rate behaves over its term:
 * - fixed: one rate from issue to maturity.
 * - variable: the bank changes the rate; each change is recorded when announced.
 * - floating: the rate follows a reference rate (e.g. the Central Bank's) plus a
 *   fixed margin; each change records the new reference rate.
 * - declining: a preset rate for each year, every year lower than the one before.
 */
export const CERTIFICATE_RATE_TYPES = ['fixed', 'variable', 'floating', 'declining'] as const;
export type CertificateRateType = (typeof CERTIFICATE_RATE_TYPES)[number];
export const CERTIFICATE_RATE_TYPE_LABELS: Record<CertificateRateType, string> = {
  fixed: t('عائد ثابت'),
  variable: t('عائد متغير'),
  floating: t('عائد مرتبط بسعر المركزي'),
  declining: t('عائد متناقص'),
};
export const CERTIFICATE_RATE_TYPE_HINTS: Record<CertificateRateType, string> = {
  fixed: t('نفس النسبة طوال مدة الشهادة'),
  variable: t('يغيّرها البنك؛ سجّل كل تغيير عند إعلانه ويُعاد حساب العوائد القادمة'),
  floating: t('سعر مرجعي (مثل سعر الإيداع لدى البنك المركزي) + هامش ثابت'),
  declining: t('نسبة محددة لكل سنة، تقل كل سنة عن السابقة'),
};
/** Rate types whose rate changes are recorded during the term (not preset). */
export const CERTIFICATE_RECORDED_RATE_TYPES: readonly CertificateRateType[] = ['variable', 'floating'];

/** Certificate status: 'redeemed' once its principal came back to a wallet; otherwise from the days remaining until maturity. */
export const CERTIFICATE_STATUSES = ['active', 'near_maturity', 'matured', 'redeemed'] as const;
export type CertificateStatus = (typeof CERTIFICATE_STATUSES)[number];
export const CERTIFICATE_STATUS_LABELS: Record<CertificateStatus, string> = {
  active: t('نشطة'),
  near_maturity: t('قريبة الاستحقاق'),
  matured: t('مستحقة'),
  redeemed: t('مستردة'),
};
/** A certificate is "near maturity" within this many days. */
export const CERTIFICATE_NEAR_MATURITY_DAYS = 90;

export const CERTIFICATE_RETURN_STATUSES = ['expected', 'received'] as const;
export type CertificateReturnStatus = (typeof CERTIFICATE_RETURN_STATUSES)[number];
export const CERTIFICATE_RETURN_STATUS_LABELS: Record<CertificateReturnStatus, string> = {
  expected: t('متوقع'),
  received: t('تم الاستلام'),
};

/**
 * How ONE return was received, chosen at each receipt: into a wallet (income
 * under «عائد شهادات») or recorded without touching any wallet.
 */
export const CERTIFICATE_RECEIPT_METHODS = ['wallet', 'no_wallet'] as const;
export type CertificateReceiptMethod = (typeof CERTIFICATE_RECEIPT_METHODS)[number];
export const CERTIFICATE_RECEIPT_METHOD_LABELS: Record<CertificateReceiptMethod, string> = {
  wallet: t('استلام العائد وإضافته إلى محفظة'),
  no_wallet: t('تسجيل الاستلام بدون التأثير على المحفظة'),
};

/**
 * How a wallet's transfer fee is worked out (the variable part; an optional
 * fixed fee is added and the result is held between the minimum and maximum):
 * - fixed: only the fixed fee.
 * - percentage: amount × percent ÷ 100.
 * - per_unit: fee per unit × units, e.g. 1 EGP per 1,000 EGP.
 */
export const TRANSFER_FEE_METHODS = ['fixed', 'percentage', 'per_unit'] as const;
export type TransferFeeMethod = (typeof TRANSFER_FEE_METHODS)[number];
export const TRANSFER_FEE_METHOD_LABELS: Record<TransferFeeMethod, string> = {
  fixed: t('مبلغ ثابت'),
  percentage: t('نسبة من المبلغ'),
  per_unit: t('مبلغ لكل شريحة'),
};
/** Counting units of a per-unit fee: in proportion (1,100 = 1.1 units), every started unit (2), or whole units only (1). */
export const TRANSFER_FEE_UNIT_ROUNDINGS = ['proportional', 'ceiling', 'floor'] as const;
export type TransferFeeUnitRounding = (typeof TRANSFER_FEE_UNIT_ROUNDINGS)[number];
export const TRANSFER_FEE_UNIT_ROUNDING_LABELS: Record<TransferFeeUnitRounding, string> = {
  proportional: t('بالتناسب (1,100 = 1.1 شريحة)'),
  ceiling: t('كل شريحة بدأت تُحسب كاملة (1,100 = 2)'),
  floor: t('الشرائح الكاملة فقط (1,100 = 1)'),
};
/** Who bears the fee: the source wallet pays it on top, or the destination receives the amount less the fee. */
export const TRANSFER_FEE_PAYERS = ['source', 'destination'] as const;
export type TransferFeePayer = (typeof TRANSFER_FEE_PAYERS)[number];
export const TRANSFER_FEE_PAYER_LABELS: Record<TransferFeePayer, string> = {
  source: t('المحفظة المحوِّلة (تُخصم فوق المبلغ)'),
  destination: t('المحفظة المستلمة (تستلم المبلغ ناقص الرسوم)'),
};
/** System expense category that transfer fees are booked under (created on the first fee). */
export const TRANSFER_FEES_CATEGORY_NAME = t('رسوم التحويل');

/** System expense category that association installment payments are booked under. */
export const ASSOCIATIONS_CATEGORY_NAME = t('جمعيات');
/** System income source that received certificate returns are booked under. */
export const CERTIFICATE_RETURNS_SOURCE_NAME = t('عائد شهادات');
/** System income source that association collections are booked under (created on the first collection). */
export const ASSOCIATION_PAYOUTS_SOURCE_NAME = t('استلام جمعيات');
