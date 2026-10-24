/**
 * Shared math for records that are settled over time by partial payments:
 * loans given (receivables) and debts received (liabilities).
 */
import { FinancialRuleError } from '../errors';
import { Money, type MoneyInput, type MoneyString, toPercentString } from '../money';
import type { SettlementStatus } from '../enums';
import { t } from '../i18n';

export interface SettlementSummary {
  principal: MoneyString;
  settled: MoneyString;
  remaining: MoneyString;
  settledPercent: string;
  status: SettlementStatus;
}

/** Settled only once the full principal is repaid; a partial repayment keeps the record open. */
export function settlementStatus(principal: MoneyInput, settled: MoneyInput): SettlementStatus {
  return Money.of(settled).gte(principal) ? 'settled' : 'open';
}

export function summarizeSettlement(principal: MoneyInput, payments: Iterable<MoneyInput>): SettlementSummary {
  const p = Money.of(principal);
  if (!p.isPositive()) throw new RangeError('Principal must be positive');
  const settled = Money.sum(payments);
  if (settled.gt(p)) {
    throw new FinancialRuleError('OVERPAYMENT', t('إجمالي المدفوعات يتجاوز أصل المبلغ'), {
      principal: p.toString(),
      settled: settled.toString(),
    });
  }
  return {
    principal: p.toString(),
    settled: settled.toString(),
    remaining: p.minus(settled).toString(),
    settledPercent: toPercentString(settled.ratioTo(p)) ?? '0.00',
    status: settlementStatus(p, settled),
  };
}

/**
 * Validate a new partial payment against what is still outstanding.
 * Returns the summary after the payment is applied.
 */
export function applySettlementPayment(
  principal: MoneyInput,
  alreadySettled: MoneyInput,
  payment: MoneyInput,
  messages: { alreadySettled: string; overpayment: (remaining: MoneyString) => string },
): SettlementSummary {
  const p = Money.of(principal);
  const done = Money.of(alreadySettled);
  const pay = Money.of(payment);
  if (!pay.isPositive()) throw new FinancialRuleError('INVALID_INPUT', t('المبلغ يجب أن يكون أكبر من صفر'));
  const remaining = p.minus(done);
  if (!remaining.isPositive()) throw new FinancialRuleError('INVALID_STATE', messages.alreadySettled);
  if (pay.gt(remaining)) {
    throw new FinancialRuleError('OVERPAYMENT', messages.overpayment(remaining.toString()), {
      remaining: remaining.toString(),
      payment: pay.toString(),
    });
  }
  return summarizeSettlement(p, [done, pay]);
}

/**
 * Outstanding = SUM(remaining) over records whose status is open
 * (لم تُرد / لسه عليا). With whole repayments this equals SUM(principal) of
 * the open records; with partial repayments only what is still owed counts.
 */
export function outstandingOf(
  items: Iterable<{ status: SettlementStatus; principal: MoneyInput; settled: MoneyInput }>,
): MoneyString {
  let total = Money.zero();
  for (const i of items) if (i.status === 'open') total = total.plus(Money.of(i.principal).minus(i.settled));
  return total.toString();
}

/** Open and past its expected return date (as of `today`, the user's calendar date). */
export function isOverdue(dueDate: string | null, status: SettlementStatus, today: string): boolean {
  return status === 'open' && dueDate !== null && dueDate < today;
}

/** A principal may be edited down only as far as what has already been repaid. */
export function assertPrincipalCoversRepayments(principal: MoneyInput, settled: MoneyInput): void {
  if (Money.of(settled).gt(principal)) {
    throw new FinancialRuleError(
      'OVERPAYMENT',
      t('لا يمكن أن يكون المبلغ أقل مما تم سداده بالفعل ({0} ج.م)', [Money.of(settled).toString()]),
      { field: 'principal', settled: Money.of(settled).toString() },
    );
  }
}

/** Total still outstanding across many records. */
export function totalOutstanding(items: Iterable<{ principal: MoneyInput; settled: MoneyInput }>): MoneyString {
  let total = Money.zero();
  for (const i of items) total = total.plus(Money.of(i.principal).minus(i.settled));
  return total.toString();
}
