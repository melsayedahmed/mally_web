/**
 * Debts received (ديون): borrowed money enters a wallet and creates a
 * liability; repayments leave the wallet and reduce the liability. Neither
 * side is income or consumption expense.
 */
import { formatMoney, type MoneyInput } from '../money';
import { applySettlementPayment, type SettlementSummary, summarizeSettlement } from './settlement';
import { t } from '../i18n';

export function summarizeDebt(principal: MoneyInput, repayments: Iterable<MoneyInput>): SettlementSummary {
  return summarizeSettlement(principal, repayments);
}

export function applyDebtRepayment(
  principal: MoneyInput,
  alreadyRepaid: MoneyInput,
  repayment: MoneyInput,
): SettlementSummary {
  return applySettlementPayment(principal, alreadyRepaid, repayment, {
    alreadySettled: t('تم سداد هذا الدين بالكامل بالفعل'),
    overpayment: (remaining) => t('مبلغ السداد أكبر من المتبقي على الدين ({0})', [formatMoney(remaining)]),
  });
}
