import { describe, expect, it } from 'vitest';
import { DEFAULT_FREE_LIMITS, PLAN_LIMIT_KEYS, PRO_LIMITS, billingSettingsSchema, couponDiscount, couponSchema, isPaymentLink, isTelegramLink, payableAmount, paymentRequestSchema, periodFee } from '../src/billing';

describe('coupon discount', () => {
  it('a percentage rounds half-up to the piastre once; a fixed amount is taken as is; never more than the price', () => {
    expect(couponDiscount('99.00', { kind: 'percent', value: '12.5' })).toBe('12.38');
    expect(couponDiscount('100.00', { kind: 'percent', value: '10' })).toBe('10.00');
    expect(couponDiscount('100.00', { kind: 'percent', value: '100' })).toBe('100.00');
    expect(couponDiscount('100.00', { kind: 'fixed', value: '20' })).toBe('20.00');
    expect(couponDiscount('100.00', { kind: 'fixed', value: '5000' })).toBe('100.00');
  });
});

describe('validation', () => {
  it('coupon codes are upper-cased; a percentage over 100 or an end before the start is refused', () => {
    expect(couponSchema.parse({ code: ' save10 ', kind: 'percent', value: '10' }).code).toBe('SAVE10');
    expect(couponSchema.safeParse({ code: 'X', kind: 'fixed', value: '1' }).success).toBe(false);
    expect(couponSchema.safeParse({ code: 'BIG', kind: 'percent', value: '150' }).success).toBe(false);
    expect(couponSchema.safeParse({ code: 'DATES', kind: 'fixed', value: '1', startsAt: '2026-10-10T00:00:00Z', endsAt: '2026-10-01T00:00:00Z' }).success).toBe(false);
  });

  it('a payment request carries no price, discount or status (unknown fields are dropped)', () => {
    const parsed = paymentRequestSchema.parse({ billingPeriod: 'monthly', method: 'instapay', requestId: '7f0f3c9e-4a51-4c1b-9d5f-2a8c3e6b1d40', amount: '1', status: 'approved' });
    expect(parsed).not.toHaveProperty('amount');
    expect(parsed).not.toHaveProperty('status');
  });

  it('an enabled payment method needs its account; limits are whole numbers or no limit', () => {
    const base = {
      proMonthlyPrice: '99',
      proAnnualPrice: '999',
      trialEnabled: true,
      trialDays: 7,
      graceDays: 0,
      freeLimits: DEFAULT_FREE_LIMITS,
      proFeatures: [],
      paymentMethods: { instapay: { enabled: true, account: '', instructions: '' }, vodafone_cash: { enabled: false, account: '', instructions: '' }, fawry: { enabled: false, account: '', instructions: '' } },
    };
    expect(billingSettingsSchema.safeParse(base).success).toBe(false);
    expect(billingSettingsSchema.safeParse({ ...base, paymentMethods: { ...base.paymentMethods, instapay: { enabled: true, account: 'x@instapay', instructions: '' } } }).success).toBe(true);
    expect(billingSettingsSchema.safeParse({ ...base, paymentMethods: { ...base.paymentMethods, instapay: { enabled: false, account: '', instructions: '' } }, freeLimits: { ...DEFAULT_FREE_LIMITS, wallets: 2.5 } }).success).toBe(false);
  });

  it('Pro has no limits; the defaults are the suggested Free limits', () => {
    expect(PLAN_LIMIT_KEYS.every((k) => PRO_LIMITS[k] === null)).toBe(true);
    expect(DEFAULT_FREE_LIMITS).toEqual({ wallets: 5, transactionsPerMonth: 100, activeBudgets: 3, associations: 2, creditCards: 1, metalRecords: 5, aiPerDay: 5, exportsPerMonth: 3 });
  });
});

describe('subscription fees', () => {
  const fees = (monthly: unknown, annual: unknown = null) => ({ monthly, annual }) as Parameters<typeof periodFee>[0];
  const on = (type: 'percentage' | 'fixed_amount', value: string) => ({ enabled: true, type, value });
  it('only the selected period’s fee applies', () => {
    const both = fees(on('fixed_amount', '5'), on('fixed_amount', '10'));
    expect(periodFee(both, 'monthly', '50')).toEqual({ billingPeriod: 'monthly', type: 'fixed_amount', value: '5.00', base: '50.00', amount: '5.00' });
    expect(periodFee(both, 'annual', '480')).toEqual({ billingPeriod: 'annual', type: 'fixed_amount', value: '10.00', base: '480.00', amount: '10.00' });
    expect(payableAmount('50', '0', '5')).toBe('55.00');
    expect(payableAmount('480', '0', '10')).toBe('490.00');
    expect(periodFee(fees(on('fixed_amount', '5')), 'annual', '480')).toBeNull();
  });
  it('a percentage of the price, rounded once, half-up, to the piaster', () => {
    expect(periodFee(fees(on('percentage', '2.5')), 'monthly', '99.99')?.amount).toBe('2.50'); // 2.49975
    expect(periodFee(fees(on('percentage', '2.5')), 'monthly', '10.10')?.amount).toBe('0.25'); // 0.2525
    expect(periodFee(fees(on('percentage', '0.5')), 'monthly', '1')?.amount).toBe('0.01'); // 0.005 → up
    expect(periodFee(fees(on('percentage', '100')), 'monthly', '99')?.amount).toBe('99.00');
  });
  it('nothing when off or not configured', () => {
    expect(periodFee(fees({ enabled: false, type: 'fixed_amount', value: '5' }), 'monthly', '50')).toBeNull();
    expect(periodFee(fees(null), 'monthly', '50')).toBeNull();
    expect(periodFee({}, 'monthly', '50')).toBeNull();
    expect(periodFee(undefined, 'monthly', '50')).toBeNull();
  });
  it('payable = price − discount + fee (the fee is never discounted)', () => {
    expect(payableAmount('50', '25', '5')).toBe('30.00');
    expect(payableAmount('100', '100', '20')).toBe('20.00');
  });
  it('a payment link is an https address without credentials', () => {
    expect(isPaymentLink('https://ipn.eg/S/mali/instapay/1')).toBe(true);
    for (const bad of ['http://ipn.eg/x', 'javascript:alert(1)', 'ipn.eg/x', 'https://u:p@ipn.eg/x', '', 'https://']) expect(isPaymentLink(bad), bad).toBe(false);
  });
  it('settings: each period’s fee validated on its own; fees and the link are optional', () => {
    const base = { proMonthlyPrice: '50', proAnnualPrice: '480', trialEnabled: false, trialDays: 7, graceDays: 0, freeLimits: DEFAULT_FREE_LIMITS, proFeatures: [], paymentMethods: Object.fromEntries(['instapay', 'vodafone_cash', 'fawry'].map((m) => [m, { enabled: false, account: '', instructions: '' }])) };
    const parsed = billingSettingsSchema.parse(base);
    expect(parsed.periodFees).toEqual({ monthly: null, annual: null });
    expect(parsed.paymentMethods.instapay.link).toBe('');
    expect(billingSettingsSchema.safeParse({ ...base, periodFees: { monthly: on('percentage', '101'), annual: null } }).success).toBe(false);
    expect(billingSettingsSchema.safeParse({ ...base, periodFees: { monthly: null, annual: on('fixed_amount', '10') } }).success).toBe(true);
  });
});

describe('the Telegram community link', () => {
  it('https on t.me / telegram.me with a group path; anything else is refused', () => {
    for (const ok of ['https://t.me/mali_community', 'https://telegram.me/+AbCdEf123', 'https://T.ME/mali']) expect(isTelegramLink(ok), ok).toBe(true);
    for (const bad of ['http://t.me/x', 'https://t.me/', 'https://t.me', 'https://evil.example/t.me/x', 'https://t.me.evil.example/x', 'javascript:alert(1)', 't.me/x', 'https://u:p@t.me/x', '']) expect(isTelegramLink(bad), bad).toBe(false);
  });
});
