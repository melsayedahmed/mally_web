import { describe, expect, it } from 'vitest';
import {
  buildExpenseSummary,
  buildIncomeSummary,
  dailyTotals,
  eachDay,
  expenseListQuerySchema,
  incomeListQuerySchema,
  incomeUpdateSchema,
  nextDay,
  peakDay,
  resolveDateFilter,
  resolveIncomePlan,
  topExpenses,
} from '../src';

describe('date helpers & filters', () => {
  it('steps through days across month, year and leap boundaries', () => {
    expect(nextDay('2026-01-31')).toBe('2026-02-01');
    expect(nextDay('2024-02-28')).toBe('2024-02-29');
    expect(nextDay('2026-12-31')).toBe('2027-01-01');
    expect(eachDay('2026-02-27', '2026-03-02')).toEqual(['2026-02-27', '2026-02-28', '2026-03-01', '2026-03-02']);
  });

  it('resolves list date filters with range > month > year > none', () => {
    expect(resolveDateFilter({ year: 2026, month: 9 })).toEqual({ start: '2026-09-01', endExclusive: '2026-10-01' });
    expect(resolveDateFilter({ year: 2026 })).toEqual({ start: '2026-01-01', endExclusive: '2027-01-01' });
    expect(resolveDateFilter({ year: 2026, month: 9, from: '2026-01-05', to: '2026-01-31' })).toEqual({
      start: '2026-01-05',
      endExclusive: '2026-02-01',
    });
    expect(resolveDateFilter({ from: '2026-01-05' })).toEqual({ start: '2026-01-05', endExclusive: null });
    expect(resolveDateFilter({})).toEqual({ start: null, endExclusive: null });
  });
});

describe('daily totals', () => {
  it('sums exactly per date and fills empty days', () => {
    const days = dailyTotals({ start: '2026-02-01', end: '2026-02-28' }, [
      { date: '2026-02-01', amount: '100.10' },
      { date: '2026-02-01', amount: '200.20' },
      { date: '2026-02-28', amount: '5.00', count: 3 },
      { date: '2026-03-01', amount: '999.00' }, // outside the range
    ]);
    expect(days).toHaveLength(28);
    expect(days[0]).toEqual({ date: '2026-02-01', total: '300.30', count: 2 });
    expect(days[1]).toEqual({ date: '2026-02-02', total: '0.00', count: 0 });
    expect(days[27]).toEqual({ date: '2026-02-28', total: '5.00', count: 3 });
    expect(peakDay(days)?.date).toBe('2026-02-01');
    expect(peakDay(dailyTotals({ start: '2026-02-01', end: '2026-02-02' }, []))).toBeNull();
  });
});

describe('top expenses', () => {
  it('ranks by amount, breaking ties by most recent date then latest record', () => {
    const ranked = topExpenses(
      [
        { id: 1, date: '2026-09-01', amount: '50.00' },
        { id: 2, date: '2026-09-03', amount: '300.00' },
        { id: 3, date: '2026-09-10', amount: '300.00' },
        { id: 4, date: '2026-09-10', amount: '300.00' },
        { id: 5, date: '2026-09-02', amount: '1000.00' },
        { id: 6, date: '2026-09-04', amount: '99.99' },
        { id: 7, date: '2026-09-05', amount: '0.01' },
      ],
      5,
    );
    expect(ranked.map((r) => [r.rank, r.id, r.amount])).toEqual([
      [1, 5, '1000.00'],
      [2, 4, '300.00'],
      [3, 3, '300.00'],
      [4, 2, '300.00'],
      [5, 6, '99.99'],
    ]);
    expect(topExpenses([], 5)).toEqual([]);
  });
});

describe('income plan resolution', () => {
  it('prefers the month plan, then the expected amount of active sources', () => {
    expect(resolveIncomePlan({ status: 'active', expectedMonthlyAmount: '8000', periodPlan: null })?.toString()).toBe('8000.00');
    expect(resolveIncomePlan({ status: 'active', expectedMonthlyAmount: '8000', periodPlan: '9000' })?.toString()).toBe('9000.00');
    expect(resolveIncomePlan({ status: 'inactive', expectedMonthlyAmount: '8000', periodPlan: null })).toBeNull();
    expect(resolveIncomePlan({ status: 'active', expectedMonthlyAmount: null, periodPlan: null })).toBeNull();
  });
});

describe('income summary', () => {
  it('combines totals, daily series, breakdowns and plan', () => {
    const s = buildIncomeSummary({
      period: { year: 2026, month: 9 },
      sources: [
        { id: 1, name: 'مرتب', status: 'active', expectedMonthlyAmount: '8000', periodPlan: null, amount: '8500.00', count: 1 },
        { id: 2, name: 'فريلانس', status: 'active', expectedMonthlyAmount: null, periodPlan: null, amount: '1500.00', count: 2 },
        { id: 3, name: 'من الأهل', status: 'active', expectedMonthlyAmount: null, periodPlan: null, amount: '0.00', count: 0 },
        { id: 4, name: 'أخرى', status: 'active', expectedMonthlyAmount: '500', periodPlan: null, amount: '0.00', count: 0 },
      ],
      wallets: [{ id: 9, name: 'فوري', amount: '10000.00', count: 3 }],
      daily: [
        { date: '2026-09-01', amount: '8500.00', count: 1 },
        { date: '2026-09-20', amount: '1500.00', count: 2 },
      ],
      annualTotal: '85000.00',
      monthPlan: '8500.00',
    });
    expect(s).toMatchObject({ label: 'سبتمبر 2026', total: '10000.00', count: 3, dailyAverage: '333.33', annualTotal: '85000.00' });
    expect(s.daily).toHaveLength(30);
    // Zero-income sources are hidden unless they have a plan.
    expect(s.bySource.map((l) => [l.name, l.amount, l.sharePercent, l.plan?.achievedPercent ?? null])).toEqual([
      ['مرتب', '8500.00', '85.00', '106.25'],
      ['فريلانس', '1500.00', '15.00', null],
      ['أخرى', '0.00', '0.00', '0.00'],
    ]);
    expect(s.plan).toEqual({ planned: '8500.00', actual: '10000.00', difference: '1500.00', achievedPercent: '117.65' });
  });
});

describe('expense summary', () => {
  it('builds category actuals with budgets, top five and totals', () => {
    const s = buildExpenseSummary({
      period: { year: 2026, month: 2 },
      categories: [
        { id: 1, name: 'أكل', color: '#16a34a', status: 'active', monthlyBudget: '1000', periodBudget: null, amount: '900.00', count: 3 },
        { id: 2, name: 'بنزين', color: '#ea580c', status: 'active', monthlyBudget: null, periodBudget: null, amount: '100.00', count: 1 },
        { id: 3, name: 'قهوة', color: '#92400e', status: 'active', monthlyBudget: '200', periodBudget: '50', amount: '0.00', count: 0 },
        { id: 4, name: 'شرب', color: '#0891b2', status: 'active', monthlyBudget: null, periodBudget: null, amount: '0.00', count: 0 },
      ],
      wallets: [],
      daily: [{ date: '2026-02-14', amount: '1000.00', count: 4 }],
      annualTotal: '5000.00',
      expenses: [
        { id: 1, date: '2026-02-14', amount: '600.00', categoryId: 1, categoryName: 'أكل', categoryColor: '', walletName: 'كاش', notes: null, description: null },
        { id: 2, date: '2026-02-14', amount: '100.00', categoryId: 2, categoryName: 'بنزين', categoryColor: '', walletName: 'كاش', notes: null, description: null },
      ],
    });
    expect(s).toMatchObject({ total: '1000.00', count: 4, dailyAverage: '35.71', annualTotal: '5000.00' });
    expect(s.daily).toHaveLength(28);
    expect(s.byCategory.map((c) => [c.name, c.amount, c.budget?.status ?? null])).toEqual([
      ['أكل', '900.00', 'near_limit'],
      ['بنزين', '100.00', null],
      ['قهوة', '0.00', 'normal'],
    ]);
    expect(s.byCategory[2]!.budget?.budget).toBe('50.00'); // month override wins
    expect(s.budget).toMatchObject({ totalBudget: '1050.00', totalActual: '900.00', totalRemaining: '150.00', unbudgetedActual: '100.00' });
    expect(s.top.map((t) => [t.rank, t.categoryName, t.amount])).toEqual([
      [1, 'أكل', '600.00'],
      [2, 'بنزين', '100.00'],
    ]);
  });
});

describe('income/expense schemas', () => {
  it('validates list filters', () => {
    expect(incomeListQuerySchema.parse({ year: '2026', month: '9' })).toMatchObject({ year: 2026, month: 9, page: 1, pageSize: 20, sortBy: 'date', sortDir: 'desc' });
    expect(incomeListQuerySchema.safeParse({ month: '9' }).success).toBe(false);
    expect(incomeListQuerySchema.safeParse({ from: '2026-09-10', to: '2026-09-01' }).success).toBe(false);
    expect(expenseListQuerySchema.safeParse({ sortBy: 'source' }).success).toBe(false);
    expect(expenseListQuerySchema.parse({ sortBy: 'category', categoryId: '3' })).toMatchObject({ sortBy: 'category', categoryId: 3 });
  });

  it('edits leave omitted fields alone and still require positive amounts', () => {
    expect(incomeUpdateSchema.parse({})).toEqual({});
    expect(incomeUpdateSchema.parse({ notes: '' })).toEqual({ notes: null });
    expect(incomeUpdateSchema.safeParse({ amount: '0' }).success).toBe(false);
    expect(incomeUpdateSchema.safeParse({ amount: '-1' }).success).toBe(false);
  });
});
