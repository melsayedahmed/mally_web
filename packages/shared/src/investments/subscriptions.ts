/**
 * IPOs, follow-on offerings and rights issues: the offerings a user follows,
 * subscription applications, allocation results, payments, refunds, the
 * shares delivered, and rights positions. Validation shared by the API and
 * the forms, the calculations, and the API types.
 *
 * Rules
 * - Nothing is invented: an offering's dates, price, limits, ratio and
 *   rounding are what an admin published from the official announcement
 *   ("official") or what the user entered ("unverified" until they confirm
 *   it). Eligibility for rights comes from the user's own recorded holding at
 *   the entitlement date ("theoretical") or their confirmation of the
 *   broker's statement ("confirmed") — never from today's holding.
 * - An application is a record of the user's own process: nothing is sent
 *   to a broker or the exchange. It is "submitted", "rejected", "cancelled"
 *   or "completed" only when the user says so. Payment, allocation and
 *   refund states are derived from the money and results actually recorded.
 * - Money (see the engine): a payment moves portfolio cash to money held for
 *   the application; delivered shares are a purchase paid from it (cost
 *   basis = the charged price × quantity + the actual fees and taxes);
 *   charges an issuer keeps are a cost paid from it; a refund returns it to
 *   cash. Creating an application, an expected refund or an unconfirmed
 *   allocation moves nothing. Held money is never market value.
 */
import { z } from 'zod';
import { type IsoDate, addDays } from '../dates';
import { FinanceDecimal, Money, type MoneyString } from '../money';
import { entityId, isoDate, nonNegativeMoney, optionalEntityId, optionalText, positiveMoney, requiredText } from '../validation/primitives';
import type { CorporateActionRecord } from './corporate-actions';
import { PRICE_PATTERN, QUANTITY_PATTERN, treatFraction } from './engine';
import { t as tl } from '../i18n';

// ---------------------------------------------------------------- vocabulary

export const OFFERING_TYPES = ['ipo', 'follow_on', 'rights', 'other'] as const;
export type OfferingType = (typeof OFFERING_TYPES)[number];
export const OFFERING_TYPE_LABELS: Readonly<Record<OfferingType, string>> = {
  ipo: tl('طرح عام أولي (IPO)'),
  follow_on: tl('طرح لاحق / ثانوي'),
  rights: tl('زيادة رأس مال (حقوق اكتتاب)'),
  other: tl('اكتتاب آخر'),
};

/** Stored phase: what has officially happened after the subscription window. */
export const OFFERING_PHASES = ['scheduled', 'allocation_announced', 'listed', 'cancelled'] as const;
export type OfferingPhase = (typeof OFFERING_PHASES)[number];
export const OFFERING_PHASE_LABELS: Readonly<Record<OfferingPhase, string>> = {
  scheduled: tl('مُعلن — قبل نتائج التخصيص'),
  allocation_announced: tl('أُعلنت نتائج التخصيص'),
  listed: tl('تم القيد / بدأ التداول'),
  cancelled: tl('ملغى'),
};

/** What the offering shows, from its phase and the dates. */
export const OFFERING_STATES = ['unscheduled', 'upcoming', 'open', 'awaiting_allocation', 'allocation_announced', 'completed', 'cancelled'] as const;
export type OfferingState = (typeof OFFERING_STATES)[number];
export const OFFERING_STATE_LABELS: Readonly<Record<OfferingState, string>> = {
  unscheduled: tl('لم تُعلن مواعيده'),
  upcoming: tl('قادم'),
  open: tl('مفتوح للاكتتاب'),
  awaiting_allocation: tl('مغلق — بانتظار التخصيص'),
  allocation_announced: tl('أُعلن التخصيص'),
  completed: tl('مكتمل (مقيد في البورصة)'),
  cancelled: tl('ملغى'),
};

/** official: from the admin's offering calendar, unchanged; user_verified: you checked it against the announcement; unverified: entered, not checked (an estimate). */
export const OFFERING_VERIFICATIONS = ['unverified', 'user_verified', 'official'] as const;
export type OfferingVerification = (typeof OFFERING_VERIFICATIONS)[number];
export const OFFERING_VERIFICATION_LABELS: Readonly<Record<OfferingVerification, string>> = {
  unverified: tl('غير متحقق منه — إدخالك'),
  user_verified: tl('تحققت منه من الإعلان الرسمي'),
  official: tl('رسمي — من تقويم الطروحات'),
};

/** How a fraction of an entitled share is treated (as the offering's terms say). */
export const ENTITLEMENT_ROUNDINGS = ['round_down', 'keep'] as const;
export type EntitlementRounding = (typeof ENTITLEMENT_ROUNDINGS)[number];
export const ENTITLEMENT_ROUNDING_LABELS: Readonly<Record<EntitlementRounding, string>> = {
  round_down: tl('تُقرَّب الكسور لأسفل (أسهم كاملة فقط)'),
  keep: tl('تُحسب كسور الأسهم (حتى 4 منازل)'),
};

export const APPLICATION_STATUSES = ['draft', 'submitted', 'rejected', 'cancelled', 'completed'] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

/** What an application shows: its status with the payment and allocation actually recorded. */
export const APPLICATION_STATES = [
  'draft',
  'awaiting_payment',
  'partially_paid',
  'paid',
  'awaiting_allocation',
  'partially_allocated',
  'fully_allocated',
  'zero_allocated',
  'rejected',
  'cancelled',
  'refunded',
  'completed',
] as const;
export type ApplicationState = (typeof APPLICATION_STATES)[number];
export const APPLICATION_STATE_LABELS: Readonly<Record<ApplicationState, string>> = {
  draft: tl('مسودة — لم يُقدَّم'),
  awaiting_payment: tl('مقدَّم — بانتظار الدفع'),
  partially_paid: tl('مدفوع جزئياً'),
  paid: tl('مدفوع'),
  awaiting_allocation: tl('بانتظار التخصيص'),
  partially_allocated: tl('تخصيص جزئي'),
  fully_allocated: tl('تخصيص كامل'),
  zero_allocated: tl('لم يُخصَّص له أسهم'),
  rejected: tl('مرفوض'),
  cancelled: tl('ملغى'),
  refunded: tl('مُسترد'),
  completed: tl('مكتمل'),
};
export type ApplicationGroup = 'pending' | 'completed' | 'closed';
export const APPLICATION_GROUP_LABELS: Readonly<Record<ApplicationGroup, string>> = { pending: tl('قيد التنفيذ'), completed: tl('مكتمل'), closed: tl('ملغى / مرفوض') };
export const APPLICATION_STATE_GROUPS: Readonly<Record<ApplicationState, ApplicationGroup>> = {
  draft: 'pending',
  awaiting_payment: 'pending',
  partially_paid: 'pending',
  paid: 'pending',
  awaiting_allocation: 'pending',
  partially_allocated: 'pending',
  fully_allocated: 'pending',
  zero_allocated: 'pending',
  rejected: 'closed',
  cancelled: 'closed',
  refunded: 'completed',
  completed: 'completed',
};

export type PaymentStatus = 'unpaid' | 'partially_paid' | 'paid' | 'covered';
export const PAYMENT_STATUS_LABELS: Readonly<Record<PaymentStatus, string>> = {
  unpaid: tl('لم يُدفع'),
  partially_paid: tl('مدفوع جزئياً'),
  paid: tl('مدفوع بالكامل'),
  covered: tl('مغطى بعملية شراء مسجلة سابقاً'),
};
export type AllocationStatus = 'not_announced' | 'in_progress' | 'none' | 'partial' | 'full';
export const ALLOCATION_STATUS_LABELS: Readonly<Record<AllocationStatus, string>> = {
  not_announced: tl('لم تُعلن النتيجة'),
  in_progress: tl('نتائج جزئية — النتيجة النهائية لم تُسجَّل'),
  none: tl('لا تخصيص'),
  partial: tl('تخصيص جزئي'),
  full: tl('تخصيص كامل'),
};
export type RefundStatus = 'not_applicable' | 'pending' | 'partially_received' | 'received';
export const REFUND_STATUS_LABELS: Readonly<Record<RefundStatus, string>> = {
  not_applicable: tl('لا يوجد'),
  pending: tl('مستحق — لم يُستلم'),
  partially_received: tl('مستلم جزئياً'),
  received: tl('مستلم'),
};

/** Where a payment's money comes from: the portfolio's cash, one of your wallets (linked portfolios: recorded as a deposit first), or new capital (a stand-alone deposit). */
export const PAYMENT_SOURCES = ['portfolio_cash', 'wallet', 'new_capital'] as const;
export type PaymentSource = (typeof PAYMENT_SOURCES)[number];
export const PAYMENT_SOURCE_LABELS: Readonly<Record<PaymentSource, string>> = {
  portfolio_cash: tl('من نقدية المحفظة الاستثمارية'),
  wallet: tl('من إحدى محافظك (تُسجَّل إضافة رأس مال منها)'),
  new_capital: tl('رأس مال جديد (دون محفظة)'),
};
export const REFUND_DESTINATIONS = ['portfolio_cash', 'wallet'] as const;
export type RefundDestination = (typeof REFUND_DESTINATIONS)[number];
export const REFUND_DESTINATION_LABELS: Readonly<Record<RefundDestination, string>> = {
  portfolio_cash: tl('إلى نقدية المحفظة الاستثمارية'),
  wallet: tl('إلى إحدى محافظك (يُسجَّل سحب رأس مال إليها)'),
};

export const RIGHTS_MOVEMENT_KINDS = ['exercise', 'sale', 'expiry', 'adjustment'] as const;
export type RightsMovementKind = (typeof RIGHTS_MOVEMENT_KINDS)[number];
export const RIGHTS_MOVEMENT_LABELS: Readonly<Record<RightsMovementKind, string>> = {
  exercise: tl('اكتتاب بالحقوق'),
  sale: tl('بيع حقوق'),
  expiry: tl('انتهاء دون استخدام'),
  adjustment: tl('تعديل رسمي'),
};

export type EligibilityStatus = 'unverified' | 'theoretical' | 'confirmed';
export const ELIGIBILITY_STATUS_LABELS: Readonly<Record<EligibilityStatus, string>> = {
  unverified: tl('غير متحقق — لا يمكن تحديده من سجلاتك'),
  theoretical: tl('نظري — من رصيدك المسجل في تاريخ الاستحقاق'),
  confirmed: tl('مؤكد — أكدته من كشف السمسار / الإفصاح'),
};

// ---------------------------------------------------------------- validation

const choice = <T extends readonly [string, ...string[]]>(values: T) => z.enum(values, { error: tl('اختر قيمة من القائمة') });
const requestId = z.uuid({ error: tl('قيمة غير صالحة') }).optional();
const optionalDate = z
  .union([isoDate, z.literal(''), z.null()])
  .optional()
  .transform((v) => (v ? v : null));
const zeroMoney = z
  .union([nonNegativeMoney, z.literal(''), z.null()])
  .optional()
  .transform((v) => (v ? v : '0.00'));
const optionalMoney = z
  .union([positiveMoney, z.literal(''), z.null()])
  .optional()
  .transform((v) => (v ? v : null));
const optionalBool = z
  .union([z.boolean(), z.null()])
  .optional()
  .transform((v) => v ?? null);
const optionalUpper = (message: string) =>
  z
    .union([z.string(), z.null()])
    .optional()
    .transform((v) => (v ?? '').trim().toUpperCase())
    .refine((v) => v === '' || /^[A-Z0-9.]{1,20}$/.test(v), { error: message })
    .transform((v) => (v === '' ? null : v));
const optionalUrl = z
  .union([z.string(), z.null()])
  .optional()
  .transform((v) => (v ?? '').trim())
  .refine((v) => v === '' || (/^https?:\/\/\S+$/i.test(v) && v.length <= 500), { error: tl('رابط يبدأ بـ http:// أو https:// (حتى 500 حرف)') })
  .transform((v) => (v === '' ? null : v));
/** Shares: positive, up to 4 decimals. */
const shares = (message: string) =>
  z
    .union([z.string(), z.number()], { error: message })
    .transform((v) => String(v).trim())
    .refine((v) => QUANTITY_PATTERN.test(v) && new FinanceDecimal(v).gt(0), { error: message })
    .transform((v) => new FinanceDecimal(v).toFixed(4));
const optionalShares = (message: string) =>
  z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((v) => (v === null || v === undefined ? '' : String(v).trim()))
    .refine((v) => v === '' || (QUANTITY_PATTERN.test(v) && new FinanceDecimal(v).gt(0)), { error: message })
    .transform((v) => (v === '' ? null : new FinanceDecimal(v).toFixed(4)));
const price = (message: string) =>
  z
    .union([z.string(), z.number()], { error: message })
    .transform((v) => String(v).trim())
    .refine((v) => PRICE_PATTERN.test(v) && new FinanceDecimal(v).gt(0), { error: message })
    .transform((v) => new FinanceDecimal(v).toFixed(4));
const optionalPrice = (message: string) =>
  z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((v) => (v === null || v === undefined ? '' : String(v).trim()))
    .refine((v) => v === '' || (PRICE_PATTERN.test(v) && new FinanceDecimal(v).gt(0)), { error: message })
    .transform((v) => (v === '' ? null : new FinanceDecimal(v).toFixed(4)));
const optionalRatio = (message: string) =>
  z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((v) => (v === null || v === undefined ? '' : String(v).trim()))
    .refine((v) => v === '' || (/^\d{1,9}(\.\d{1,6})?$/.test(v) && new FinanceDecimal(v).gt(0)), { error: message })
    .transform((v) => (v === '' ? null : new FinanceDecimal(v).toFixed()));

const termFields = {
  offeringType: choice(OFFERING_TYPES),
  exchange: z
    .string({ error: tl('اختر البورصة') })
    .trim()
    .transform((v) => v.toUpperCase())
    .refine((v) => /^[A-Z0-9]{2,10}$/.test(v), { error: tl('اختر البورصة') })
    .default('EGX'),
  companyName: requiredText(160),
  symbol: optionalUpper(tl('الرمز من حروف إنجليزية وأرقام فقط (حتى 20)')),
  announcementDate: optionalDate,
  subscriptionStart: optionalDate,
  subscriptionEnd: optionalDate,
  recordDate: optionalDate,
  exDate: optionalDate,
  paymentDeadline: optionalDate,
  expectedAllocationDate: optionalDate,
  expectedListingDate: optionalDate,
  offerPrice: optionalPrice(tl('سعر الطرح رقم موجب بحد أقصى 4 منازل عشرية')),
  minQuantity: optionalShares(tl('الحد الأدنى رقم موجب بحد أقصى 4 منازل عشرية')),
  maxQuantity: optionalShares(tl('الحد الأقصى رقم موجب بحد أقصى 4 منازل عشرية')),
  quantityStep: optionalShares(tl('مضاعف الكمية رقم موجب بحد أقصى 4 منازل عشرية')),
  minAmount: optionalMoney,
  ratioNew: optionalRatio(tl('عدد أسهم الاكتتاب رقم موجب')),
  ratioBase: optionalRatio(tl('عدد الأسهم المستحقة رقم موجب')),
  entitlementRounding: z
    .union([choice(ENTITLEMENT_ROUNDINGS), z.literal(''), z.null()])
    .optional()
    .transform((v) => (v ? v : null)),
  excessAllowed: optionalBool,
  rightsTradable: optionalBool,
  rightsSymbol: optionalUpper(tl('رمز الحق من حروف إنجليزية وأرقام فقط (حتى 20)')),
  rightsTradingStart: optionalDate,
  rightsTradingEnd: optionalDate,
  prospectusUrl: optionalUrl,
  sourceName: optionalText(200),
  verifiedOn: optionalDate,
  terms: optionalText(2000),
  notes: optionalText(1000),
};

type TermDraft = z.output<z.ZodObject<typeof termFields>>;

function checkTerms(v: TermDraft, ctx: z.RefinementCtx) {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  if (v.subscriptionStart && v.subscriptionEnd && v.subscriptionEnd < v.subscriptionStart) issue('subscriptionEnd', tl('نهاية الاكتتاب بعد بدايته'));
  if (v.minQuantity && v.maxQuantity && new FinanceDecimal(v.maxQuantity).lt(v.minQuantity)) issue('maxQuantity', tl('الحد الأقصى أكبر من أو يساوي الحد الأدنى'));
  if (v.exDate && v.recordDate && v.recordDate < v.exDate) issue('recordDate', tl('تاريخ القيد في أو بعد تاريخ الاستحقاق'));
  if (v.paymentDeadline && v.subscriptionStart && v.paymentDeadline < v.subscriptionStart) issue('paymentDeadline', tl('آخر موعد للدفع بعد بداية الاكتتاب'));
  if (v.expectedAllocationDate && v.subscriptionEnd && v.expectedAllocationDate < v.subscriptionEnd) issue('expectedAllocationDate', tl('موعد التخصيص بعد نهاية الاكتتاب'));
  if (v.expectedListingDate && v.subscriptionEnd && v.expectedListingDate < v.subscriptionEnd) issue('expectedListingDate', tl('موعد القيد بعد نهاية الاكتتاب'));
  if (v.offeringType === 'rights') {
    if ((v.ratioNew === null) !== (v.ratioBase === null)) issue(v.ratioNew === null ? 'ratioNew' : 'ratioBase', tl('أدخل طرفي النسبة معاً أو اتركهما فارغين'));
    if (v.rightsTradingStart && v.rightsTradingEnd && v.rightsTradingEnd < v.rightsTradingStart) issue('rightsTradingEnd', tl('نهاية تداول الحقوق بعد بدايته'));
  }
}

/** Non-rights offerings carry no rights terms (cleared, never stored). */
function normalizeTerms<T extends TermDraft>(v: T): T {
  if (v.offeringType === 'rights') return v;
  return { ...v, ratioNew: null, ratioBase: null, entitlementRounding: null, rightsTradable: null, rightsSymbol: null, rightsTradingStart: null, rightsTradingEnd: null };
}

/** An offering a user enters (when the official calendar doesn't have it). */
export const offeringSchema = z
  .object({ ...termFields, verification: choice(['unverified', 'user_verified'] as const).default('unverified'), requestId })
  .superRefine(checkTerms)
  .transform(normalizeTerms);
export type OfferingInput = z.output<typeof offeringSchema>;

/** An offering an admin publishes: from the official announcement, with its source and the date it was checked. */
export const catalogOfferingSchema = z
  .object({ ...termFields, securityId: optionalEntityId })
  .superRefine((v, ctx) => {
    checkTerms(v, ctx);
    if (!v.verifiedOn) ctx.addIssue({ code: 'custom', path: ['verifiedOn'], message: tl('أدخل تاريخ آخر تحقق من الإعلان الرسمي') });
    if (!v.prospectusUrl && !v.sourceName) ctx.addIssue({ code: 'custom', path: ['prospectusUrl'], message: tl('أدخل رابط الإعلان / نشرة الاكتتاب أو اسم المصدر الرسمي') });
  })
  .transform(normalizeTerms);
export type CatalogOfferingInput = z.output<typeof catalogOfferingSchema>;

export const offeringPhaseSchema = z
  .object({ phase: choice(OFFERING_PHASES), reason: optionalText(300) })
  .superRefine((v, ctx) => {
    if (v.phase === 'cancelled' && !v.reason) ctx.addIssue({ code: 'custom', path: ['reason'], message: tl('اكتب سبب الإلغاء كما في الإعلان') });
  });
export const catalogStatusSchema = z.object({ status: choice(['published', 'archived'] as const) });
export const offeringsQuerySchema = z.object({
  type: z.enum(OFFERING_TYPES).optional(),
  state: z.enum(OFFERING_STATES).optional(),
  exchange: z.string().trim().toUpperCase().max(10).optional(),
  search: z.string().trim().max(60).optional(),
});
export type OfferingsQuery = z.output<typeof offeringsQuerySchema>;

const applicationFields = {
  applicationDate: isoDate,
  requestedQuantity: shares(tl('الكمية المطلوبة رقم موجب بحد أقصى 4 منازل عشرية')),
  rightsActionId: optionalEntityId,
  rightsQuantity: optionalShares(tl('عدد الأسهم بالحقوق رقم موجب بحد أقصى 4 منازل عشرية')),
  /** Empty: the offering's price. */
  subscriptionPrice: optionalPrice(tl('سعر الاكتتاب رقم موجب بحد أقصى 4 منازل عشرية')),
  expectedFees: zeroMoney,
  referenceNumber: optionalText(100),
  documentUrl: optionalUrl,
  notes: optionalText(1000),
  verification: choice(['unverified', 'user_verified'] as const).default('unverified'),
};
const checkApplication = (v: { rightsActionId: number | null; rightsQuantity: string | null; requestedQuantity: string }, ctx: z.RefinementCtx) => {
  if ((v.rightsActionId === null) !== (v.rightsQuantity === null)) ctx.addIssue({ code: 'custom', path: ['rightsQuantity'], message: tl('اختر حق الاكتتاب وعدد الأسهم المكتتب فيها بالحقوق معاً') });
  if (v.rightsQuantity && new FinanceDecimal(v.rightsQuantity).gt(v.requestedQuantity)) ctx.addIssue({ code: 'custom', path: ['rightsQuantity'], message: tl('لا تزيد الأسهم بالحقوق عن الكمية المطلوبة') });
};

export const applicationSchema = z
  .object({
    offeringId: entityId,
    portfolioId: entityId,
    ...applicationFields,
    /** Recorded after the fact (its dates are in the past; the money and results may already be in your records). */
    historical: z.boolean().default(false),
    requestId,
  })
  .superRefine(checkApplication);
export type ApplicationInput = z.output<typeof applicationSchema>;
export const applicationUpdateSchema = z.object(applicationFields).superRefine(checkApplication);
export type ApplicationUpdateInput = z.output<typeof applicationUpdateSchema>;

export const applicationSubmitSchema = z.object({ referenceNumber: optionalText(100) });
export const applicationReasonSchema = z.object({ reason: requiredText(300) });
export const applicationReviewSchema = z.object({
  review: requiredText(2000).refine((v) => v.length >= 20, { error: tl('اكتب 20 حرفاً على الأقل: ماذا حدث، وماذا ستفعل في المرة القادمة') }),
});

const reference = optionalText(100);
export const subscriptionPaymentSchema = z
  .object({
    date: isoDate,
    amount: positiveMoney,
    reference,
    source: choice(PAYMENT_SOURCES).default('portfolio_cash'),
    walletId: optionalEntityId,
    notes: optionalText(300),
    requestId,
  })
  .superRefine((v, ctx) => {
    if (v.source === 'wallet' && !v.walletId) ctx.addIssue({ code: 'custom', path: ['walletId'], message: tl('اختر المحفظة') });
  });
export type SubscriptionPaymentInput = z.output<typeof subscriptionPaymentSchema>;

export const subscriptionRefundSchema = z
  .object({
    date: isoDate,
    amount: positiveMoney,
    reference,
    destination: choice(REFUND_DESTINATIONS).default('portfolio_cash'),
    walletId: optionalEntityId,
    notes: optionalText(300),
    requestId,
  })
  .superRefine((v, ctx) => {
    if (v.destination === 'wallet' && !v.walletId) ctx.addIssue({ code: 'custom', path: ['walletId'], message: tl('اختر المحفظة') });
  });
export type SubscriptionRefundInput = z.output<typeof subscriptionRefundSchema>;

/** Charges the issuer / broker kept from the money paid (not refunded): a cost paid from the held money. */
export const subscriptionChargeSchema = z.object({ date: isoDate, amount: positiveMoney, reason: requiredText(300), requestId });
export type SubscriptionChargeInput = z.output<typeof subscriptionChargeSchema>;

export const allocationResultSchema = z.object({
  resultDate: isoDate,
  quantity: shares(tl('الكمية المخصصة رقم موجب بحد أقصى 4 منازل عشرية')),
  /** Empty: the application's subscription price. */
  unitPrice: optionalPrice(tl('السعر رقم موجب بحد أقصى 4 منازل عشرية')),
  fees: zeroMoney,
  taxes: zeroMoney,
  reference: optionalText(300),
  expectedDeliveryDate: optionalDate,
  requestId,
});
export type AllocationResultInput = z.output<typeof allocationResultSchema>;

/** The allocation result is final (the official result): from now on unallocated quantity and refunds can be stated. */
export const allocationFinalSchema = z.object({ date: isoDate, reference: optionalText(300) });

export const allocationDeliverySchema = z
  .object({
    deliveredOn: isoDate,
    /** The holding the shares go to; or a new one (name and symbol). */
    assetId: optionalEntityId,
    newAssetName: optionalText(120),
    newAssetSymbol: optionalUpper(tl('الرمز من حروف إنجليزية وأرقام فقط (حتى 20)')),
    /** You checked the possible duplicate purchases shown and none of them is this delivery. */
    confirmNotDuplicate: z.boolean().default(false),
    requestId,
  })
  .superRefine((v, ctx) => {
    if (!v.assetId && !v.newAssetName) ctx.addIssue({ code: 'custom', path: ['assetId'], message: tl('اختر السهم في المحفظة أو أدخل اسم سهم جديد') });
  });
export type AllocationDeliveryInput = z.output<typeof allocationDeliverySchema>;
/** Link a purchase already recorded (before this feature) as the delivery of this allocation — no new shares, no new cash. */
export const allocationLinkSchema = z.object({ transactionId: entityId });

export const rightsSaleSchema = z.object({
  date: isoDate,
  quantity: shares(tl('عدد الحقوق المباعة رقم موجب بحد أقصى 4 منازل عشرية')),
  unitPrice: price(tl('سعر بيع الحق رقم موجب بحد أقصى 4 منازل عشرية')),
  fees: zeroMoney,
  taxes: zeroMoney,
  reference,
  requestId,
});
export type RightsSaleInput = z.output<typeof rightsSaleSchema>;
export const rightsExpirySchema = z.object({ date: isoDate, requestId });
export const rightsAdjustmentSchema = z.object({
  date: isoDate,
  quantity: z
    .union([z.string(), z.number()], { error: tl('التعديل رقم موجب أو سالب بحد أقصى 4 منازل عشرية') })
    .transform((v) => String(v).trim())
    .refine((v) => /^-?\d{1,14}(\.\d{1,4})?$/.test(v) && !new FinanceDecimal(v).isZero(), { error: tl('التعديل رقم موجب أو سالب بحد أقصى 4 منازل عشرية') })
    .transform((v) => new FinanceDecimal(v).toFixed(4)),
  reason: requiredText(300),
  requestId,
});
export const rightsMovementVoidSchema = z.object({ reason: requiredText(300) });
export const rightsTermsSchema = z
  .object({ rightsTradable: optionalBool, rightsSymbol: optionalUpper(tl('رمز الحق من حروف إنجليزية وأرقام فقط (حتى 20)')), rightsTradingStart: optionalDate, rightsTradingEnd: optionalDate })
  .superRefine((v, ctx) => {
    if (v.rightsTradingStart && v.rightsTradingEnd && v.rightsTradingEnd < v.rightsTradingStart) ctx.addIssue({ code: 'custom', path: ['rightsTradingEnd'], message: tl('نهاية تداول الحقوق بعد بدايته') });
  });

/** Record your rights entitlement from a rights offering's terms (a rights corporate action on the stock you hold). */
export const offeringEntitlementSchema = z.object({
  assetId: entityId,
  eligibleQuantity: shares(tl('عدد الأسهم المستحقة رقم موجب بحد أقصى 4 منازل عشرية')),
  /** theoretical: the shares your records show at the entitlement date; confirmed: the number on your broker's statement. */
  eligibility: choice(['theoretical', 'confirmed'] as const),
  requestId,
});
export type OfferingEntitlementInput = z.output<typeof offeringEntitlementSchema>;
export const eligibilityConfirmSchema = z.object({ eligibleQuantity: shares(tl('عدد الأسهم المستحقة رقم موجب بحد أقصى 4 منازل عشرية')) });

export const applicationsQuerySchema = z.object({
  offeringId: z.coerce.number().int().positive().optional(),
  portfolioId: z.coerce.number().int().positive().optional(),
  type: z.enum(OFFERING_TYPES).optional(),
  group: z.enum(['pending', 'completed', 'closed']).optional(),
  state: z.enum(APPLICATION_STATES).optional(),
  exchange: z.string().trim().toUpperCase().max(10).optional(),
  search: z.string().trim().max(60).optional(),
  from: optionalDate,
  to: optionalDate,
});
export type ApplicationsQuery = z.output<typeof applicationsQuerySchema>;

// ---------------------------------------------------------------- calculations

export interface OfferingDates {
  phase: OfferingPhase;
  subscriptionStart: IsoDate | null;
  subscriptionEnd: IsoDate | null;
}

export function offeringState(o: OfferingDates, today: IsoDate): OfferingState {
  if (o.phase === 'cancelled') return 'cancelled';
  if (o.phase === 'listed') return 'completed';
  if (o.phase === 'allocation_announced') return 'allocation_announced';
  if (!o.subscriptionStart && !o.subscriptionEnd) return 'unscheduled';
  if (o.subscriptionStart && today < o.subscriptionStart) return 'upcoming';
  if (o.subscriptionEnd && today > o.subscriptionEnd) return 'awaiting_allocation';
  return 'open';
}

export interface EntitlementTerms {
  ratioNew: string | null;
  ratioBase: string | null;
  entitlementRounding: EntitlementRounding | null;
  quantityStep: string | null;
  minQuantity: string | null;
  offerPrice: string | null;
}

export interface EntitlementResult {
  held: string;
  /** held × ratioNew ÷ ratioBase, before rounding. */
  exact: string;
  /** After the fraction rule and the quantity multiple. */
  entitled: string;
  /** Not subscribable: the fraction and what the multiple cut. */
  fraction: string;
  /** The entitlement is below the offering's minimum quantity. */
  belowMinimum: boolean;
  /** entitled × offer price (null without a price). */
  maxAmount: MoneyString | null;
  /** The rules applied, in words (kept with the record). */
  assumptions: string[];
}

const q4 = (v: string) => (v.includes('.') ? v.replace(/\.?0+$/, '') : v);

/**
 * Rights entitlement from the shares held at the entitlement date and the
 * offering's terms: the ratio, the fraction rule (round down unless the terms
 * say fractions count) and the quantity multiple. Never today's holding.
 */
export function subscriptionEntitlement(held: string, t: EntitlementTerms): EntitlementResult | null {
  if (!t.ratioNew || !t.ratioBase) return null;
  const rounding = t.entitlementRounding ?? 'round_down';
  const exact = new FinanceDecimal(held).times(t.ratioNew).dividedBy(t.ratioBase);
  let { delivered } = treatFraction(exact, rounding);
  const assumptions = [
    tl('النسبة: {0} سهم لكل {1} سهم مملوك في تاريخ الاستحقاق', [q4(t.ratioNew), q4(t.ratioBase)]),
    t.entitlementRounding ? (rounding === 'keep' ? tl('تُحسب كسور الأسهم حتى 4 منازل (حسب الشروط)') : tl('تُقرَّب الكسور لأسفل (حسب الشروط)')) : tl('الشروط لم تحدد معالجة الكسور: افتراض التقريب لأسفل — تحقق من نشرة الاكتتاب'),
  ];
  if (t.quantityStep) {
    const step = new FinanceDecimal(t.quantityStep);
    delivered = delivered.dividedBy(step).floor().times(step);
    assumptions.push(tl('الكمية من مضاعفات {0} سهم', [q4(t.quantityStep)]));
  }
  const belowMinimum = t.minQuantity !== null && delivered.lt(t.minQuantity);
  if (t.minQuantity) assumptions.push(tl('الحد الأدنى للاكتتاب {0} سهم', [q4(t.minQuantity)]));
  return {
    held: q4(new FinanceDecimal(held).toFixed(4)),
    exact: exact.toFixed(),
    entitled: q4(delivered.toFixed(4)),
    fraction: exact.minus(delivered).toFixed(),
    belowMinimum,
    maxAmount: t.offerPrice ? Money.fromDecimal(delivered.times(t.offerPrice)).toString() : null,
    assumptions,
  };
}

export interface QuantityLimits {
  minQuantity: string | null;
  maxQuantity: string | null;
  quantityStep: string | null;
  minAmount: string | null;
}

/** The offering's own limits on a requested quantity (empty when it meets them or the limits aren't known). */
export function quantityIssues(limits: QuantityLimits, quantity: string, unitPrice: string): { field: string; message: string }[] {
  const out: { field: string; message: string }[] = [];
  const qty = new FinanceDecimal(quantity);
  if (limits.minQuantity && qty.lt(limits.minQuantity)) out.push({ field: 'requestedQuantity', message: tl('الحد الأدنى للاكتتاب {0} سهم', [q4(limits.minQuantity)]) });
  if (limits.maxQuantity && qty.gt(limits.maxQuantity)) out.push({ field: 'requestedQuantity', message: tl('الحد الأقصى للاكتتاب {0} سهم', [q4(limits.maxQuantity)]) });
  if (limits.quantityStep && !qty.mod(limits.quantityStep).isZero()) out.push({ field: 'requestedQuantity', message: tl('الكمية من مضاعفات {0} سهم', [q4(limits.quantityStep)]) });
  if (limits.minAmount && Money.fromDecimal(qty.times(unitPrice)).lt(limits.minAmount)) out.push({ field: 'requestedQuantity', message: tl('الحد الأدنى لقيمة الاكتتاب {0} ج.م', [limits.minAmount]) });
  return out;
}

export interface RightsMovementLike {
  kind: RightsMovementKind;
  quantity: string;
  voidedAt: string | null;
  /** Net cash of the linked purchase / sale (null for an application or expiry). */
  net: MoneyString | null;
  /** Exercise through an application: its delivered cost attributable to the rights (null while not delivered). */
  applicationCost?: MoneyString | null;
}

export interface RightsPosition {
  /** From the entitlement (eligible shares × ratio, fraction rule). */
  entitled: string;
  /** Official adjustments (+ / −). */
  adjustments: string;
  exercised: string;
  sold: string;
  expired: string;
  remaining: string;
  /** (entitled + adjustments) × subscription price — what subscribing to all would cost. */
  estimatedCost: MoneyString | null;
  /** Cash actually paid for exercised rights (purchases recorded; application deliveries). */
  actualCost: MoneyString;
  /** Exercises through an application whose shares aren't delivered yet. */
  pendingExercise: string;
  saleProceeds: MoneyString;
}

/** The position of one rights entitlement from its movements (voided ones ignored) and a legacy single exercise. */
export function rightsPosition(entitled: string, subscriptionPrice: string | null, movements: readonly RightsMovementLike[], legacy: { quantity: string; net: MoneyString } | null): RightsPosition {
  let adjustments = new FinanceDecimal(0);
  let exercised = new FinanceDecimal(legacy?.quantity ?? 0);
  let sold = new FinanceDecimal(0);
  let expired = new FinanceDecimal(0);
  let pending = new FinanceDecimal(0);
  let cost = Money.of(legacy?.net ?? '0');
  let proceeds = Money.zero();
  for (const m of movements) {
    if (m.voidedAt) continue;
    if (m.kind === 'adjustment') adjustments = adjustments.plus(m.quantity);
    if (m.kind === 'exercise') {
      exercised = exercised.plus(m.quantity);
      if (m.net) cost = cost.plus(m.net);
      else if (m.applicationCost) cost = cost.plus(m.applicationCost);
      else pending = pending.plus(m.quantity);
    }
    if (m.kind === 'sale') {
      sold = sold.plus(m.quantity);
      if (m.net) proceeds = proceeds.plus(m.net);
    }
    if (m.kind === 'expiry') expired = expired.plus(m.quantity);
  }
  const available = new FinanceDecimal(entitled).plus(adjustments);
  const remaining = available.minus(exercised).minus(sold).minus(expired);
  const f = (d: FinanceDecimal) => q4(d.toFixed(4));
  return {
    entitled: f(new FinanceDecimal(entitled)),
    adjustments: f(adjustments),
    exercised: f(exercised),
    sold: f(sold),
    expired: f(expired),
    remaining: f(remaining),
    estimatedCost: subscriptionPrice ? Money.fromDecimal(available.times(subscriptionPrice)).toString() : null,
    actualCost: cost.toString(),
    pendingExercise: f(pending),
    saleProceeds: proceeds.toString(),
  };
}

/** A transaction of an application, as the financials need it. */
export interface SubscriptionCashLike {
  type: 'subscription_payment' | 'subscription_refund' | 'buy' | 'fee' | 'deposit' | 'withdrawal';
  netAmount: MoneyString;
  quantity: string | null;
  reversedAt: string | null;
}
export interface AllocationLike {
  quantity: string;
  grossAmount: MoneyString;
  fees: MoneyString;
  taxes: MoneyString;
  transactionId: number | null;
  linkedExisting: boolean;
  voidedAt: string | null;
}

export interface ApplicationFinancials {
  /** Requested quantity × price + the fees you expect. */
  requiredFunding: MoneyString;
  paid: MoneyString;
  /** Still to pay of the required funding (never negative). */
  outstanding: MoneyString;
  refunded: MoneyString;
  /** Charges kept by the issuer / broker (recorded, paid from the held money). */
  retained: MoneyString;
  /** Cost of the shares delivered from the held money (price × quantity + fees + taxes). */
  deliveredCost: MoneyString;
  /** paid − refunded − retained − delivered: still held for this application. */
  held: MoneyString;
  allocatedQuantity: string;
  /** Cost of the allocation results (price × quantity + fees + taxes), delivered or not. */
  allocatedCost: MoneyString;
  deliveredQuantity: string;
  /** Allocated, not delivered yet (excluding results linked to an existing purchase). */
  undeliveredQuantity: string;
  undeliveredCost: MoneyString;
  /** Allocations linked to purchases recorded before (their money is already in your records). */
  linkedQuantity: string;
  linkedCost: MoneyString;
  /** Requested − allocated, once the result is final. */
  unallocatedQuantity: string | null;
  /** Once final (or rejected / cancelled): held − cost still to deliver. Never added to cash. */
  expectedRefund: MoneyString | null;
  /** The held money can't cover the shares still to deliver. */
  shortfall: MoneyString | null;
  paymentStatus: PaymentStatus;
  allocationStatus: AllocationStatus;
  refundStatus: RefundStatus;
}

export function applicationFinancials(
  app: { grossAmount: MoneyString; expectedFees: MoneyString; requestedQuantity: string; status: ApplicationStatus; allocationFinalOn: IsoDate | null },
  cash: readonly SubscriptionCashLike[],
  allocations: readonly AllocationLike[],
): ApplicationFinancials {
  const live = cash.filter((c) => !c.reversedAt);
  const sum = (type: SubscriptionCashLike['type']) => Money.sum(live.filter((c) => c.type === type).map((c) => c.netAmount));
  const paid = sum('subscription_payment');
  const refunded = sum('subscription_refund');
  const retained = sum('fee');
  const deliveredCost = sum('buy');
  const held = paid.minus(refunded).minus(retained).minus(deliveredCost);
  const results = allocations.filter((a) => !a.voidedAt);
  const cost = (a: AllocationLike) => Money.of(a.grossAmount).plus(a.fees).plus(a.taxes);
  const allocatedQuantity = results.reduce((s, a) => s.plus(a.quantity), new FinanceDecimal(0));
  const delivered = results.filter((a) => a.transactionId && !a.linkedExisting);
  const linked = results.filter((a) => a.linkedExisting);
  const undelivered = results.filter((a) => !a.transactionId);
  const undeliveredCost = Money.sum(undelivered.map(cost));
  const required = Money.of(app.grossAmount).plus(app.expectedFees);
  const final = app.allocationFinalOn !== null;
  const closed = app.status === 'rejected' || app.status === 'cancelled';
  const due = final || closed ? held.minus(undeliveredCost) : null;
  const linkedQty = linked.reduce((s, a) => s.plus(a.quantity), new FinanceDecimal(0));

  let paymentStatus: PaymentStatus = 'unpaid';
  if (paid.isPositive()) paymentStatus = paid.gte(required) ? 'paid' : 'partially_paid';
  else if (linkedQty.gt(0)) paymentStatus = 'covered';

  let allocationStatus: AllocationStatus = 'not_announced';
  if (final) allocationStatus = allocatedQuantity.isZero() ? 'none' : allocatedQuantity.gte(app.requestedQuantity) ? 'full' : 'partial';
  else if (results.length > 0) allocationStatus = 'in_progress';

  let refundStatus: RefundStatus = 'not_applicable';
  if (due !== null && due.isPositive()) refundStatus = refunded.isPositive() ? 'partially_received' : 'pending';
  else if (refunded.isPositive()) refundStatus = 'received';

  const f = (d: FinanceDecimal) => q4(d.toFixed(4));
  return {
    requiredFunding: required.toString(),
    paid: paid.toString(),
    outstanding: Money.max(required.minus(paid), Money.zero()).toString(),
    refunded: refunded.toString(),
    retained: retained.toString(),
    deliveredCost: deliveredCost.toString(),
    held: held.toString(),
    allocatedQuantity: f(allocatedQuantity),
    allocatedCost: Money.sum(results.map(cost)).toString(),
    deliveredQuantity: f(delivered.reduce((s, a) => s.plus(a.quantity), new FinanceDecimal(0))),
    undeliveredQuantity: f(undelivered.reduce((s, a) => s.plus(a.quantity), new FinanceDecimal(0))),
    undeliveredCost: undeliveredCost.toString(),
    linkedQuantity: f(linkedQty),
    linkedCost: Money.sum(linked.map(cost)).toString(),
    unallocatedQuantity: final ? f(FinanceDecimal.max(new FinanceDecimal(app.requestedQuantity).minus(allocatedQuantity), 0)) : null,
    expectedRefund: due === null ? null : Money.max(due, Money.zero()).toString(),
    shortfall: due !== null && due.isNegative() ? due.negated().toString() : !final && !closed && held.minus(undeliveredCost).isNegative() ? held.minus(undeliveredCost).negated().toString() : null,
    paymentStatus,
    allocationStatus,
    refundStatus,
  };
}

export function applicationState(status: ApplicationStatus, f: ApplicationFinancials, offering: OfferingState): ApplicationState {
  if (status === 'draft') return 'draft';
  if (status === 'cancelled') return 'cancelled';
  if (status === 'rejected') return 'rejected';
  if (status === 'completed') return new FinanceDecimal(f.allocatedQuantity).isZero() && Money.of(f.refunded).isPositive() ? 'refunded' : 'completed';
  if (f.allocationStatus === 'none') return 'zero_allocated';
  if (f.allocationStatus === 'full') return 'fully_allocated';
  if (f.allocationStatus === 'partial' || f.allocationStatus === 'in_progress') return 'partially_allocated';
  if (f.paymentStatus === 'unpaid') return 'awaiting_payment';
  if (f.paymentStatus === 'partially_paid') return 'partially_paid';
  return offering === 'open' || offering === 'upcoming' || offering === 'unscheduled' ? 'paid' : 'awaiting_allocation';
}

/** What to do next, in words (the first is the most important). */
export function applicationNextSteps(status: ApplicationStatus, f: ApplicationFinancials, offering: OfferingState, paymentDeadline: IsoDate | null, today: IsoDate): string[] {
  const out: string[] = [];
  if (status === 'draft') return [tl('قدّم الطلب لدى شركة السمسرة / البنك، ثم سجّل أنه قُدِّم (لا يرسل التطبيق أي طلب).')];
  if (status === 'cancelled' || status === 'rejected') {
    if (f.expectedRefund && Money.of(f.expectedRefund).isPositive()) out.push(tl('سجّل استرداد {0} ج.م عند استلامه، أو الرسوم المحتجزة إن لم تُرد.', [f.expectedRefund]));
    return out;
  }
  if (status === 'completed') return out;
  if (f.paymentStatus === 'unpaid' || f.paymentStatus === 'partially_paid') {
    if (f.allocationStatus === 'not_announced') out.push(tl('سجّل الدفع عند تأكيده (المتبقي {0} ج.م){1}.', [f.outstanding, paymentDeadline ? tl(' — آخر موعد {0}{1}', [paymentDeadline, paymentDeadline < today ? tl(' (انقضى)') : '']) : '']));
  }
  if (f.allocationStatus === 'not_announced' && offering !== 'open' && offering !== 'upcoming') out.push(tl('سجّل نتيجة التخصيص الرسمية عند إعلانها.'));
  if (f.allocationStatus === 'in_progress') out.push(tl('سجّل أن نتيجة التخصيص نهائية عند اكتمالها.'));
  if (Money.of(f.undeliveredCost).isPositive()) out.push(tl('سجّل استلام {0} سهم في المحفظة عند إيداعها في حسابك.', [f.undeliveredQuantity]));
  if (f.shortfall) out.push(tl('المبلغ المدفوع أقل من تكلفة الأسهم المخصصة بـ {0} ج.م — سجّل الدفعة المتبقية.', [f.shortfall]));
  if (f.expectedRefund && Money.of(f.expectedRefund).isPositive()) out.push(tl('سجّل استرداد {0} ج.م عند استلامه (أو الرسوم التي احتُجزت منه).', [f.expectedRefund]));
  if (f.allocationStatus !== 'not_announced' && f.allocationStatus !== 'in_progress' && Money.of(f.held).isZero() && Money.of(f.undeliveredCost).isZero()) out.push(tl('كل الأرقام متطابقة: أكمل الطلب.'));
  return out;
}

/** A purchase that may already be this delivery (recorded before), to link instead of duplicating. */
export function isLikelySameDelivery(t: { tradeDate: IsoDate; quantity: string | null; unitPrice: string | null }, a: { quantity: string; unitPrice: string; deliveredOn: IsoDate }): boolean {
  if (!t.quantity || !t.unitPrice) return false;
  const near = t.tradeDate >= addDays(a.deliveredOn, -30) && t.tradeDate <= addDays(a.deliveredOn, 30);
  return near && (new FinanceDecimal(t.quantity).eq(a.quantity) || new FinanceDecimal(t.unitPrice).eq(a.unitPrice));
}

// ---------------------------------------------------------------- API types

export interface OfferingTerms {
  offeringType: OfferingType;
  exchange: string;
  companyName: string;
  symbol: string | null;
  phase: OfferingPhase;
  announcementDate: IsoDate | null;
  subscriptionStart: IsoDate | null;
  subscriptionEnd: IsoDate | null;
  recordDate: IsoDate | null;
  exDate: IsoDate | null;
  paymentDeadline: IsoDate | null;
  expectedAllocationDate: IsoDate | null;
  expectedListingDate: IsoDate | null;
  offerPrice: string | null;
  minQuantity: string | null;
  maxQuantity: string | null;
  quantityStep: string | null;
  minAmount: MoneyString | null;
  ratioNew: string | null;
  ratioBase: string | null;
  entitlementRounding: EntitlementRounding | null;
  excessAllowed: boolean | null;
  rightsTradable: boolean | null;
  rightsSymbol: string | null;
  rightsTradingStart: IsoDate | null;
  rightsTradingEnd: IsoDate | null;
  prospectusUrl: string | null;
  sourceName: string | null;
  verifiedOn: IsoDate | null;
  terms: string | null;
  notes: string | null;
  cancelReason: string | null;
  createdAt: string;
  updatedAt: string;
}

/** An offering in the official calendar (admin-published). */
export interface CatalogOffering extends OfferingTerms {
  id: number;
  securityId: number | null;
  status: 'published' | 'archived';
}
export interface AdminCatalogOffering extends CatalogOffering {
  /** Users following it (a count, never who). */
  followers: number;
}

/** An offering you follow. */
export interface InvestmentOffering extends OfferingTerms {
  id: number;
  catalogId: number | null;
  /** The calendar entry's update time when copied. */
  catalogVersion: string | null;
  verification: OfferingVerification;
}

/** One row of the opportunities list: a calendar offering you don't follow yet, or one of yours. */
export interface OfferingListItem extends OfferingTerms {
  key: string;
  /** Your offering's id (null: in the calendar, not followed yet). */
  offeringId: number | null;
  catalogId: number | null;
  verification: OfferingVerification;
  state: OfferingState;
  /** The calendar entry changed after you copied it. */
  catalogChanged: boolean;
  applications: number;
}

export interface EligibilityRow {
  portfolioId: number;
  portfolioName: string;
  assetId: number;
  assetName: string;
  symbol: string | null;
  /** The day whose closing holding counts (day before the ex-date, else the record date). */
  entitlementDate: IsoDate | null;
  status: EligibilityStatus;
  /** Why it is unverified (no date yet, the date is in the future, terms missing…). */
  reason: string | null;
  result: EntitlementResult | null;
  /** Your recorded entitlement for this offering and stock, if any. */
  actionId: number | null;
}

export interface OfferingDetail {
  offering: InvestmentOffering;
  state: OfferingState;
  catalog: { id: number; updatedAt: string; changed: boolean; status: 'published' | 'archived' } | null;
  /** IPO / follow-on: anyone may apply within the limits; rights: per holding, below. */
  eligibility: EligibilityRow[];
  applications: ApplicationSummary[];
  rights: RightsPositionView[];
  history: { action: string; changedAt: string; oldData: unknown; newData: unknown }[];
}

export interface SubscriptionApplication {
  id: number;
  portfolioId: number;
  portfolioName: string;
  offeringId: number;
  rightsActionId: number | null;
  assetId: number | null;
  assetName: string | null;
  applicationDate: IsoDate;
  requestedQuantity: string;
  rightsQuantity: string | null;
  subscriptionPrice: string;
  grossAmount: MoneyString;
  expectedFees: MoneyString;
  status: ApplicationStatus;
  submittedAt: string | null;
  referenceNumber: string | null;
  documentUrl: string | null;
  notes: string | null;
  allocationFinalOn: IsoDate | null;
  allocationFinalAt: string | null;
  allocationReference: string | null;
  expectedDeliveryDate: IsoDate | null;
  closedReason: string | null;
  closedAt: string | null;
  completedAt: string | null;
  outcomeReview: string | null;
  reviewedAt: string | null;
  historical: boolean;
  verification: 'unverified' | 'user_verified';
  createdAt: string;
  updatedAt: string;
}

export interface ApplicationSummary {
  id: number;
  offeringId: number;
  companyName: string;
  symbol: string | null;
  offeringType: OfferingType;
  exchange: string;
  portfolioId: number;
  portfolioName: string;
  applicationDate: IsoDate;
  requestedQuantity: string;
  subscriptionPrice: string;
  grossAmount: MoneyString;
  status: ApplicationStatus;
  state: ApplicationState;
  group: ApplicationGroup;
  historical: boolean;
  verification: 'unverified' | 'user_verified';
  financials: ApplicationFinancials;
}

export interface AllocationRecord {
  id: number;
  applicationId: number;
  resultDate: IsoDate;
  quantity: string;
  unitPrice: string;
  grossAmount: MoneyString;
  fees: MoneyString;
  taxes: MoneyString;
  /** gross + fees + taxes. */
  cost: MoneyString;
  reference: string | null;
  expectedDeliveryDate: IsoDate | null;
  deliveredOn: IsoDate | null;
  transactionId: number | null;
  linkedExisting: boolean;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
}

export type SubscriptionCashRole = 'payment' | 'refund' | 'charge' | 'delivery' | 'funding' | 'return';
export const SUBSCRIPTION_CASH_ROLE_LABELS: Readonly<Record<SubscriptionCashRole, string>> = {
  payment: tl('دفع الاكتتاب'),
  refund: tl('استرداد'),
  charge: tl('رسوم محتجزة'),
  delivery: tl('شراء الأسهم المخصصة'),
  funding: tl('تمويل من محفظة / رأس مال'),
  return: tl('إعادة إلى محفظة'),
};
export interface SubscriptionCashRecord {
  transactionId: number;
  role: SubscriptionCashRole;
  date: IsoDate;
  amount: MoneyString;
  quantity: string | null;
  reference: string | null;
  walletId: number | null;
  walletName: string | null;
  notes: string | null;
  reversedAt: string | null;
  reversalReason: string | null;
  createdAt: string;
}

/** One money movement of any application (the payments and refunds ledger). */
export interface SubscriptionCashRow extends SubscriptionCashRecord {
  applicationId: number;
  offeringId: number;
  companyName: string;
  symbol: string | null;
  portfolioId: number;
  portfolioName: string;
}

export interface PurchaseCandidate {
  transactionId: number;
  assetId: number;
  assetName: string;
  tradeDate: IsoDate;
  quantity: string;
  unitPrice: string;
  netAmount: MoneyString;
  /** Already linked to another allocation / rights exercise (cannot be linked again). */
  linked: boolean;
}

export interface ApplicationDetail {
  application: SubscriptionApplication;
  offering: InvestmentOffering;
  offeringState: OfferingState;
  state: ApplicationState;
  financials: ApplicationFinancials;
  allocations: AllocationRecord[];
  cash: SubscriptionCashRecord[];
  rights: RightsPositionView | null;
  nextSteps: string[];
  /** Purchases already recorded that may be this application's shares (to link, not duplicate). */
  candidates: PurchaseCandidate[];
  portfolio: { id: number; name: string; fundingMode: 'standalone' | 'linked'; cash: MoneyString; archived: boolean };
  assets: { id: number; name: string; symbol: string | null }[];
  history: { action: string; changedAt: string; oldData: unknown; newData: unknown }[];
}

export interface RightsMovementRecord {
  id: number;
  actionId: number;
  kind: RightsMovementKind;
  movementDate: IsoDate;
  quantity: string;
  transactionId: number | null;
  applicationId: number | null;
  reason: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
  /** Net cash of the linked purchase / sale. */
  net: MoneyString | null;
  applicationStatus: ApplicationStatus | null;
}

export interface RightsPositionView {
  /** The rights entitlement (a corporate action of type rights: eligibility and trading terms included). */
  action: CorporateActionRecord;
  position: RightsPosition;
  movements: RightsMovementRecord[];
  /** Today is within the subscription period (or no period is set). */
  canExercise: boolean;
  /** The rights are tradable (or not known) and within the trading period, if one is set. */
  canSell: boolean;
  /** Something is left and the subscription / trading period is over. */
  canExpire: boolean;
}

export interface SubscriptionsOverview {
  /** Recorded money and shares. */
  actual: {
    applications: number;
    requestedAmount: MoneyString;
    paid: MoneyString;
    refundsReceived: MoneyString;
    retained: MoneyString;
    allocatedShares: string;
    deliveredShares: string;
    /** Cost basis of the delivered shares (price × quantity + fees + taxes), including purchases linked from your history. */
    acquisitionCost: MoneyString;
    unallocatedShares: string;
  };
  /** Not cash yet: held for applications, refunds expected, payments still to make. */
  pending: {
    held: MoneyString;
    refundsPending: MoneyString;
    outstandingPayments: MoneyString;
    undeliveredShares: string;
  };
  byGroup: Record<ApplicationGroup, number>;
  byState: Partial<Record<ApplicationState, number>>;
  rights: { active: number; entitled: string; exercised: string; sold: string; expired: string; remaining: string; saleProceeds: MoneyString };
  applications: ApplicationSummary[];
  /** Records you entered without confirming them. */
  unverified: { offerings: number; applications: number };
  exchanges: string[];
}
