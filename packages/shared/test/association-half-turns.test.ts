import { describe, expect, it } from 'vitest';
import {
  associationCollectionTurns,
  associationCreateSchema,
  associationTotal,
  associationUpdateSchema,
  collectionTurnLayouts,
  collectionTurnWeights,
  collectionTurnsProblem,
  halfTurnsProblem,
  resolveAssociationAmounts,
  storedHalfTurns,
} from '../src';

// «ليا دورين بس كل دور نص فرد»: one share held as two half turns.
const terms = (shares: string) => {
  const { installmentAmount, shareAmount } = resolveAssociationAmounts({ shares, shareAmount: '1000' });
  return { installmentAmount, shareAmount, installmentsCount: 10, startDate: '2026-01-01', frequency: 'monthly' as const };
};

describe('half turns: splitting shares into «نص فرد» turns', () => {
  it('the default split is unchanged (null / undefined)', () => {
    expect(collectionTurnWeights('1')).toEqual(['1']);
    expect(collectionTurnWeights('1', null)).toEqual(['1']);
    expect(collectionTurnWeights('1.5')).toEqual(['1', '0.5']);
    expect(collectionTurnWeights('2')).toEqual(['1', '1']);
    expect(collectionTurnWeights('0.5')).toEqual(['0.5']);
  });

  it('1 share as two half turns; 2 shares as 1 whole + 2 halves or 4 halves; 1.5 as 3 halves', () => {
    expect(collectionTurnWeights('1', 2)).toEqual(['0.5', '0.5']);
    expect(collectionTurnWeights('2', 2)).toEqual(['1', '0.5', '0.5']);
    expect(collectionTurnWeights('2', 4)).toEqual(['0.5', '0.5', '0.5', '0.5']);
    expect(collectionTurnWeights('1.5', 3)).toEqual(['0.5', '0.5', '0.5']);
    expect(collectionTurnWeights('2', 0)).toEqual(['1', '1']);
  });

  it('refuses splits that do not fit the shares', () => {
    expect(halfTurnsProblem('1', 1)).not.toBeNull(); // would leave half a share as a whole turn
    expect(halfTurnsProblem('1', 3)).not.toBeNull(); // more than the share holds
    expect(halfTurnsProblem('1.5', 2)).not.toBeNull();
    expect(halfTurnsProblem('1', -2)).not.toBeNull();
    expect(halfTurnsProblem('1', 2)).toBeNull();
    expect(() => collectionTurnWeights('1', 1)).toThrow(RangeError);
  });

  it('lists every split for a picker, the default first', () => {
    expect(collectionTurnLayouts('1').map((l) => l.halfTurns)).toEqual([0, 2]);
    expect(collectionTurnLayouts('1.5').map((l) => l.halfTurns)).toEqual([1, 3]);
    expect(collectionTurnLayouts('2').map((l) => l.halfTurns)).toEqual([0, 2, 4]);
    expect(collectionTurnLayouts('0.5').map((l) => l.halfTurns)).toEqual([1]);
  });

  it('stores null for the default split', () => {
    expect(storedHalfTurns('1', 0)).toBeNull();
    expect(storedHalfTurns('1.5', 1)).toBeNull();
    expect(storedHalfTurns('1', 2)).toBe(2);
    expect(storedHalfTurns('1', undefined)).toBeNull();
  });

  it('two half turns of one share collect half the pot each, and together exactly what one share pays in', () => {
    const t = terms('1');
    const weights = collectionTurnWeights('1', 2);
    const turns = associationCollectionTurns(
      t,
      weights.map((w, i) => ({ id: i + 1, turnNumber: i + 1, periodNumber: [3, 8][i]!, weight: w, linkedReceived: '0' })),
      { receivedAmount: '0', today: '2025-12-01' },
    );
    expect(t.installmentAmount).toBe('1000.00'); // one share's installment, unchanged
    expect(turns.map((x) => x.amount)).toEqual(['5000.00', '5000.00']); // pool 10 × 1,000, halved
    expect(turns.reduce((s, x) => s + Number(x.amount), 0).toFixed(2)).toBe(associationTotal(t));
  });

  it('turn checks use the split: two different periods are needed', () => {
    expect(collectionTurnsProblem('1', 10, [3], 2)).not.toBeNull();
    expect(collectionTurnsProblem('1', 10, [3, 3], 2)).not.toBeNull();
    expect(collectionTurnsProblem('1', 10, [3, 8], 2)).toBeNull();
    expect(collectionTurnsProblem('1', 10, [3, 8], 1)).not.toBeNull();
    expect(collectionTurnsProblem('1', 10, [3, 8])).not.toBeNull(); // default: one turn
  });
});

describe('schemas accept halfTurns', () => {
  const base = { name: 'جمعية', shareAmount: '1000', installmentsCount: 10, startDate: '2026-01-01' };

  it('create: 1 share, two half turns', () => {
    const r = associationCreateSchema.safeParse({ ...base, shares: '1', halfTurns: 2, collectionTurns: [3, 8] });
    expect(r.success).toBe(true);
    expect(r.data?.halfTurns).toBe(2);
    expect(r.data?.installmentAmount).toBe('1000.00');
  });

  it('create: the default split is stored as null, and a split that does not fit is reported on halfTurns', () => {
    expect(associationCreateSchema.parse({ ...base, shares: '1', halfTurns: 0 }).halfTurns).toBeNull();
    expect(associationCreateSchema.parse({ ...base, shares: '1' }).halfTurns).toBeNull();
    const bad = associationCreateSchema.safeParse({ ...base, shares: '1', halfTurns: 1 });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues.map((i) => i.path.join('.'))).toContain('halfTurns');
  });

  it('create: two turns are required once the share is split', () => {
    const r = associationCreateSchema.safeParse({ ...base, shares: '1', halfTurns: 2, collectionTurns: [3] });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.path.join('.'))).toContain('collectionTurns');
  });

  it('update accepts halfTurns (and null for the default)', () => {
    expect(associationUpdateSchema.parse({ halfTurns: 2 }).halfTurns).toBe(2);
    expect(associationUpdateSchema.parse({ halfTurns: null }).halfTurns).toBeNull();
    expect(associationUpdateSchema.safeParse({ halfTurns: 1.5 }).success).toBe(false);
  });
});
