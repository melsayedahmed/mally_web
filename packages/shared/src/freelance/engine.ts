/**
 * Freelance figures, kept apart on purpose:
 * - contract value: what the client agreed to pay (never cash, never income);
 * - obligations: what is expected and when; an obligation's remaining amount
 *   = its amount − its valid (not reversed) receipts, never below 0;
 * - receipts: what was actually collected — into a wallet (that wallet's
 *   income, counted once by the existing income reports) or without any
 *   wallet (counted here only).
 * Status is derived, never stored: cancelled → paid → overdue → partially
 * paid → due (within DUE_SOON_DAYS) → scheduled. A project's status never
 * decides its payments.
 */
import { type IsoDate, daysBetween } from '../dates';
import { Money, type MoneyInput, type MoneyString } from '../money';
import { t } from '../i18n';

export const FREELANCE_PROJECT_STATUSES = ['lead', 'quoted', 'active', 'on_hold', 'completed', 'cancelled'] as const;
export type FreelanceProjectStatus = (typeof FREELANCE_PROJECT_STATUSES)[number];
export const FREELANCE_PROJECT_STATUS_LABELS: Record<FreelanceProjectStatus, string> = {
  lead: t('فرصة'),
  quoted: t('عرض سعر'),
  active: t('نشط'),
  on_hold: t('متوقف مؤقتاً'),
  completed: t('مكتمل'),
  cancelled: t('ملغي'),
};

export const FREELANCE_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export type FreelancePriority = (typeof FREELANCE_PRIORITIES)[number];
export const FREELANCE_PRIORITY_LABELS: Record<FreelancePriority, string> = { low: t('منخفضة'), medium: t('متوسطة'), high: t('عالية'), urgent: t('عاجلة') };

export const FREELANCE_STAGE_STATUSES = ['todo', 'in_progress', 'review', 'changes_requested', 'done', 'cancelled'] as const;
export type FreelanceStageStatus = (typeof FREELANCE_STAGE_STATUSES)[number];
export const FREELANCE_STAGE_STATUS_LABELS: Record<FreelanceStageStatus, string> = {
  todo: t('لم تبدأ'),
  in_progress: t('قيد التنفيذ'),
  review: t('مراجعة'),
  changes_requested: t('تعديلات مطلوبة'),
  done: t('منتهية'),
  cancelled: t('ملغاة'),
};

export const FREELANCE_OBLIGATION_STATUSES = ['scheduled', 'due', 'partially_paid', 'paid', 'overdue', 'cancelled'] as const;
export type FreelanceObligationStatus = (typeof FREELANCE_OBLIGATION_STATUSES)[number];
export const FREELANCE_OBLIGATION_STATUS_LABELS: Record<FreelanceObligationStatus, string> = {
  scheduled: t('مجدولة'),
  due: t('مستحقة قريباً'),
  partially_paid: t('مدفوعة جزئياً'),
  paid: t('مدفوعة'),
  overdue: t('متأخرة'),
  cancelled: t('ملغاة'),
};

export const FREELANCE_RECEIPT_METHODS = ['wallet', 'no_wallet'] as const;
export type FreelanceReceiptMethod = (typeof FREELANCE_RECEIPT_METHODS)[number];
export const FREELANCE_RECEIPT_METHOD_LABELS: Record<FreelanceReceiptMethod, string> = {
  wallet: t('تسجيل التحصيل وإضافته إلى محفظة'),
  no_wallet: t('تسجيل التحصيل بدون التأثير على المحفظة'),
};

/** "Due" means due within this many days (and not yet overdue). */
export const FREELANCE_DUE_SOON_DAYS = 7;
/** A project's deadline is "approaching" within this many days. */
export const FREELANCE_DEADLINE_SOON_DAYS = 14;

export interface ObligationFacts {
  amount: MoneyInput;
  dueDate: IsoDate;
  cancelled: boolean;
  /** Σ valid (not reversed) receipts of this obligation. */
  collected: MoneyInput;
}

export interface ObligationState {
  collected: MoneyString;
  remaining: MoneyString;
  status: FreelanceObligationStatus;
  /** Days past due (0 unless overdue). */
  daysOverdue: number;
}

export function obligationState(o: ObligationFacts, today: IsoDate): ObligationState {
  const collected = Money.of(o.collected);
  const left = Money.of(o.amount).minus(collected);
  const remaining = left.isNegative() ? Money.zero() : left;
  const days = daysBetween(today, o.dueDate); // > 0: still ahead
  const status: FreelanceObligationStatus = o.cancelled
    ? 'cancelled'
    : !remaining.isPositive()
      ? 'paid'
      : days < 0
        ? 'overdue'
        : collected.isPositive()
          ? 'partially_paid'
          : days <= FREELANCE_DUE_SOON_DAYS
            ? 'due'
            : 'scheduled';
  return { collected: collected.toString(), remaining: o.cancelled ? '0.00' : remaining.toString(), status, daysOverdue: status === 'overdue' ? -days : 0 };
}

export type FreelancePaymentStatus = 'none' | 'unpaid' | 'partial' | 'paid' | 'overdue';
export const FREELANCE_PAYMENT_STATUS_LABELS: Record<FreelancePaymentStatus, string> = {
  none: t('لا دفعات مجدولة'),
  unpaid: t('لم يُحصَّل'),
  partial: t('محصّل جزئياً'),
  paid: t('محصّل بالكامل'),
  overdue: t('به دفعات متأخرة'),
};

export interface ProjectFigures {
  /** What the client agreed to pay — not cash, not income. */
  contractValue: MoneyString;
  /** Σ non-cancelled obligations. */
  scheduled: MoneyString;
  /** Σ valid receipts (obligations and standalone advances). */
  collected: MoneyString;
  /** …of which credited to a wallet (that wallet's income). */
  collectedToWallet: MoneyString;
  /** …of which recorded without any wallet. */
  collectedOffWallet: MoneyString;
  /** Σ remaining of non-cancelled obligations: still to collect. */
  outstanding: MoneyString;
  /** …of which past due. */
  overdue: MoneyString;
  /** Contract value not yet scheduled nor collected as an advance (never below 0). */
  unscheduled: MoneyString;
  paymentStatus: FreelancePaymentStatus;
}

export function projectFigures(
  contractValue: MoneyInput,
  obligations: readonly ObligationState[],
  receipts: readonly { amount: MoneyInput; method: FreelanceReceiptMethod; reversed: boolean; obligationId: number | null }[],
  scheduledAmounts: readonly MoneyInput[],
): ProjectFigures {
  const valid = receipts.filter((r) => !r.reversed);
  const collected = Money.sum(valid.map((r) => r.amount));
  const toWallet = Money.sum(valid.filter((r) => r.method === 'wallet').map((r) => r.amount));
  const live = obligations.filter((o) => o.status !== 'cancelled');
  const outstanding = Money.sum(live.map((o) => o.remaining));
  const overdue = Money.sum(live.filter((o) => o.status === 'overdue').map((o) => o.remaining));
  const scheduled = Money.sum(scheduledAmounts);
  const advances = Money.sum(valid.filter((r) => r.obligationId === null).map((r) => r.amount));
  const left = Money.of(contractValue).minus(scheduled).minus(advances);
  const paymentStatus: FreelancePaymentStatus = overdue.isPositive()
    ? 'overdue'
    : !live.length && !collected.isPositive()
      ? 'none'
      : !outstanding.isPositive() && collected.isPositive()
        ? 'paid'
        : collected.isPositive()
          ? 'partial'
          : live.length
            ? 'unpaid'
            : 'none';
  return {
    contractValue: Money.of(contractValue).toString(),
    scheduled: scheduled.toString(),
    collected: collected.toString(),
    collectedToWallet: toWallet.toString(),
    collectedOffWallet: collected.minus(toWallet).toString(),
    outstanding: outstanding.toString(),
    overdue: overdue.toString(),
    unscheduled: (left.isNegative() ? Money.zero() : left).toString(),
    paymentStatus,
  };
}
