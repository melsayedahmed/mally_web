import { describe, expect, it } from 'vitest';
import {
  FinancialRuleError,
  assertAssociationPaymentAllowed,
  assertAssociationPayoutAllowed,
  associationPayoutSummary,
  associationEndDate,
  associationPaid,
  associationStatus,
  associationTotal,
  budgetTotals,
  buildMonthlyBudget,
  evaluateBudget,
  installmentDueDate,
  installmentNumberInPeriod,
  installmentPaymentState,
  installmentsBehind,
  monthlyObligation,
  monthlyObligations,
  summarizeAssociation,
} from '../src';

const terms = { installmentAmount: '1500.00', installmentsCount: 10, startDate: '2026-01-31' };

describe('associations', () => {
  it('total amount = monthly installment × number of installments', () => {
    expect(associationTotal(terms)).toBe('15000.00');
    expect(associationTotal({ ...terms, installmentAmount: '333.33', installmentsCount: 3 })).toBe('999.99');
  });

  it('paid amount = current installment number × monthly installment', () => {
    expect(associationPaid(terms, 0)).toBe('0.00');
    expect(associationPaid(terms, 4)).toBe('6000.00');
    expect(associationPaid(terms, 10)).toBe('15000.00');
    expect(() => associationPaid(terms, 11)).toThrow(RangeError);
  });

  it('remaining = total − paid', () => {
    const s = summarizeAssociation(terms, 4);
    expect(s).toMatchObject({ totalAmount: '15000.00', paidAmount: '6000.00', remainingAmount: '9000.00', remainingInstallments: 6, progressPercent: '40.00' });
  });

  it('end date = EDATE(start, installments − 1), clamping month ends like Excel', () => {
    expect(associationEndDate('2026-01-15', 12)).toBe('2026-12-15');
    expect(associationEndDate('2026-01-31', 10)).toBe('2026-10-31');
    expect(associationEndDate('2026-01-31', 2)).toBe('2026-02-28');
    expect(associationEndDate('2023-12-31', 3)).toBe('2024-02-29');
    expect(associationEndDate('2026-05-10', 1)).toBe('2026-05-10');
    expect(installmentDueDate(terms, 2)).toBe('2026-02-28');
    expect(installmentDueDate(terms, 3)).toBe('2026-03-31'); // from the start date, not cumulative
  });

  it('is active until every installment is paid, then finished', () => {
    expect(associationStatus(terms, 0)).toBe('active');
    expect(associationStatus(terms, 9)).toBe('active');
    expect(associationStatus(terms, 10)).toBe('completed');
    expect(summarizeAssociation(terms, 10)).toMatchObject({ status: 'completed', remainingAmount: '0.00', nextInstallment: null });
    expect(summarizeAssociation(terms, 3).nextInstallment).toEqual({
      number: 4,
      dueDate: '2026-04-30',
      amount: '1500.00',
      paidAmount: '0.00',
      remainingAmount: '1500.00',
      status: 'unpaid',
    });
  });

  it('contributes one whole installment per month as a monthly obligation', () => {
    const a = { ...terms, id: 1, name: 'جمعية', currentInstallment: 3 };
    expect(installmentNumberInPeriod(a, { year: 2025, month: 12 })).toBeNull();
    expect(installmentNumberInPeriod(a, { year: 2026, month: 1 })).toBe(1);
    expect(installmentNumberInPeriod(a, { year: 2026, month: 10 })).toBe(10);
    expect(installmentNumberInPeriod(a, { year: 2026, month: 11 })).toBeNull();
    expect(monthlyObligation(a, { year: 2026, month: 3 })).toEqual({
      associationId: 1,
      name: 'جمعية',
      installmentNumber: 3,
      dueDate: '2026-03-31',
      amount: '1500.00',
      paid: true,
      status: 'paid',
      paidAmount: '1500.00',
      remainingAmount: '0.00',
    });
    expect(monthlyObligation(a, { year: 2026, month: 4 })?.paid).toBe(false);

    const all = monthlyObligations(
      [
        a,
        { id: 2, name: 'جمعية العيلة', installmentAmount: '500.50', installmentsCount: 5, startDate: '2026-04-01', currentInstallment: 0 },
        { id: 3, name: 'قديمة', installmentAmount: '999.00', installmentsCount: 2, startDate: '2025-01-01', currentInstallment: 2 },
      ],
      { year: 2026, month: 4 },
    );
    expect(all.items.map((i) => [i.associationId, i.amount, i.paid])).toEqual([
      [1, '1500.00', false],
      [2, '500.50', false],
    ]);
    expect(all).toMatchObject({ total: '2000.50', paid: '0.00', unpaid: '2000.50' });
  });

  it('counts installments that are due but unpaid', () => {
    expect(installmentsBehind(terms, 2, '2026-04-30')).toBe(2);
    expect(installmentsBehind(terms, 2, '2026-04-29')).toBe(1);
    expect(installmentsBehind(terms, 5, '2026-04-30')).toBe(0);
  });

  it('accepts the whole installment or part of it — never more than what is left of it, never more installments than agreed', () => {
    expect(() => assertAssociationPaymentAllowed(terms, 0, '1500.00')).not.toThrow();
    expect(() => assertAssociationPaymentAllowed(terms, 0, '1499.99')).not.toThrow(); // a partial payment
    expect(() => assertAssociationPaymentAllowed(terms, 0, '1500.01')).toThrow(FinancialRuleError);
    expect(() => assertAssociationPaymentAllowed(terms, 0, '0')).toThrow(FinancialRuleError);
    expect(() => assertAssociationPaymentAllowed(terms, 0, '-1')).toThrow(FinancialRuleError);
    // 500 already paid towards the next installment: at most the 1,000 left.
    expect(() => assertAssociationPaymentAllowed(terms, 3, '1000.00', '500.00')).not.toThrow();
    expect(() => assertAssociationPaymentAllowed(terms, 3, '1000.01', '500.00')).toThrow(FinancialRuleError);
    expect(() => assertAssociationPaymentAllowed(terms, 10, '1500.00')).toThrow(FinancialRuleError);
  });
});

describe('partial installment payments', () => {
  it('an installment is unpaid, partly paid or paid from what its payments add up to', () => {
    expect(installmentPaymentState('2000.00', '0')).toEqual({ amount: '2000.00', paidAmount: '0.00', remainingAmount: '2000.00', status: 'unpaid' });
    expect(installmentPaymentState('2000.00', '500')).toEqual({ amount: '2000.00', paidAmount: '500.00', remainingAmount: '1500.00', status: 'partial' });
    expect(installmentPaymentState('2000.00', '1999.99')).toMatchObject({ remainingAmount: '0.01', status: 'partial' });
    expect(installmentPaymentState('2000.00', '2000')).toEqual({ amount: '2000.00', paidAmount: '2000.00', remainingAmount: '0.00', status: 'paid' });
  });

  it('the summary adds what was paid towards the open installment, without counting it as an installment', () => {
    const s = summarizeAssociation(terms, 3, '600.00');
    expect(s).toMatchObject({ currentInstallment: 3, paidAmount: '5100.00', remainingAmount: '9900.00', remainingInstallments: 7, progressPercent: '34.00', status: 'active' });
    expect(s.nextInstallment).toMatchObject({ number: 4, paidAmount: '600.00', remainingAmount: '900.00', status: 'partial' });
    expect(installmentsBehind(terms, 3, '2026-04-30')).toBe(1); // installment 4 is still owed
    // Nothing can be partly paid once every installment is paid, nor a whole installment or more.
    expect(() => summarizeAssociation(terms, 10, '1.00')).toThrow(RangeError);
    expect(() => summarizeAssociation(terms, 3, '1500.00')).toThrow(RangeError);
    expect(() => summarizeAssociation(terms, 3, '-1')).toThrow(RangeError);
  });

  it("the month's obligations: a partly paid installment counts what was paid and what is left, and is not paid", () => {
    const a = { ...terms, id: 1, name: 'جمعية', currentInstallment: 3, openPaid: '600.00' };
    expect(monthlyObligation(a, { year: 2026, month: 4 })).toMatchObject({ installmentNumber: 4, amount: '1500.00', paid: false, status: 'partial', paidAmount: '600.00', remainingAmount: '900.00' });
    expect(monthlyObligation(a, { year: 2026, month: 5 })).toMatchObject({ status: 'unpaid', paidAmount: '0.00', remainingAmount: '1500.00' });
    const all = monthlyObligations([a, { id: 2, name: 'ب', installmentAmount: '500.00', installmentsCount: 5, startDate: '2026-04-01', currentInstallment: 1 }], { year: 2026, month: 4 });
    expect(all).toMatchObject({ total: '2000.00', paid: '1100.00', unpaid: '900.00' });
  });
});

describe('budget usage and warning status', () => {
  it('50% → normal', () => {
    expect(evaluateBudget('1000.00', '500.00')).toEqual({
      budget: '1000.00',
      actual: '500.00',
      remaining: '500.00',
      usagePercent: '50.00',
      status: 'normal',
    });
  });

  it('just under 80% → normal; exactly 80% → near limit', () => {
    expect(evaluateBudget('1000.00', '799.99').status).toBe('normal');
    expect(evaluateBudget('1000.00', '800.00')).toMatchObject({ usagePercent: '80.00', status: 'near_limit' });
  });

  it('99.99% → near limit', () => {
    expect(evaluateBudget('10000.00', '9999.00')).toMatchObject({ usagePercent: '99.99', status: 'near_limit' });
  });

  it('exactly 100% → near limit', () => {
    expect(evaluateBudget('1000.00', '1000.00')).toMatchObject({ usagePercent: '100.00', remaining: '0.00', status: 'near_limit' });
  });

  it('greater than 100% → over budget, decided on the exact ratio', () => {
    expect(evaluateBudget('1000.00', '1000.01')).toMatchObject({ status: 'over_budget', remaining: '-0.01' });
    // 100.0004% rounds to "100.00" for display but is still over budget.
    expect(evaluateBudget('25000.00', '25000.01')).toMatchObject({ usagePercent: '100.00', status: 'over_budget' });
    expect(evaluateBudget('1000.00', '2500.00')).toMatchObject({ usagePercent: '250.00', status: 'over_budget' });
  });

  it('budget = 0 → usage is null (no division by zero)', () => {
    expect(evaluateBudget('0.00', '0.00')).toEqual({ budget: '0.00', actual: '0.00', remaining: '0.00', usagePercent: null, status: 'normal' });
    expect(evaluateBudget('0', '50.00')).toMatchObject({ usagePercent: null, remaining: '-50.00', status: 'over_budget' });
  });

  it('no budget → unbudgeted', () => {
    expect(evaluateBudget(null, '50.00')).toEqual({ budget: null, actual: '50.00', remaining: null, usagePercent: null, status: 'unbudgeted' });
  });

  it('totals: budget, actual, remaining, overall usage and over-budget count', () => {
    const t = budgetTotals([
      evaluateBudget('1000.00', '500.00'),
      evaluateBudget('500.00', '600.00'),
      evaluateBudget('200.00', '180.00'),
      evaluateBudget('0.00', '10.00'),
      evaluateBudget(null, '75.25'),
    ]);
    expect(t).toEqual({
      totalBudget: '1700.00',
      totalActual: '1290.00',
      totalRemaining: '410.00',
      overallUsagePercent: '75.88',
      overallStatus: 'normal',
      budgetedCount: 4,
      overBudgetCount: 2,
      nearLimitCount: 1,
      unbudgetedActual: '75.25',
    });
    expect(budgetTotals([evaluateBudget('0', '0')]).overallUsagePercent).toBeNull();
    expect(budgetTotals([])).toMatchObject({ totalBudget: '0.00', overallUsagePercent: null, overallStatus: 'unbudgeted' });
  });

  it('builds the monthly budget screen from category budgets and actuals', () => {
    const b = buildMonthlyBudget({ year: 2026, month: 9 }, [
      { id: 1, name: 'أكل', color: '#000000', status: 'active', monthlyBudget: '3000', periodBudget: null, actual: '2400.00', count: 12 },
      { id: 2, name: 'بنزين', color: '#000000', status: 'active', monthlyBudget: '1000', periodBudget: '1500', actual: '1600.00', count: 4 },
      { id: 3, name: 'شرب', color: '#000000', status: 'active', monthlyBudget: null, periodBudget: null, actual: '0.00', count: 0 },
      { id: 4, name: 'قديم', color: '#000000', status: 'archived', monthlyBudget: '100', periodBudget: null, actual: '0.00', count: 0 },
      { id: 5, name: 'موقوف', color: '#000000', status: 'inactive', monthlyBudget: '100', periodBudget: null, actual: '20.00', count: 1 },
    ]);
    expect(b.label).toBe('سبتمبر 2026');
    expect(b.lines.map((l) => [l.name, l.budget, l.budgetSource, l.usagePercent, l.status])).toEqual([
      ['أكل', '3000.00', 'default', '80.00', 'near_limit'],
      ['بنزين', '1500.00', 'month', '106.67', 'over_budget'],
      ['شرب', null, null, null, 'unbudgeted'],
      ['موقوف', null, null, null, 'unbudgeted'],
    ]);
    expect(b.totals).toMatchObject({ totalBudget: '4500.00', totalActual: '4000.00', totalRemaining: '500.00', overBudgetCount: 1, unbudgetedActual: '20.00' });
  });
});

describe('association payouts (استلام الجمعية)', () => {
  const t = { installmentAmount: '3000', installmentsCount: 20, startDate: '2025-12-01' };

  it('received = Σ payouts; still to receive = installment × count − received', () => {
    expect(associationPayoutSummary(t, [])).toEqual({ receivedAmount: '0.00', remainingToReceive: '60000.00' });
    expect(associationPayoutSummary(t, ['40000', '20000'])).toEqual({ receivedAmount: '60000.00', remainingToReceive: '0.00' });
  });

  it('never more than the total contributions, never zero', () => {
    expect(() => assertAssociationPayoutAllowed(t, '0', '60000')).not.toThrow();
    expect(() => assertAssociationPayoutAllowed(t, '40000', '20000.01')).toThrow(FinancialRuleError);
    expect(() => assertAssociationPayoutAllowed(t, '0', '0')).toThrow(FinancialRuleError);
  });
});
