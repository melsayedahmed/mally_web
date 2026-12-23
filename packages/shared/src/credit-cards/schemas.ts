/** Credit cards: validation (shared by the API and the forms) and API types. */
import { z } from 'zod';
import type { IsoDate } from '../dates';
import type { MoneyString } from '../money';
import { CONVERSION_RATE_SIDES, type ConversionSide } from '../currency/fx';
import { currencyCode, entityId, foreignPaymentSchema, isoDate, nonNegativeMoney, optionalIsoDate, optionalText, positiveMoney, rateValue, requiredText } from '../validation/primitives';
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
import { CARD_COLOR_PRESET_KEYS, CARD_NETWORKS, CARD_NUMBER_DISPLAYS, type CardColor, type CardNetwork, type CardNumberDisplay } from './appearance';

const choice = <T extends readonly [string, ...string[]]>(values: T) => z.enum(values, { error: t('اختر قيمة من القائمة') });
const int = (min: number, max: number, message: string) => z.coerce.number({ error: message }).int(message).min(min, message).max(max, message);
const nullableInt = (min: number, max: number, message: string) =>
  z
    .union([int(min, max, message), z.literal(''), z.null()])
    .optional()
    .transform((v) => (v === '' || v === undefined ? null : v));
/**
 * A field of the card's look. Omitted from an update = kept as it is (an older
 * app that doesn't know these fields never wipes them); '' or null = cleared
 * (back to the default).
 */
const lookField = <T extends z.ZodType>(schema: T) =>
  z
    .union([schema, z.literal(''), z.null()])
    .optional()
    .transform((v) => (v === '' ? null : v) as z.output<T> | null | undefined);

/** A preset key or a #rrggbb colour (stored lower-case). */
const cardColor = z
  .union([z.enum(CARD_COLOR_PRESET_KEYS), z.string().trim().regex(/^#[0-9a-fA-F]{6}$/)], { error: t('لون غير صالح') })
  .transform((v) => v.toLowerCase() as CardColor);
const accentColor = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, { error: t('لون غير صالح') })
  .transform((v) => v.toLowerCase());

const appearance = {
  /** A short personal name shown under the card's name (e.g. «بطاقة السفر»). */
  nickname: lookField(z.string().trim().max(40, { error: t('40 حرفاً على الأكثر') }).refine((v) => !v.includes('\u0000'), { error: t('قيمة غير صالحة') })),
  network: lookField(choice(CARD_NETWORKS)),
  color: lookField(cardColor),
  accentColor: lookField(accentColor),
  numberDisplay: lookField(choice(CARD_NUMBER_DISPLAYS)),
};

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
  // null: what normalize() gives a purchase-days card — the form sends its parsed values, so they must parse again.
  dueRule: z
    .union([choice(CREDIT_CARD_DUE_RULES), z.null()])
    .optional()
    .transform((v) => v ?? 'days_after_close'),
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
  /**
   * The card's currency: its limit, balance, purchases, payments, fees and
   * statements are all in it. Omitted = the account's currency on a new card,
   * unchanged on an edit (the API allows a change only while the card has no
   * record at all).
   */
  currency: currencyCode.optional(),
  ...appearance,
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
    /** Paid in another currency than the card's (0142): the card is charged its conversion (foreignPaymentSchema). */
    foreign: foreignPaymentSchema.nullable().optional(),
    /** One per purchase the user confirms: a retried request returns the same purchase. */
    requestId: z.uuid({ error: t('قيمة غير صالحة') }).optional(),
  })
  .strict();
export type CreditCardPurchase = z.output<typeof creditCardPurchaseSchema>;

export const creditCardRepaymentSchema = z
  .object({
    fromWalletId: entityId,
    date: isoDate,
    /** What the payment settles, in the card's currency. */
    amount: positiveMoney,
    notes: optionalText(),
    requestId: z.uuid({ error: t('قيمة غير صالحة') }).optional(),
    /**
     * Paying from a wallet in another currency (a conversion): the rate is
     * required (1 BASE = rate QUOTE for the two currencies' pair), with the
     * saved entry and side it came from; `sourceAmount` is what leaves the
     * wallet, in its currency (omitted = `amount` converted at the rate);
     * `conversionFee` a fee entered for this payment, in the wallet's
     * currency (instead of the conversion fee of the card's or wallet's
     * settings); `applyFee: false` makes this payment without the settings'
     * fee. With no rate, the card's (else the wallet's) own rate applies,
     * else the saved rate in effect on the date.
     */
    exchangeRate: rateValue.optional(),
    rateSide: z.enum(CONVERSION_RATE_SIDES, { error: t('قيمة غير صالحة') }).optional(),
    exchangeRateId: entityId.optional(),
    rateWalletId: entityId.optional(),
    sourceAmount: positiveMoney.optional(),
    conversionFee: nonNegativeMoney.optional(),
    applyFee: z.boolean({ error: t('قيمة غير صالحة') }).optional(),
    expectedFee: nonNegativeMoney.optional(),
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
  nickname: string | null;
  issuer: string | null;
  network: CardNetwork | null;
  lastFour: string | null;
  /** A preset key or #rrggbb; null = the default look (every card created before colours existed). */
  color: CardColor | null;
  accentColor: string | null;
  numberDisplay: CardNumberDisplay;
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
  /** As printed when the statement closed — never changes. */
  balance: MoneyString;
  minimumPayment: MoneyString | null;
  /** Reversed after closing (a deleted / cancelled purchase it billed): what it owes is balance − credited. */
  credited: MoneyString;
  paid: MoneyString;
  remaining: MoneyString;
  status: CardObligation['status'];
  charges: number;
}

/** A purchase, plan or down payment the statement billed and that was reversed after it closed. */
export interface CreditCardStatementCredit {
  id: number;
  amount: MoneyString;
  kind: 'purchase_deleted' | 'plan_cancelled' | 'down_payment_undone';
  description: string;
  createdAt: string;
}

export interface CreditCardSummary extends CreditCardSettings {
  id: number;
  walletId: number;
  /** The card's currency (its wallet's): every amount of the card is in it. */
  currency: string;
  status: CreditCardStatus;
  openingDate: IsoDate;
  figures: CardFigures;
  /** Statement mode: the latest closed statement. */
  currentStatement: CreditCardStatementSummary | null;
  /** Total credits received (repayments, refunds). */
  paidTotal: MoneyString;
  /** Highest utilization threshold reached (or null). */
  utilizationAlert: number | null;
  /** Set when the card was deleted with history kept (it leaves the card list; its debt and records stay). */
  deletedAt: string | null;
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
  /** The transfer's fee, when it had one (reversed with it) — in the paying wallet's currency (feeCurrency). */
  feeAmount: MoneyString;
  /** The paying wallet's: the card's for a conversion fee of its own settings, else the wallet the payment came from. */
  feeCurrency: string;
  /** A payment from a wallet in another currency: what left that wallet, in its currency, and the rate. */
  conversion: ConversionSide | null;
  /** A repayment can be reversed unless its transfer or fee sits on a closed statement of another card. */
  canReverse: boolean;
  reverseBlockedReason: string | null;
}

/** A card payment that was reversed: kept for the history, counted nowhere. */
export interface CreditCardReversedPayment {
  id: number;
  transferId: number;
  date: IsoDate;
  /** What the card had received, in its currency. */
  amount: MoneyString;
  /** In the paying wallet's currency (feeCurrency). */
  feeAmount: MoneyString;
  feeCurrency: string;
  fromWalletName: string;
  /** A conversion: what had left the paying wallet, in its currency, and the rate. */
  conversion: ConversionSide | null;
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
  /** The card's currency (the amounts are in it). */
  currency: string;
  dueDate: IsoDate;
  amount: MoneyString;
  remaining: MoneyString;
  status: CardObligation['status'];
  daysUntil: number;
  kind: CardObligation['kind'];
}

export interface CreditCardTotals {
  limit: MoneyString;
  outstanding: MoneyString;
  available: MoneyString;
  dueNow: MoneyString;
  overdue: MoneyString;
  cards: number;
}

export interface CreditCardsOverview {
  today: IsoDate;
  /** Cards in use (active, disabled, archived) — not the deleted ones. */
  cards: CreditCardSummary[];
  /** Deleted cards whose history was kept, newest deletion first. */
  deletedCards: CreditCardSummary[];
  /**
   * Limit, available and the card count: cards in use that aren't archived.
   * Outstanding, due now and overdue also include deleted cards that still
   * owe — a deleted card's debt is still owed.
   */
  totals: CreditCardTotals;
  /**
   * The same totals for each currency the cards use (the account's first);
   * cards of different currencies are never added together. `totals` is the
   * account currency's entry (zeros when no card uses it).
   */
  totalsByCurrency: (CreditCardTotals & { currency: string })[];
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
  /** Installment dues billed on this statement (with the items and the credits, they add up to its balance). */
  installments: CreditCardStatementInstallment[];
  /** What was reversed after it closed (the printed balance stays; these reduce what it owes). */
  credits: CreditCardStatementCredit[];
}

/** Display: "**** 1234". */
export const maskedCard = (lastFour: string | null) => (lastFour ? `•••• ${lastFour}` : null);

/** What deleting a card will do, shown before the user confirms. */
export interface CreditCardDeletePreview {
  cardId: number;
  name: string;
  /**
   * remove: no records at all — the card and its wallet are deleted for good.
   * keep_history: the card leaves the list; its records and reports stay.
   */
  mode: 'remove' | 'keep_history';
  /** keep_history only: whether a balance is still owed or held (the card stays payable until settled). */
  hasBalance: boolean;
  outstanding: MoneyString;
  creditBalance: MoneyString;
  overdue: MoneyString;
  dueNow: MoneyString;
  /** Installment-plan amounts not billed yet (part of the outstanding). */
  scheduledInstallments: MoneyString;
  activePlans: number;
  purchases: number;
  payments: number;
  statements: number;
}

export interface CreditCardDeleteResult {
  mode: CreditCardDeletePreview['mode'];
  /** keep_history: the card's status after deletion (disabled while a balance remains, else archived). */
  status: CreditCardStatus | null;
}
