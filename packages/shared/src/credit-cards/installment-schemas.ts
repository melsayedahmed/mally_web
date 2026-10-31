/** Credit-card installment plans: validation (shared by the API and the forms) and API types. */
import { z } from 'zod';
import type { IsoDate } from '../dates';
import { Money, type MoneyString } from '../money';
import { entityId, isoDate, nonNegativeMoney, optionalText, positiveMoney, requiredText } from '../validation/primitives';
import {
  INSTALLMENT_EARLY_POLICIES,
  INSTALLMENT_FEES_TIMINGS,
  INSTALLMENT_LIMIT_IMPACTS,
  INSTALLMENT_METHODS,
  INSTALLMENT_PLAN_STATUSES,
  INSTALLMENT_RATE_BASES,
  INSTALLMENT_STATUSES,
  type InstallmentEarlyPolicy,
  type InstallmentFeesTiming,
  type InstallmentLimitImpact,
  type InstallmentLineKind,
  type InstallmentMethod,
  type InstallmentPlanStatus,
  type InstallmentRateBasis,
  type InstallmentStatus,
  MAX_INSTALLMENTS,
  type PlanPreview,
  type SettlementQuote,
} from './installments';
import { t } from '../i18n';

const choice = <T extends readonly [string, ...string[]]>(values: T) => z.enum(values, { error: t('اختر قيمة من القائمة') });
const issue = (ctx: z.RefinementCtx, path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
const count = z.coerce
  .number({ error: t('عدد الأقساط مطلوب') })
  .int(t('عدد الأقساط رقم صحيح'))
  .min(1, t('قسط واحد على الأقل'))
  .max(MAX_INSTALLMENTS, t('حتى {0} قسطاً', [MAX_INSTALLMENTS]));
const optionalMoney = z
  .union([nonNegativeMoney, z.literal(''), z.null()])
  .optional()
  .transform((v) => (v === '' || v === undefined || v === null ? null : v));
/** Percent, up to 4 decimals, 0–100. */
const rate = z
  .union([z.string().trim(), z.number(), z.null()])
  .optional()
  .transform((v, ctx) => {
    if (v === '' || v === undefined || v === null) return null;
    const s = String(v);
    if (!/^\d{1,3}(\.\d{1,4})?$/.test(s) || Number(s) > 100) {
      ctx.addIssue({ code: 'custom', message: t('النسبة بين 0 و 100 (حتى 4 أرقام عشرية)') });
      return z.NEVER;
    }
    return s;
  });
const requestId = z.uuid({ error: t('قيمة غير صالحة') }).optional();

/** The calculation terms (creation, preview and rescheduling share them). */
const terms = {
  count,
  firstDueDate: isoDate,
  method: choice(INSTALLMENT_METHODS),
  rate,
  rateBasis: choice(INSTALLMENT_RATE_BASES).nullish().transform((v) => v ?? null),
  financeCharge: optionalMoney,
};

function refineTerms(v: { method: InstallmentMethod; rate: string | null; rateBasis: InstallmentRateBasis | null; financeCharge: string | null }, ctx: z.RefinementCtx) {
  if (v.method === 'flat_rate' || v.method === 'reducing_balance') {
    if (v.rate === null) issue(ctx, 'rate', t('حدد نسبة الفائدة'));
    if (v.rateBasis === null) issue(ctx, 'rateBasis', t('حدد هل النسبة شهرية أم سنوية'));
    if (v.method === 'flat_rate' && v.rateBasis === 'annual_effective') issue(ctx, 'rateBasis', t('الفائدة الثابتة تُحسب بنسبة شهرية أو سنوية اسمية'));
  }
  if (v.method === 'fixed_charge' && v.financeCharge === null) issue(ctx, 'financeCharge', t('حدد إجمالي تكلفة التمويل'));
}

/** Only the fields of the chosen method are kept. */
function normalizeTerms<T extends { method: InstallmentMethod; rate: string | null; rateBasis: InstallmentRateBasis | null; financeCharge: string | null }>(v: T): T {
  const rated = v.method === 'flat_rate' || v.method === 'reducing_balance';
  return { ...v, rate: rated ? v.rate : null, rateBasis: rated ? v.rateBasis : null, financeCharge: v.method === 'fixed_charge' ? v.financeCharge : null };
}

export const installmentPlanCreateSchema = z
  .object({
    description: requiredText(200),
    amount: positiveMoney,
    date: isoDate,
    categoryId: entityId,
    downPayment: nonNegativeMoney.default('0.00'),
    fees: nonNegativeMoney.default('0.00'),
    feesTiming: choice(INSTALLMENT_FEES_TIMINGS).default('first'),
    limitImpact: choice(INSTALLMENT_LIMIT_IMPACTS).default('full'),
    earlyInterestPolicy: choice(INSTALLMENT_EARLY_POLICIES).default('charge_all'),
    notes: optionalText(),
    requestId,
    ...terms,
  })
  .strict()
  .superRefine((v, ctx) => {
    refineTerms(v, ctx);
    if (!Money.of(v.downPayment).lt(v.amount)) issue(ctx, 'downPayment', t('الدفعة المقدمة أقل من مبلغ الشراء'));
    if (v.firstDueDate < v.date) issue(ctx, 'firstDueDate', t('موعد أول قسط بعد تاريخ الشراء'));
  })
  .transform(normalizeTerms);
export type InstallmentPlanCreate = z.output<typeof installmentPlanCreateSchema>;

/** Details that never change an amount. */
export const installmentPlanUpdateSchema = z
  .object({ description: requiredText(200), categoryId: entityId, notes: optionalText() })
  .strict();
export type InstallmentPlanUpdate = z.output<typeof installmentPlanUpdateSchema>;

/** New terms for the installments not billed yet (their remaining principal and fees). */
export const installmentRescheduleSchema = z.object({ ...terms, reason: optionalText(300) }).strict().superRefine(refineTerms).transform(normalizeTerms);
export type InstallmentReschedule = z.output<typeof installmentRescheduleSchema>;

export const installmentSettleSchema = z
  .object({
    date: isoDate,
    /** Interest the bank adds up to the settlement day (from its quote; 0 when none). */
    accruedInterest: nonNegativeMoney.default('0.00'),
    settlementFee: nonNegativeMoney.default('0.00'),
    /** Pay the settlement now from this wallet (optional; otherwise it is owed on the card). */
    fromWalletId: entityId.nullish().transform((v) => v ?? null),
    requestId,
  })
  .strict();
export type InstallmentSettle = z.output<typeof installmentSettleSchema>;

export const installmentCancelSchema = z.object({ reason: requiredText(300) }).strict();

/**
 * «حذف عملية الشراء نهائياً»: every payment tied to the purchase is reversed, closed statements that billed
 * it are credited, and the purchase, its plan and its schedule are deleted.
 */
export const installmentDeleteSchema = z.object({ reason: requiredText(300) }).strict();

/** «التراجع عن تسجيل المقدم»: the down payment returns to the financed amount (the unbilled installments carry it). */
export const installmentUndoDownPaymentSchema = z.object({ reason: requiredText(300) }).strict();

/** A new due date for ONE unpaid installment not billed yet. */
export const installmentLineDueDateSchema = z.object({ dueDate: isoDate }).strict();
export type InstallmentLineDueDate = z.output<typeof installmentLineDueDateSchema>;

/** A closed statement credited by a correction (the printed statement stays; what it owes drops). */
export interface StatementCreditPreview {
  statementId: number;
  periodEnd: IsoDate;
  amount: MoneyString;
}

/** What undoing the down payment would do, or why it can't (nothing changes until it is confirmed). */
export interface InstallmentDownPaymentUndoPreview {
  planId: number;
  downPayment: MoneyString;
  /** Payments made to the down payment itself, each reversed once by its own method. */
  reversals: { method: InstallmentPaymentMethod; amount: MoneyString; date: IsoDate; fromWalletName: string | null }[];
  /** The down payment was billed on a closed statement: that statement is credited. */
  statementCredits: StatementCreditPreview[];
  /** Paid by general card payments: they stay on the card (applied to other dues or kept as credit). */
  pooledPaid: MoneyString;
  /** The installments not billed yet that carry the amount, before and after. */
  openInstallments: number;
  regularBefore: MoneyString | null;
  regularAfter: MoneyString | null;
  interestBefore: MoneyString;
  interestAfter: MoneyString;
  blockers: string[];
  canUndo: boolean;
}

/** What deleting a purchase would do, or why it can't (nothing changes until it is confirmed). */
export interface InstallmentDeletePreview {
  planId: number;
  description: string;
  cardName: string;
  purchaseAmount: MoneyString;
  count: number;
  paidLines: number;
  unpaidLines: number;
  totalInterest: MoneyString;
  totalFees: MoneyString;
  /** The plan's expenses removed from the card (purchase, interest, fees). */
  expensesTotal: MoneyString;
  /** Payments tied to this purchase, each reversed once by its own method. */
  reversals: { lineId: number; lineTitle: string; method: InstallmentPaymentMethod; amount: MoneyString; date: IsoDate; fromWalletName: string | null }[];
  /** Money that goes back to each wallet (wallet payments only). */
  walletRefunds: { walletName: string; amount: MoneyString }[];
  /** Closed statements that billed part of it: they are credited (their printed balance stays). */
  statementCredits: StatementCreditPreview[];
  /** Paid by general card payments: they stay on the card (applied to other dues or kept as credit). */
  pooledPaid: MoneyString;
  /** Why it can't be deleted now (empty: it can). */
  blockers: string[];
  canDelete: boolean;
}

/** Answer of a permanent deletion: the plan no longer exists. */
export interface InstallmentPurchaseDeleted {
  deleted: true;
  planId: number;
  cardId: number;
  creditedTotal: MoneyString;
}

export const installmentPaySchema = z
  .object({
    fromWalletId: entityId,
    date: isoDate,
    /** The installments to pay (their remaining amounts), or a custom amount. */
    lineIds: z.array(entityId).max(MAX_INSTALLMENTS + 2).default([]),
    amount: z
      .union([positiveMoney, z.literal(''), z.null()])
      .optional()
      .transform((v) => (v === '' || v === undefined ? null : v)),
    requestId,
  })
  .strict()
  .refine((v) => v.lineIds.length > 0 || v.amount !== null, { error: t('اختر الأقساط أو اكتب المبلغ'), path: ['lineIds'] });
export type InstallmentPay = z.output<typeof installmentPaySchema>;

// ---------------------------------------------------------------- one installment

/**
 * How ONE installment payment is recorded: 'wallet' — a card repayment from a
 * wallet of the app (deducted from it); 'external' — «تسجيل السداد بدون التأثير
 * على المحفظة»: the installment and the card's debt are paid, no wallet moves.
 */
export const INSTALLMENT_PAYMENT_METHODS = ['wallet', 'external'] as const;
export type InstallmentPaymentMethod = (typeof INSTALLMENT_PAYMENT_METHODS)[number];

const paymentSource = {
  method: z.enum(INSTALLMENT_PAYMENT_METHODS, { error: t('اختر طريقة السداد') }).default('wallet'),
  fromWalletId: z
    .union([entityId, z.literal(''), z.null()])
    .optional()
    .transform((v) => (v === '' || v === undefined ? null : v)),
  notes: optionalText(300),
};
const refineSource = (v: { method: InstallmentPaymentMethod; fromWalletId: number | null }, ctx: z.RefinementCtx) => {
  if (v.method === 'wallet' && v.fromWalletId === null) issue(ctx, 'fromWalletId', t('اختر المحفظة التي تسدد منها'));
  if (v.method === 'external' && v.fromWalletId !== null) issue(ctx, 'fromWalletId', t('السداد بدون محفظة لا يُخصم من أي محفظة — لا تختر محفظة'));
};

/** Pay ONE installment (its remaining amount by default, or part of it): from a wallet (a card repayment assigned to it), or without any wallet. */
export const installmentLinePaySchema = z
  .object({
    ...paymentSource,
    date: isoDate,
    amount: z
      .union([positiveMoney, z.literal(''), z.null()])
      .optional()
      .transform((v) => (v === '' || v === undefined ? null : v)),
    requestId,
  })
  .strict()
  .superRefine(refineSource);
export type InstallmentLinePay = z.output<typeof installmentLinePaySchema>;

/** Mark an installment unpaid: its assigned payments are reversed (kept in history with the reason). */
export const installmentLineUnpaySchema = z.object({ reason: requiredText(300) }).strict();
export type InstallmentLineUnpay = z.output<typeof installmentLineUnpaySchema>;

/** Correct a payment of an installment: reverse it and record the corrected one (date, amount, method and source), atomically. */
export const installmentPaymentCorrectSchema = z
  .object({ reason: requiredText(300), ...paymentSource, date: isoDate, amount: positiveMoney, requestId })
  .strict()
  .superRefine(refineSource);
export type InstallmentPaymentCorrect = z.output<typeof installmentPaymentCorrectSchema>;

/** Assign an existing card payment to this installment (moves no money). */
export const installmentPaymentAssignSchema = z.object({ transferId: entityId }).strict();

/** A new number for an installment (a label; another installment holding it gets this one's number). */
export const installmentLineNumberSchema = z
  .object({ number: z.coerce.number({ error: t('رقم القسط غير صالح') }).int({ error: t('رقم القسط عدد صحيح') }).min(1, { error: t('رقم القسط من 1') }).max(MAX_INSTALLMENTS, { error: t('رقم القسط حتى {0}', [MAX_INSTALLMENTS]) }) })
  .strict();

export const installmentPlansQuerySchema = z.object({
  date: isoDate.optional(),
  cardId: z.coerce.number().int().positive().optional(),
  status: z.enum([...INSTALLMENT_PLAN_STATUSES, 'completed', 'open']).optional(),
  minCount: z.coerce.number().int().min(1).max(MAX_INSTALLMENTS).optional(),
  maxCount: z.coerce.number().int().min(1).max(MAX_INSTALLMENTS).optional(),
  dueFrom: isoDate.optional(),
  dueTo: isoDate.optional(),
});
export type InstallmentPlansQuery = z.output<typeof installmentPlansQuerySchema>;

export const installmentStatusSchema = choice(INSTALLMENT_STATUSES);

// ---------------------------------------------------------------- API types

export interface InstallmentLine {
  id: number;
  number: number;
  kind: InstallmentLineKind;
  billingDate: IsoDate;
  dueDate: IsoDate;
  principal: MoneyString;
  interest: MoneyString;
  fees: MoneyString;
  amount: MoneyString;
  paid: MoneyString;
  remaining: MoneyString;
  status: InstallmentStatus;
  /** On a closed statement (history: never rewritten). */
  statementId: number | null;
  /** Billed or due already: rescheduling and settlement leave it as it is. */
  locked: boolean;
  /** An unpaid installment not billed yet: its due date can be moved. */
  dueDateEditable: boolean;
  /** Replaced by a reschedule / settlement, or cancelled with the plan (kept for history). */
  superseded: boolean;
  /** Card payments assigned to this installment (each pays it first). Other payments reach it oldest due first. */
  payments: InstallmentLinePayment[];
}

export interface InstallmentLinePayment {
  /** The payment record (the installment's payment, either method). */
  id: number;
  method: InstallmentPaymentMethod;
  /** The card repayment (wallet payments only). */
  transferId: number | null;
  date: IsoDate;
  amount: MoneyString;
  /** The wallet it was paid from (null: paid without any wallet). */
  fromWalletId: number | null;
  fromWalletName: string | null;
  notes: string | null;
}

export interface InstallmentPlanSummary {
  id: number;
  cardId: number;
  cardName: string;
  /** The card's currency: every amount of the plan is in it. */
  currency: string;
  description: string;
  categoryId: number | null;
  categoryName: string | null;
  notes: string | null;
  purchaseDate: IsoDate;
  purchaseAmount: MoneyString;
  downPayment: MoneyString;
  financed: MoneyString;
  totalInterest: MoneyString;
  totalFees: MoneyString;
  totalPayable: MoneyString;
  count: number;
  method: InstallmentMethod;
  rate: string | null;
  rateBasis: InstallmentRateBasis | null;
  financeCharge: MoneyString | null;
  feesTiming: InstallmentFeesTiming;
  limitImpact: InstallmentLimitImpact;
  earlyInterestPolicy: InstallmentEarlyPolicy;
  /** completed = active and fully paid. */
  status: InstallmentPlanStatus | 'completed';
  paidTotal: MoneyString;
  remaining: MoneyString;
  installmentsPaid: number;
  installmentsTotal: number;
  overdue: MoneyString;
  next: { dueDate: IsoDate; amount: MoneyString; number: number } | null;
  finalDueDate: IsoDate | null;
  settledOn: IsoDate | null;
  cancelReason: string | null;
  canCancel: boolean;
  /** Why it can't be cancelled (null when it can). */
  cancelBlockedReason: string | null;
  canReschedule: boolean;
  /** A down payment that can be returned to the financed amount (details: the undo preview). */
  canUndoDownPayment: boolean;
  createdAt: string;
}

export interface InstallmentEvent {
  id: number;
  kind: 'created' | 'edited' | 'rescheduled' | 'settled' | 'cancelled' | 'paid' | 'payment_reversed' | 'renumbered' | 'payment_assigned';
  detail: Record<string, unknown>;
  createdAt: string;
}

export interface InstallmentPlanDetail extends InstallmentPlanSummary {
  lines: InstallmentLine[];
  events: InstallmentEvent[];
  /** Repayments to the card since the purchase (the card applies them oldest due first), and this plan's installments paid without a wallet; reversed ones stay listed, marked. */
  payments: {
    method: InstallmentPaymentMethod;
    /** The card repayment (wallet payments); null for a payment recorded without a wallet. */
    transferId: number | null;
    /** The installment payment record (payments recorded without a wallet). */
    paymentId: number | null;
    date: IsoDate;
    amount: MoneyString;
    fromWalletName: string | null;
    reversedAt: string | null;
    reversalReason: string | null;
    /** The installment this payment is assigned to (pays it first); null = applied oldest due first. */
    lineId: number | null;
  }[];
}

export interface InstallmentDue {
  planId: number;
  lineId: number;
  cardId: number;
  cardName: string;
  /** The card's currency (the amounts are in it). */
  currency: string;
  description: string;
  number: number;
  count: number;
  kind: InstallmentLineKind;
  dueDate: IsoDate;
  amount: MoneyString;
  remaining: MoneyString;
  status: InstallmentStatus;
}

export interface InstallmentsOverview {
  today: IsoDate;
  plans: InstallmentPlanSummary[];
  totals: {
    /** Remaining on every open plan (part of the cards' outstanding balance, never added to it). */
    remaining: MoneyString;
    /** Of which billed or due already (on statements / due dates reached). */
    billedRemaining: MoneyString;
    /** Of which not billed yet (future installments). */
    scheduled: MoneyString;
    dueThisMonth: MoneyString;
    overdue: MoneyString;
    activePlans: number;
    /** Sum of each open plan's next installment (an estimate of the monthly commitment). */
    monthlyCommitment: MoneyString;
  };
  /**
   * The same totals for each currency the open plans' cards use (the
   * account's first); plans of different currencies are never added
   * together. `totals` is the account currency's entry.
   */
  totalsByCurrency: (InstallmentsOverview['totals'] & { currency: string })[];
  upcoming: InstallmentDue[];
  overdue: InstallmentDue[];
}

export interface InstallmentPlanCreated {
  plan: InstallmentPlanDetail;
  /** The plan's total reaches above the card's limit (allowed only by a "warn" policy). */
  overLimit: boolean;
}

export interface InstallmentSettlementPreview extends SettlementQuote {
  date: IsoDate;
  policy: InstallmentEarlyPolicy;
  dueDate: IsoDate;
}

export type { PlanPreview };
