/**
 * Free / Pro plans. Prices, the trial, the Free plan's limits and the payment
 * methods are set by administrators (billing_settings); the values here are
 * only the defaults. Every limit and price is enforced by the server — the
 * client only shows them. Payments are manual (InstaPay, Vodafone Cash,
 * Fawry): an account submits a request with proof, an administrator approves
 * or rejects it, and nothing renews by itself.
 *
 * Each billing period can carry its own additional fee (set by
 * administrators, monthly and annual independently): shown as its own line
 * and charged only on a purchase of that period (see periodFee for the rules
 * and rounding).
 */
import { z } from 'zod';
import { t } from './i18n';
import { Money } from './money';
import { positiveMoney } from './validation/primitives';

export const BILLING_PERIODS = ['monthly', 'annual'] as const;
export type BillingPeriod = (typeof BILLING_PERIODS)[number];
export const BILLING_PERIOD_LABELS: Record<BillingPeriod, string> = { monthly: t('شهري'), annual: t('سنوي') };

export const PAYMENT_METHODS = ['instapay', 'vodafone_cash', 'fawry'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = { instapay: t('إنستاباي'), vodafone_cash: t('فودافون كاش'), fawry: t('فوري') };

export const PAYMENT_REQUEST_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'] as const;
export type PaymentRequestStatus = (typeof PAYMENT_REQUEST_STATUSES)[number];
export const PAYMENT_REQUEST_STATUS_LABELS: Record<PaymentRequestStatus, string> = {
  pending: t('قيد المراجعة'),
  approved: t('مقبول'),
  rejected: t('مرفوض'),
  cancelled: t('ملغى'),
};

/** What the Free plan limits. null = no limit; 0 = not on Free, only on Pro (the assistant). Pro has no limits. */
export const PLAN_LIMIT_KEYS = ['wallets', 'transactionsPerMonth', 'activeBudgets', 'associations', 'creditCards', 'metalRecords', 'aiPerDay', 'exportsPerMonth'] as const;
export type PlanLimitKey = (typeof PLAN_LIMIT_KEYS)[number];
export type PlanLimits = Record<PlanLimitKey, number | null>;
export const PLAN_LIMIT_LABELS: Record<PlanLimitKey, string> = {
  wallets: t('المحافظ'),
  transactionsPerMonth: t('العمليات في الشهر'),
  activeBudgets: t('الميزانيات النشطة'),
  associations: t('الجمعيات النشطة'),
  creditCards: t('بطاقات الائتمان'),
  metalRecords: t('مشتريات الذهب والفضة'),
  aiPerDay: t('أسئلة المساعد الذكي في اليوم'),
  exportsPerMonth: t('مرات التصدير في الشهر'),
};
export const DEFAULT_FREE_LIMITS: PlanLimits = { wallets: 5, transactionsPerMonth: 100, activeBudgets: 3, associations: 2, creditCards: 1, metalRecords: 5, aiPerDay: 0, exportsPerMonth: 3 };
export const PRO_LIMITS: PlanLimits = Object.fromEntries(PLAN_LIMIT_KEYS.map((k) => [k, null])) as PlanLimits;

export const FEE_TYPES = ['percentage', 'fixed_amount'] as const;
export type FeeType = (typeof FEE_TYPES)[number];
export const FEE_TYPE_LABELS: Record<FeeType, string> = { percentage: t('نسبة مئوية'), fixed_amount: t('مبلغ ثابت') };

/** One billing period's additional fee, as configured. Off = no fee. */
export interface PeriodFee {
  enabled: boolean;
  type: FeeType;
  /** A percentage (5 = 5%) or an amount in EGP. */
  value: string;
}
/** Monthly and annual fees, each on its own (null = never configured = no fee). */
export type PeriodFees = Record<BillingPeriod, PeriodFee | null>;
export const NO_PERIOD_FEES: PeriodFees = { monthly: null, annual: null };

/** The fee charged on one payment: kept on the request as it was at submission. */
export interface AppliedFee {
  billingPeriod: BillingPeriod;
  type: FeeType;
  value: string;
  /** What a percentage was taken of: the list price before any discount. */
  base: string;
  amount: string;
}

export interface PaymentMethodSettings {
  enabled: boolean;
  /** The number / account to pay to, shown to accounts. */
  account: string;
  instructions: string;
  /** InstaPay only: the payment link (https), '' when not set. Absent on settings saved before links existed. */
  link?: string;
}

export interface BillingSettings {
  proMonthlyPrice: string;
  proAnnualPrice: string;
  trialEnabled: boolean;
  trialDays: number;
  graceDays: number;
  freeLimits: PlanLimits;
  proFeatures: string[];
  paymentMethods: Record<PaymentMethod, PaymentMethodSettings>;
  /** The monthly and the annual fee, independent of each other. */
  periodFees: PeriodFees;
  /** The Telegram community link (https://t.me/…), '' when not set: the checkout's «join the group» card. */
  telegramUrl: string;
  updatedAt: string;
}

export type PlanSource = 'payment' | 'trial' | 'admin' | 'referral';
export interface PlanPeriod {
  id: number;
  source: PlanSource;
  billingPeriod: BillingPeriod | null;
  startsAt: string;
  endsAt: string;
  status: 'active' | 'cancelled' | 'revoked';
  reference: string | null;
  note: string | null;
  createdAt: string;
}

export interface PaymentRequest {
  id: number;
  reference: string;
  billingPeriod: BillingPeriod;
  method: PaymentMethod;
  listPrice: string;
  discount: string;
  /** The billing period's fee (0 without one). amount = listPrice − discount + feeAmount. */
  feeAmount: string;
  fee: AppliedFee | null;
  amount: string;
  couponCode: string | null;
  payerReference: string | null;
  hasProof: boolean;
  proofType: ProofType | null;
  status: PaymentRequestStatus;
  rejectionReason: string | null;
  createdAt: string;
  reviewedAt: string | null;
}

export interface AdminPaymentRequest extends PaymentRequest {
  userId: number;
  email: string;
  proofSize: number | null;
  reviewedBy: string | null;
}

/** The signed-in account's plan, limits and usage, and what it can buy. */
export interface MyBilling {
  plan: 'free' | 'pro';
  /** End of the current Pro time (the latest active period), else null. */
  proUntil: string | null;
  /** Pro only through the grace period after the end. */
  inGrace: boolean;
  onTrial: boolean;
  trialAvailable: boolean;
  trialDays: number;
  /** The limits that apply now. On Pro all null, except the assistant's daily questions (null while it is off on the service). */
  limits: PlanLimits;
  freeLimits: PlanLimits;
  /** Pro's limits, for the comparison (see `limits`). */
  proLimits: PlanLimits;
  usage: Record<PlanLimitKey, number>;
  prices: Record<BillingPeriod, string>;
  /** Each enabled method; InstaPay with its payment link when one is set. */
  methods: { method: PaymentMethod; account: string; instructions: string; link: string | null }[];
  /** The fee of each period when it is on (the checkout shows it before you pay; the server charges the same). */
  fees: PeriodFees;
  /** The Telegram community link when one is set (the checkout shows the card only then). */
  telegramUrl: string | null;
  proFeatures: string[];
  periods: PlanPeriod[];
  requests: PaymentRequest[];
}

export interface Quote {
  billingPeriod: BillingPeriod;
  listPrice: string;
  discount: string;
  feeAmount: string;
  fee: AppliedFee | null;
  amount: string;
  couponCode: string | null;
}

export interface Coupon {
  id: number;
  code: string;
  kind: 'percent' | 'fixed';
  value: string;
  startsAt: string | null;
  endsAt: string | null;
  maxRedemptions: number | null;
  perUserLimit: number;
  periods: BillingPeriod[];
  minAmount: string | null;
  active: boolean;
  /** Redemptions held now (pending or approved requests). */
  redeemed: number;
  createdAt: string;
}

export interface CouponRedemption {
  id: number;
  email: string;
  reference: string;
  status: PaymentRequestStatus;
  amountOff: string;
  releasedAt: string | null;
  createdAt: string;
}

export interface Subscriber {
  userId: number;
  email: string;
  plan: 'free' | 'pro';
  proUntil: string | null;
  source: PlanSource | null;
  periods: number;
}

export interface BillingStats {
  proAccounts: number;
  trialAccounts: number;
  pendingRequests: number;
  approvedThisMonth: number;
  /** Revenue: approved payments reviewed this month / in all, after the revenue baseline when one is set. */
  revenueThisMonth: string;
  revenueTotal: string;
  /** When revenue was last reset («تصفير الإيرادات»); null = counted from the beginning. */
  revenueSince: string | null;
  couponRedemptions: number;
}

export const PROOF_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'] as const;
export type ProofType = (typeof PROOF_TYPES)[number];
/** Largest payment proof accepted (bytes). */
export const MAX_PROOF_BYTES = 3 * 1024 * 1024;

/**
 * A coupon's discount on a price: a percentage (rounded to the piastre) or a
 * fixed amount, never more than the price itself.
 */
export function couponDiscount(listPrice: string, coupon: { kind: 'percent' | 'fixed'; value: string }): string {
  const price = Money.of(listPrice);
  // value / 100 as an exact decimal ("12.50e-2"): one rounding, half-up.
  const off = coupon.kind === 'percent' ? price.times(`${Money.of(coupon.value).toString()}e-2`) : Money.of(coupon.value);
  return (off.lte(price) ? off : price).toString();
}

/**
 * The fee a purchase of this period carries, or null (none configured, or
 * off). Only the selected period's fee applies — never both. Rules:
 * - percentage: the period's subscription price (before any discount) ×
 *   value ÷ 100, rounded once, half-up, to the piaster;
 * - fixed_amount: the value, in EGP;
 * - the fee is never discounted: a coupon reduces the subscription price only.
 */
export function periodFee(fees: Partial<PeriodFees> | null | undefined, period: BillingPeriod, listPrice: string): AppliedFee | null {
  const fee = fees?.[period];
  if (!fee?.enabled) return null;
  const base = Money.of(listPrice);
  const amount = fee.type === 'percentage' ? base.times(`${Money.of(fee.value).toString()}e-2`) : Money.of(fee.value);
  return { billingPeriod: period, type: fee.type, value: Money.of(fee.value).toString(), base: base.toString(), amount: amount.toString() };
}

const TELEGRAM_HOSTS = ['t.me', 'telegram.me'];
/** A Telegram community link: an https address on t.me / telegram.me with a path (a group or channel). */
export function isTelegramLink(v: string): boolean {
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && TELEGRAM_HOSTS.includes(u.hostname.toLowerCase()) && u.pathname.length > 1 && !u.username && !u.password && v.length <= 300;
  } catch {
    return false;
  }
}

/** A payment link an administrator may set: an https address. */
export function isPaymentLink(v: string): boolean {
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !!u.hostname && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** What is paid: list price − discount + fee (a discount never exceeds the list price: couponDiscount). */
export function payableAmount(listPrice: string, discount: string, feeAmount: string): string {
  return Money.of(listPrice).minus(discount).plus(feeAmount).toString();
}

// ---------------------------------------------------------------- validation

const code = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase())
  .pipe(z.string().regex(/^[A-Z0-9_-]{3,32}$/, { error: t('الكود من 3 إلى 32 حرفاً إنجليزياً أو رقماً') }));
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, t('الحد الأقصى {0} حرفاً', [max]))
    .transform((v) => v || null)
    .nullish()
    .transform((v) => v ?? null);

export const quoteSchema = z.object({ billingPeriod: z.enum(BILLING_PERIODS), couponCode: code.nullish() });

/** Submit a payment request. The price, discount and status are never taken from the client. */
export const paymentRequestSchema = z.object({
  billingPeriod: z.enum(BILLING_PERIODS, { error: t('اختر المدة') }),
  method: z.enum(PAYMENT_METHODS, { error: t('اختر طريقة الدفع') }),
  couponCode: code.nullish(),
  payerReference: optionalText(80),
  requestId: z.uuid({ error: t('قيمة غير صالحة') }),
  /** The proof as base64 (checked by content on the server, not by the declared type). */
  proof: z.object({ type: z.enum(PROOF_TYPES, { error: t('الإثبات صورة (PNG أو JPG أو WEBP) أو PDF') }), data: z.string().max(Math.ceil((MAX_PROOF_BYTES * 4) / 3) + 4) }).nullish(),
});
export type PaymentRequestInput = z.input<typeof paymentRequestSchema>;

export const rejectPaymentSchema = z.object({ reason: z.string().trim().min(1, t('اكتب سبب الرفض')).max(500, t('الحد الأقصى {0} حرفاً', [500])) });

const isoInstant = z
  .string()
  .trim()
  .refine((v) => !Number.isNaN(Date.parse(v)), { error: t('تاريخ غير صالح') })
  .transform((v) => v || null)
  .nullish()
  .transform((v) => v ?? null);
const optionalCount = z.number().int().min(1).max(1_000_000).nullish().transform((v) => v ?? null);

const couponFields = {
  code,
  kind: z.enum(['percent', 'fixed']),
  value: positiveMoney,
  startsAt: isoInstant,
  endsAt: isoInstant,
  maxRedemptions: optionalCount,
  perUserLimit: z.number().int().min(1).max(1000).default(1),
  periods: z.array(z.enum(BILLING_PERIODS)).min(1, t('اختر مدة واحدة على الأقل')).default(['monthly', 'annual']),
  minAmount: positiveMoney.nullish().transform((v) => v ?? null),
  active: z.boolean().default(true),
};
/** Over 100 (a malformed value is reported by its own field, never thrown here). */
const over100 = (v: string) => {
  try {
    return Money.of(v).gt('100');
  } catch {
    return false;
  }
};
const couponRules = (v: { kind?: string; value?: string; startsAt?: string | null; endsAt?: string | null }) =>
  !(v.kind === 'percent' && v.value && over100(v.value)) && !(v.startsAt && v.endsAt && Date.parse(v.endsAt) <= Date.parse(v.startsAt));
const COUPON_RULES_MESSAGE = t('النسبة 100% على الأكثر، وتاريخ الانتهاء بعد تاريخ البداية');
export const couponSchema = z.object(couponFields).refine(couponRules, { error: COUPON_RULES_MESSAGE, path: ['value'] });
export const couponEditSchema = z.object(couponFields).partial().refine(couponRules, { error: COUPON_RULES_MESSAGE, path: ['value'] });
export type CouponInput = z.input<typeof couponSchema>;

const limitValue = z.number().int().min(0).max(1_000_000).nullable();
const periodFeeSchema = z
  .object({ enabled: z.boolean(), type: z.enum(FEE_TYPES, { error: t('اختر نوع الرسوم') }), value: positiveMoney })
  .refine((v) => v.type !== 'percentage' || !over100(v.value), { error: t('النسبة 100% على الأكثر'), path: ['value'] })
  .nullable();
const methodSettings = z.object({
  enabled: z.boolean(),
  account: z.string().trim().max(120),
  instructions: z.string().trim().max(1000),
  link: z
    .string()
    .trim()
    .max(500)
    .refine((v) => v === '' || isPaymentLink(v), { error: t('رابط غير صالح؛ يبدأ بـ https://') })
    .default(''),
});
export const billingSettingsSchema = z
  .object({
    proMonthlyPrice: positiveMoney,
    proAnnualPrice: positiveMoney,
    trialEnabled: z.boolean(),
    trialDays: z.number().int().min(1).max(90),
    graceDays: z.number().int().min(0).max(30),
    freeLimits: z.object(Object.fromEntries(PLAN_LIMIT_KEYS.map((k) => [k, limitValue])) as Record<PlanLimitKey, typeof limitValue>),
    proFeatures: z.array(z.string().trim().min(1).max(120)).max(20),
    paymentMethods: z.object({ instapay: methodSettings, vodafone_cash: methodSettings, fawry: methodSettings }),
    periodFees: z.object({ monthly: periodFeeSchema, annual: periodFeeSchema }).default(NO_PERIOD_FEES),
    telegramUrl: z
      .string()
      .trim()
      .max(300)
      .refine((v) => v === '' || isTelegramLink(v), { error: t('رابط تيليجرام غير صالح؛ مثل https://t.me/اسم_الجروب') })
      .default(''),
  })
  .refine((v) => PAYMENT_METHODS.every((m) => !v.paymentMethods[m].enabled || v.paymentMethods[m].account), {
    error: t('أضف رقم الحساب لكل طريقة دفع مفعّلة'),
    path: ['paymentMethods'],
  });
export type BillingSettingsInput = z.input<typeof billingSettingsSchema>;

/** Give Pro time (activate, or extend from the current end). */
export const grantProSchema = z.object({ days: z.number().int().min(1).max(3660), note: optionalText(300) });
export const endProSchema = z.object({ note: optionalText(300) });
