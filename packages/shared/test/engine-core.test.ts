import { describe, expect, it } from 'vitest';
import {
  FinancialRuleError,
  WALLET_MOVEMENT_KINDS,
  applyDebtRepayment,
  applyLoanRepayment,
  buildAnnualReport,
  buildMonthlySummary,
  compareIncomeToPlan,
  computeWalletBalance,
  computeWalletBalanceFromMovements,
  expensesByCategory,
  incomeBySource,
  isCountedAsExpense,
  isCountedAsIncome,
  summarizeCashflow,
  summarizeDebt,
  summarizeLoan,
  totalExpenses,
  totalIncome,
  totalOutstanding,
} from '../src';

describe('income calculations', () => {
  it('totals income exactly', () => {
    expect(totalIncome([{ amount: '15000.50' }, { amount: '2500.25' }, { amount: '0.25' }])).toBe('17501.00');
    expect(totalIncome([])).toBe('0.00');
  });

  it('groups income by source', () => {
    const grouped = incomeBySource([
      { incomeSourceId: 1, amount: '10000.00' },
      { incomeSourceId: 2, amount: '1500.10' },
      { incomeSourceId: 1, amount: '2000.20' },
    ]);
    expect(grouped.get(1)).toBe('12000.20');
    expect(grouped.get(2)).toBe('1500.10');
  });

  it('compares actual income to plan', () => {
    expect(compareIncomeToPlan('20000.00', '15000.00')).toEqual({
      planned: '20000.00',
      actual: '15000.00',
      difference: '-5000.00',
      achievedPercent: '75.00',
    });
    expect(compareIncomeToPlan('0', '100').achievedPercent).toBeNull();
  });
});

describe('expense calculations', () => {
  it('totals and groups expenses by category', () => {
    const items = [
      { categoryId: 3, amount: '120.75' },
      { categoryId: 4, amount: '80.10' },
      { categoryId: 3, amount: '0.25' },
    ];
    expect(totalExpenses(items)).toBe('201.10');
    expect(expensesByCategory(items).get(3)).toBe('121.00');
  });
});

describe('cashflow classification', () => {
  it('counts only income as income and only expense (and its refund, which gives it back) as expense', () => {
    const income = WALLET_MOVEMENT_KINDS.filter(isCountedAsIncome);
    const expense = WALLET_MOVEMENT_KINDS.filter(isCountedAsExpense);
    expect(income).toEqual(['income']);
    // A refund (P1·S10) is spending given back: it lowers the expense total, never adds to income.
    expect(expense).toEqual(['expense', 'expense_refund']);
    for (const k of ['transfer_in', 'transfer_out', 'loan_given', 'loan_repayment_received', 'debt_received', 'debt_repayment', 'gold_purchase', 'certificate_purchase'] as const) {
      expect(isCountedAsIncome(k)).toBe(false);
      expect(isCountedAsExpense(k)).toBe(false);
    }
  });

  it('summarises net and savings rate', () => {
    expect(summarizeCashflow('20000.00', '15000.00')).toEqual({
      totalIncome: '20000.00',
      totalExpenses: '15000.00',
      net: '5000.00',
      savingsRatePercent: '25.00',
    });
    expect(summarizeCashflow('0', '100').savingsRatePercent).toBeNull();
    expect(summarizeCashflow('1000', '1500').net).toBe('-500.00');
  });
});

describe('wallet balance', () => {
  it('applies the full balance formula', () => {
    const result = computeWalletBalance('1000.00', {
      income: '5000.00',
      expense: '1200.50',
      transfer_in: '300.00',
      transfer_out: '450.25',
      loan_given: '500.00',
      loan_repayment_received: '200.00',
      debt_received: '1000.00',
      debt_repayment: '250.00',
      gold_purchase: '2000.00',
      gold_sale: '100.00',
      certificate_purchase: '1000.00',
      certificate_redemption: '0',
    });
    // 1000 + 5000 − 1200.50 + 300 − 450.25 − 500 + 200 + 1000 − 250 − 2000 + 100 − 1000
    expect(result.balance).toBe('2199.25');
    expect(result.totalInflow).toBe('6600.00');
    expect(result.totalOutflow).toBe('5400.75');
  });

  it('equals the opening balance when there are no movements', () => {
    expect(computeWalletBalance('250.40', {}).balance).toBe('250.40');
    expect(computeWalletBalance('-100.00', {}).balance).toBe('-100.00');
  });

  it('transfers move money between wallets without changing the total', () => {
    const a = computeWalletBalanceFromMovements('1000.00', [{ kind: 'transfer_out', amount: '333.33' }]);
    const b = computeWalletBalanceFromMovements('0.00', [{ kind: 'transfer_in', amount: '333.33' }]);
    expect(a.balance).toBe('666.67');
    expect(b.balance).toBe('333.33');
    expect(computeWalletBalance(a.balance, {}).balance).not.toBe(b.balance);
  });

  it('aggregates raw movements exactly', () => {
    const r = computeWalletBalanceFromMovements('0', [
      { kind: 'income', amount: '100.10' },
      { kind: 'income', amount: '200.20' },
      { kind: 'expense', amount: '0.30' },
    ]);
    expect(r.totals.income).toBe('300.30');
    expect(r.balance).toBe('300.00');
  });

  it('rejects negative movement magnitudes', () => {
    expect(() => computeWalletBalance('0', { income: '-5.00' })).toThrow(RangeError);
  });
});

describe('loans given (receivables)', () => {
  it('tracks remaining and status', () => {
    expect(summarizeLoan('1000.00', [])).toMatchObject({ remaining: '1000.00', status: 'open' });
    expect(summarizeLoan('1000.00', ['250.00', '249.99'])).toMatchObject({
      settled: '499.99',
      remaining: '500.01',
      settledPercent: '50.00',
      status: 'open',
    });
    expect(summarizeLoan('1000.00', ['1000.00'])).toMatchObject({ remaining: '0.00', status: 'settled' });
  });

  it('accepts a repayment up to the remaining amount', () => {
    expect(applyLoanRepayment('1000.00', '400.00', '600.00')).toMatchObject({ status: 'settled', remaining: '0.00' });
  });

  it('rejects repayments beyond the remaining amount', () => {
    try {
      applyLoanRepayment('1000.00', '400.00', '600.01');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(FinancialRuleError);
      expect((e as FinancialRuleError).code).toBe('OVERPAYMENT');
    }
  });

  it('rejects repayments on settled loans', () => {
    expect(() => applyLoanRepayment('100.00', '100.00', '1.00')).toThrow(/بالكامل/);
  });

  it('totals outstanding receivables', () => {
    expect(
      totalOutstanding([
        { principal: '1000.00', settled: '250.00' },
        { principal: '500.50', settled: '0' },
      ]),
    ).toBe('1250.50');
  });
});

describe('debts received (liabilities)', () => {
  it('tracks remaining liability', () => {
    expect(summarizeDebt('3000.00', ['1000.00'])).toMatchObject({ remaining: '2000.00', status: 'open' });
  });

  it('rejects overpayment', () => {
    expect(() => applyDebtRepayment('3000.00', '2500.00', '500.01')).toThrow(FinancialRuleError);
    expect(applyDebtRepayment('3000.00', '2500.00', '500.00').status).toBe('settled');
  });

  it('rejects zero or negative repayments', () => {
    expect(() => applyDebtRepayment('3000.00', '0', '0')).toThrow(FinancialRuleError);
  });
});

describe('monthly dashboard aggregation', () => {
  it('combines period totals, budgets and positions', () => {
    const summary = buildMonthlySummary({
      period: { year: 2026, month: 10 },
      incomeBySource: [{ id: 1, name: 'راتب', amount: '20000.00' }],
      expensesByCategory: [
        { id: 2, name: 'مواصلات', amount: '1000.00' },
        { id: 1, name: 'طعام', amount: '3000.00' },
      ],
      budgets: [{ categoryId: 1, amount: '2500.00' }],
      walletBalances: [
        { walletId: 1, name: 'كاش', balance: '1500.50' },
        { walletId: 2, name: 'البنك', balance: '10000.00' },
      ],
      outstandingLoans: '2000.00',
      outstandingDebts: '500.00',
    });
    expect(summary.label).toBe('أكتوبر 2026');
    expect(summary.range).toEqual({ start: '2026-10-01', end: '2026-10-31' });
    expect(summary.cashflow).toEqual({
      totalIncome: '20000.00',
      totalExpenses: '4000.00',
      net: '16000.00',
      savingsRatePercent: '80.00',
    });
    expect(summary.expensesByCategory.map((e) => [e.name, e.sharePercent])).toEqual([
      ['طعام', '75.00'],
      ['مواصلات', '25.00'],
    ]);
    expect(summary.budget.lines.find((l) => l.categoryId === 1)?.status).toBe('over_budget');
    expect(summary.obligations).toMatchObject({ total: '0.00', items: [] });
    expect(summary.position).toEqual({
      cash: '11500.50',
      receivables: '2000.00',
      liabilities: '500.00',
      netPosition: '13000.50',
    });
  });
});

describe('annual report', () => {
  it('fills all 12 months and averages active months', () => {
    const report = buildAnnualReport(2026, [
      { month: 1, totalIncome: '10000.00', totalExpenses: '8000.00' },
      { month: 3, totalIncome: '10000.01', totalExpenses: '0' },
    ]);
    expect(report.months).toHaveLength(12);
    expect(report.months[1]).toMatchObject({ month: 2, label: 'فبراير', totalIncome: '0.00' });
    expect(report.totals).toMatchObject({ totalIncome: '20000.01', totalExpenses: '8000.00', net: '12000.01' });
    expect(report.activeMonths).toBe(2);
    expect(report.averageMonthlyIncome).toBe('10000.01'); // 20000.01 / 2 = 10000.005 -> half-up
  });

  it('returns null averages for an empty year', () => {
    const report = buildAnnualReport(2026, []);
    expect(report.averageMonthlyIncome).toBeNull();
    expect(report.totals.net).toBe('0.00');
  });
});
