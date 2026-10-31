import { describe, expect, it } from 'vitest';
import { paidLadderReached, paidLadderRung } from '../src/referrals';

describe('the paid referral ladder', () => {
  it('rungs: 2 → 1 month, 5 → 3, 10 → 6, 20 → 12, then 12 more at every doubling', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(paidLadderRung)).toEqual([
      { threshold: 2, months: 1 },
      { threshold: 5, months: 3 },
      { threshold: 10, months: 6 },
      { threshold: 20, months: 12 },
      { threshold: 40, months: 12 },
      { threshold: 80, months: 12 },
      { threshold: 160, months: 12 },
    ]);
  });

  it('reached at each boundary, never just below it; months are cumulative', () => {
    const at = (n: number) => paidLadderReached(n);
    expect([0, 1, 2, 4, 5, 9, 10, 19, 20, 39, 40, 79, 80].map((n) => [n, at(n).rungs, at(n).months])).toEqual([
      [0, 0, 0],
      [1, 0, 0],
      [2, 1, 1],
      [4, 1, 1],
      [5, 2, 4],
      [9, 2, 4],
      [10, 3, 10],
      [19, 3, 10],
      [20, 4, 22],
      [39, 4, 22],
      [40, 5, 34],
      [79, 5, 34],
      [80, 6, 46],
    ]);
  });
});
