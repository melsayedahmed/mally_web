/**
 * Refunds of an expense (P1·S10): money given back for something bought. A refund is never income: it gives back
 * part or all of an expense, in the expense's category, in the month the money came back (as the wallet's statement
 * shows it), so that month's spending and budget fall by it and income stays as it is. The wallet the money came
 * into gains it; net worth rises by it.
 *
 * Rules (the API checks them): all refunds of an expense never exceed it; a refund is never dated before the
 * expense; the wallet is in the expense's currency and is not a credit card; only ordinary spending is refunded (a
 * credit card's purchases keep the card's own statement credits; fees, installments and association payments are
 * managed where they come from); an expense with refunds is not deleted (its refunds are, first) and its amount never
 * goes below what was refunded.
 */
import { z } from 'zod';
import { t } from './i18n';
import { Money, type MoneyInput, type MoneyString } from './money';
import type { IsoDate } from './dates';
import { entityId, isoDate, optionalText, positiveMoney } from './validation/primitives';

export const refundCreateSchema = z
  .object({
    /** The wallet the money came into (default: the expense's own). */
    walletId: entityId.optional(),
    date: isoDate,
    amount: positiveMoney,
    instrumentId: entityId.nullable().optional(),
    notes: optionalText(),
    requestId: z.uuid({ error: t('قيمة غير صالحة') }).optional(),
  })
  .strict();
export type RefundCreateInput = z.input<typeof refundCreateSchema>;
export type RefundCreate = z.output<typeof refundCreateSchema>;

export interface ExpenseRefund {
  id: number;
  expenseId: number;
  walletId: number;
  walletName: string;
  currency: string;
  date: IsoDate;
  amount: MoneyString;
  instrumentId: number | null;
  instrumentName: string | null;
  notes: string | null;
  createdAt: string;
}

/** An expense's refunds, with what can still be refunded. */
export interface ExpenseRefunds {
  expenseId: number;
  expenseAmount: MoneyString;
  refunded: MoneyString;
  remaining: MoneyString;
  /** Null when the expense can take a refund; else why not (shown instead of the button). */
  notRefundable: string | null;
  refunds: ExpenseRefund[];
}

/** What can still be refunded of an expense. */
export function refundRemaining(expenseAmount: MoneyInput, refunded: MoneyInput): MoneyString {
  const left = Money.of(expenseAmount).minus(refunded);
  return (left.isNegative() ? Money.zero() : left).toString();
}

export type RefundProblem = 'over' | 'before_expense';
/** A new refund's own checks against its expense (the server adds the wallet's). */
export function refundProblem(input: { expenseAmount: MoneyInput; expenseDate: IsoDate; refunded: MoneyInput; amount: MoneyInput; date: IsoDate }): RefundProblem | null {
  if (Money.of(input.amount).compare(refundRemaining(input.expenseAmount, input.refunded)) > 0) return 'over';
  if (input.date < input.expenseDate) return 'before_expense';
  return null;
}
export const REFUND_PROBLEM_MESSAGES: Readonly<Record<RefundProblem, string>> = {
  over: t('مجموع الاستردادات لا يتجاوز مبلغ المصروف'),
  before_expense: t('تاريخ الاسترداد لا يكون قبل تاريخ المصروف'),
};
