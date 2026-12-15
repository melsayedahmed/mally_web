/** «عم فلوس» comments: the most telling angle first, the real figures filled in, the same expense always the same message. Illustrative numbers. */
import { describe, expect, it } from 'vitest';
import { UNCLE_MONEY_TONES, type UncleMoneyFacts, uncleMoneyAngle, uncleMoneyComment } from '../src/uncle-money';

const base: UncleMoneyFacts = { amount: 350, currency: 'ج.م', hour: 14, category: 'أكل', monthSpent: 4000, monthIncome: 20000, categoryMonthSpent: 900, categoryBudget: null, expensesToday: 1, daysLeftInMonth: 17 };

describe('uncle money comments', () => {
  it('picks the most telling angle', () => {
    expect(uncleMoneyAngle({ ...base, categoryBudget: 800 })).toBe('over_budget');
    expect(uncleMoneyAngle({ ...base, categoryBudget: 1000 })).toBe('near_budget');
    expect(uncleMoneyAngle({ ...base, categoryBudget: 5000, hour: 2 })).toBe('late_night');
    expect(uncleMoneyAngle({ ...base, amount: 2500 })).toBe('big_share');
    expect(uncleMoneyAngle({ ...base, expensesToday: 6 })).toBe('many_today');
    expect(uncleMoneyAngle({ ...base, monthSpent: 25000 })).toBe('month_over_income');
    expect(uncleMoneyAngle(base)).toBe('plain');
    expect(uncleMoneyAngle({ ...base, monthIncome: 0, amount: 99999 })).toBe('plain');
  });

  it('fills in the figures; no placeholder is left; the same seed gives the same message', () => {
    const late = uncleMoneyComment({ ...base, hour: 2 }, 'ruthless', 7);
    expect(late).toMatch(/2 بالليل/);
    expect(late).toContain('350 ج.م');
    const over = uncleMoneyComment({ ...base, categoryBudget: 800, categoryMonthSpent: 1250 }, 'honest', 0);
    expect(over).toContain('«أكل»');
    expect(over).toContain('450 ج.م');
    for (const tone of UNCLE_MONEY_TONES) {
      for (let seed = 0; seed < 4; seed++) {
        for (const f of [base, { ...base, categoryBudget: 800 }, { ...base, categoryBudget: 1000 }, { ...base, hour: 1 }, { ...base, amount: 5000 }, { ...base, expensesToday: 7 }, { ...base, monthSpent: 30000 }]) {
          const text = uncleMoneyComment(f, tone, seed);
          expect(text).not.toMatch(/\{[a-z]\}/);
          expect(text.length).toBeLessThan(200);
          expect(uncleMoneyComment(f, tone, seed)).toBe(text);
        }
      }
    }
    expect(uncleMoneyComment(base, 'gentle', 1)).not.toBe(uncleMoneyComment(base, 'gentle', 0));
    expect(uncleMoneyComment({ ...base, amount: 12500 }, 'honest', 0)).toContain('12,500 ج.م');
  });
});
