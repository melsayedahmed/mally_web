import { describe, expect, it } from 'vitest';
import {
  ASSOCIATION_STATUSES,
  ASSOCIATION_STATUS_LABELS,
  DEBT_STATUS_LABELS,
  LOAN_STATUS_LABELS,
  MASTER_STATUSES,
  SETTLEMENT_STATUSES,
  STATUS_CATALOG,
  categoryCreateSchema,
  categoryUpdateSchema,
  incomeSourceCreateSchema,
  resolveCategoryBudget,
  resolveCategoryBudgets,
  settlementStatus,
  statusDefinition,
  walletCreateSchema,
  walletUpdateSchema,
} from '../src';

describe('category budget resolution', () => {
  const base = { categoryId: 1, categoryStatus: 'active' as const, monthlyBudget: '1000.00', periodOverride: null };

  it('uses the category default when there is no month override', () => {
    expect(resolveCategoryBudget(base)?.toString()).toBe('1000.00');
  });

  it('prefers the explicit YEAR/MONTH budget', () => {
    expect(resolveCategoryBudget({ ...base, periodOverride: '2500.00' })?.toString()).toBe('2500.00');
    expect(resolveCategoryBudget({ ...base, periodOverride: '0.00' })?.toString()).toBe('0.00');
  });

  it('ignores the default for inactive or archived categories', () => {
    expect(resolveCategoryBudget({ ...base, categoryStatus: 'inactive' })).toBeNull();
    expect(resolveCategoryBudget({ ...base, categoryStatus: 'archived' })).toBeNull();
    // An explicit month budget still applies.
    expect(resolveCategoryBudget({ ...base, categoryStatus: 'inactive', periodOverride: '10' })?.toString()).toBe('10.00');
  });

  it('returns only categories that have a budget', () => {
    expect(
      resolveCategoryBudgets([
        base,
        { ...base, categoryId: 2, monthlyBudget: null },
        { ...base, categoryId: 3, monthlyBudget: '99.99' },
      ]),
    ).toEqual([
      { categoryId: 1, amount: '1000.00' },
      { categoryId: 3, amount: '99.99' },
    ]);
  });
});

describe('business statuses', () => {
  it('uses the exact Arabic labels', () => {
    expect(LOAN_STATUS_LABELS).toEqual({ open: 'لم تُرد', settled: 'تم ردها' });
    expect(DEBT_STATUS_LABELS).toEqual({ open: 'لسه عليا', settled: 'اتسددت' });
    expect(ASSOCIATION_STATUS_LABELS).toEqual({ active: 'نشطة', completed: 'منتهية' });
  });

  it('keeps the catalogue in sync with the enums', () => {
    expect(STATUS_CATALOG.loan.statuses.map((s) => s.value)).toEqual([...SETTLEMENT_STATUSES]);
    expect(STATUS_CATALOG.debt.statuses.map((s) => s.value)).toEqual([...SETTLEMENT_STATUSES]);
    expect(STATUS_CATALOG.association.statuses.map((s) => s.value)).toEqual([...ASSOCIATION_STATUSES]);
    expect(STATUS_CATALOG.master.statuses.map((s) => s.value)).toEqual([...MASTER_STATUSES]);
    expect(statusDefinition('loan', 'settled')?.label).toBe('تم ردها');
    expect(statusDefinition('loan', 'unknown')).toBeUndefined();
  });

  it('a partial repayment does not settle the record', () => {
    expect(settlementStatus('1000.00', '0')).toBe('open');
    expect(settlementStatus('1000.00', '999.99')).toBe('open');
    expect(settlementStatus('1000.00', '1000.00')).toBe('settled');
  });
});

describe('master data validation', () => {
  it('normalises names (trim + collapse spaces) and rejects blank ones', () => {
    expect(categoryCreateSchema.parse({ name: '  أكل   بره  ' }).name).toBe('أكل بره');
    expect(categoryCreateSchema.safeParse({ name: '   ' }).success).toBe(false);
    expect(incomeSourceCreateSchema.safeParse({ name: '' }).success).toBe(false);
    expect(walletCreateSchema.safeParse({ name: '', type: 'cash', openingDate: '2026-01-01' }).success).toBe(false);
  });

  it('validates category budgets', () => {
    expect(categoryCreateSchema.parse({ name: 'x' }).monthlyBudget).toBeNull();
    expect(categoryCreateSchema.parse({ name: 'x', monthlyBudget: '' }).monthlyBudget).toBeNull();
    expect(categoryCreateSchema.parse({ name: 'x', monthlyBudget: '1500.5' }).monthlyBudget).toBe('1500.50');
    for (const monthlyBudget of ['-1', '1.001', 'abc', '1e3']) {
      expect(categoryCreateSchema.safeParse({ name: 'x', monthlyBudget }).success, monthlyBudget).toBe(false);
    }
    // PATCH: omitted stays omitted; null/'' clears.
    expect(categoryUpdateSchema.parse({})).toEqual({});
    expect(categoryUpdateSchema.parse({ monthlyBudget: null })).toEqual({ monthlyBudget: null });
    expect(categoryUpdateSchema.parse({ monthlyBudget: '' })).toEqual({ monthlyBudget: null });
  });

  it('only lets credit cards start below zero', () => {
    const base = { name: 'w', openingDate: '2026-01-01' };
    expect(walletCreateSchema.safeParse({ ...base, type: 'cash', openingBalance: '-0.01' }).success).toBe(false);
    // A new wallet never starts below zero, whatever its type: a credit card's ledger is made from the cards page (P1·S3).
    expect(walletCreateSchema.safeParse({ ...base, type: 'card', openingBalance: '-500' }).success).toBe(false);
    expect(walletCreateSchema.safeParse({ ...base, type: 'card', openingBalance: '500' }).success).toBe(true);
    expect(walletCreateSchema.safeParse({ ...base, type: 'cash', openingBalance: '-0' }).success).toBe(true);
    expect(walletUpdateSchema.safeParse({ type: 'e_wallet', openingBalance: '-1' }).success).toBe(false);
    // Without the type the service checks against the stored wallet.
    expect(walletUpdateSchema.safeParse({ openingBalance: '-1' }).success).toBe(true);
  });

  it('accepts only defined master statuses', () => {
    expect(categoryUpdateSchema.safeParse({ status: 'deleted' }).success).toBe(false);
    expect(categoryUpdateSchema.parse({ status: 'inactive' })).toEqual({ status: 'inactive' });
  });
});
