/**
 * Installment engine: exact amounts (every schedule reconciles to the
 * piastre), each method, rate bases, card-cycle dates, early settlement and
 * statuses (never "paid" because a date passed).
 */
import { describe, expect, it } from 'vitest';
import {
  type CardBillingRules,
  Money,
  allocatePayments,
  amortizedPayment,
  buildSchedule,
  cardFigures,
  installmentDates,
  installmentStatus,
  monthlyRate,
  planPreview,
  settlementQuote,
  spreadEvenly,
} from '../src';

const total = (xs: { amount: string }[]) => Money.sum(xs.map((x) => x.amount)).toString();
const purchaseDays: CardBillingRules = { repaymentMode: 'purchase_days', repaymentDays: 55, purchaseDayCounts: false, statementClosingDay: null, dueRule: null, paymentDueDays: null, paymentDueDay: null };
const statement: CardBillingRules = { repaymentMode: 'statement', repaymentDays: null, purchaseDayCounts: false, statementClosingDay: 20, dueRule: 'days_after_close', paymentDueDays: 15, paymentDueDay: null };

describe('spreading and rounding', () => {
  it('splits evenly; leftover piastres go one each to the last parts', () => {
    expect(spreadEvenly('10000', 3).map(String)).toEqual(['3333.33', '3333.33', '3333.34']);
    expect(spreadEvenly('100', 7).map(String)).toEqual(['14.28', '14.28', '14.28', '14.29', '14.29', '14.29', '14.29']);
    expect(spreadEvenly('0.05', 3).map(String)).toEqual(['0.01', '0.02', '0.02']);
    expect(spreadEvenly('900', 3).map(String)).toEqual(['300.00', '300.00', '300.00']);
  });

  it('every duration reconciles exactly to the total payable', () => {
    for (const count of [1, 3, 6, 9, 12, 18, 24, 36, 7, 120]) {
      for (const method of ['interest_free', 'fixed_charge', 'flat_rate', 'reducing_balance'] as const) {
        const s = buildSchedule({ principal: '12345.67', count, method, rate: '19.75', rateBasis: 'annual_nominal', financeCharge: '987.65', fees: '123.45', feesTiming: 'spread' });
        expect(s.lines).toHaveLength(count);
        expect(total(s.lines)).toBe(s.total);
        expect(Money.sum(s.lines.map((l) => l.principal)).toString()).toBe('12345.67');
        expect(Money.sum(s.lines.map((l) => l.interest)).toString()).toBe(s.totalInterest);
        expect(Money.sum(s.lines.map((l) => l.fees)).toString()).toBe('123.45');
        for (const l of s.lines) expect(Money.of(l.amount).isPositive()).toBe(true);
      }
    }
  });
});

describe('methods', () => {
  it('interest-free: financed ÷ N, no interest', () => {
    const s = buildSchedule({ principal: '10000', count: 3, method: 'interest_free' });
    expect(s.lines.map((l) => l.amount)).toEqual(['3333.33', '3333.33', '3333.34']);
    expect(s).toMatchObject({ totalInterest: '0.00', total: '10000.00', regularAmount: '3333.33', monthlyRate: null });
  });

  it('down payment, fees on the first installment, kept apart from interest', () => {
    const p = planPreview(
      { purchaseAmount: '12000', downPayment: '2000', count: 6, method: 'interest_free', fees: '150', feesTiming: 'first', purchaseDate: '2026-10-10', firstDueDate: '2026-11-10' },
      purchaseDays,
    );
    expect(p).toMatchObject({ purchaseAmount: '12000.00', downPayment: '2000.00', financed: '10000.00', totalInterest: '0.00', totalFees: '150.00', installmentsTotal: '10150.00', totalPayable: '12150.00' });
    expect(p.lines[0]).toMatchObject({ number: 0, kind: 'down_payment', amount: '2000.00', billingDate: '2026-10-10', dueDate: '2026-12-04' });
    expect(p.lines[1]).toMatchObject({ number: 1, principal: '1666.66', interest: '0.00', fees: '150.00', amount: '1816.66' });
    expect(p.lines.slice(2).map((l) => l.amount)).toEqual(['1666.66', '1666.67', '1666.67', '1666.67', '1666.67']);
    expect(total(p.lines)).toBe(p.totalPayable);
    expect(p.regularAmount).toBe('1666.66');
  });

  it('fixed total charge: spread evenly', () => {
    const s = buildSchedule({ principal: '12000', count: 12, method: 'fixed_charge', financeCharge: '1200' });
    expect(new Set(s.lines.map((l) => l.amount))).toEqual(new Set(['1100.00']));
    expect(s.totalInterest).toBe('1200.00');
  });

  it('flat rate: on the original principal; an annual rate is never used as a monthly one', () => {
    const annual = buildSchedule({ principal: '12000', count: 12, method: 'flat_rate', rate: '12', rateBasis: 'annual_nominal' });
    const monthly1 = buildSchedule({ principal: '12000', count: 12, method: 'flat_rate', rate: '1', rateBasis: 'monthly' });
    const monthly12 = buildSchedule({ principal: '12000', count: 12, method: 'flat_rate', rate: '12', rateBasis: 'monthly' });
    expect(annual.totalInterest).toBe('1440.00');
    expect(annual.lines[0]).toMatchObject({ principal: '1000.00', interest: '120.00', amount: '1120.00' });
    expect(monthly1.totalInterest).toBe('1440.00');
    expect(monthly12.totalInterest).toBe('17280.00');
    expect(annual.monthlyRate).toBe('0.01');
  });

  it('reducing balance: standard amortizing payment; the last installment clears the balance', () => {
    const s = buildSchedule({ principal: '10000', count: 12, method: 'reducing_balance', rate: '12', rateBasis: 'annual_nominal' });
    expect(amortizedPayment('10000', monthlyRate('12', 'annual_nominal'), 12).toString()).toBe('888.49');
    expect(s.lines[0]).toMatchObject({ interest: '100.00', principal: '788.49', amount: '888.49' });
    expect(s.lines.slice(0, 11).every((l) => l.amount === '888.49')).toBe(true);
    // Interest falls as the balance falls.
    expect(Number(s.lines[11]!.interest)).toBeLessThan(Number(s.lines[0]!.interest));
    expect(Money.sum(s.lines.map((l) => l.principal)).toString()).toBe('10000.00');
    expect(s.totalInterest).toBe('661.86');
    expect(s.lines[11]!.amount).toBe('888.47');
    // Zero rate = interest-free amounts.
    expect(buildSchedule({ principal: '900', count: 3, method: 'reducing_balance', rate: '0', rateBasis: 'monthly' }).lines.map((l) => l.amount)).toEqual(['300.00', '300.00', '300.00']);
  });

  it('rate bases: monthly, nominal annual ÷ 12, effective annual compounded', () => {
    expect(monthlyRate('1.5', 'monthly').toString()).toBe('0.015');
    expect(monthlyRate('18', 'annual_nominal').toString()).toBe('0.015');
    expect(monthlyRate('12.682503013196972', 'annual_effective').toDecimalPlaces(8).toString()).toBe('0.01');
    const nominal = buildSchedule({ principal: '10000', count: 12, method: 'reducing_balance', rate: '12', rateBasis: 'annual_nominal' });
    const effective = buildSchedule({ principal: '10000', count: 12, method: 'reducing_balance', rate: '12', rateBasis: 'annual_effective' });
    expect(Number(effective.totalInterest)).toBeLessThan(Number(nominal.totalInterest));
  });
});

describe('dates on the card’s cycle', () => {
  it('purchase_days cards: monthly from the first due date (month ends clamped), owed one month before', () => {
    expect(installmentDates('2026-01-05', '2026-01-31', 3, purchaseDays)).toEqual([
      { billingDate: '2026-01-05', dueDate: '2026-01-31' },
      { billingDate: '2026-01-28', dueDate: '2026-02-28' },
      { billingDate: '2026-02-28', dueDate: '2026-03-31' },
    ]);
  });

  it('statement cards: each installment on its own statement, due on that statement’s due date', () => {
    expect(installmentDates('2026-10-10', '2026-11-04', 3, statement)).toEqual([
      { billingDate: '2026-10-20', dueDate: '2026-11-04' },
      { billingDate: '2026-11-20', dueDate: '2026-12-05' },
      { billingDate: '2026-12-20', dueDate: '2027-01-04' },
    ]);
    // A first due date that doesn't match a cycle: the card's real due dates are used, one statement each.
    const odd = installmentDates('2026-10-10', '2026-10-25', 2, statement);
    expect(odd).toEqual([
      { billingDate: '2026-10-20', dueDate: '2026-11-04' },
      { billingDate: '2026-11-20', dueDate: '2026-12-05' },
    ]);
  });
});

describe('early settlement', () => {
  const open = [
    { principal: '1000.00', interest: '50.00', fees: '0.00' },
    { principal: '1000.00', interest: '40.00', fees: '10.00' },
  ];
  it('charge_all keeps future interest; waive_unbilled removes it; accrued interest and fee added', () => {
    expect(settlementQuote(open, 'charge_all')).toMatchObject({ remainingPrincipal: '2000.00', interestKept: '90.00', interestWaived: '0.00', feesKept: '10.00', total: '2100.00', interestChange: '0.00' });
    expect(settlementQuote(open, 'waive_unbilled', '12.50', '25')).toMatchObject({
      interestKept: '0.00',
      interestWaived: '90.00',
      accruedInterest: '12.50',
      settlementFee: '25.00',
      total: '2047.50',
      interestChange: '-77.50',
    });
  });
});

describe('status and figures', () => {
  it('a line is paid only by payments, never by its date', () => {
    expect(installmentStatus({ cancelled: false, billed: true, dueDate: '2026-10-01', paid: '0', remaining: '500' }, '2026-10-20')).toBe('overdue');
    expect(installmentStatus({ cancelled: false, billed: true, dueDate: '2026-11-01', paid: '100', remaining: '400' }, '2026-10-20')).toBe('partial');
    expect(installmentStatus({ cancelled: false, billed: true, dueDate: '2026-11-01', paid: '0', remaining: '500' }, '2026-10-20')).toBe('due');
    expect(installmentStatus({ cancelled: false, billed: false, dueDate: '2026-12-01', paid: '0', remaining: '500' }, '2026-10-20')).toBe('upcoming');
    expect(installmentStatus({ cancelled: false, billed: true, dueDate: '2026-10-01', paid: '500', remaining: '0' }, '2026-10-20')).toBe('paid');
    expect(installmentStatus({ cancelled: true, billed: false, dueDate: '2026-12-01', paid: '0', remaining: '0' }, '2026-10-20')).toBe('cancelled');
  });

  it('future installments: in outstanding, never due now; a "billed" plan releases them from the limit', () => {
    const { items } = allocatePayments(
      [
        { key: 'a', kind: 'installment', dueDate: '2026-11-10', amount: '1000', order: '1', label: '' },
        { key: 'b', kind: 'scheduled', dueDate: '2026-12-10', amount: '1000', order: '2', label: '' },
        { key: 'c', kind: 'scheduled', dueDate: '2027-01-10', amount: '1000', order: '3', label: '' },
      ],
      '0',
      '2026-10-20',
    );
    const full = cardFigures('-3000', '10000', items, '2026-10-20');
    expect(full).toMatchObject({ outstanding: '3000.00', dueTotal: '1000.00', scheduledInstallments: '2000.00', limitUsed: '3000.00', available: '7000.00' });
    const billedOnly = cardFigures('-3000', '10000', items, '2026-10-20', '2000');
    expect(billedOnly).toMatchObject({ outstanding: '3000.00', limitUsed: '1000.00', available: '9000.00', utilizationPercent: '10.00' });
  });
});
