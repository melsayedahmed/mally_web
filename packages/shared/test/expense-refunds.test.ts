import { describe, expect, it } from 'vitest';
import { WALLET_MOVEMENT_CLASS, WALLET_MOVEMENT_EFFECT, WALLET_MOVEMENT_LABELS, isCountedAsIncome, refundCreateSchema, refundProblem, refundRemaining } from '../src';

describe('expense refunds (P1·S10)', () => {
  it('a refund brings money into the wallet and gives spending back; never income', () => {
    expect(WALLET_MOVEMENT_EFFECT.expense_refund).toBe(1);
    expect(WALLET_MOVEMENT_CLASS.expense_refund).toBe('expense');
    expect(isCountedAsIncome('expense_refund')).toBe(false);
    expect(WALLET_MOVEMENT_LABELS.expense_refund).toBe('استرداد مصروف');
  });

  it('never more than what is left of the expense, never before it', () => {
    expect(refundRemaining('1000', '400')).toBe('600.00');
    expect(refundRemaining('1000', '1200')).toBe('0.00');
    const base = { expenseAmount: '1000', expenseDate: '2026-03-10', refunded: '400' } as const;
    expect(refundProblem({ ...base, amount: '600', date: '2026-03-10' })).toBeNull();
    expect(refundProblem({ ...base, amount: '600.01', date: '2026-04-01' })).toBe('over');
    expect(refundProblem({ ...base, amount: '1', date: '2026-03-09' })).toBe('before_expense');
  });

  it('the request shape', () => {
    expect(refundCreateSchema.parse({ date: '2026-04-01', amount: '400' })).toMatchObject({ amount: '400.00' });
    expect(refundCreateSchema.safeParse({ date: '2026-04-01', amount: '0' }).success).toBe(false);
    expect(refundCreateSchema.safeParse({ date: '2026-04-01', amount: '1', expenseId: 3 }).success).toBe(false);
  });
});
