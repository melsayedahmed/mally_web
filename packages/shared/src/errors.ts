/**
 * Business-rule violation raised by the financial engine and services.
 * The API maps it to HTTP 422 with the (Arabic) message shown to the user.
 */
export type FinancialRuleCode =
  | 'OVERPAYMENT'
  | 'INSUFFICIENT_GOLD'
  | 'INSUFFICIENT_FUNDS'
  | 'INSUFFICIENT_SHARES'
  | 'INSUFFICIENT_CASH'
  | 'INVALID_REFERENCE'
  | 'ARCHIVED_REFERENCE'
  | 'INACTIVE_REFERENCE'
  | 'IN_USE'
  | 'LINKED_RECORD'
  | 'PROTECTED'
  | 'SAME_WALLET_TRANSFER'
  | 'DUPLICATE'
  | 'INVALID_STATE'
  | 'INVALID_INPUT'
  | 'PLAN_LIMIT';

export class FinancialRuleError extends Error {
  override readonly name = 'FinancialRuleError';
  constructor(
    readonly code: FinancialRuleCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}
