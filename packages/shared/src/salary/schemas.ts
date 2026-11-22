/** Salary planner: validation (shared by the API and the forms) and API types. */
import { z } from 'zod';
import type { IsoDate } from '../dates';
import { Money, type MoneyString } from '../money';
import { entityId, isoDate, nonNegativeMoney, optionalEntityId, optionalIsoDate, optionalText, positiveMoney, ratePercent, requiredText } from '../validation/primitives';
import {
  SALARY_DEDUCTION_ACTIONS,
  SALARY_DEDUCTION_KINDS,
  SALARY_DEDUCTION_TIMINGS,
  type SalaryDeductionAction,
  type SalaryDeductionKind,
  type SalaryDeductionTiming,
  type SalaryMonthTotals,
  type SalaryPaymentPlan,
} from './plan';
import {
  DEFAULT_WEEKEND_DAYS,
  SALARY_AMOUNT_SOURCES,
  SALARY_ASSOCIATION_TIMINGS,
  SALARY_FREQUENCIES,
  SALARY_MAX_DAYS_PER_MONTH,
  SALARY_WEEKEND_RULES,
  type SalarySchedule,
  isMonthDayFrequency,
} from './schedule';
import { t } from '../i18n';

export const SALARY_LIMITS = {
  /** Deductions per account. */
  maxDeductions: 50,
  /** How far a single payment's expected date may move from its scheduled date. */
  maxDateShiftDays: 31,
} as const;

const choice = <T extends readonly [string, ...string[]]>(values: T) => z.enum(values, { error: t('اختر قيمة من القائمة') });
const dayOfMonth = z.coerce.number({ error: t('اختر يوماً') }).int(t('اختر يوماً')).min(1, t('اليوم بين 1 و 31')).max(31, t('اليوم بين 1 و 31'));
const optionalMoney = z
  .union([positiveMoney, z.literal(''), z.null()])
  .optional()
  .transform((v) => (v === '' || v === undefined ? null : v));
const issue = (ctx: z.RefinementCtx, path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });

// ---------------------------------------------------------------- schedule

const slotSchema = z.object({
  day: dayOfMonth.nullish().transform((v) => v ?? null),
  amount: optionalMoney,
});

export const salaryScheduleSchema = z
  .object({
    frequency: choice(SALARY_FREQUENCIES),
    anchorDate: isoDate,
    amountSource: choice(SALARY_AMOUNT_SOURCES).default('per_payment'),
    slots: z.array(slotSchema).min(1, t('أضف موعد قبض واحداً على الأقل')).max(SALARY_MAX_DAYS_PER_MONTH, t('{0} مواعيد في الشهر كحد أقصى', [SALARY_MAX_DAYS_PER_MONTH])),
    weekendRule: choice(SALARY_WEEKEND_RULES).default('none'),
    weekendDays: z
      .array(z.number().int().min(0).max(6))
      .max(6, t('لا يمكن أن تكون كل الأيام عطلة'))
      .default([...DEFAULT_WEEKEND_DAYS])
      .transform((v) => [...new Set(v)].sort()),
    associationTiming: choice(SALARY_ASSOCIATION_TIMINGS).default('first_payment'),
    /** Defaults when recording a receipt. */
    incomeSourceId: optionalEntityId,
    walletId: optionalEntityId,
  })
  .superRefine((v, ctx) => {
    const monthDays = isMonthDayFrequency(v.frequency);
    const expected = v.frequency === 'monthly' || v.frequency === 'weekly' || v.frequency === 'biweekly' ? 1 : v.frequency === 'semi_monthly' ? 2 : null;
    if (expected !== null && v.slots.length !== expected) issue(ctx, ['slots'], expected === 1 ? t('حدد موعد قبض واحداً') : t('حدد موعدَي القبض'));
    if (monthDays) {
      v.slots.forEach((s, i) => {
        if (s.day === null) issue(ctx, ['slots', i, 'day'], t('اختر يوماً'));
      });
      const days = v.slots.map((s) => s.day).filter((d): d is number => d !== null);
      if (new Set(days).size !== days.length) issue(ctx, ['slots'], t('لا يمكن تكرار نفس اليوم'));
      else if (days.filter((d) => d > 28).length > 1) issue(ctx, ['slots'], t('يوم واحد فقط يمكن أن يكون بعد يوم 28 (حتى لا يتطابق موعدان في الشهور القصيرة)'));
    }
    if (v.amountSource === 'per_payment') {
      v.slots.forEach((s, i) => {
        if (s.amount === null) issue(ctx, ['slots', i, 'amount'], t('أدخل المبلغ المتوقع'));
      });
    }
  })
  .transform((v): Omit<SalarySchedule, never> & { incomeSourceId: number | null; walletId: number | null } => {
    const monthDays = isMonthDayFrequency(v.frequency);
    const slots = v.slots
      .map((s) => ({ day: monthDays ? s.day : null, amount: v.amountSource === 'per_payment' ? s.amount : null }))
      .sort((a, b) => (a.day ?? 0) - (b.day ?? 0));
    return { ...v, slots };
  });
export type SalaryScheduleInput = z.output<typeof salaryScheduleSchema>;

// ---------------------------------------------------------------- deductions

export const salaryDeductionSchema = z
  .object({
    name: requiredText(100),
    kind: choice(SALARY_DEDUCTION_KINDS).default('fixed'),
    amount: optionalMoney,
    percent: z
      .union([ratePercent, z.literal(''), z.null()])
      .optional()
      .transform((v) => (v === '' || v === undefined ? null : v)),
    timing: choice(SALARY_DEDUCTION_TIMINGS).default('every_payment'),
    dayOfMonth: dayOfMonth.nullish().transform((v) => v ?? null),
    intervalMonths: z.coerce.number({ error: t('أدخل رقماً صحيحاً') }).int(t('أدخل رقماً صحيحاً')).min(1, t('أقل قيمة 1')).max(12, t('أكبر قيمة 12')).default(1),
    startDate: isoDate,
    endDate: optionalIsoDate,
    active: z.boolean().default(true),
    action: choice(SALARY_DEDUCTION_ACTIONS).default('none'),
    walletId: optionalEntityId,
    categoryId: optionalEntityId,
    toWalletId: optionalEntityId,
    debtId: optionalEntityId,
    /** Link to a recurring expense / transfer: the deduction then follows its dates and amount. */
    recurringId: optionalEntityId,
    notes: optionalText(500),
  })
  .superRefine((v, ctx) => {
    if (v.endDate && v.startDate && v.endDate < v.startDate) issue(ctx, ['endDate'], t('تاريخ الانتهاء يجب أن يكون بعد تاريخ البداية'));
    if (v.recurringId !== null) return;
    if (v.kind === 'fixed' && v.amount === null) issue(ctx, ['amount'], t('أدخل المبلغ'));
    if ((v.kind === 'percent_gross' || v.kind === 'percent_net') && v.percent === null) issue(ctx, ['percent'], t('أدخل النسبة'));
    if (v.timing === 'day_of_month' && v.dayOfMonth === null) issue(ctx, ['dayOfMonth'], t('اختر اليوم'));
    if (v.action === 'expense' && v.categoryId === null) issue(ctx, ['categoryId'], t('اختر تصنيف المصروف'));
    if (v.action === 'transfer') {
      if (v.toWalletId === null) issue(ctx, ['toWalletId'], t('اختر المحفظة المحوَّل إليها'));
      else if (v.toWalletId === v.walletId) issue(ctx, ['toWalletId'], t('لا يمكن التحويل إلى نفس المحفظة'));
    }
    if (v.action === 'debt_repayment' && v.debtId === null) issue(ctx, ['debtId'], t('اختر الدين'));
  })
  .transform((v) => {
    // A linked deduction follows its recurring transaction: its own amount, timing and action don't apply.
    if (v.recurringId !== null) {
      return { ...v, kind: 'fixed' as const, amount: null, percent: null, timing: 'every_payment' as const, dayOfMonth: null, intervalMonths: 1, action: 'none' as const, walletId: null, categoryId: null, toWalletId: null, debtId: null };
    }
    return {
      ...v,
      amount: v.kind === 'fixed' || v.kind === 'variable' ? v.amount : null,
      percent: v.kind === 'percent_gross' || v.kind === 'percent_net' ? v.percent : null,
      dayOfMonth: v.timing === 'day_of_month' ? v.dayOfMonth : null,
      intervalMonths: v.timing === 'day_of_month' ? v.intervalMonths : 1,
      endDate: v.timing === 'once' ? null : v.endDate,
      categoryId: v.action === 'expense' ? v.categoryId : null,
      toWalletId: v.action === 'transfer' ? v.toWalletId : null,
      debtId: v.action === 'debt_repayment' ? v.debtId : null,
      walletId: v.action === 'none' ? null : v.walletId,
    };
  });
export type SalaryDeductionInput = z.output<typeof salaryDeductionSchema>;

/** Turn a deduction on or off. */
export const salaryDeductionStatusSchema = z.object({ active: z.boolean() }).strict();

/** The amount of a variable deduction for one due date. */
export const salaryDeductionAmountSchema = z.object({ amount: nonNegativeMoney }).strict();

/** Record a planned deduction as paid, through the matching transaction. */
export const salaryDeductionPaySchema = z
  .object({
    dueDate: isoDate,
    date: isoDate,
    amount: positiveMoney,
    /** Wallet paid from (expense, transfer source, debt repayment). */
    walletId: optionalEntityId,
    /** Expense category for this payment (defaults to the deduction's). */
    categoryId: optionalEntityId,
    notes: optionalText(),
  })
  .strict();
export type SalaryDeductionPay = z.output<typeof salaryDeductionPaySchema>;

// ---------------------------------------------------------------- payments

/** Change one payment's expected date or amount (null restores the schedule's). */
export const salaryPaymentAdjustSchema = z
  .object({
    expectedDate: optionalIsoDate,
    expectedAmount: z
      .union([nonNegativeMoney, z.literal(''), z.null()])
      .optional()
      .transform((v) => (v === '' || v === undefined ? null : v)),
    note: optionalText(300),
  })
  .strict();
export type SalaryPaymentAdjust = z.output<typeof salaryPaymentAdjustSchema>;

/** Record the salary received for a payment (a new income), or link an income already recorded. */
export const salaryReceiveSchema = z.discriminatedUnion('mode', [
  z
    .object({
      mode: z.literal('create'),
      date: isoDate,
      amount: positiveMoney,
      walletId: entityId,
      incomeSourceId: optionalEntityId,
      notes: optionalText(),
      /** A further part of a payment already (partly) received. */
      additional: z.boolean().default(false),
      /** Record it even though a matching salary income already exists. */
      allowDuplicate: z.boolean().default(false),
    })
    .strict(),
  z.object({ mode: z.literal('link'), incomeTransactionId: entityId }).strict(),
]);
export type SalaryReceive = z.output<typeof salaryReceiveSchema>;

export const salaryRecurringInclusionSchema = z.object({ included: z.boolean() }).strict();

/** A plan item that can be postponed: an association installment, a card payment, a loan installment, a simple debt. */
export const SALARY_POSTPONE_KEY = /^(a:[0-9]+:[0-9]+|c:[0-9]+:[0-9]{4}-[0-9]{2}-[0-9]{2}|l:[0-9]+|s:[0-9]+)$/;
/** How far an item may move from its own due date. */
export const SALARY_MAX_POSTPONE_DAYS = 62;
export const salaryPostponeSchema = z.object({ key: z.string().regex(SALARY_POSTPONE_KEY, { error: t('بند غير معروف في الخطة') }) }).strict();
export type SalaryPostpone = z.output<typeof salaryPostponeSchema>;

export const salaryPlanQuerySchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
  /** "Today" (tests); defaults to the app timezone's date. */
  date: isoDate.optional(),
});

export const scheduledDateParamSchema = z.object({ date: isoDate });

// ---------------------------------------------------------------- API types

export interface SalaryScheduleView extends SalarySchedule {
  /** No schedule saved yet: the original 1st & 16th plan from Income Planning. */
  isDefault: boolean;
  label: string;
  incomeSourceId: number | null;
  incomeSourceName: string | null;
  walletId: number | null;
  walletName: string | null;
  updatedAt: string | null;
}

export interface SalaryDeductionItem {
  id: number;
  name: string;
  kind: SalaryDeductionKind;
  amount: MoneyString | null;
  percent: string | null;
  timing: SalaryDeductionTiming;
  dayOfMonth: number | null;
  intervalMonths: number;
  startDate: IsoDate;
  endDate: IsoDate | null;
  active: boolean;
  action: SalaryDeductionAction;
  walletId: number | null;
  walletName: string | null;
  categoryId: number | null;
  categoryName: string | null;
  toWalletId: number | null;
  toWalletName: string | null;
  debtId: number | null;
  debtName: string | null;
  recurringId: number | null;
  recurringName: string | null;
  recurringAmount: MoneyString | null;
  notes: string | null;
  /** Payments recorded for it. */
  paidCount: number;
  createdAt: string;
  updatedAt: string;
}

/** A recurring expense / transfer as the planner sees it. */
export interface SalaryRecurringItem {
  id: number;
  name: string;
  kind: 'expense' | 'transfer';
  amount: MoneyString;
  frequencyLabel: string;
  nextDate: IsoDate | null;
  status: 'active' | 'paused' | 'ended';
  included: boolean;
  categoryName: string | null;
  walletName: string;
  toWalletName: string | null;
  /** The deduction it is linked to. */
  deductionId: number | null;
  deductionName: string | null;
}

/** An income that may be a salary already recorded (not linked to any payment). */
export interface SalaryIncomeCandidate {
  id: number;
  date: IsoDate;
  amount: MoneyString;
  walletName: string;
  sourceName: string;
  description: string | null;
}

export interface SalaryUpcomingItem {
  scheduledDate: IsoDate;
  expectedDate: IsoDate;
  expectedAmount: MoneyString | null;
  planned: MoneyString;
  remainingPlanned: MoneyString | null;
  items: number;
  status: SalaryPaymentPlan['status'];
}

export interface SalaryPlanResponse {
  today: IsoDate;
  schedule: SalaryScheduleView;
  deductions: SalaryDeductionItem[];
  recurring: SalaryRecurringItem[];
  /** The month shown and its payments. */
  totals: SalaryMonthTotals;
  payments: SalaryPaymentPlan[];
  /** The next payment from today (any month). */
  next: (SalaryPaymentPlan & { daysUntil: number }) | null;
  /** The payments after it, in short. */
  upcoming: SalaryUpcomingItem[];
  incomeCandidates: SalaryIncomeCandidate[];
}

/** Dashboard summary (GET /api/payday). */
export interface PaydaySummary {
  today: IsoDate;
  scheduleConfigured: boolean;
  next: (SalaryPaymentPlan & { daysUntil: number }) | null;
}

/** "15,000 + 10% …" style one-line description of a deduction's amount. */
export function deductionAmountLabel(d: Pick<SalaryDeductionItem, 'kind' | 'amount' | 'percent' | 'recurringId' | 'recurringAmount'>, format: (v: MoneyString) => string): string {
  if (d.recurringId !== null) return d.recurringAmount ? format(d.recurringAmount) : '—';
  if (d.kind === 'percent_gross') return t('{0}% من المرتب', [Number(d.percent)]);
  if (d.kind === 'percent_net') return t('{0}% من الصافي', [Number(d.percent)]);
  if (d.kind === 'variable') return d.amount ? t('حوالي {0}', [format(Money.of(d.amount).toString())]) : t('يُحدد كل مرة');
  return d.amount ? format(d.amount) : '—';
}
