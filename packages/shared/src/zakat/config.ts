/**
 * Zakat rule configuration — kept apart from the arithmetic (engine.ts).
 *
 * Nothing here is a religious ruling made by the software. Every default is
 * either (a) a value stated in an official Dar al-Ifta Egypt fatwa listed in
 * ZAKAT_REFERENCES (nisab 85 g of 21K gold, rate 2.5%, a lunar year), or (b)
 * the owner's stated display preference (certificate principal + recorded
 * returns, shown as an illustrative calculation). Every value can be changed,
 * and a configuration counts as reviewed only after the user says so
 * (rulesReviewedAt) — until then results are "تقدير حسابي" at most.
 */
import { z } from 'zod';
import type { IsoDate } from '../dates';
import { ASSET_CATEGORY_KEYS, type AssetCategory } from '../assets';
import { GOLD_KARATS, type GoldKarat } from '../enums';
import type { GramsString } from '../engine/gold';
import { grams, isoDate, optionalEntityId, optionalIsoDate, optionalText, positiveMoney, ratePercent } from '../validation/primitives';
import { t } from '../i18n';

// ---------------------------------------------------------------- choices

/**
 * How bank certificates enter the calculation.
 * - principal_and_period_returns: principal held + returns received in the
 *   zakat year, at the rate (fatwa 5025: «من أصل المال مضافًا إليه الأرباح
 *   خلال العام»). The owner's chosen display; always labelled illustrative.
 * - principal_only: principal held, at the rate (fatwas 2276 / 3396: «ربع
 *   العشر ... من أصل المال»).
 * - returns_tenth: a tenth of the returns received in the zakat year, for a
 *   depositor who lives from the returns (fatwas 2276 / 3396, presented there
 *   as the view of some contemporary scholars, with its own condition).
 */
export const ZAKAT_CERTIFICATE_SCENARIOS = ['principal_and_period_returns', 'principal_only', 'returns_tenth'] as const;
export type ZakatCertificateScenario = (typeof ZAKAT_CERTIFICATE_SCENARIOS)[number];

/** Which recorded gold price per gram values the gold and the nisab: what a shop pays you (sell) or charges you (buy). */
export const ZAKAT_PRICE_SIDES = ['sell', 'buy'] as const;
export type ZakatPriceSide = (typeof ZAKAT_PRICE_SIDES)[number];

/** combined: gold value + certificate base are compared with the nisab together; separate: each on its own. */
export const ZAKAT_NISAB_MODES = ['combined', 'separate'] as const;
export type ZakatNisabMode = (typeof ZAKAT_NISAB_MODES)[number];

export interface ZakatScenarioInfo {
  label: string;
  description: string;
  /** Always shown as an illustration (never "الشروط مكتملة"), whatever the settings. */
  illustrative: boolean;
  references: ZakatReferenceId[];
}

export const ZAKAT_SCENARIOS: Record<ZakatCertificateScenario, ZakatScenarioInfo> = {
  principal_and_period_returns: {
    label: t('أصل الشهادات + العوائد المسجلة خلال الحول (توضيحي)'),
    description:
      t('يجمع أصل الشهادات القائمة والعوائد المستلمة خلال فترة الحول، ويحسب عليها النسبة المحددة. هذا حساب توضيحي لإجمالي القيمة المسجلة، ولا يفترض أن كل هذا الإجمالي هو وعاء الزكاة الشرعي النهائي.'),
    illustrative: true,
    references: ['dar-alifta-5025', 'dar-alifta-6743'],
  },
  principal_only: {
    label: t('أصل الشهادات فقط'),
    description: t('يحسب النسبة المحددة على أصل الشهادات القائمة فقط، دون العوائد.'),
    illustrative: false,
    references: ['dar-alifta-2276', 'dar-alifta-3396', 'dar-alifta-6743'],
  },
  returns_tenth: {
    label: t('عُشر العوائد المستلمة (لمن يعيش من العائد)'),
    description:
      t('يحسب نسبة العشر (قابلة للتعديل) على العوائد المستلمة خلال الفترة فقط، دون الأصل. ذكرته الفتوى رأياً لبعض العلماء المعاصرين لمن يتعيش من عائد وديعته، ولا يدخل في مقارنة النصاب ولا يُشترط له الحول حسب نص الفتوى.'),
    illustrative: false,
    references: ['dar-alifta-2276', 'dar-alifta-3396'],
  },
};

export const ZAKAT_PRICE_SIDE_LABELS: Record<ZakatPriceSide, string> = {
  sell: t('سعر البيع (ما يدفعه المحل لك)'),
  buy: t('سعر الشراء (ما يطلبه المحل منك)'),
};
export const ZAKAT_NISAB_MODE_LABELS: Record<ZakatNisabMode, string> = {
  combined: t('ضم الذهب والشهادات معاً في النصاب'),
  separate: t('مقارنة كل نوع بالنصاب منفرداً'),
};

// ---------------------------------------------------------------- statuses

/**
 * - estimate: the figures are computed, but the rules were not reviewed by the
 *   user (or the scenario is illustrative).
 * - conditions_met: every condition is met or confirmed under reviewed settings.
 * - needs_review: data is missing / stale, or a condition is unknown or unconfirmed.
 * - not_due: below the nisab or the hawl is not complete, by the chosen settings.
 */
export const ZAKAT_STATUSES = ['estimate', 'conditions_met', 'needs_review', 'not_due'] as const;
export type ZakatStatus = (typeof ZAKAT_STATUSES)[number];
export const ZAKAT_STATUS_LABELS: Record<ZakatStatus, string> = {
  estimate: t('تقدير حسابي'),
  conditions_met: t('الشروط مكتملة حسب الإعدادات المختارة'),
  needs_review: t('يحتاج مراجعة'),
  not_due: t('غير مستحق حسب الإعدادات المختارة'),
};

export const ZAKAT_DISCLAIMER =
  t('هذه الأرقام حسابات تقديرية مبنية على بياناتك المسجلة والإعدادات التي تختارها، وليست فتوى. البرنامج لا يغني عن الرجوع إلى جهة إفتاء معتمدة، خاصة في الشهادات وعوائدها والديون والحاجات الأصلية.');

// ---------------------------------------------------------------- references

export type ZakatReferenceId = 'dar-alifta-6203' | 'dar-alifta-6743' | 'dar-alifta-5025' | 'dar-alifta-2276' | 'dar-alifta-3396' | 'dar-alifta-8343';

export interface ZakatReference {
  id: ZakatReferenceId;
  publisher: string;
  title: string;
  fatwaNumber: string;
  mufti: string;
  date: IsoDate;
  url: string;
  /** Words quoted from the page. */
  quote: string;
  /** What this text is cited for in the app. */
  supports: string;
}

/**
 * Official texts the app cites. Each quote was read on the publisher's page on
 * REFERENCES_CHECKED_ON; a quote supports only what `supports` says — whether
 * it applies to a person's case is for the user and a qualified authority.
 */
export const ZAKAT_REFERENCES_CHECKED_ON: IsoDate = '2026-10-18';
export const ZAKAT_REFERENCES: readonly ZakatReference[] = [
  {
    id: 'dar-alifta-6203',
    publisher: t('دار الإفتاء المصرية'),
    title: t('نصاب زكاة المال بالعملة المصرية'),
    fatwaNumber: '6203',
    mufti: t('الدكتور محمد سيد طنطاوي'),
    date: '1991-12-04',
    url: 'https://www.dar-alifta.org/ar/fatwa/details/16827',
    quote: t('ونصاب المال قدّره الفقهاء بما قيمته 85 جرامًا من الذهب عيار 21 ... وجبت فيه الزكاة بمقدار 2.5% ... أن يحول عليه الحول وأن يكون فارغًا من الدين وفاضلًا عن حوائج صاحبه الأصلية وحوائج من تلزمه نفقتهم'),
    supports: t('النصاب (قيمة 85 جراماً عيار 21)، النسبة 2.5%، وشروط الحول والخلو من الدين والزيادة عن الحاجات الأصلية.'),
  },
  {
    id: 'dar-alifta-6743',
    publisher: t('دار الإفتاء المصرية'),
    title: t('شروط وجوب الزكاة في شهادات الاستثمار'),
    fatwaNumber: '6743',
    mufti: t('الدكتور محمد سيد طنطاوي'),
    date: '1996-03-16',
    url: 'https://www.dar-alifta.org/ar/fatwa/details/18453',
    quote: t('وعند بلوغها النصاب تجب فيها الزكاة متى توافرت شروط وجوبها'),
    supports: t('أن شهادات الاستثمار تدخل في الزكاة عند بلوغ النصاب وتوافر الشروط. لا تحدد الفتوى حكم العوائد.'),
  },
  {
    id: 'dar-alifta-5025',
    publisher: t('دار الإفتاء المصرية'),
    title: t('حكم الزكاة على القرض من البنك'),
    fatwaNumber: '5025',
    mufti: t('الأستاذ الدكتور شوقي إبراهيم علام'),
    date: '2020-07-29',
    url: 'https://www.dar-alifta.org/ar/fatwa/details/15532',
    quote: t('ومقدار الزكاة الواجبة فيها هو ربع العشر (أي: اثنان ونصف بالمائة) من أصل المال مضافًا إليه الأرباح خلال العام'),
    supports: t('سيناريو «الأصل + الأرباح خلال العام» بنسبة ربع العشر.'),
  },
  {
    id: 'dar-alifta-2276',
    publisher: t('دار الإفتاء المصرية'),
    title: t('زكاة الودائع البنكية عشر الأرباح'),
    fatwaNumber: '2276',
    mufti: t('الأستاذ الدكتور علي جمعة محمد'),
    date: '2010-08-04',
    url: 'https://www.dar-alifta.org/ar/fatwa/details/12354',
    quote: t('ومقدار الزكاة الواجبة فيها هو ربع العشر أي: اثنان ونصف بالمائة من أصل المال ... فإن كان ذلك المال بالنسبة لصاحبه كالأرض بالنسبة لصاحبها في تعيشه منها وتضرره من انتقاص أصلها فله أن يكتفي بإخراج عشر أرباحه الناتجة منه'),
    supports: t('سيناريو «أصل الشهادات فقط» بنسبة ربع العشر، والرأي البديل «عشر الأرباح» بشرطه.'),
  },
  {
    id: 'dar-alifta-3396',
    publisher: t('دار الإفتاء المصرية'),
    title: t('حكم الزكاة على المال المودع بالبنك للتعيش منه'),
    fatwaNumber: '3396',
    mufti: t('الأستاذ الدكتور علي جمعة محمد'),
    date: '2008-02-28',
    url: 'https://www.dar-alifta.org/ar/fatwa/details/12871',
    quote: t('الأصل أن مقدار الزكاة هو ربع العشر عن أصل المال المودع إذا كان بالغًا للنصاب وحال عليه الحول ... يجوز للمودع أن يكتفي بإخراج عشر أرباح المال المودع بالبنك ... ولا نظر هنا إلى مرور الحول'),
    supports: t('الأصل ربع العشر على أصل المال، والرأي البديل عشر الأرباح دون اشتراط الحول.'),
  },
  {
    id: 'dar-alifta-8343',
    publisher: t('دار الإفتاء المصرية'),
    title: t('حكم الزكاة في الحلي من الذهب الذي تمتلكه المرأة'),
    fatwaNumber: '8343',
    mufti: t('الأستاذ الدكتور شوقي إبراهيم علام'),
    date: '2024-04-08',
    url: 'https://www.dar-alifta.org/ar/fatwa/details/20631',
    quote: t('أما إذا قصدت به الادخار أو الاتجار والتربح فلا خلاف بين العلماء في وجوب زكاته إذا بلغ النصاب المعتبر شرعًا ... يُقدَّر ثمن الحلي بسعر الذهب الحالي'),
    supports: t('أن ذهب الادخار والاستثمار يدخل في الزكاة (لا ذهب الزينة)، وتقديره بسعر الذهب الحالي.'),
  },
];

// ---------------------------------------------------------------- everything else in the account

/**
 * What else the account holds that can be chosen into the calculation (as valued today, the same figures as net
 * worth), and the debts that can be chosen to be deducted. Nothing is chosen until the user ticks it.
 */
export const ZAKAT_EXTRA_PARTS = ['wallets', 'stocks', 'clouds', 'silver', 'loans', 'cardCredit', 'debts', 'cardDebt', 'assetInstallments'] as const;
export type ZakatExtraPart = (typeof ZAKAT_EXTRA_PARTS)[number] | 'assets';
export const ZAKAT_DEDUCTION_PARTS: readonly ZakatExtraPart[] = ['debts', 'cardDebt', 'assetInstallments'];
export const ZAKAT_EXTRA_LABELS: Record<ZakatExtraPart, string> = {
  wallets: t('الكاش والحسابات والمحافظ'),
  stocks: t('الأسهم والصناديق'),
  clouds: t('السحابات'),
  silver: t('الفضة'),
  loans: t('فلوس ليك عند الناس'),
  cardCredit: t('رصيد زائد في الكروت'),
  assets: t('الأصول والممتلكات'),
  debts: t('ديون عليك'),
  cardDebt: t('المستحق على الكروت'),
  assetInstallments: t('أقساط الأصول المتبقية'),
};

export interface ZakatExtraSelection {
  /** Parts chosen (wallets: every wallet except excludedWallets). */
  parts: (typeof ZAKAT_EXTRA_PARTS)[number][];
  excludedWallets: number[];
  /** Asset categories chosen (assets kept for trade or investment; what you use is usually not zakatable). */
  assetCategories: AssetCategory[];
}
export const NO_ZAKAT_EXTRA: ZakatExtraSelection = { parts: [], excludedWallets: [], assetCategories: [] };

// ---------------------------------------------------------------- settings

export interface ZakatSettings {
  /** Nisab in grams of gold of nisabKarat. */
  nisabGrams: GramsString;
  nisabKarat: GoldKarat;
  /** Rate on the base (2.5 = ربع العشر). */
  ratePercent: string;
  /** Rate of the returns_tenth scenario (10 = العشر). */
  returnsTenthRatePercent: string;
  certificateScenario: ZakatCertificateScenario;
  priceSide: ZakatPriceSide;
  nisabMode: ZakatNisabMode;
  includeGold: boolean;
  includeCertificates: boolean;
  /** Everything else chosen into the calculation, and the debts chosen to be deducted. */
  extra: ZakatExtraSelection;
  /** A gold price older than this many days before the calculation date is stale. */
  stalePriceDays: number;
  /** Start of the current zakat year (الحول), as the user sets it; null = unknown. */
  hawlStartDate: IsoDate | null;
  /** When the user confirmed reviewing these settings (with a qualified authority); null = not reviewed. */
  rulesReviewedAt: string | null;
  rulesReviewNote: string | null;
  /** null = never saved (the defaults below). */
  updatedAt: string | null;
}

export const DEFAULT_ZAKAT_SETTINGS: ZakatSettings = {
  nisabGrams: '85.000',
  nisabKarat: 21,
  ratePercent: '2.5',
  returnsTenthRatePercent: '10',
  certificateScenario: 'principal_and_period_returns',
  priceSide: 'sell',
  nisabMode: 'combined',
  includeGold: true,
  includeCertificates: true,
  extra: NO_ZAKAT_EXTRA,
  stalePriceDays: 7,
  hawlStartDate: null,
  rulesReviewedAt: null,
  rulesReviewNote: null,
  updatedAt: null,
};

/** Settings fields whose change makes an earlier review no longer apply. */
export const ZAKAT_RULE_FIELDS = ['nisabGrams', 'nisabKarat', 'ratePercent', 'returnsTenthRatePercent', 'certificateScenario', 'priceSide', 'nisabMode', 'includeGold', 'includeCertificates', 'extra'] as const;

/** What the user confirms for one calculation (conditions the records cannot show). */
export interface ZakatConfirmations {
  /** The wealth stayed at or above the nisab throughout the hawl. */
  nisabMaintained: boolean;
  /** Debts and basic needs (own and dependants') were taken into account. */
  debtsAndNeedsConsidered: boolean;
  /** The gold counted is kept for saving / investment, not worn as adornment. */
  goldForSaving: boolean;
  /** The certificates' type, ownership and withdrawal terms were reviewed. */
  certificateTermsReviewed: boolean;
  /** The returns received in the period are still owned (not spent). */
  returnsStillOwned: boolean;
}

export const NO_CONFIRMATIONS: ZakatConfirmations = {
  nisabMaintained: false,
  debtsAndNeedsConsidered: false,
  goldForSaving: false,
  certificateTermsReviewed: false,
  returnsStillOwned: false,
};

// ---------------------------------------------------------------- validation

const karat = z.coerce.number({ error: t('اختر العيار') }).refine((v): v is GoldKarat => (GOLD_KARATS as readonly number[]).includes(v), { error: t('العيار غير مدعوم') });

export const zakatSettingsUpdateSchema = z
  .object({
    nisabGrams: grams,
    nisabKarat: karat,
    ratePercent,
    returnsTenthRatePercent: ratePercent,
    certificateScenario: z.enum(ZAKAT_CERTIFICATE_SCENARIOS, { error: t('سيناريو غير معروف') }),
    priceSide: z.enum(ZAKAT_PRICE_SIDES, { error: t('اختر سعر البيع أو الشراء') }),
    nisabMode: z.enum(ZAKAT_NISAB_MODES, { error: t('طريقة النصاب غير معروفة') }),
    includeGold: z.boolean(),
    includeCertificates: z.boolean(),
    extra: z.object({
      parts: z.array(z.enum(ZAKAT_EXTRA_PARTS)).max(ZAKAT_EXTRA_PARTS.length).transform((v) => [...new Set(v)]),
      excludedWallets: z.array(z.number().int().positive()).max(1000).transform((v) => [...new Set(v)].sort((a, b) => a - b)),
      assetCategories: z.array(z.enum(ASSET_CATEGORY_KEYS)).max(ASSET_CATEGORY_KEYS.length).transform((v) => [...new Set(v)]),
    }),
    stalePriceDays: z.coerce.number().int({ error: t('عدد أيام صحيح') }).min(0, { error: t('من 0 إلى 365 يوماً') }).max(365, { error: t('من 0 إلى 365 يوماً') }),
    hawlStartDate: optionalIsoDate,
    /** true: the user confirms reviewing the settings now; false: withdraws it. */
    rulesReviewed: z.boolean(),
    rulesReviewNote: optionalText(500),
  })
  .partial();
export type ZakatSettingsUpdate = z.input<typeof zakatSettingsUpdateSchema>;

const confirmationsSchema = z
  .object({
    nisabMaintained: z.boolean(),
    debtsAndNeedsConsidered: z.boolean(),
    goldForSaving: z.boolean(),
    certificateTermsReviewed: z.boolean(),
    returnsStillOwned: z.boolean(),
  })
  .partial()
  .default({})
  .transform((v) => ({ ...NO_CONFIRMATIONS, ...v }));

/** One calculation: its date (today when omitted), what the user confirms, and an optional manual nisab price. */
export const zakatCalculationRequestSchema = z
  .object({
    date: isoDate.optional(),
    confirmations: confirmationsSchema,
    /** Manual price per gram of the nisab karat (with its date and source), instead of the recorded price. */
    nisabPrice: z
      .object({ pricePerGram: positiveMoney, date: isoDate, source: optionalText(200) })
      .nullish()
      .transform((v) => v ?? null),
  })
  .refine((v) => !v.nisabPrice || !v.date || v.nisabPrice.date <= v.date, { error: t('تاريخ سعر النصاب يجب ألا يكون بعد تاريخ الحساب'), path: ['nisabPrice', 'date'] });
export type ZakatCalculationRequest = z.input<typeof zakatCalculationRequestSchema>;

export const zakatCalculationCreateSchema = zakatCalculationRequestSchema.and(z.object({ label: optionalText(120), notes: optionalText(1000) }));
export type ZakatCalculationCreate = z.input<typeof zakatCalculationCreateSchema>;

const flag = z
  .enum(['true', 'false', '1', '0'])
  .optional()
  .transform((v) => v === 'true' || v === '1');

/** The same request as query parameters (GET preview: read-only). */
export const zakatPreviewQuerySchema = z
  .object({
    date: isoDate.optional(),
    nisabMaintained: flag,
    debtsAndNeedsConsidered: flag,
    goldForSaving: flag,
    certificateTermsReviewed: flag,
    returnsStillOwned: flag,
    nisabPricePerGram: positiveMoney.optional(),
    nisabPriceDate: isoDate.optional(),
    nisabPriceSource: optionalText(200),
  })
  .refine((v) => !v.nisabPricePerGram === !v.nisabPriceDate, { error: t('سعر النصاب اليدوي يحتاج السعر وتاريخه معاً'), path: ['nisabPriceDate'] })
  .refine((v) => !v.nisabPriceDate || !v.date || v.nisabPriceDate <= v.date, { error: t('تاريخ سعر النصاب يجب ألا يكون بعد تاريخ الحساب'), path: ['nisabPriceDate'] })
  .transform((v) => ({
    date: v.date,
    confirmations: {
      nisabMaintained: v.nisabMaintained,
      debtsAndNeedsConsidered: v.debtsAndNeedsConsidered,
      goldForSaving: v.goldForSaving,
      certificateTermsReviewed: v.certificateTermsReviewed,
      returnsStillOwned: v.returnsStillOwned,
    } satisfies ZakatConfirmations,
    nisabPrice: v.nisabPricePerGram && v.nisabPriceDate ? { pricePerGram: v.nisabPricePerGram, date: v.nisabPriceDate, source: v.nisabPriceSource } : null,
  }));

export const zakatPaymentCreateSchema = z.object({
  date: isoDate,
  amount: positiveMoney,
  notes: optionalText(1000),
  /** The saved calculation this payment is for (optional). */
  calculationId: optionalEntityId,
  /** An expense already recorded for this payment (optional): links the two so the money is counted once. */
  expenseTransactionId: optionalEntityId,
});
export type ZakatPaymentCreate = z.input<typeof zakatPaymentCreateSchema>;
export const zakatPaymentUpdateSchema = zakatPaymentCreateSchema.partial();
export type ZakatPaymentUpdate = z.input<typeof zakatPaymentUpdateSchema>;
