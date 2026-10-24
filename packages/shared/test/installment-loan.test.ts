/**
 * Installment loans (قرض بالتقسيط): schedules from the contract's terms (every
 * frequency, interest method and rounding case), the contract total
 * reconciled on the last installment, payments split fees → interest →
 * principal oldest first, installment states and early settlement.
 * Illustrative amounts.
 */
import { describe, expect, it } from 'vitest';
import { FinancialRuleError, Money } from '../src';
import { type LoanLineState, type LoanTerms, allocateLoanPayment, allocateToInstallment, buildLoanSchedule, loanDueDates, loanInstallmentStatus, loanSettlementQuote, periodicRate } from '../src/engine/installment-loan';

const base: LoanTerms = { principal: '12000', startDate: '2026-01-01', firstDueDate: '2026-02-01', frequency: 'monthly', count: 12, interestMethod: 'none' };
const sum = (xs: string[]) => Money.sum(xs).toString();
const refused = (terms: LoanTerms, field: string) => {
  try {
    buildLoanSchedule(terms);
  } catch (e) {
    expect(e).toBeInstanceOf(FinancialRuleError);
    expect((e as FinancialRuleError).details?.field).toBe(field);
    return;
  }
  throw new Error('expected the terms to be refused');
};

describe('schedule', () => {
  it('interest-free: equal installments, leftover piastres on the last ones, the total is the principal', () => {
    const s = buildLoanSchedule({ ...base, principal: '1000', count: 3 });
    expect(s.lines.map((l) => l.amount)).toEqual(['333.33', '333.33', '333.34']);
    expect(s.total).toBe('1000.00');
    expect(s.totalInterest).toBe('0.00');
  });

  it('a known installment amount gives the count; the last installment is what is left', () => {
    const s = buildLoanSchedule({ ...base, principal: '1000', count: null, installmentAmount: '300' });
    expect(s.count).toBe(4);
    expect(s.lines.map((l) => l.amount)).toEqual(['300.00', '300.00', '300.00', '100.00']);
  });

  it('fixed interest amount: spread evenly and kept apart from the principal', () => {
    const s = buildLoanSchedule({ ...base, interestMethod: 'fixed_amount', interestAmount: '1000' });
    expect(s.lines[0]).toMatchObject({ principal: '1000.00', interest: '83.33', amount: '1083.33' });
    expect(s.lines.slice(8).map((l) => l.interest)).toEqual(['83.34', '83.34', '83.34', '83.34']);
    expect(sum(s.lines.map((l) => l.interest))).toBe('1000.00');
    expect(s.total).toBe('13000.00');
  });

  it('fixed interest from the contract total alone (total − principal − fees)', () => {
    const s = buildLoanSchedule({ ...base, interestMethod: 'fixed_amount', contractTotal: '13500', fees: '300' });
    expect(s.totalInterest).toBe('1200.00');
    expect(s.total).toBe('13500.00');
    expect(s.lines[0]!.fees).toBe('300.00');
  });

  it('flat rate: annual 12% on the original principal for one year = 1,440', () => {
    const s = buildLoanSchedule({ ...base, interestMethod: 'flat_rate', rate: '12', rateBasis: 'annual_nominal' });
    expect(s.totalInterest).toBe('1440.00');
    expect(s.lines.every((l) => l.interest === '120.00' && l.principal === '1000.00')).toBe(true);
    expect(s.periodicRate).toBe('0.01');
  });

  it('reducing balance: fixed payment, interest on what is left, the last installment clears the balance', () => {
    const s = buildLoanSchedule({ ...base, interestMethod: 'reducing_balance', rate: '12', rateBasis: 'annual_nominal' });
    // 12,000 at 1% a month for 12 months: payment 1,066.19.
    expect(s.lines[0]).toMatchObject({ interest: '120.00', principal: '946.19', amount: '1066.19' });
    expect(s.lines[1]!.interest).toBe('110.54');
    expect(sum(s.lines.map((l) => l.principal))).toBe('12000.00');
    expect(Money.of(s.lines[11]!.amount).minus('1066.19').abs().lte('0.05')).toBe(true);
    expect(s.total).toBe(Money.of('12000').plus(s.totalInterest).toString());
  });

  it('reducing balance from the installment amount (the count is what it takes)', () => {
    const s = buildLoanSchedule({ ...base, count: null, installmentAmount: '1066.19', interestMethod: 'reducing_balance', rate: '1', rateBasis: 'per_period' });
    expect(s.count).toBe(12);
    expect(sum(s.lines.map((l) => l.principal))).toBe('12000.00');
  });

  it('a balloon is paid with the last installment; the regular ones repay the rest', () => {
    const s = buildLoanSchedule({ ...base, count: 4, balloon: '6000' });
    expect(s.lines.map((l) => l.principal)).toEqual(['1500.00', '1500.00', '1500.00', '7500.00']);
    const r = buildLoanSchedule({ ...base, count: 12, balloon: '6000', interestMethod: 'reducing_balance', rate: '1', rateBasis: 'per_period' });
    expect(sum(r.lines.map((l) => l.principal))).toBe('12000.00');
    expect(Money.of(r.lines[11]!.principal).gt('6000')).toBe(true);
    // The balance before the last installment is the balloon plus one regular principal part (within rounding).
    expect(Money.of(r.lines[11]!.interest).gt('60')).toBe(true);
  });

  it('fees on the first installment, or spread', () => {
    expect(buildLoanSchedule({ ...base, fees: '120' }).lines[0]!.amount).toBe('1120.00');
    const spread = buildLoanSchedule({ ...base, fees: '100', feesTiming: 'spread' });
    expect(spread.lines[0]!.fees).toBe('8.33');
    expect(sum(spread.lines.map((l) => l.fees))).toBe('100.00');
  });

  it('every frequency gets its own due dates; month ends are clamped', () => {
    expect(loanDueDates('2026-01-31', 3, 'monthly')).toEqual(['2026-01-31', '2026-02-28', '2026-03-31']);
    expect(loanDueDates('2026-01-01', 3, 'weekly')).toEqual(['2026-01-01', '2026-01-08', '2026-01-15']);
    expect(loanDueDates('2026-01-01', 2, 'biweekly')).toEqual(['2026-01-01', '2026-01-15']);
    expect(loanDueDates('2026-01-15', 3, 'quarterly')).toEqual(['2026-01-15', '2026-04-15', '2026-07-15']);
    expect(loanDueDates('2026-01-15', 2, 'semiannually')).toEqual(['2026-01-15', '2026-07-15']);
    expect(loanDueDates('2026-01-15', 2, 'annually')).toEqual(['2026-01-15', '2027-01-15']);
    expect(loanDueDates('2026-01-01', 3, 'custom', 10)).toEqual(['2026-01-01', '2026-01-11', '2026-01-21']);
  });

  it('the periodic rate follows the frequency; annual effective compounds', () => {
    expect(periodicRate('12', 'annual_nominal', 'quarterly').toString()).toBe('0.03');
    expect(periodicRate('2', 'per_period', 'weekly').toString()).toBe('0.02');
    expect(periodicRate('12.6825', 'annual_effective', 'monthly').toDecimalPlaces(6).toString()).toBe('0.01');
  });
});

describe('the contract total', () => {
  it('a rounding difference (≤ a piastre per installment) is reconciled on the last installment’s interest', () => {
    const plain = buildLoanSchedule({ ...base, interestMethod: 'reducing_balance', rate: '12', rateBasis: 'annual_nominal' });
    const contract = Money.of(plain.total).plus('0.07').toString();
    const s = buildLoanSchedule({ ...base, interestMethod: 'reducing_balance', rate: '12', rateBasis: 'annual_nominal', contractTotal: contract });
    expect(s.total).toBe(contract);
    expect(s.reconciled).toBe('0.07');
    expect(Money.of(s.lines[11]!.interest).minus(plain.lines[11]!.interest).toString()).toBe('0.07');
  });

  it('a larger difference is refused with both figures: the terms don’t describe the contract', () => {
    refused({ ...base, interestMethod: 'flat_rate', rate: '12', rateBasis: 'annual_nominal', contractTotal: '14000' }, 'contractTotal');
    refused({ ...base, contractTotal: '12000.05' }, 'contractTotal');
  });
});

describe('missing or unreliable terms are asked for, never assumed', () => {
  it.each([
    [{ interestMethod: 'flat_rate' }, 'rate'],
    [{ interestMethod: 'reducing_balance', rate: '12' }, 'rateBasis'],
    [{ interestMethod: 'fixed_amount' }, 'interestAmount'],
    [{ count: null }, 'count'],
    [{ count: null, installmentAmount: '1000', interestMethod: 'flat_rate', rate: '12', rateBasis: 'annual_nominal' }, 'count'],
    [{ frequency: 'custom', intervalDays: 10, interestMethod: 'flat_rate', rate: '12', rateBasis: 'annual_nominal' }, 'rateBasis'],
    [{ frequency: 'custom' }, 'intervalDays'],
    [{ firstDueDate: '2025-12-01' }, 'firstDueDate'],
    [{ balloon: '12000' }, 'balloon'],
    [{ count: null, installmentAmount: '100', interestMethod: 'reducing_balance', rate: '1', rateBasis: 'per_period' }, 'installmentAmount'],
  ] as [Partial<LoanTerms>, string][])('%o → %s', (patch, field) => refused({ ...base, ...patch }, field));
});

const linesOf = (terms: LoanTerms): LoanLineState[] =>
  buildLoanSchedule(terms).lines.map((l) => ({ ...l, id: l.number * 10, principalPaid: '0', interestPaid: '0', feesPaid: '0' }));
const apply = (lines: LoanLineState[], amount: string) => {
  const split = allocateLoanPayment(lines, amount);
  for (const a of split.allocations) {
    const l = lines.find((x) => x.id === a.installmentId)!;
    l.principalPaid = Money.of(l.principalPaid).plus(a.principal).toString();
    l.interestPaid = Money.of(l.interestPaid).plus(a.interest).toString();
    l.feesPaid = Money.of(l.feesPaid).plus(a.fees).toString();
  }
  return split;
};

describe('payments', () => {
  const terms: LoanTerms = { ...base, count: 3, principal: '3000', interestMethod: 'fixed_amount', interestAmount: '300', fees: '60' };

  it('a partial payment covers fees, then interest, then principal of the oldest installment', () => {
    const lines = linesOf(terms);
    const split = apply(lines, '500');
    expect(split).toMatchObject({ fees: '60.00', interest: '100.00', principal: '340.00' });
    expect(split.allocations.map((a) => a.number)).toEqual([1]);
    expect(loanInstallmentStatus(lines[0]!, '2026-01-15')).toBe('partial');
  });

  it('an early payment beyond the installment due goes on to the next ones', () => {
    const lines = linesOf(terms);
    const split = apply(lines, '2000');
    expect(split.allocations.map((a) => a.number)).toEqual([1, 2]);
    expect(loanInstallmentStatus(lines[0]!, '2026-01-15')).toBe('paid');
    expect(loanInstallmentStatus(lines[1]!, '2026-01-15')).toBe('partial');
  });

  it('the full contract pays everything; more than what is owed is refused', () => {
    const lines = linesOf(terms);
    expect(() => allocateLoanPayment(lines, '3360.01')).toThrow(FinancialRuleError);
    const split = apply(lines, '3360');
    expect(split).toMatchObject({ principal: '3000.00', interest: '300.00', fees: '60.00' });
    expect(lines.every((l) => loanInstallmentStatus(l, '2026-12-31') === 'paid')).toBe(true);
    expect(() => allocateLoanPayment(lines, '1')).toThrow(/بالكامل|fully/);
  });

  it('a chosen installment: fees → interest → principal, or the given split within what each part still owes', () => {
    const lines = linesOf(terms);
    expect(allocateToInstallment(lines[1]!, '150')).toMatchObject({ fees: '0.00', interest: '100.00', principal: '50.00', allocations: [{ number: 2 }] });
    expect(allocateToInstallment(lines[1]!, '400', { principal: '300', interest: '100', fees: '0' })).toMatchObject({ principal: '300.00', interest: '100.00' });
    expect(() => allocateToInstallment(lines[1]!, '200', { principal: '50', interest: '150', fees: '0' })).toThrow(FinancialRuleError);
    expect(() => allocateToInstallment(lines[1]!, '400', { principal: '300', interest: '50', fees: '0' })).toThrow(FinancialRuleError);
    expect(() => allocateToInstallment(lines[1]!, '1100.01')).toThrow(FinancialRuleError);
    apply(lines, '3360');
    expect(() => allocateToInstallment(lines[1]!, '1')).toThrow(FinancialRuleError);
  });

  it('installment states: upcoming, due today, overdue once the date passed unpaid', () => {
    const lines = linesOf(terms);
    expect(loanInstallmentStatus(lines[0]!, '2026-01-20')).toBe('upcoming');
    expect(loanInstallmentStatus(lines[0]!, '2026-02-01')).toBe('due');
    expect(loanInstallmentStatus(lines[0]!, '2026-02-02')).toBe('overdue');
  });

  it('early settlement: everything owed, or without the interest of installments not due yet', () => {
    const lines = linesOf(terms);
    apply(lines, '1120'); // the first installment
    expect(loanSettlementQuote(lines, '2026-02-10', false)).toEqual({ total: '2240.00', waivedInterest: '0.00' });
    expect(loanSettlementQuote(lines, '2026-02-10', true)).toEqual({ total: '2040.00', waivedInterest: '200.00' });
  });
});
