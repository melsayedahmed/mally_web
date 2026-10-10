import { describe, expect, it } from 'vitest';
import {
  type CardObligationInput,
  allocatePayments,
  cardFigures,
  creditCardCreateSchema,
  minimumPayment,
  nextStatementCycle,
  purchaseDueDate,
  statementCycleFor,
  statementDueDate,
  utilizationPercent,
  utilizationThresholdReached,
} from '../src';

describe('purchase-based due dates', () => {
  it('55 days after Oct 10: Dec 4 when the next day is day one, Dec 3 when the purchase day counts', () => {
    expect(purchaseDueDate('2026-10-10', 55, false)).toBe('2026-12-04');
    expect(purchaseDueDate('2026-10-10', 55, true)).toBe('2026-12-03');
    expect(purchaseDueDate('2026-10-10', 1, true)).toBe('2026-10-10');
  });

  it('crosses month and year ends and leap days', () => {
    expect(purchaseDueDate('2026-12-15', 30, false)).toBe('2027-01-14');
    expect(purchaseDueDate('2028-02-01', 28, false)).toBe('2028-02-29');
    expect(purchaseDueDate('2027-02-01', 28, false)).toBe('2027-03-01');
    expect(() => purchaseDueDate('2026-10-10', 0, false)).toThrow();
  });
});

describe('statement cycles', () => {
  it('a purchase on or before the closing day belongs to that month’s statement, after it to the next', () => {
    expect(statementCycleFor('2026-09-05', 20)).toEqual({ start: '2026-08-21', end: '2026-09-20' });
    expect(statementCycleFor('2026-09-20', 20)).toEqual({ start: '2026-08-21', end: '2026-09-20' });
    expect(statementCycleFor('2026-09-21', 20)).toEqual({ start: '2026-09-21', end: '2026-10-20' });
    expect(statementCycleFor('2026-12-25', 20)).toEqual({ start: '2026-12-21', end: '2027-01-20' });
  });

  it('a closing day the month lacks is its last day — 30/31-day months, February, leap years', () => {
    expect(statementCycleFor('2026-02-10', 31)).toEqual({ start: '2026-02-01', end: '2026-02-28' });
    expect(statementCycleFor('2028-02-10', 30)).toEqual({ start: '2028-01-31', end: '2028-02-29' });
    expect(statementCycleFor('2026-04-30', 31)).toEqual({ start: '2026-04-01', end: '2026-04-30' });
    expect(nextStatementCycle({ start: '2026-02-01', end: '2026-02-28' }, 31)).toEqual({ start: '2026-03-01', end: '2026-03-31' });
  });

  it('due date: N days after closing, or the first fixed day after closing', () => {
    expect(statementDueDate('2026-09-20', 'days_after_close', 15, null)).toBe('2026-10-05');
    expect(statementDueDate('2026-09-20', 'fixed_day', null, 25)).toBe('2026-09-25');
    expect(statementDueDate('2026-09-20', 'fixed_day', null, 10)).toBe('2026-10-10');
    expect(statementDueDate('2026-01-31', 'fixed_day', null, 30)).toBe('2026-02-28');
  });
});

describe('amounts', () => {
  it('minimum payment: fixed (never above the balance), percentage, or none', () => {
    expect(minimumPayment('5000', 'fixed', '500')).toBe('500.00');
    expect(minimumPayment('300', 'fixed', '500')).toBe('300.00');
    expect(minimumPayment('3333.33', 'percent', '5')).toBe('166.67');
    expect(minimumPayment('5000', 'none', null)).toBeNull();
    expect(minimumPayment('0', 'fixed', '500')).toBe('0.00');
  });

  it('utilization = outstanding ÷ limit × 100, decimal-safe; null for no limit', () => {
    expect(utilizationPercent('10000', '30000')).toBe('33.33');
    expect(utilizationPercent('0.10', '0.30')).toBe('33.33');
    expect(utilizationPercent('100', '0')).toBeNull();
    expect(utilizationThresholdReached('86.00', [70, 85, 95])).toBe(85);
    expect(utilizationThresholdReached('69.99', [70, 85, 95])).toBeNull();
  });
});

describe('allocation and figures', () => {
  const ob = (key: string, dueDate: string, amount: string, kind: CardObligationInput['kind'] = 'statement'): CardObligationInput => ({ key, kind, dueDate, amount, order: key, label: key });

  it('payments go to the oldest due date first; partial, paid and overdue states', () => {
    const { items, creditBalance } = allocatePayments([ob('b', '2026-11-04', '1000'), ob('a', '2026-10-05', '3000')], '3500', '2026-10-25');
    expect(items.map((i) => [i.key, i.paid, i.remaining, i.status])).toEqual([
      ['a', '3000.00', '0.00', 'paid'],
      ['b', '500.00', '500.00', 'partial'],
    ]);
    expect(creditBalance).toBe('0.00');
    const late = allocatePayments([ob('a', '2026-10-05', '3000')], '1000', '2026-10-25');
    expect(late.items[0]).toMatchObject({ status: 'overdue', remaining: '2000.00', daysUntil: -20 });
    expect(allocatePayments([ob('a', '2026-10-05', '100')], '150', '2026-10-01').creditBalance).toBe('50.00');
  });

  it('outstanding, available, overdue, due soon and unbilled are distinct figures', () => {
    const { items } = allocatePayments(
      [ob('old', '2026-10-05', '3000'), ob('soon', '2026-10-28', '1000'), ob('later', '2026-11-20', '400', 'unbilled')],
      '1000',
      '2026-10-25',
    );
    const f = cardFigures('-3400', '10000', items, '2026-10-25');
    expect(f).toMatchObject({
      outstanding: '3400.00',
      available: '6600.00',
      utilizationPercent: '34.00',
      overdue: '2000.00',
      dueSoon: '1000.00',
      dueTotal: '3000.00',
      unbilled: '400.00',
      nextDue: { date: '2026-10-28', amount: '1000.00' },
      status: 'overdue',
    });
    expect(cardFigures('-12000', '10000', [], '2026-10-25')).toMatchObject({ available: '0.00', overLimit: '2000.00', utilizationPercent: '120.00' });
    expect(cardFigures('250', '10000', [], '2026-10-25')).toMatchObject({ outstanding: '0.00', creditBalance: '250.00', status: 'clear' });
  });
});

describe('settings validation', () => {
  const base = { name: 'بطاقة', creditLimit: '30000', openingDate: '2026-01-01' };
  it('each mode needs its own rules and drops the other mode’s; no full card numbers', () => {
    const a = creditCardCreateSchema.parse({ ...base, repaymentMode: 'purchase_days', repaymentDays: 55, statementClosingDay: 20 });
    expect(a).toMatchObject({ repaymentDays: 55, statementClosingDay: null, dueRule: null });
    const b = creditCardCreateSchema.parse({ ...base, repaymentMode: 'statement', statementClosingDay: 20, paymentDueDays: 15, repaymentDays: 55 });
    expect(b).toMatchObject({ repaymentDays: null, statementClosingDay: 20, dueRule: 'days_after_close', paymentDueDays: 15 });
    expect(creditCardCreateSchema.safeParse({ ...base, repaymentMode: 'purchase_days' }).success).toBe(false);
    expect(creditCardCreateSchema.safeParse({ ...base, repaymentMode: 'statement', statementClosingDay: 20 }).success).toBe(false);
    expect(creditCardCreateSchema.safeParse({ ...base, repaymentMode: 'purchase_days', repaymentDays: 55, lastFour: '4111111111111111' }).success).toBe(false);
    expect(creditCardCreateSchema.safeParse({ ...base, creditLimit: '0', repaymentMode: 'purchase_days', repaymentDays: 55 }).success).toBe(false);
    expect(creditCardCreateSchema.safeParse({ ...base, repaymentMode: 'purchase_days', repaymentDays: 55, minPaymentType: 'percent', minPaymentValue: '150' }).success).toBe(false);
  });
});
