import { describe, expect, it } from 'vitest';
import { Money, buildPaydayForecast, daysBetween, nextPayday, planMonthPaydays, splitMonthlyIncome } from '../src';

describe('next payday', () => {
  it('day 1 → the 16th of the same month', () => {
    expect(nextPayday('2026-09-01')).toEqual({ date: '2026-09-16', day: 16, period: { year: 2026, month: 9 }, daysUntil: 15 });
  });

  it('day 15 → the 16th of the same month', () => {
    expect(nextPayday('2026-09-15')).toMatchObject({ date: '2026-09-16', day: 16, daysUntil: 1 });
  });

  it('day 16 → the 1st of next month', () => {
    expect(nextPayday('2026-09-16')).toEqual({ date: '2026-10-01', day: 1, period: { year: 2026, month: 10 }, daysUntil: 15 });
  });

  it('day 20 → the 1st of next month', () => {
    expect(nextPayday('2026-09-20')).toMatchObject({ date: '2026-10-01', day: 1, daysUntil: 11 });
  });

  it('December → January of the next year', () => {
    expect(nextPayday('2026-12-16')).toEqual({ date: '2027-01-01', day: 1, period: { year: 2027, month: 1 }, daysUntil: 16 });
    expect(nextPayday('2026-12-31')).toMatchObject({ date: '2027-01-01', daysUntil: 1 });
    expect(nextPayday('2026-12-10')).toMatchObject({ date: '2026-12-16', period: { year: 2026, month: 12 } });
  });

  it('handles short months and leap years', () => {
    expect(nextPayday('2026-02-28')).toMatchObject({ date: '2026-03-01', daysUntil: 1 });
    expect(nextPayday('2024-02-29')).toMatchObject({ date: '2024-03-01', daysUntil: 1 });
    expect(daysBetween('2026-01-20', '2026-03-01')).toBe(40);
  });
});

describe('splitting expected income', () => {
  it('divides equally', () => {
    expect(splitMonthlyIncome('20000.00')).toEqual({ day1: '10000.00', day16: '10000.00' });
  });

  it('never loses or creates a piaster', () => {
    for (const e of ['1000.01', '0.01', '8500.03', '99999.99']) {
      const { day1, day16 } = splitMonthlyIncome(e);
      expect(Money.of(day1).plus(day16).toString(), e).toBe(Money.of(e).toString());
    }
    expect(splitMonthlyIncome('1000.01')).toEqual({ day1: '500.01', day16: '500.00' });
  });
});

describe('payday allocations', () => {
  const period = { year: 2026, month: 10 };

  it('no associations: both paydays get half, nothing deducted', () => {
    const m = planMonthPaydays(period, { expectedMonthlyIncome: '20000', associationObligation: '0' });
    expect(m.paydays).toEqual([
      { day: 1, date: '2026-10-01', paydayAmount: '10000.00', associationDeduction: '0.00', available: '10000.00' },
      { day: 16, date: '2026-10-16', paydayAmount: '10000.00', associationDeduction: '0.00', available: '10000.00' },
    ]);
  });

  it('active associations are deducted from day 1 only', () => {
    const m = planMonthPaydays(period, { expectedMonthlyIncome: '20000', associationObligation: '3500.50' });
    expect(m.paydays[0]).toMatchObject({ paydayAmount: '10000.00', associationDeduction: '3500.50', available: '6499.50' });
    expect(m.paydays[1]).toMatchObject({ paydayAmount: '10000.00', associationDeduction: '0.00', available: '10000.00' });
    expect(m.associationObligation).toBe('3500.50');
  });

  it('a deduction larger than the half shows a shortfall', () => {
    const m = planMonthPaydays(period, { expectedMonthlyIncome: '4000', associationObligation: '2500' });
    expect(m.paydays[0].available).toBe('-500.00');
  });

  it('no expected income: amounts are unknown, the deduction is still shown', () => {
    const m = planMonthPaydays(period, { expectedMonthlyIncome: null, associationObligation: '1500' });
    expect(m.expectedIncome).toBeNull();
    expect(m.paydays[0]).toMatchObject({ paydayAmount: null, associationDeduction: '1500.00', available: null });
    expect(m.paydays[1]).toMatchObject({ paydayAmount: null, associationDeduction: '0.00', available: null });
  });

  it('builds the forecast for the next payday of the right month', () => {
    const before16 = buildPaydayForecast('2026-10-05', { expectedMonthlyIncome: '20000', associationObligation: '2000' });
    expect(before16.upcoming).toMatchObject({ day: 16, paydayAmount: '10000.00', associationDeduction: '0.00', available: '10000.00' });
    const after16 = buildPaydayForecast('2026-10-20', { expectedMonthlyIncome: '20000', associationObligation: '2000' });
    expect(after16.next.date).toBe('2026-11-01');
    expect(after16.upcoming).toMatchObject({ day: 1, associationDeduction: '2000.00', available: '8000.00' });
    expect(after16.month.label).toBe('نوفمبر 2026');
  });
});
