/**
 * Display order of wallets: a predefined sort reorders a copy (the custom
 * order passed in never changes), archived wallets stay last, ties keep the
 * custom order; moving one wallet leaves the others in place.
 */
import { describe, expect, it } from 'vitest';
import { dropWallet, moveWallet, sortWallets } from '../src';

const w = (id: number, name: string, balance: string, status = 'active') => ({ id, name, status, balance: { balance } });
// The custom order, as the API lists it.
const custom = [w(1, 'محفظة الجيب', '500.00'), w(2, 'البنك الأهلي', '12000.50'), w(3, 'أموال الطوارئ', '-20.00'), w(4, 'قديمة', '0.00', 'archived'), w(5, 'بنك مصر', '500.00')];
const ids = (list: { id: number }[]) => list.map((x) => x.id);

describe('sortWallets', () => {
  it('custom keeps the given order, archived last', () => {
    expect(ids(sortWallets(custom, 'custom'))).toEqual([1, 2, 3, 5, 4]);
  });
  it('by name (Arabic, alef forms equal), by balance either way; ties keep the custom order', () => {
    expect(ids(sortWallets(custom, 'name'))).toEqual([2, 3, 5, 1, 4]);
    expect(ids(sortWallets(custom, 'balance_desc'))).toEqual([2, 1, 5, 3, 4]);
    expect(ids(sortWallets(custom, 'balance_asc'))).toEqual([3, 1, 5, 2, 4]);
  });
  it('never changes the list it is given', () => {
    const copy = [...custom];
    sortWallets(custom, 'balance_desc');
    expect(custom).toEqual(copy);
  });
  it('large balances compare exactly (no floating point)', () => {
    const big = [w(1, 'أ', '99999999999999.99'), w(2, 'ب', '99999999999999.98')];
    expect(ids(sortWallets(big, 'balance_asc'))).toEqual([2, 1]);
  });
});

describe('moveWallet', () => {
  it('moves one wallet to a position, the rest keeping their order; clamps out-of-range targets', () => {
    expect(moveWallet([1, 2, 3, 4], 4, 0)).toEqual([4, 1, 2, 3]);
    expect(moveWallet([1, 2, 3, 4], 1, 2)).toEqual([2, 3, 1, 4]);
    expect(moveWallet([1, 2, 3, 4], 2, 99)).toEqual([1, 3, 4, 2]);
    expect(moveWallet([1, 2, 3, 4], 3, -5)).toEqual([3, 1, 2, 4]);
  });
});

describe('dropWallet', () => {
  it('drops a wallet before or after any other wallet, the rest shifting to make room', () => {
    // Forwards.
    expect(dropWallet([1, 2, 3, 4, 5], 1, 4, 'before')).toEqual([2, 3, 1, 4, 5]);
    expect(dropWallet([1, 2, 3, 4, 5], 1, 4, 'after')).toEqual([2, 3, 4, 1, 5]);
    expect(dropWallet([1, 2, 3, 4, 5], 1, 5, 'after')).toEqual([2, 3, 4, 5, 1]);
    // Backwards.
    expect(dropWallet([1, 2, 3, 4, 5], 5, 2, 'before')).toEqual([1, 5, 2, 3, 4]);
    expect(dropWallet([1, 2, 3, 4, 5], 5, 2, 'after')).toEqual([1, 2, 5, 3, 4]);
    expect(dropWallet([1, 2, 3, 4, 5], 5, 1, 'before')).toEqual([5, 1, 2, 3, 4]);
  });
  it('dropping next to where it already is, onto itself, or with an unknown id changes nothing', () => {
    expect(dropWallet([1, 2, 3], 2, 1, 'after')).toEqual([1, 2, 3]);
    expect(dropWallet([1, 2, 3], 2, 3, 'before')).toEqual([1, 2, 3]);
    expect(dropWallet([1, 2, 3], 2, 2, 'before')).toEqual([1, 2, 3]);
    expect(dropWallet([1, 2, 3], 9, 2, 'before')).toEqual([1, 2, 3]);
    expect(dropWallet([1, 2, 3], 2, 9, 'after')).toEqual([1, 2, 3]);
  });
  it('keeps every wallet exactly once', () => {
    const ids = [7, 3, 9, 1, 4, 8];
    for (const id of ids)
      for (const target of ids)
        for (const side of ['before', 'after'] as const) {
          const next = dropWallet(ids, id, target, side);
          expect([...next].sort((a, b) => a - b)).toEqual([...ids].sort((a, b) => a - b));
        }
  });
});
