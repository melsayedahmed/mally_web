import { describe, expect, it } from 'vitest';
import { OPENING_BALANCE_MSG, OPENING_BALANCE_TYPE_MSG, openingBalanceMessage, openingBalanceProblem } from '../src';

/** The opening-balance rule (P1·S3): below zero only for a credit card's ledger, by its card link — never the type. */
describe('openingBalanceProblem', () => {
  it('zero or more is always fine', () => {
    for (const openingBalance of ['0', '0.00', '-0', '15000.50']) {
      expect(openingBalanceProblem({ openingBalance, type: 'cash', isCreditCard: false })).toBeNull();
    }
  });

  it('a credit card’s ledger may start below zero, and change to another negative value', () => {
    expect(openingBalanceProblem({ openingBalance: '-700', type: 'card', isCreditCard: true })).toBeNull();
    expect(openingBalanceProblem({ openingBalance: '-900', type: 'card', isCreditCard: true, previous: { openingBalance: '-700.00' } })).toBeNull();
  });

  it('a new wallet below zero is refused whatever its type — the type «card» decides nothing', () => {
    for (const type of ['cash', 'bank', 'e_wallet', 'card', 'other']) {
      expect(openingBalanceProblem({ openingBalance: '-0.01', type, isCreditCard: false }), type).toBe('negative');
    }
  });

  it('a wallet kept from before the rule keeps its own negative value (however it is written), never another', () => {
    const previous = { openingBalance: '-20.00' };
    expect(openingBalanceProblem({ openingBalance: '-20', type: 'card', isCreditCard: false, previous })).toBeNull();
    expect(openingBalanceProblem({ openingBalance: '-30', type: 'card', isCreditCard: false, previous })).toBe('negative');
    expect(openingBalanceProblem({ openingBalance: '0', type: 'card', isCreditCard: false, previous })).toBeNull();
    // While negative it stays «card» (the database allows a negative opening balance only for that type).
    expect(openingBalanceProblem({ openingBalance: '-20.00', type: 'cash', isCreditCard: false, previous })).toBe('type_change');
    // Once at zero or more, it never goes below zero again.
    expect(openingBalanceProblem({ openingBalance: '-20', type: 'card', isCreditCard: false, previous: { openingBalance: '0.00' } })).toBe('negative');
  });

  it('each problem has its message', () => {
    expect(openingBalanceMessage('negative')).toBe(OPENING_BALANCE_MSG);
    expect(openingBalanceMessage('type_change')).toBe(OPENING_BALANCE_TYPE_MSG);
  });
});
