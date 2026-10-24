/**
 * Corporate actions on EGX holdings: bonus shares, splits / reverse splits,
 * rights issues and spin-offs (cash dividends are the dividend records).
 * Validation shared by the API and the forms, the API types, and the
 * mapping of an applied action to the engine's corporate event.
 *
 * Accounting (see the engine):
 * - Bonus shares and splits change the number of shares, never the total
 *   cost basis, income, gains or cash. Prices recorded before them are
 *   adjusted for valuation only; stored prices never change.
 * - A spin-off moves the share of the source's cost basis you confirm to the
 *   new holding; while that share is unknown both costs are "pending" (no
 *   unrealized result is stated) — nothing is invented.
 * - A rights entitlement is a record only. Exercising it is a purchase at
 *   the subscription price (a buy transaction: cost basis + fees, cash out),
 *   recorded only when you confirm the payment.
 * - A fraction of a share follows the action's terms as you enter them:
 *   rounded down (not delivered, no cash), paid in cash (realized like a
 *   sale of the fraction) or delivered (kept, up to 4 decimals).
 * Nothing here assumes official EGX, tax or broker rules: the ratios, dates,
 * fraction treatment and cost allocation are inputs.
 */
import { z } from 'zod';
import type { IsoDate } from '../dates';
import { FinanceDecimal, Money, type MoneyString } from '../money';
import { entityId, isoDate, nonNegativeMoney, optionalText, requiredText } from '../validation/primitives';
import { type CorporateEvent, type CorporateEventResult, FRACTION_TREATMENTS, type FractionTreatment, QUANTITY_PATTERN, treatFraction } from './engine';
import type { RightsPositionView } from './subscriptions';
import { t } from '../i18n';

export const CORPORATE_ACTION_TYPES = ['bonus', 'split', 'rights', 'spinoff'] as const;
export type CorporateActionType = (typeof CORPORATE_ACTION_TYPES)[number];
/** Everything the corporate-actions history lists (cash dividends come from the dividend records). */
export type CorporateActionKind = CorporateActionType | 'cash_dividend';
export const CORPORATE_ACTION_LABELS: Readonly<Record<CorporateActionKind, string>> = {
  cash_dividend: t('توزيع نقدي'),
  bonus: t('أسهم مجانية'),
  split: t('تجزئة / تجميع أسهم'),
  rights: t('حق اكتتاب (زيادة رأس مال)'),
  spinoff: t('انقسام / توزيع عيني'),
};
export const FRACTION_TREATMENT_LABELS: Readonly<Record<FractionTreatment, string>> = {
  round_down: t('تُقرَّب لأسفل (لا تُسلَّم ولا يُدفع مقابلها)'),
  cash_in_lieu: t('يُدفع مقابلها نقداً'),
  keep: t('تُسلَّم كسور أسهم (حتى 4 منازل)'),
};

/** Stored status: recorded (not applied to holdings), applied, or cancelled (no effect). Rights are never "applied": they are exercised. */
export const CORPORATE_ACTION_STATUSES = ['announced', 'applied', 'cancelled'] as const;
export type CorporateActionStatus = (typeof CORPORATE_ACTION_STATUSES)[number];

/** What the history shows. */
export type CorporateActionState =
  | 'announced'
  | 'applied'
  | 'cost_pending'
  | 'available'
  | 'subscribed'
  | 'partially_subscribed'
  | 'expired'
  | 'rights_sold'
  | 'cancelled'
  // cash dividends
  | 'expected'
  | 'eligible'
  | 'paid';
export const CORPORATE_ACTION_STATE_LABELS: Readonly<Record<CorporateActionState, string>> = {
  announced: t('معلن — لم يُطبَّق'),
  applied: t('مُطبَّق'),
  cost_pending: t('مُطبَّق — التكلفة معلّقة'),
  available: t('متاح للاكتتاب'),
  subscribed: t('تم الاكتتاب'),
  partially_subscribed: t('اكتتاب جزئي'),
  expired: t('انتهت المدة'),
  rights_sold: t('بيعت الحقوق'),
  cancelled: t('ملغى'),
  expected: t('متوقع (تقديرك)'),
  eligible: t('مستحق'),
  paid: t('مدفوع'),
};
/** Filter groups: pending, completed, partially completed, cancelled. */
export type CorporateActionGroup = 'pending' | 'completed' | 'partial' | 'cancelled';
export const CORPORATE_ACTION_GROUP_LABELS: Readonly<Record<CorporateActionGroup, string>> = { pending: t('قيد الانتظار'), completed: t('مكتمل'), partial: t('مكتمل جزئياً'), cancelled: t('ملغى') };
export const CORPORATE_ACTION_STATE_GROUPS: Readonly<Record<CorporateActionState, CorporateActionGroup>> = {
  announced: 'pending',
  available: 'pending',
  expected: 'pending',
  eligible: 'pending',
  applied: 'completed',
  subscribed: 'completed',
  paid: 'completed',
  cost_pending: 'partial',
  partially_subscribed: 'partial',
  expired: 'completed',
  rights_sold: 'completed',
  cancelled: 'cancelled',
};

export const CORPORATE_ACTION_SOURCES = ['manual', 'provider'] as const;
export type CorporateActionSource = (typeof CORPORATE_ACTION_SOURCES)[number];
/** unverified: entered, not checked; user_verified: you checked it against the official announcement; provider_verified: from a verified, licensed data provider. */
export const CORPORATE_ACTION_VERIFICATIONS = ['unverified', 'user_verified', 'provider_verified'] as const;
export type CorporateActionVerification = (typeof CORPORATE_ACTION_VERIFICATIONS)[number];
export const CORPORATE_ACTION_VERIFICATION_LABELS: Readonly<Record<CorporateActionVerification, string>> = {
  unverified: t('غير متحقق منه'),
  user_verified: t('تحققت منه من الإفصاح الرسمي'),
  provider_verified: t('من مزود بيانات موثق'),
};

// ---------------------------------------------------------------- validation

const choice = <T extends readonly [string, ...string[]]>(values: T) => z.enum(values, { error: t('اختر قيمة من القائمة') });
const requestId = z.uuid({ error: t('قيمة غير صالحة') }).optional();
const optionalDate = z
  .union([isoDate, z.literal(''), z.null()])
  .optional()
  .transform((v) => (v ? v : null));
const zeroMoney = z
  .union([nonNegativeMoney, z.literal(''), z.null()])
  .optional()
  .transform((v) => (v ? v : '0.00'));
/** A ratio term: positive, up to 6 decimal places. */
const ratio = (message: string) =>
  z
    .union([z.string(), z.number()], { error: message })
    .transform((v) => String(v).trim())
    .refine((v) => /^\d{1,9}(\.\d{1,6})?$/.test(v) && new FinanceDecimal(v).gt(0), { error: message })
    .transform((v) => new FinanceDecimal(v).toFixed());
const shares = (message: string) =>
  z
    .union([z.string(), z.number()], { error: message })
    .transform((v) => String(v).trim())
    .refine((v) => QUANTITY_PATTERN.test(v) && new FinanceDecimal(v).gt(0), { error: message })
    .transform((v) => new FinanceDecimal(v).toFixed(4));
const price = z
  .union([z.string(), z.number()], { error: t('سعر الاكتتاب رقم موجب بحد أقصى 4 منازل عشرية') })
  .transform((v) => String(v).trim())
  .refine((v) => /^\d{1,10}(\.\d{1,4})?$/.test(v) && new FinanceDecimal(v).gt(0), { error: t('سعر الاكتتاب رقم موجب بحد أقصى 4 منازل عشرية') })
  .transform((v) => new FinanceDecimal(v).toFixed(4));
const allocation = z
  .union([z.string(), z.number(), z.literal(''), z.null()])
  .optional()
  .transform((v) => (v === '' || v === null || v === undefined ? null : String(v).trim()))
  .refine((v) => v === null || (/^\d{1,3}(\.\d{1,4})?$/.test(v) && new FinanceDecimal(v).gt(0) && new FinanceDecimal(v).lt(100)), { error: t('نسبة التكلفة المنقولة بين 0% و100% (حتى 4 منازل)') })
  .transform((v) => (v === null ? null : new FinanceDecimal(v).toFixed(4)));

const common = {
  assetId: entityId,
  announcementDate: optionalDate,
  exDate: optionalDate,
  recordDate: optionalDate,
  source: choice(CORPORATE_ACTION_SOURCES).default('manual'),
  sourceReference: optionalText(300),
  verification: choice(['unverified', 'user_verified'] as const).default('unverified'),
  notes: optionalText(500),
  requestId,
};
const fractionFields = { fractionTreatment: choice(FRACTION_TREATMENTS).default('round_down'), cashInLieu: zeroMoney };

export const corporateActionSchema = z
  .discriminatedUnion(
    'actionType',
    [
      z.object({
        actionType: z.literal('bonus'),
        ...common,
        effectiveDate: isoDate,
        /** Free shares per `ratioBase` eligible shares (1 for every 5: ratioNew 1, ratioBase 5). */
        ratioNew: ratio(t('عدد الأسهم المجانية رقم موجب')),
        ratioBase: ratio(t('عدد الأسهم المستحقة رقم موجب')),
        eligibleQuantity: shares(t('عدد الأسهم المستحقة رقم موجب بحد أقصى 4 منازل عشرية')),
        ...fractionFields,
      }),
      z.object({
        actionType: z.literal('split'),
        ...common,
        effectiveDate: isoDate,
        /** Every `ratioBase` shares become `ratioNew` shares (1→5 split; 5→1 reverse split). */
        ratioBase: ratio(t('عدد الأسهم قبل التجزئة رقم موجب')),
        ratioNew: ratio(t('عدد الأسهم بعد التجزئة رقم موجب')),
        ...fractionFields,
      }),
      z.object({
        actionType: z.literal('rights'),
        ...common,
        effectiveDate: optionalDate,
        /** New shares you may subscribe to per `ratioBase` eligible shares. */
        ratioNew: ratio(t('عدد أسهم الاكتتاب رقم موجب')),
        ratioBase: ratio(t('عدد الأسهم المستحقة رقم موجب')),
        eligibleQuantity: shares(t('عدد الأسهم المستحقة رقم موجب بحد أقصى 4 منازل عشرية')),
        subscriptionPrice: price,
        subscriptionStart: optionalDate,
        subscriptionEnd: optionalDate,
        fractionTreatment: choice(['round_down', 'keep'] as const).default('round_down'),
      }),
      z.object({
        actionType: z.literal('spinoff'),
        ...common,
        effectiveDate: isoDate,
        /** The holding that receives the distributed shares / asset (in the same portfolio). */
        targetAssetId: entityId,
        ratioNew: ratio(t('عدد الأسهم الموزعة رقم موجب')),
        ratioBase: ratio(t('عدد الأسهم المستحقة رقم موجب')),
        eligibleQuantity: shares(t('عدد الأسهم المستحقة رقم موجب بحد أقصى 4 منازل عشرية')),
        /** Share of the source's cost basis moved to the new holding; empty = not known yet (pending). */
        allocationPercent: allocation,
        ...fractionFields,
      }),
    ],
    { error: t('نوع الإجراء غير صالح') },
  )
  .superRefine((v, ctx) => {
    if (v.exDate && v.recordDate && v.recordDate < v.exDate) ctx.addIssue({ code: 'custom', path: ['recordDate'], message: t('تاريخ القيد في أو بعد تاريخ الاستحقاق (Ex-date)') });
    if (v.announcementDate && v.exDate && v.exDate < v.announcementDate) ctx.addIssue({ code: 'custom', path: ['exDate'], message: t('تاريخ الاستحقاق بعد تاريخ الإعلان') });
    if (v.effectiveDate && v.exDate && v.effectiveDate < v.exDate) ctx.addIssue({ code: 'custom', path: ['effectiveDate'], message: t('تاريخ التنفيذ في أو بعد تاريخ الاستحقاق') });
    if (v.actionType === 'split' && v.ratioBase === v.ratioNew) ctx.addIssue({ code: 'custom', path: ['ratioNew'], message: t('النسبة قبل وبعد متساوية — لا تغيير') });
    if (v.actionType === 'rights' && v.subscriptionStart && v.subscriptionEnd && v.subscriptionEnd < v.subscriptionStart) ctx.addIssue({ code: 'custom', path: ['subscriptionEnd'], message: t('نهاية الاكتتاب بعد بدايته') });
    if (v.actionType === 'spinoff' && v.targetAssetId === v.assetId) ctx.addIssue({ code: 'custom', path: ['targetAssetId'], message: t('اختر السهم أو الأصل الموزَّع (غير السهم الأصلي)') });
    if (v.actionType !== 'rights' && Money.of(v.cashInLieu).isPositive()) {
      if (v.fractionTreatment !== 'cash_in_lieu') ctx.addIssue({ code: 'custom', path: ['cashInLieu'], message: t('المبلغ النقدي للكسور فقط عند اختيار «يُدفع مقابلها نقداً»') });
      if (v.actionType === 'spinoff' && v.allocationPercent === null) ctx.addIssue({ code: 'custom', path: ['cashInLieu'], message: t('حدد نسبة التكلفة المنقولة أولاً؛ لا يمكن حساب ربح الكسور بتكلفة معلّقة') });
    }
  });
export type CorporateActionInput = z.output<typeof corporateActionSchema>;

/** Record the action and (bonus, split, spin-off) apply it to the holdings now. */
export const corporateActionCreateSchema = z.object({ action: corporateActionSchema, apply: z.boolean().default(false) });
export const corporateActionReasonSchema = z.object({ reason: requiredText(300) });
export const corporateActionAllocationSchema = z.object({
  allocationPercent: allocation.refine((v) => v !== null, { error: t('أدخل نسبة التكلفة المنقولة') }).transform((v) => v!),
});

/** Exercise rights: a purchase at the subscription price, recorded only when you confirm the payment. */
export const rightsExerciseSchema = z.object({
  quantity: shares(t('عدد الأسهم المكتتب فيها رقم موجب بحد أقصى 4 منازل عشرية')),
  date: isoDate,
  fees: zeroMoney,
  taxes: zeroMoney,
  /** Record a capital deposit of the cost on the same date (stand-alone, no wallet). */
  fundFromNewCapital: z.boolean().default(false),
  requestId,
});
export type RightsExerciseInput = z.output<typeof rightsExerciseSchema>;

export const corporateActionQuerySchema = z.object({
  portfolioId: z.coerce.number().int().positive().optional(),
  assetId: z.coerce.number().int().positive().optional(),
  kind: z.enum(['cash_dividend', ...CORPORATE_ACTION_TYPES]).optional(),
  group: z.enum(['pending', 'completed', 'partial', 'cancelled']).optional(),
  from: optionalDate,
  to: optionalDate,
});
export type CorporateActionQuery = z.output<typeof corporateActionQuerySchema>;

// ---------------------------------------------------------------- calculations

/** Rights you may exercise: eligible × ratio, a fraction treated per the terms (rounded down, or kept to 4 decimals). */
export function rightsEntitlement(eligible: string, ratioNew: string, ratioBase: string, treatment: 'round_down' | 'keep'): { exact: string; entitled: string; fraction: string } {
  const exact = new FinanceDecimal(eligible).times(ratioNew).dividedBy(ratioBase);
  const { delivered, fraction } = treatFraction(exact, treatment);
  return { exact: exact.toFixed(), entitled: delivered.toFixed(), fraction: fraction.toFixed() };
}

/** The date whose closing holding is the entitlement: the day before the ex-date, else the record date, else the day before the effective date. */
export function entitlementDate(a: { exDate: IsoDate | null; recordDate: IsoDate | null; effectiveDate: IsoDate | null }): IsoDate | null {
  const dayBefore = (d: IsoDate) => new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  if (a.exDate) return dayBefore(a.exDate);
  if (a.recordDate) return a.recordDate;
  return a.effectiveDate ? dayBefore(a.effectiveDate) : null;
}

export interface CorporateActionRecord {
  id: number;
  portfolioId: number;
  portfolioName: string;
  assetId: number;
  assetName: string;
  symbol: string | null;
  actionType: CorporateActionType;
  status: CorporateActionStatus;
  announcementDate: IsoDate | null;
  exDate: IsoDate | null;
  recordDate: IsoDate | null;
  effectiveDate: IsoDate | null;
  ratioNew: string;
  ratioBase: string;
  eligibleQuantity: string | null;
  fractionTreatment: FractionTreatment;
  cashInLieu: MoneyString;
  targetAssetId: number | null;
  targetAssetName: string | null;
  allocationPercent: string | null;
  subscriptionPrice: string | null;
  subscriptionStart: IsoDate | null;
  subscriptionEnd: IsoDate | null;
  exerciseTransactionId: number | null;
  exercisedQuantity: string | null;
  source: CorporateActionSource;
  sourceReference: string | null;
  verification: CorporateActionVerification;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  appliedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  /** Rights: the offering it belongs to (subscriptions), eligibility and trading terms. */
  offeringId: number | null;
  eligibilityStatus: 'unverified' | 'theoretical' | 'confirmed';
  eligibilityBasis: Record<string, unknown> | null;
  eligibilityCheckedAt: string | null;
  rightsTradable: boolean | null;
  rightsSymbol: string | null;
  rightsTradingStart: IsoDate | null;
  rightsTradingEnd: IsoDate | null;
}

/** The engine event of an applied bonus / split / spin-off (rights never are: their shares come from the purchase). */
export function corporateEvent(a: CorporateActionRecord): CorporateEvent | null {
  if (a.status !== 'applied' || a.actionType === 'rights' || !a.effectiveDate) return null;
  const base = { id: a.id, date: a.effectiveDate, assetId: a.assetId, fraction: a.fractionTreatment, cashInLieu: a.cashInLieu };
  if (a.actionType === 'split') return { ...base, kind: 'split', ratioFrom: a.ratioBase, ratioTo: a.ratioNew };
  if (a.actionType === 'bonus') return { ...base, kind: 'bonus', eligible: a.eligibleQuantity!, ratioNew: a.ratioNew, ratioBase: a.ratioBase };
  return { ...base, kind: 'spinoff', targetAssetId: a.targetAssetId!, eligible: a.eligibleQuantity!, ratioNew: a.ratioNew, ratioBase: a.ratioBase, allocationPercent: a.allocationPercent };
}

/** A rights position's quantities (see subscriptions: rightsPosition). */
export interface RightsQuantities {
  entitled: string;
  adjustments: string;
  exercised: string;
  sold: string;
  remaining: string;
}

export function corporateActionState(
  a: Pick<CorporateActionRecord, 'actionType' | 'status' | 'allocationPercent' | 'exercisedQuantity' | 'subscriptionEnd' | 'eligibleQuantity' | 'ratioNew' | 'ratioBase' | 'fractionTreatment'>,
  today: IsoDate,
  rights?: RightsQuantities,
): CorporateActionState {
  if (a.status === 'cancelled') return 'cancelled';
  if (a.actionType === 'rights' && rights) {
    // Exercised (purchases or applications), sold, expired or adjusted: from the rights movements.
    const available = new FinanceDecimal(rights.entitled).plus(rights.adjustments);
    const exercised = new FinanceDecimal(rights.exercised);
    if (new FinanceDecimal(rights.remaining).lte(0)) {
      if (exercised.gt(0)) return exercised.gte(available) ? 'subscribed' : 'partially_subscribed';
      return new FinanceDecimal(rights.sold).gt(0) ? 'rights_sold' : 'expired';
    }
    if (exercised.gt(0) || new FinanceDecimal(rights.sold).gt(0)) return 'partially_subscribed';
    return a.subscriptionEnd && a.subscriptionEnd < today ? 'expired' : 'available';
  }
  if (a.actionType === 'rights') {
    const entitled = rightsEntitlement(a.eligibleQuantity!, a.ratioNew, a.ratioBase, a.fractionTreatment === 'keep' ? 'keep' : 'round_down').entitled;
    if (a.exercisedQuantity) return new FinanceDecimal(a.exercisedQuantity).gte(entitled) ? 'subscribed' : 'partially_subscribed';
    return a.subscriptionEnd && a.subscriptionEnd < today ? 'expired' : 'available';
  }
  if (a.status === 'announced') return 'announced';
  return a.actionType === 'spinoff' && a.allocationPercent === null ? 'cost_pending' : 'applied';
}

/** One row of the corporate-actions history (a corporate action or a cash dividend record). */
export interface CorporateActionRow {
  key: string;
  kind: CorporateActionKind;
  id: number;
  portfolioId: number;
  portfolioName: string;
  assetId: number;
  assetName: string;
  symbol: string | null;
  state: CorporateActionState;
  group: CorporateActionGroup;
  /** The date the history is ordered by (effective / payment / subscription end / ex-date). */
  date: IsoDate | null;
  /** In words: "1 مجاني لكل 5"، "كل 1 ← 5"، "0.5 ج.م للسهم". */
  terms: string;
  /** Effect in words: "+20 سهم"، "صافي 450 ج.م"، "بانتظار". */
  impact: string;
  cashImpact: MoneyString | null;
  verification: CorporateActionVerification | null;
}

/** What an action does (or would do) to the holdings — from the engine replay. */
export interface CorporateActionImpact {
  /** Holding at the end of the entitlement date. */
  entitlementDate: IsoDate | null;
  heldAtEntitlement: string | null;
  result: CorporateEventResult | null;
  /** Rights: entitled shares, cost to subscribe them all. */
  rights: { exact: string; entitled: string; fraction: string; fullCost: MoneyString } | null;
  /** Prices recorded before the action are adjusted by this factor for valuation (split / bonus). */
  priceFactor: string | null;
}

export interface CorporateActionDetail {
  action: CorporateActionRecord;
  state: CorporateActionState;
  impact: CorporateActionImpact;
  /** Rights: the position (exercised, sold, expired, remaining) and its movements. */
  rights: RightsPositionView | null;
  /** Every recorded change of this action (audit log). */
  history: { action: string; changedAt: string; oldData: unknown; newData: unknown }[];
}

export interface CorporateActionsView {
  rows: CorporateActionRow[];
  portfolios: { id: number; name: string; archived: boolean }[];
  assets: { id: number; portfolioId: number; name: string; symbol: string | null }[];
}

/** A preview of an action that is not saved: what it would do on its date. */
export interface CorporateActionPreview extends CorporateActionImpact {
  /** Problems it would cause (e.g. later sales of shares it removes). */
  problem: string | null;
}
