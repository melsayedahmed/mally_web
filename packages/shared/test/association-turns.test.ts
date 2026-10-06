/**
 * Collection turns: every share has its own turn; one turn collects one
 * slot's pot (total shares × contribution per share), never the member's
 * whole total at once; a half share collects half a pot.
 */
import { describe, expect, it } from 'vitest';
import {
  type AssociationFrequency,
  type CollectionTurnInput,
  associationAction,
  associationCollectionTurns,
  associationPoolPerPeriod,
  associationShareName,
  associationTotal,
  collectionTurnAmount,
  collectionTurnWeights,
  collectionTurnsProblem,
  resolveAssociationAmounts,
} from '../src';

const START = '2026-01-01';
const assoc = (shares: string, frequency: AssociationFrequency = 'monthly') => {
  const { installmentAmount, shareAmount } = resolveAssociationAmounts({ shares, shareAmount: '1000' });
  return { installmentAmount, shareAmount, installmentsCount: 10, startDate: START, frequency };
};
const turnsAt = (periods: number[], shares: string, linked: Record<number, string> = {}): CollectionTurnInput[] => {
  const weights = collectionTurnWeights(shares);
  return periods.map((p, i) => ({ id: i + 1, turnNumber: i + 1, periodNumber: p, weight: weights[i]!, linkedReceived: linked[i + 1] ?? '0' }));
};

describe('one turn per share; each turn collects one slot’s pot', () => {
  it('pool per period = total shares (10 periods) × 1,000 = 10,000 — the amount of ONE turn', () => {
    expect(associationPoolPerPeriod('1000', 10)).toBe('10000.00');
    expect(collectionTurnAmount('1000', 10, '1')).toBe('10000.00');
    expect(collectionTurnAmount('1000', 10, '0.5')).toBe('5000.00');
  });

  it.each([
    ['1', ['1'], '1000.00', ['10000.00'], '10000.00'],
    ['2', ['1', '1'], '2000.00', ['10000.00', '10000.00'], '20000.00'],
    ['3', ['1', '1', '1'], '3000.00', ['10000.00', '10000.00', '10000.00'], '30000.00'],
    ['1.5', ['1', '0.5'], '1500.00', ['10000.00', '5000.00'], '15000.00'],
    ['0.5', ['0.5'], '500.00', ['5000.00'], '5000.00'],
  ])('%s share(s) → turns %j, pays %s a period, collects %j = %s', (shares, weights, installment, perTurn, total) => {
    const a = assoc(shares);
    expect(collectionTurnWeights(shares)).toEqual(weights);
    expect(a.installmentAmount).toBe(installment);
    const turns = associationCollectionTurns(a, turnsAt([1, 4, 7].slice(0, weights.length), shares), { receivedAmount: '0', today: '2025-12-01' });
    expect(turns.map((t) => t.amount)).toEqual(perTurn);
    // Everything collected over all turns = everything paid over all periods.
    expect(turns.reduce((s, t) => s + Number(t.amount), 0).toFixed(2)).toBe(total);
    expect(associationTotal(a)).toBe(total);
  });

  it('share names', () => {
    expect([1, 2, 3, 11].map((n) => associationShareName(n))).toEqual(['الحصة الأولى', 'الحصة الثانية', 'الحصة الثالثة', 'الحصة رقم 11']);
    expect(associationShareName(2, '0.5')).toBe('الحصة الثانية (نصف حصة)');
  });

  it('a quarter share has no valid turn', () => {
    expect(() => collectionTurnWeights('1.25')).toThrow();
  });
});

describe('choosing turns', () => {
  it('none yet, or exactly one per share, each a different period of the association', () => {
    expect(collectionTurnsProblem('2', 10, [])).toBeNull();
    expect(collectionTurnsProblem('2', 10, [3, 7])).toBeNull();
    expect(collectionTurnsProblem('1.5', 10, [2, 9])).toBeNull();
    expect(collectionTurnsProblem('2', 10, [3, 3])).toMatch(/نفس الفترة/); // duplicate
    expect(collectionTurnsProblem('2', 10, [3])).toMatch(/2 أدوار/); // one missing
    expect(collectionTurnsProblem('1', 10, [3, 7])).toMatch(/دور استلام واحد/); // one too many
    expect(collectionTurnsProblem('2', 10, [0, 7])).toMatch(/من الفترة 1 إلى 10/);
    expect(collectionTurnsProblem('2', 10, [3, 11])).toMatch(/من الفترة 1 إلى 10/);
    // Capacity: 10 periods = 10 collection slots.
    expect(collectionTurnsProblem('11', 10, [])).toMatch(/أكبر من عدد الفترات/);
    expect(collectionTurnsProblem('10', 10, [])).toBeNull();
  });
});

describe('collecting turn by turn (2 shares, turns in months 3 and 7)', () => {
  const a = assoc('2');
  const state = (
    today: string,
    linked: Record<number, string> = {},
    receivedAmount = Object.values(linked)
      .reduce((s, v) => s + Number(v), 0)
      .toFixed(2),
  ) => associationCollectionTurns(a, turnsAt([3, 7], '2', linked), { receivedAmount, today });

  it('month 3: «استلام الجمعية» for 10,000 — not 20,000', () => {
    const turns = state('2026-03-10');
    expect(turns.map((t) => [t.label, t.periodLabel, t.date, t.status])).toEqual([
      ['الحصة الأولى', 'الشهر 3', '2026-03-01', 'current'],
      ['الحصة الثانية', 'الشهر 7', '2026-07-01', 'upcoming'],
    ]);
    expect(associationAction(a, { currentInstallment: 2, turns })).toEqual({ kind: 'collect', amount: '10000.00', number: 3, turnId: 1 });
  });

  it('first turn collected: it shows as collected, the second stays upcoming, the button goes back to paying 2,000', () => {
    const turns = state('2026-03-20', { 1: '10000.00' });
    expect(turns.map((t) => [t.status, t.receivedAmount, t.remainingAmount])).toEqual([
      ['collected', '10000.00', '0.00'],
      ['upcoming', '0.00', '10000.00'],
    ]);
    expect(associationAction(a, { currentInstallment: 3, turns })).toEqual({ kind: 'pay', amount: '2000.00', number: 4, turnId: null });
  });

  it('month 7: the second turn, again 10,000; then both collected', () => {
    expect(associationAction(a, { currentInstallment: 6, turns: state('2026-07-05', { 1: '10000.00' }) })).toEqual({
      kind: 'collect',
      amount: '10000.00',
      number: 7,
      turnId: 2,
    });
    const done = state('2026-07-05', { 1: '10000.00', 2: '10000.00' });
    expect(done.every((t) => t.status === 'collected')).toBe(true);
    expect(associationAction(a, { currentInstallment: 7, turns: done }).kind).toBe('pay');
  });

  it('a turn whose period passed without a recorded collection is «missed»', () => {
    expect(state('2026-05-01').map((t) => t.status)).toEqual(['missed', 'upcoming']);
    expect(state('2027-01-01').map((t) => t.status)).toEqual(['missed', 'missed']);
  });

  it('payouts recorded before turns existed fill the turns in period order', () => {
    expect(state('2026-08-01', {}, '10000.00').map((t) => t.status)).toEqual(['collected', 'missed']);
    expect(state('2026-08-01', {}, '15000.00').map((t) => [t.receivedAmount, t.remainingAmount])).toEqual([
      ['10000.00', '0.00'],
      ['5000.00', '5000.00'],
    ]);
  });
});

describe('three shares (turns 1, 5, 9) and the same rule weekly', () => {
  it('each turn 10,000; 3,000 a period; 30,000 in all', () => {
    for (const f of ['monthly', 'biweekly', 'weekly'] as const) {
      const a = assoc('3', f);
      const turns = associationCollectionTurns(a, turnsAt([1, 5, 9], '3'), { receivedAmount: '0', today: START });
      expect(a.installmentAmount).toBe('3000.00');
      expect(turns.map((t) => t.amount)).toEqual(['10000.00', '10000.00', '10000.00']);
      expect(associationAction(a, { currentInstallment: 0, turns })).toMatchObject({ kind: 'collect', amount: '10000.00', number: 1 });
    }
  });
});
