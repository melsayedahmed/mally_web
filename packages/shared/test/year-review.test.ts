/** «ملخص السنة»: the persona and «عم فلوس»'s last word are rules on the year's figures (no AI); the first rule that fits wins. */
import { describe, expect, it } from 'vitest';
import { appBannerCreateSchema, fillRemaining, yearPersona, yearUncleLine } from '../src';

const base = { savingsRate: 12, bestStreak: 5, transactions: 80, topCategory: { name: 'أكل', share: 20 } };

describe('year persona', () => {
  it('the first rule that fits: saver, steady, fan, tracker, generous, balanced', () => {
    expect(yearPersona({ ...base, savingsRate: 30, bestStreak: 40 }).key).toBe('saver');
    expect(yearPersona({ ...base, bestStreak: 30 }).key).toBe('steady');
    expect(yearPersona({ ...base, topCategory: { name: 'أكل', share: 35 } })).toMatchObject({ key: 'fan', title: 'ملك أكل' });
    expect(yearPersona({ ...base, transactions: 300 }).key).toBe('tracker');
    expect(yearPersona({ ...base, savingsRate: -5 }).key).toBe('generous');
    expect(yearPersona(base).key).toBe('balanced');
    expect(yearPersona({ ...base, savingsRate: null, topCategory: null }).key).toBe('balanced');
  });

  it('«عم فلوس» by the savings rate, naming next year', () => {
    expect(yearUncleLine(null, 2026)).toContain('سجّل دخلك');
    expect(yearUncleLine(45, 2026)).toContain('2027');
    expect(yearUncleLine(15, 2026)).toContain('2027');
    expect(yearUncleLine(3, 2026)).toContain('2027');
    expect(yearUncleLine(-10, 2026)).toContain('بميزانية');
  });
});

describe('app banner form', () => {
  it('defaults, colours lower-cased, and the rules between fields', () => {
    const ok = appBannerCreateSchema.parse({ title: 'x', startsOn: '2026-12-01', endsOn: '2026-12-31', backgroundColor: '#ABCDEF' });
    expect(ok).toMatchObject({ action: 'none', priority: 100, active: true, backgroundColor: '#abcdef', body: null });
    const bad = appBannerCreateSchema.safeParse({ title: 'x', startsOn: '2026-12-31', endsOn: '2026-12-01', action: 'year_review' });
    expect(bad.success).toBe(false);
    expect(bad.error!.issues.map((i) => i.path[0]).sort()).toEqual(['endsOn', 'year']);
  });

  it('the locked words name the records left', () => {
    expect(fillRemaining('فاضل {0} معاملة', 24)).toBe('فاضل 24 معاملة');
  });
});
