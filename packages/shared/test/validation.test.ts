import { describe, expect, it } from 'vitest';
import {
  associationCreateSchema,
  categoryUpdateSchema,
  certificateCreateSchema,
  incomeSourceUpdateSchema,
  expenseCreateSchema,
  goldTransactionCreateSchema,
  issuesToFieldErrors,
  periodQuerySchema,
  transferCreateSchema,
  walletCreateSchema,
  walletUpdateSchema,
} from '../src';

describe('validation schemas', () => {
  it('normalises valid money input', () => {
    const r = expenseCreateSchema.parse({ date: '2026-10-04', amount: '150.5', walletId: 1, categoryId: 2 });
    expect(r.amount).toBe('150.50');
    expect(r.description).toBeNull();
  });

  it('accepts integer and simple decimal JSON numbers but rejects float noise', () => {
    expect(expenseCreateSchema.parse({ date: '2026-10-04', amount: 99, walletId: 1, categoryId: 2 }).amount).toBe('99.00');
    expect(
      expenseCreateSchema.safeParse({ date: '2026-10-04', amount: 0.1 + 0.2, walletId: 1, categoryId: 2 }).success,
    ).toBe(false);
  });

  it('requires positive amounts', () => {
    for (const amount of ['0', '0.00', '-5', 'abc', '1.234']) {
      const r = expenseCreateSchema.safeParse({ date: '2026-10-04', amount, walletId: 1, categoryId: 2 });
      expect(r.success, amount).toBe(false);
    }
  });

  it('reports Arabic field errors for missing fields', () => {
    const r = expenseCreateSchema.safeParse({});
    expect(r.success).toBe(false);
    const fields = issuesToFieldErrors(r.error!.issues);
    expect(fields.amount).toBe('هذا الحقل مطلوب');
    expect(fields.date).toBe('هذا الحقل مطلوب');
    expect(fields.walletId).toBe('هذا الحقل مطلوب');
    expect(fields.categoryId).toBe('هذا الحقل مطلوب');
  });

  it('rejects invalid calendar dates', () => {
    const r = expenseCreateSchema.safeParse({ date: '2026-02-30', amount: '1', walletId: 1, categoryId: 2 });
    expect(r.success).toBe(false);
  });

  it('rejects transfers to the same wallet', () => {
    const r = transferCreateSchema.safeParse({ date: '2026-10-04', amount: '10', fromWalletId: 1, toWalletId: 1 });
    expect(r.success).toBe(false);
    expect(issuesToFieldErrors(r.error!.issues).toWalletId).toBe('لا يمكن التحويل إلى نفس المحفظة');
  });

  it('never creates a wallet below zero, a «بطاقة» one included (a credit card is added from the cards page)', () => {
    const r = walletCreateSchema.safeParse({ name: 'بطاقة', type: 'card', openingBalance: '-500', openingDate: '2026-01-01' });
    expect(r.success).toBe(false);
    expect(issuesToFieldErrors(r.error!.issues).openingBalance).toBe('الرصيد الافتتاحي لا يمكن أن يكون سالباً إلا لبطاقات الائتمان');
    expect(walletCreateSchema.parse({ name: 'بطاقة', type: 'card', openingBalance: '500', openingDate: '2026-01-01' }).openingBalance).toBe('500.00');
  });

  it('validates association turn and current installment within the installments', () => {
    const base = { name: 'جمعية العمل', installmentsCount: 5, installmentAmount: '1000', startDate: '2026-01-01' };
    expect(associationCreateSchema.safeParse({ ...base, myTurnNumber: 6 }).success).toBe(false);
    expect(associationCreateSchema.safeParse({ ...base, currentInstallment: 6 }).success).toBe(false);
    expect(associationCreateSchema.parse(base)).toMatchObject({ currentInstallment: 0, myTurnNumber: null });
  });

  it('validates gold karat and weight', () => {
    const base = { date: '2026-10-04', karat: 21, weightGrams: '5.125', goldPricePerGram: '3500', purchasePrice: '17937.50' };
    expect(goldTransactionCreateSchema.safeParse(base).success).toBe(true);
    expect(goldTransactionCreateSchema.safeParse({ ...base, karat: 20 }).success).toBe(false);
    expect(goldTransactionCreateSchema.safeParse({ ...base, weightGrams: '1.2345' }).success).toBe(false);
  });

  it('validates certificate dates', () => {
    const r = certificateCreateSchema.safeParse({
      bankName: 'البنك الأهلي',
      name: 'شهادة ثلاثية',
      principal: '100000',
      annualRatePercent: '27',
      startDate: '2026-01-01',
      maturityDate: '2025-01-01',
      payoutFrequency: 'monthly',
    });
    expect(r.success).toBe(false);
  });

  it('PATCH schemas never inject defaults or null out omitted fields', () => {
    expect(categoryUpdateSchema.parse({ name: 'x' })).toEqual({ name: 'x' });
    expect(walletUpdateSchema.parse({ name: 'x' })).toEqual({ name: 'x' });
    expect(incomeSourceUpdateSchema.parse({ name: 'x' })).toEqual({ name: 'x' });
    // Explicitly clearing still works.
    expect(walletUpdateSchema.parse({ notes: '' })).toEqual({ notes: null });
  });

  it('coerces period query params', () => {
    expect(periodQuerySchema.parse({ year: '2026', month: '10' })).toEqual({ year: 2026, month: 10 });
    expect(periodQuerySchema.safeParse({ year: '2026', month: '13' }).success).toBe(false);
  });
});
