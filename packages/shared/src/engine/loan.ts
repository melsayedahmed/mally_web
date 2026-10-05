/**
 * Loans given (سلف): giving a loan moves money out of a wallet into a
 * receivable; repayments move it back. Neither side is income or expense.
 */
import { formatMoney, type MoneyInput } from '../money';
import { applySettlementPayment, type SettlementSummary, summarizeSettlement } from './settlement';

export function summarizeLoan(principal: MoneyInput, repayments: Iterable<MoneyInput>): SettlementSummary {
  return summarizeSettlement(principal, repayments);
}

export function applyLoanRepayment(
  principal: MoneyInput,
  alreadyRepaid: MoneyInput,
  repayment: MoneyInput,
): SettlementSummary {
  return applySettlementPayment(principal, alreadyRepaid, repayment, {
    alreadySettled: 'تم استرداد هذه السلفة بالكامل بالفعل',
    overpayment: (remaining) => `مبلغ الاسترداد أكبر من المتبقي على السلفة (${formatMoney(remaining)})`,
  });
}
