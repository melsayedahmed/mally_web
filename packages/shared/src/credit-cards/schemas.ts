/** Credit cards: validation (shared by the API and the forms) and API types. */
import { z } from 'zod';
import type { IsoDate } from '../dates';
import type { MoneyString } from '../money';
import { entityId, isoDate, nonNegativeMoney, optionalIsoDate, optionalText, positiveMoney, requiredText } from '../validation/primitives';
import {
  CREDIT_CARD_DUE_RULES,
  CREDIT_CARD_MIN_PAYMENT_TYPES,
  CREDIT_CARD_OVER_LIMIT_POLICIES,
  CREDIT_CARD_REMINDER_STAGES,
  CREDIT_CARD_REPAYMENT_MODES,
  CREDIT_CARD_STATUSES,
  type CardFigures,
  type CardObligation,
  type CreditCardDueRule,
  type CreditCardMinPaymentType,
  type CreditCardOverLimitPolicy,
  type CreditCardRepaymentMode,
  type CreditCardStatus,
  DEFAULT_CARD_REMINDERS,
  DEFAULT_UTILIZATION_THRESHOLDS,
} from './engine';
import { t } from '../i18n';

const choice = <T extends readonly [string, ...string[]]>(values: T) => z.enum(values, { error: t('اختر قيمة من القائمة') });
const int = (min: number, max: number, message: string) => z.coerce.number({ error: message }).int(message).min(min, message).max(max, message);
const nullableInt = (min: number, max: number, message: string) =>
  z
    .union([int(min, max, message), z.literal(''), z.null()])
    .optional()
    .transform((v) => (v === '' || v === undefined ? null : v));
const issue = (ctx: z.RefinementCtx, path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });

const settings = {
  name: requiredText(60),
  issuer: optionalText(60),
  /** Optional last four digits — never a full card number, CVV or PIN. */
  lastFour: z
    .union([z.string().trim().regex(/^\d{4}$/, { error: t('آخر 4 أرقام فقط') }), z.literal(''), z.null()])
    .optional()
    .transform((v) => (v ? v : null)),
  creditLimit: positiveMoney,
  repaymentMode: choice(CREDIT_CARD_REPAYMENT_MODES),
  repaymentDays: nullableInt(1, 120, t('عدد الأيام بين 1 و 120')),
  purchaseDayCounts: z.boolean().default(false),
  statementClosingDay: nullableInt(1, 31, t('اليوم بين 1 و 31')),
  dueRule: choice(CREDIT_CARD_DUE_RULES).default('days_after_close'),
  paymentDueDays: nullableInt(1, 60, t('عدد الأيام بين 1 و 60')),
  paymentDueDay: nullableInt(1, 31, t('اليوم بين 1 و 31')),
  minPaymentType: choice(CREDIT_CARD_MIN_PAYMENT_TYPES).default('none'),
  minPaymentValue: z
    .union([positiveMoney, z.literal(''), z.null()])
    .optional()
    .transform((v) => (v === '' || v === undefined ? null : v)),
  reminderDays: z
    .array(z.number().int())
    .default([...DEFAULT_CARD_REMINDERS])
    .refine((v) => v.every((d) => (CREDIT_CARD_REMINDER_STAGES as readonly number[]).includes(d)), { error: t('اختيار غير صالح') })
    .transform((v) => [...new Set(v)].sort((a, b) => b - a)),
  utilizationThresholds: z
    .array(z.number().int().min(1, t('النسبة بين 1 و 100')).max(100, t('النسبة بين 1 و 100')))
    .max(5)
    .default([...DEFAULT_UTILIZATION_THRESHOLDS])
    .transform((v) => [...new Set(v)].sort((a, b) => a - b)),
  overLimitPolicy: choice(CREDIT_CARD_OVER_LIMIT_POLICIES).default('block'),
  notes: optionalText(),
};

function refineSettings(v: Record<string, unknown>, ctx: z.RefinementCtx) {
  if (v.repaymentMode === 'purchase_days' && v.repaymentDays === null) issue(ctx, 'repaymentDays', t('حدد عدد أيام السداد'));
  if (v.repaymentMode === 'statement') {
    if (v.statementClosingDay === null) issue(ctx, 'statementClosingDay', t('حدد يوم إغلاق الكشف'));
    if (v.dueRule === 'days_after_close' && v.paymentDueDays === null) issue(ctx, 'paymentDueDays', t('حدد عدد الأيام حتى موعد السداد'));
    if (v.dueRule === 'fixed_day' && v.paymentDueDay === null) issue(ctx, 'paymentDueDay', t('حدد يوم السداد'));
  }
  if (v.minPaymentType !== 'none') {
    if (v.minPaymentValue === null) issue(ctx, 'minPaymentValue', t('حدد الحد الأدنى للسداد'));
    else if (v.minPaymentType === 'percent' && Number(v.minPaymentValue) > 100) issue(ctx, 'minPaymentValue', t('النسبة لا تزيد عن 100'));
  }
}

/** Keep only the fields of the chosen mode (the other mode's settings are cleared, never combined). */
function normalize<T extends Record<string, unknown>>(v: T): T {
  const statement = v.repaymentMode === 'statement';
  return {
    ...v,
    repaymentDays: statement ? null : v.repaymentDays,
    purchaseDayCounts: statement ? false : v.purchaseDayCounts,
    statementClosingDay: statement ? v.statementClosingDay : null,
    dueRule: statement ? v.dueRule : null,
    paymentDueDays: statement && v.dueRule === 'days_after_close' ? v.paymentDueDays : null,
    paymentDueDay: statement && v.dueRule === 'fixed_day' ? v.paymentDueDay : null,
    minPaymentValue: v.minPaymentType === 'none' ? null : v.minPaymentValue,
  };
}

export const creditCardCreateSchema = z
  .object({
    ...settings,
    /** Amount already owed on the card when you start tracking it. */
    initialBalance: nonNegativeMoney.default('0.00'),
    /** When that amount is due (defaults to the start date). */
    initialDueDate: optionalIsoDate,
    /** Start of tracking: no purchase or payment before it. */
    openingDate: isoDate,
  })
  .superRefine(refineSettings)
  .transform(normalize);
export type CreditCardCreate = z.output<typeof creditCardCreateSchema>;

export const creditCardUpdateSchema = z.object(settings).superRefine(refineSettings).transform(normalize);
export type CreditCardUpdate = z.output<typeof creditCardUpdateSchema>;

export const creditCardStatusSchema = z.object({ status: choice(CREDIT_CARD_STATUSES) }).strict();

export const creditCardPurchaseSchema = z
  .object({
    date: isoDate,
    amount: positiveMoney,
    categoryId: entityId,
    description: optionalText(200),
    notes: optionalText(),
    /** One per purchase the user confirms: a retried request returns the same purchase. */
    requestId: z.uuid({ error: t('قيمة غير صالحة') }).optional(),
  })
  .strict();
export type CreditCardPurchase = z.output<typeof creditCardPurchaseSchema>;

export const creditCardRepaymentSchema = z
  .object({
    fromWalletId: entityId,
    date: isoDate,
    amount: positiveMoney,
    notes: optionalText(),
    requestId: z.uuid({ error: t('قيمة غير صالحة') }).optional(),
  })
  .strict();
export type CreditCardRepayment = z.output<typeof creditCardRepaymentSchema>;

/** التراجع عن سداد: the reason is optional. */
export const creditCardRepaymentReverseSchema = z.object({ reason: optionalText(300) });
export type CreditCardRepaymentReverse = z.output<typeof creditCardRepaymentReverseSchema>;

export const creditCardQuerySchema = z.object({ date: isoDate.optional() });

// ---------------------------------------------------------------- API types

export interface CreditCardSettings {
  name: string;
  issuer: string | null;
  lastFour: string | null;
  creditLimit: MoneyString;
  repaymentMode: CreditCardRepaymentMode;
  repaymentDays: number | null;
  purchaseDayCounts: boolean;
  statementClosingDay: number | null;
  dueRule: CreditCardDueRule | null;
  paymentDueDays: number | null;
  paymentDueDay: number | null;
  minPaymentType: CreditCardMinPaymentType;
  minPaymentValue: MoneyString | null;
  reminderDays: number[];
  utilizationThresholds: number[];
  overLimitPolicy: CreditCardOverLimitPolicy;
  notes: string | null;
}

export interface CreditCardStatementSummary {
  id: number;
  periodStart: IsoDate;
  periodEnd: IsoDate;
  dueDate: IsoDate;
  balance: MoneyString;
  minimumPayment: MoneyString | null;
  paid: MoneyString;
  remaining: MoneyString;
  status: CardObligation['status'];
  charges: number;
}

export interface CreditCardSummary extends CreditCardSettings {
  id: number;
  walletId: number;
  status: CreditCardStatus;
  openingDate: IsoDate;
  figures: CardFigures;
  /** Statement mode: the latest closed statement. */
  currentStatement: CreditCardStatementSummary | null;
  /** Total credits received (repayments, refunds). */
  paidTotal: MoneyString;
  /** Highest utilization threshold reached (or null). */
  utilizationAlert: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreditCardCharge {
  movementKind: string;
  sourceId: number;
  date: IsoDate;
  postingDate: IsoDate;
  amount: MoneyString;
  description: string | null;
  categoryName: string | null;
  /** purchase_days mode: this purchase's own due date (kept when settings change). */
  dueDate: IsoDate | null;
  statementId: number | null;
  /** An installment plan's purchase, interest or fees (billed through the plan's installments). */
  installmentPlanId: number | null;
  /** Expense purchases can be removed (others are managed where they were recorded). */
  isPurchase: boolean;
  /** On a closed statement: can't be edited or deleted. */
  locked: boolean;
}

export interface CreditCardCredit {
  movementKind: string;
  sourceId: number;
  date: IsoDate;
  amount: MoneyString;
  description: string | null;
  fromWalletName: string | null;
  isRepayment: boolean;
  /** The transfer's fee, when it had one (reversed with it). */
  feeAmount: MoneyString;
  /** A repayment can be reversed unless its transfer or fee sits on a closed statement of another card. */
  canReverse: boolean;
  reverseBlockedReason: string | null;
}

/** A card payment that was reversed: kept for the history, counted nowhere. */
export interface CreditCardReversedPayment {
  id: number;
  transferId: number;
  date: IsoDate;
  amount: MoneyString;
  feeAmount: MoneyString;
  fromWalletName: string;
  notes: string | null;
  reason: string | null;
  recordedAt: string;
  reversedAt: string;
}

export interface CreditCardDetail extends CreditCardSummary {
  obligations: CardObligation[];
  statements: CreditCardStatementSummary[];
  charges: CreditCardCharge[];
  credits: CreditCardCredit[];
  /** Reversed payments, newest first. */
  reversedPayments: CreditCardReversedPayment[];
}

export interface CreditCardDue {
  cardId: number;
  cardName: string;
  dueDate: IsoDate;
  amount: MoneyString;
  remaining: MoneyString;
  status: CardObligation['status'];
  daysUntil: number;
  kind: CardObligation['kind'];
}

export interface CreditCardsOverview {
  today: IsoDate;
  cards: CreditCardSummary[];
  /** Across active and disabled cards (archived cards are history). */
  totals: { limit: MoneyString; outstanding: MoneyString; available: MoneyString; dueNow: MoneyString; overdue: MoneyString; cards: number };
  /** Upcoming and overdue payments, per card and due date (next 60 days). */
  calendar: CreditCardDue[];
}

/** An installment-plan line billed on a statement. */
export interface CreditCardStatementInstallment {
  lineId: number;
  planId: number;
  description: string;
  number: number;
  count: number;
  kind: 'down_payment' | 'installment' | 'settlement';
  principal: MoneyString;
  interest: MoneyString;
  fees: MoneyString;
  amount: MoneyString;
}

export interface CreditCardStatementDetail extends CreditCardStatementSummary {
  cardId: number;
  /** Regular charges (purchases, withdrawals, fees). */
  items: CreditCardCharge[];
  /** Installment dues billed on this statement (with the items, they add up to its balance). */
  installments: CreditCardStatementInstallment[];
}

/** Display: "**** 1234". */
export const maskedCard = (lastFour: string | null) => (lastFour ? `•••• ${lastFour}` : null);
