import { describe, expect, it } from 'vitest';
import {
  CONSOLIDATION_SETTING_KEYS,
  CONSOLIDATION_SETTING_LABELS,
  WALLET_MOVEMENT_CLASS,
  WALLET_MOVEMENT_EFFECT,
  WALLET_MOVEMENT_LABELS,
  computeWalletBalance,
  consolidatedWalletName,
  consolidationConfirmSchema,
  consolidationOutcome,
  consolidationPreviewSchema,
  consolidationTreatmentProblem,
  isCountedAsExpense,
  isCountedAsIncome,
} from '../src';

describe('wallet consolidation (P1·S8)', () => {
  it('the adjustment is its own class: lowers the wallet, never income, expense or savings', () => {
    expect(WALLET_MOVEMENT_EFFECT.consolidation_adjustment_out).toBe(-1);
    expect(WALLET_MOVEMENT_EFFECT.consolidation_adjustment_in).toBe(1);
    for (const k of ['consolidation_adjustment_out', 'consolidation_adjustment_in'] as const) {
      expect(WALLET_MOVEMENT_CLASS[k]).toBe('adjustment');
      expect(isCountedAsIncome(k)).toBe(false);
      expect(isCountedAsExpense(k)).toBe(false);
      expect(WALLET_MOVEMENT_LABELS[k]).toBe('تسوية دمج حسابات');
    }
    expect(computeWalletBalance('1700', { transfer_in: '2000', expense: '300', consolidation_adjustment_out: '1700' }).balance).toBe('1700.00');
  });

  it('a treatment closes the balance exactly; a wallet below zero is never merged', () => {
    expect(consolidationTreatmentProblem('1700', '1700', '0')).toBeNull();
    expect(consolidationTreatmentProblem('1700', '1000', '700')).toBeNull();
    expect(consolidationTreatmentProblem('0', '0', '0')).toBeNull();
    expect(consolidationTreatmentProblem('1700', '1000', '0')).toBe('sum_mismatch');
    expect(consolidationTreatmentProblem('-5', '0', '0')).toBe('negative_balance');
    expect(consolidationOutcome({ sourceBalance: '1700', targetBalance: '13000', transferAmount: '1000', adjustmentAmount: '700' })).toEqual({
      sourceBalance: '0.00',
      targetBalance: '14000.00',
      netWorthChange: '-700.00',
    });
  });

  it('names, labels and request shapes', () => {
    expect(consolidatedWalletName('كارت الأهلي')).toBe('كارت الأهلي (سجل قديم)');
    expect(consolidatedWalletName('x'.repeat(100)).length).toBe(100);
    expect(CONSOLIDATION_SETTING_KEYS.every((k) => CONSOLIDATION_SETTING_LABELS[k])).toBe(true);
    const request = consolidationPreviewSchema.parse({ sourceWalletId: 1, targetWalletId: 2, date: '2026-12-01', instrument: { kind: 'debit_card', lastFour: '' } });
    expect(request).toMatchObject({ transferAmount: '0.00', adjustmentAmount: '0.00', renameSource: false, bankBalance: null, instrument: { name: '', lastFour: null } });
    expect(consolidationPreviewSchema.safeParse({ sourceWalletId: 1, targetWalletId: 2, date: '2026-12-01', instrument: { kind: 'debit_card' }, transferAmount: '-1' }).success).toBe(false);
    expect(consolidationConfirmSchema.safeParse({ sourceWalletId: 1, targetWalletId: 2, date: '2026-12-01', instrument: { kind: 'debit_card' }, previewHash: 'x', requestId: crypto.randomUUID() }).success).toBe(false);
  });
});
