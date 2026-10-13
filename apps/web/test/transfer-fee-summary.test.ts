import type { WalletTransferFeeFields } from '@pfm/shared';
import { describe, expect, it } from 'vitest';
import { transferFeeSummary } from '../src/features/wallets/TransferFeeSection';

const base: WalletTransferFeeFields = {
  transferFeeEnabled: true,
  transferFeeMethod: 'fixed',
  transferFeeFixed: '2.50',
  transferFeePercent: null,
  transferFeePerUnit: null,
  transferFeeUnitAmount: null,
  transferFeeUnitRounding: 'proportional',
  transferFeeMin: null,
  transferFeeMax: null,
  transferFeePayer: 'source',
};

describe('transferFeeSummary', () => {
  it('is null when no fee applies', () => {
    expect(transferFeeSummary({ ...base, transferFeeEnabled: false })).toBeNull();
    expect(transferFeeSummary({ ...base, transferFeeMethod: null })).toBeNull();
  });

  it('states the method, limits and who pays', () => {
    expect(transferFeeSummary(base)).toBe('2.50 ج.م · تُخصم من هذه المحفظة فوق المبلغ');
    const pct = transferFeeSummary({ ...base, transferFeeMethod: 'percentage', transferFeePercent: '0.1', transferFeeFixed: null, transferFeeMin: '1', transferFeeMax: '20', transferFeePayer: 'destination' });
    expect(pct).toBe('0.1% من المبلغ · حد أدنى 1.00 ج.م · حد أقصى 20.00 ج.م · تُخصم من المبلغ الواصل للمستلم');
    const unit = transferFeeSummary({ ...base, transferFeeMethod: 'per_unit', transferFeePerUnit: '1', transferFeeUnitAmount: '1000', transferFeeFixed: '0.50' });
    expect(unit).toBe('1.00 ج.م لكل 1,000.00 ج.م · + 0.50 ج.م ثابتة · تُخصم من هذه المحفظة فوق المبلغ');
  });
});

describe('transferFeeSummary percent', () => {
  it('shows the stored percentage without trailing zeros', () => {
    expect(transferFeeSummary({ ...base, transferFeeMethod: 'percentage', transferFeePercent: '0.1000', transferFeeFixed: null })).toBe('0.1% من المبلغ · تُخصم من هذه المحفظة فوق المبلغ');
  });
});
