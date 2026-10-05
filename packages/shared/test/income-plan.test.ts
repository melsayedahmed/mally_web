import { describe, expect, it } from 'vitest';
import {
  INCOME_PLAN_STATUS_LABELS,
  STATUS_CATALOG,
  buildIncomePlanYear,
  evaluateIncomePlan,
  monthlyIncomePlanBulkSchema,
  monthlyIncomePlanSetSchema,
} from '../src';

describe('income plan statuses', () => {
  it('no expected amount → لا يوجد خطة', () => {
    expect(evaluateIncomePlan(null, '5000.00')).toEqual({
      expected: null,
      actual: '5000.00',
      difference: null,
      achievedPercent: null,
      status: 'no_plan',
    });
  });

  it('difference = 0 → مطابق', () => {
    expect(evaluateIncomePlan('8500.00', '8500.00')).toEqual({
      expected: '8500.00',
      actual: '8500.00',
      difference: '0.00',
      achievedPercent: '100.00',
      status: 'matched',
    });
    expect(evaluateIncomePlan('0.00', '0.00')).toMatchObject({ difference: '0.00', achievedPercent: null, status: 'matched' });
  });

  it('difference > 0 → أعلى من المتوقع', () => {
    expect(evaluateIncomePlan('8500.00', '8500.01')).toMatchObject({ difference: '0.01', status: 'above' });
    expect(evaluateIncomePlan('0', '100')).toMatchObject({ difference: '100.00', achievedPercent: null, status: 'above' });
  });

  it('difference < 0 → أقل من المتوقع', () => {
    expect(evaluateIncomePlan('8500.00', '6375.00')).toMatchObject({ difference: '-2125.00', achievedPercent: '75.00', status: 'below' });
    expect(evaluateIncomePlan('100.00', '0')).toMatchObject({ difference: '-100.00', status: 'below' });
  });

  it('uses the exact Arabic labels, shared with the status catalogue', () => {
    expect(INCOME_PLAN_STATUS_LABELS).toEqual({ no_plan: 'لا يوجد خطة', matched: 'مطابق', above: 'أعلى من المتوقع', below: 'أقل من المتوقع' });
    expect(STATUS_CATALOG.incomePlan.statuses.map((s) => [s.value, s.label])).toEqual(Object.entries(INCOME_PLAN_STATUS_LABELS));
  });
});

describe('year view', () => {
  const year = buildIncomePlanYear(2026, [
    { month: 1, expected: '10000.00', actual: '10000.00' },
    { month: 2, expected: '10000.00', actual: '12500.50' },
    { month: 3, expected: '10000.00', actual: '9000.00' },
    { month: 4, expected: null, actual: '3000.00' },
    { month: 12, expected: '15000.00', actual: '0' },
  ]);

  it('always shows 12 months, January first', () => {
    expect(year.months).toHaveLength(12);
    expect(year.months.map((m) => [m.label, m.status])).toEqual([
      ['يناير', 'matched'],
      ['فبراير', 'above'],
      ['مارس', 'below'],
      ['أبريل', 'no_plan'],
      ['مايو', 'no_plan'],
      ['يونيو', 'no_plan'],
      ['يوليو', 'no_plan'],
      ['أغسطس', 'no_plan'],
      ['سبتمبر', 'no_plan'],
      ['أكتوبر', 'no_plan'],
      ['نوفمبر', 'no_plan'],
      ['ديسمبر', 'below'],
    ]);
    expect(year.months[1]).toMatchObject({ expected: '10000.00', actual: '12500.50', difference: '2500.50', achievedPercent: '125.01' });
    expect(year.months[4]).toMatchObject({ expected: null, actual: '0.00', difference: null });
  });

  it('computes annual totals', () => {
    expect(year.totals).toEqual({
      expectedTotal: '45000.00',
      actualTotal: '34500.50',
      difference: '-10499.50',
      status: 'below',
      plannedMonths: 4,
      actualInPlannedMonths: '31500.50',
      differenceInPlannedMonths: '-13499.50',
      achievedPercent: '70.00',
    });
  });

  it('a year without any plan has no annual status', () => {
    const empty = buildIncomePlanYear(2027, [{ month: 1, expected: null, actual: '500' }]);
    expect(empty.totals).toMatchObject({ expectedTotal: '0.00', actualTotal: '500.00', difference: '500.00', status: 'no_plan', plannedMonths: 0, achievedPercent: null });
  });

  it('rejects invalid months', () => {
    expect(() => buildIncomePlanYear(2026, [{ month: 13, expected: null, actual: '0' }])).toThrow(RangeError);
  });
});

describe('income plan schemas', () => {
  it('accept amounts, null or empty (remove the plan) and reject invalid values', () => {
    expect(monthlyIncomePlanSetSchema.parse({ expectedAmount: '8500' })).toEqual({ expectedAmount: '8500.00' });
    expect(monthlyIncomePlanSetSchema.parse({ expectedAmount: null })).toEqual({ expectedAmount: null });
    expect(monthlyIncomePlanSetSchema.parse({ expectedAmount: '' })).toEqual({ expectedAmount: null });
    for (const v of ['-1', 'abc', '1.005']) expect(monthlyIncomePlanSetSchema.safeParse({ expectedAmount: v }).success, v).toBe(false);
    expect(monthlyIncomePlanSetSchema.safeParse({}).success).toBe(false);
  });

  it('bulk updates need unique valid months', () => {
    expect(monthlyIncomePlanBulkSchema.safeParse({ months: [{ month: 1, expectedAmount: '1' }, { month: 1, expectedAmount: '2' }] }).success).toBe(false);
    expect(monthlyIncomePlanBulkSchema.safeParse({ months: [{ month: 13, expectedAmount: '1' }] }).success).toBe(false);
    expect(monthlyIncomePlanBulkSchema.safeParse({ months: [] }).success).toBe(false);
  });
});
