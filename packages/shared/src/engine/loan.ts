/**
 * Loans given (سلف): giving a loan moves money out of a wallet into a
 * receivable; repayments move it back. Neither side is income or expense.
 */
import { formatMoney, type MoneyInput } from '../money';
import { applySettlementPayment, type SettlementSummary, summarizeSettlement } from './settlement';
import { t } from '../i18n';

export function summarizeLoan(principal: MoneyInput, repayments: Iterable<MoneyInput>): SettlementSummary {
  return summarizeSettlement(principal, repayments);
}

export function applyLoanRepayment(
  principal: MoneyInput,
  alreadyRepaid: MoneyInput,
  repayment: MoneyInput,
): SettlementSummary {
  return applySettlementPayment(principal, alreadyRepaid, repayment, {
    alreadySettled: t('تم استرداد هذه السلفة بالكامل بالفعل'),
    overpayment: (remaining) => t('مبلغ الاسترداد أكبر من المتبقي على السلفة ({0})', [formatMoney(remaining)]),
  });
}
