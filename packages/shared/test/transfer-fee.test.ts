/**
 * Wallet transfer fees: fixed, percentage and per-unit fees, an optional
 * fixed base, minimum and maximum, how units are counted, and who pays.
 */
import { describe, expect, it } from 'vitest';
import { type TransferFeeRule, quoteTransferFee, transferFeeRuleProblem, walletCreateSchema } from '../src';

const rule = (r: Partial<TransferFeeRule>): TransferFeeRule => ({
  enabled: true,
  method: 'fixed',
  fixedFee: null,
  percent: null,
  perUnitFee: null,
  unitAmount: null,
  unitRounding: 'proportional',
  minFee: null,
  maxFee: null,
  payer: 'source',
  ...r,
});

// The example: 1 EGP per 1,000 EGP, at least 0.50, at most 20.
const instapay = rule({ method: 'per_unit', perUnitFee: '1', unitAmount: '1000', minFee: '0.5', maxFee: '20' });

describe('per-unit fee with a minimum and a maximum', () => {
  it.each([
    ['100', '0.10', '0.50', 'min'],
    ['1000', '1.00', '1.00', null],
    ['5000', '5.00', '5.00', null],
    ['30000', '30.00', '20.00', 'max'],
  ])('%s → calculated %s → fee %s', (amount, calculated, fee, limit) => {
    expect(quoteTransferFee(instapay, amount)).toMatchObject({ calculatedFee: calculated, fee, limit, enabled: true });
  });

  it('counts units in proportion, by every started unit, or by whole units', () => {
    expect(quoteTransferFee(instapay, '1100')).toMatchObject({ units: '1.1', fee: '1.10' });
    expect(quoteTransferFee({ ...instapay, unitRounding: 'ceiling' }, '1100')).toMatchObject({ units: '2', fee: '2.00' });
    expect(quoteTransferFee({ ...instapay, unitRounding: 'ceiling' }, '1000')).toMatchObject({ units: '1', fee: '1.00' });
    expect(quoteTransferFee({ ...instapay, unitRounding: 'floor' }, '1999.99')).toMatchObject({ units: '1', fee: '1.00' });
    // Floor can count no unit at all: the minimum still applies.
    expect(quoteTransferFee({ ...instapay, unitRounding: 'floor' }, '999')).toMatchObject({ units: '0', calculatedFee: '0.00', fee: '0.50' });
  });

  it('rounds the fee to piasters, half up', () => {
    expect(quoteTransferFee(instapay, '1234.56').fee).toBe('1.23');
    expect(quoteTransferFee(instapay, '1235').fee).toBe('1.24');
  });
});

describe('methods', () => {
  it('disabled or missing: no fee, the existing behaviour', () => {
    for (const r of [null, { ...instapay, enabled: false }]) {
      expect(quoteTransferFee(r, '1000')).toMatchObject({ enabled: false, fee: '0.00', sourceDebit: '1000.00', destinationCredit: '1000.00' });
    }
  });

  it('fixed', () => {
    expect(quoteTransferFee(rule({ method: 'fixed', fixedFee: '5' }), '250')).toMatchObject({ fee: '5.00', calculatedFee: '5.00' });
  });

  it('percentage, with a minimum and maximum', () => {
    const r = rule({ method: 'percentage', percent: '0.1', minFee: '0.5', maxFee: '20' });
    expect(quoteTransferFee(r, '3000').fee).toBe('3.00');
    expect(quoteTransferFee(r, '100').fee).toBe('0.50');
    expect(quoteTransferFee(r, '50000').fee).toBe('20.00');
  });

  it('a fixed fee is added to a variable one before the limits', () => {
    expect(quoteTransferFee(rule({ method: 'percentage', percent: '1', fixedFee: '2' }), '500')).toMatchObject({ calculatedFee: '7.00', fee: '7.00' });
    expect(quoteTransferFee(rule({ method: 'per_unit', perUnitFee: '1', unitAmount: '1000', fixedFee: '0.25', maxFee: '3' }), '5000').fee).toBe('3.00');
  });
});

describe('who pays', () => {
  it('the source pays amount + fee; the destination gets the amount', () => {
    expect(quoteTransferFee(instapay, '1000')).toMatchObject({ payer: 'source', sourceDebit: '1001.00', destinationCredit: '1000.00' });
  });

  it('or, when configured, the destination receives amount − fee', () => {
    expect(quoteTransferFee({ ...instapay, payer: 'destination' }, '1000')).toMatchObject({ payer: 'destination', sourceDebit: '1000.00', destinationCredit: '999.00' });
    expect(() => quoteTransferFee(rule({ method: 'fixed', fixedFee: '5', payer: 'destination' }), '5')).toThrow(/لا تقل عن مبلغ التحويل/);
  });
});

describe('validation', () => {
  it('an enabled rule must be complete', () => {
    expect(transferFeeRuleProblem(rule({ method: null }))?.field).toBe('transferFeeMethod');
    expect(transferFeeRuleProblem(rule({ method: 'fixed' }))?.field).toBe('transferFeeFixed');
    expect(transferFeeRuleProblem(rule({ method: 'percentage' }))?.field).toBe('transferFeePercent');
    expect(transferFeeRuleProblem(rule({ method: 'per_unit', perUnitFee: '1' }))?.field).toBe('transferFeeUnitAmount');
    expect(transferFeeRuleProblem({ ...instapay, minFee: '30' })?.field).toBe('transferFeeMax');
    expect(transferFeeRuleProblem({ ...instapay, enabled: false, method: null })).toBeNull();
    expect(() => quoteTransferFee(rule({ method: 'fixed' }), '100')).toThrow(/غير مكتمل/);
  });

  it('the wallet schema defaults to no fee and checks an enabled rule', () => {
    const base = { name: 'إنستاباي', type: 'e_wallet', openingDate: '2026-01-01' };
    const off = walletCreateSchema.safeParse(base);
    expect(off.success && off.data).toMatchObject({ transferFeeEnabled: false, transferFeeUnitRounding: 'proportional', transferFeePayer: 'source' });
    const bad = walletCreateSchema.safeParse({ ...base, transferFeeEnabled: true, transferFeeMethod: 'per_unit', transferFeePerUnit: '1' });
    expect(bad.success ? [] : bad.error.issues.map((i) => i.path.join('.'))).toEqual(['transferFeeUnitAmount']);
    const ok = walletCreateSchema.safeParse({ ...base, transferFeeEnabled: true, transferFeeMethod: 'per_unit', transferFeePerUnit: '1', transferFeeUnitAmount: '1000', transferFeeMin: '0.5', transferFeeMax: '20', transferFeeFixed: '' });
    expect(ok.success && ok.data).toMatchObject({ transferFeeUnitAmount: '1000.00', transferFeeFixed: null, transferFeeMin: '0.50' });
  });
});
