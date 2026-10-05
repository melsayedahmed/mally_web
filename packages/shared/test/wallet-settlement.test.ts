import { describe, expect, it } from 'vitest';
import {
  FinancialRuleError,
  assertWalletArchivable,
  balancesAfterTransfer,
  totalWalletsBalance,
  assertPrincipalCoversRepayments,
  buildWalletStatement,
  isOverdue,
  outstandingOf,
  transferUpdateSchema,
  transferCreateSchema,
  settlementListQuerySchema,
  loanUpdateSchema,
} from '../src';

describe('wallet statement', () => {
  const movements = [
    { kind: 'income' as const, date: '2026-08-20', amount: '1000.00', id: 1 },
    { kind: 'income' as const, date: '2026-09-01', amount: '8500.00', id: 2 },
    { kind: 'transfer_out' as const, date: '2026-09-03', amount: '500.00', id: 3 },
    { kind: 'loan_given' as const, date: '2026-09-03', amount: '1000.00', id: 4 },
    { kind: 'loan_repayment_received' as const, date: '2026-09-25', amount: '250.50', id: 5 },
    { kind: 'expense' as const, date: '2026-10-01', amount: '99.99', id: 6 },
  ];

  it('carries the balance forward and runs it through the month', () => {
    const s = buildWalletStatement('5000.00', movements, { start: '2026-09-01', end: '2026-09-30' });
    expect(s.carriedForward).toBe('6000.00');
    expect(s.entries.map((e) => [e.id, e.signedAmount, e.balanceAfter])).toEqual([
      [2, '8500.00', '14500.00'],
      [3, '-500.00', '14000.00'],
      [4, '-1000.00', '13000.00'],
      [5, '250.50', '13250.50'],
    ]);
    expect(s).toMatchObject({ inflow: '8750.50', outflow: '1500.00', closingBalance: '13250.50' });
    expect(s.totals.loan_given).toBe('1000.00');
  });

  it('handles months with no movements and months before any movement', () => {
    const empty = buildWalletStatement('5000.00', movements, { start: '2026-11-01', end: '2026-11-30' });
    expect(empty).toMatchObject({ carriedForward: '13150.51', closingBalance: '13150.51', entries: [] });
    const before = buildWalletStatement('5000.00', movements, { start: '2026-01-01', end: '2026-01-31' });
    expect(before).toMatchObject({ carriedForward: '5000.00', closingBalance: '5000.00' });
  });

  it('keeps recording order for same-day movements', () => {
    const s = buildWalletStatement('0', movements, { start: '2026-09-03', end: '2026-09-03' });
    expect(s.entries.map((e) => e.id)).toEqual([3, 4]);
  });
});

describe('loans/debts rules', () => {
  it('outstanding = SUM(remaining) of open records only', () => {
    expect(
      outstandingOf([
        { status: 'open', principal: '1000.00', settled: '0.00' },
        { status: 'open', principal: '500.50', settled: '100.00' },
        { status: 'settled', principal: '300.00', settled: '300.00' },
      ]),
    ).toBe('1400.50');
    // Whole returns only: equals SUM(principal) of open records.
    expect(outstandingOf([{ status: 'open', principal: '1000.00', settled: '0' }, { status: 'open', principal: '2.50', settled: '0' }])).toBe('1002.50');
  });

  it('detects overdue records', () => {
    expect(isOverdue('2026-09-01', 'open', '2026-09-02')).toBe(true);
    expect(isOverdue('2026-09-02', 'open', '2026-09-02')).toBe(false);
    expect(isOverdue('2026-09-01', 'settled', '2026-10-01')).toBe(false);
    expect(isOverdue(null, 'open', '2026-10-01')).toBe(false);
  });

  it('never lets the principal drop below what was repaid', () => {
    expect(() => assertPrincipalCoversRepayments('600.00', '600.00')).not.toThrow();
    expect(() => assertPrincipalCoversRepayments('599.99', '600.00')).toThrow(FinancialRuleError);
  });
});

describe('transfer & settlement schemas', () => {
  it('reject same wallet, missing fields and non-positive amounts', () => {
    expect(transferCreateSchema.safeParse({ date: '2026-09-01', amount: '1', fromWalletId: 1, toWalletId: 1 }).success).toBe(false);
    expect(transferCreateSchema.safeParse({ date: '2026-09-01', amount: '0', fromWalletId: 1, toWalletId: 2 }).success).toBe(false);
    expect(transferCreateSchema.safeParse({ amount: '1', fromWalletId: 1, toWalletId: 2 }).success).toBe(false);
    expect(transferUpdateSchema.safeParse({ fromWalletId: 2, toWalletId: 2 }).success).toBe(false);
    expect(transferUpdateSchema.safeParse({ toWalletId: 2 }).success).toBe(true);
  });

  it('validate loan edits and list filters', () => {
    expect(loanUpdateSchema.safeParse({ date: '2026-09-10', dueDate: '2026-09-01' }).success).toBe(false);
    expect(loanUpdateSchema.parse({ dueDate: null })).toEqual({ dueDate: null });
    expect(settlementListQuerySchema.parse({ year: '2026', month: '9', status: 'open' })).toMatchObject({ year: 2026, month: 9, status: 'open' });
    expect(settlementListQuerySchema.safeParse({ status: 'partially_settled' }).success).toBe(false);
  });
});

describe('wallet totals and archiving', () => {
  it('only an empty wallet can be archived (positive, negative card balance and 0.01 refused)', () => {
    expect(() => assertWalletArchivable('0.00')).not.toThrow();
    expect(() => assertWalletArchivable('0')).not.toThrow();
    for (const b of ['0.01', '-0.01', '1500.00', '-250.00']) {
      expect(() => assertWalletArchivable(b)).toThrow(FinancialRuleError);
    }
  });

  it('total money = every wallet balance (inactive and legacy archived included), exact', () => {
    const w = (balance: string) => ({ balance: { balance } });
    expect(totalWalletsBalance([w('0.10'), w('0.20'), w('-0.05'), w('999999999999.99')])).toBe('1000000000000.24');
    expect(totalWalletsBalance([])).toBe('0.00');
  });

  it('transfer preview moves the exact amount between the two balances', () => {
    expect(balancesAfterTransfer('100.10', '0.00', '100.10')).toEqual({ from: '0.00', to: '100.10' });
    expect(balancesAfterTransfer('5.00', '1.00', '7.25')).toEqual({ from: '-2.25', to: '8.25' });
  });
});
