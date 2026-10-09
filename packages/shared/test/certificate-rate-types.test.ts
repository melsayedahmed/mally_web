/**
 * Certificate rate types: fixed, variable, floating and declining. A rate
 * change applies from the first monthly accrual period starting on or after
 * its effective date; with no change the figures are exactly the fixed ones.
 */
import { describe, expect, it } from 'vitest';
import {
  PAYOUT_FREQUENCIES,
  type CertificatePlanTerms,
  certificateCreateSchema,
  certificateFigures,
  certificateRateChangeCreateSchema,
  certificateRateOn,
  certificateReturnSchedule,
  decliningRateChanges,
  floatingRate,
} from '../src';

const cents = (s: { expectedAmount: string }[]) => s.reduce((acc, r) => acc + Math.round(Number(r.expectedAmount) * 100), 0);
const amounts = (t: CertificatePlanTerms) => certificateReturnSchedule(t).map((r) => r.expectedAmount);

// 100,000 at 24% for 2 years, issued 2026-01-15, maturing 2028-01-15.
const base = { principal: '100000', annualRatePercent: '24', maturityDate: '2028-01-15', durationYears: 2 } as const;

describe('fixed rate stays exactly as before', () => {
  it.each(PAYOUT_FREQUENCIES)('%s: no rate type, fixed, and a variable rate without changes give the same schedule', (payoutFrequency) => {
    const terms = { principal: '3000', annualRatePercent: '21.25', maturityDate: '2028-02-29', durationYears: 3, payoutFrequency };
    const before = certificateReturnSchedule(terms);
    expect(certificateReturnSchedule({ ...terms, rateType: 'fixed' })).toEqual(before);
    expect(certificateReturnSchedule({ ...terms, rateType: 'variable', rateChanges: [] })).toEqual(before);
    const f = certificateFigures(terms);
    expect(f).toMatchObject({ rateType: 'fixed', currentRatePercent: '21.25', averageRatePercent: '21.25' });
    expect(certificateFigures({ ...terms, rateType: 'variable' })).toEqual({ ...f, rateType: 'variable' });
  });

  it('a fixed certificate refuses rate changes', () => {
    expect(() => certificateFigures({ ...base, rateType: 'fixed', rateChanges: [{ effectiveDate: '2027-01-15', ratePercent: '20' }] })).toThrow(/الثابت/);
  });
});

describe('variable rate', () => {
  const cut = (effectiveDate: string, ratePercent = '18') => ({ ...base, rateType: 'variable' as const, rateChanges: [{ effectiveDate, ratePercent }] });

  it('a change applies from the first month starting on or after its date', () => {
    // Months start on the 15th: a change on 07-01 or 07-15 starts with the 07-15 month; on 07-16 with 08-15.
    const monthly = (d: string) => amounts({ ...cut(d), payoutFrequency: 'monthly' });
    expect(monthly('2026-07-01')).toEqual([...Array(6).fill('2000.00'), ...Array(18).fill('1500.00')]);
    expect(monthly('2026-07-15')).toEqual(monthly('2026-07-01'));
    expect(monthly('2026-07-16')).toEqual([...Array(7).fill('2000.00'), ...Array(17).fill('1500.00')]);
  });

  it('a payout spanning the change blends the months at each rate', () => {
    // Quarters start 01-15, 04-15, 07-15, 10-15 …; a change from 06-15 hits the second quarter's last month.
    const q = amounts({ ...cut('2026-06-15'), payoutFrequency: 'quarterly' });
    expect(q.slice(0, 3)).toEqual(['6000.00', '5500.00', '4500.00']);
    // 5 months at 2,000 + 19 at 1,500, whatever the frequency.
    expect(certificateFigures({ ...cut('2026-06-15'), payoutFrequency: 'quarterly' }).totalReturn).toBe('38500.00');
    expect(amounts({ ...cut('2026-06-15'), payoutFrequency: 'at_maturity' })).toEqual(['38500.00']);
  });

  it('figures: totals over the whole term, per-payout and one-year returns at the rate in effect', () => {
    const t = { ...cut('2026-07-15'), payoutFrequency: 'quarterly' as const };
    expect(certificateFigures(t)).toMatchObject({ currentRatePercent: '24', periodicReturn: '6000.00', annualReturn: '24000.00', totalReturn: '39000.00', averageRatePercent: '19.5' });
    expect(certificateFigures(t, '2026-08-01')).toMatchObject({ currentRatePercent: '18', periodicReturn: '4500.00', annualReturn: '18000.00', totalReturn: '39000.00' });
    expect(certificateRateOn(t, '2026-07-14')).toBe('24');
  });

  it('payments are rounded cumulatively and add up to the total', () => {
    const t: CertificatePlanTerms = {
      principal: '3000',
      annualRatePercent: '21.25',
      maturityDate: '2028-01-20',
      durationYears: 3,
      payoutFrequency: 'monthly',
      rateType: 'variable',
      rateChanges: [
        { effectiveDate: '2025-09-03', ratePercent: '19.333' },
        { effectiveDate: '2026-11-20', ratePercent: '23.1' },
      ],
    };
    const s = certificateReturnSchedule(t);
    expect(s.every((r) => /^\d+\.\d{2}$/.test(r.expectedAmount))).toBe(true);
    expect(cents(s)).toBe(Math.round(Number(certificateFigures(t).totalReturn) * 100));
  });

  it('rejects changes outside the term, on the same date twice, or with an invalid rate', () => {
    expect(() => certificateFigures(cut('2026-01-15'))).toThrow(/بعد تاريخ الإصدار/);
    expect(() => certificateFigures(cut('2028-01-15'))).toThrow(/قبل تاريخ الاستحقاق/);
    expect(() => certificateFigures(cut('2026-07-15', '0'))).toThrow(/نسبة العائد/);
    expect(() =>
      certificateFigures({ ...base, rateType: 'variable', rateChanges: [{ effectiveDate: '2026-07-15', ratePercent: '20' }, { effectiveDate: '2026-07-15', ratePercent: '19' }] }),
    ).toThrow(/بنفس التاريخ/);
  });
});

describe('declining rate', () => {
  // 100,000 for 3 years at 30% / 25% / 20%, maturing 2029-01-15.
  const declining = (payoutFrequency: CertificatePlanTerms['payoutFrequency']): CertificatePlanTerms => ({
    principal: '100000',
    annualRatePercent: '30',
    maturityDate: '2029-01-15',
    durationYears: 3,
    payoutFrequency,
    rateType: 'declining',
    rateChanges: decliningRateChanges('2029-01-15', 3, ['25', '20']),
  });

  it('each later year starts on its anniversary', () => {
    expect(decliningRateChanges('2029-01-15', 3, ['25', '20'])).toEqual([
      { effectiveDate: '2027-01-15', ratePercent: '25' },
      { effectiveDate: '2028-01-15', ratePercent: '20' },
    ]);
    // Anniversaries are counted back from maturity, like the payout dates.
    expect(decliningRateChanges('2028-02-29', 2, ['20'])).toEqual([{ effectiveDate: '2027-02-28', ratePercent: '20' }]);
  });

  it.each([
    ['monthly', ['2500.00', '2083.33', '1666.67']],
    ['quarterly', ['7500.00', '6250.00', '5000.00']],
    ['annual', ['30000.00', '25000.00', '20000.00']],
  ] as const)('%s: every year is paid at its own rate', (frequency, perYear) => {
    const s = amounts(declining(frequency));
    const n = s.length / 3;
    expect([s[0], s[n], s[2 * n]]).toEqual(perYear);
    expect(certificateFigures(declining(frequency))).toMatchObject({ totalReturn: '75000.00', averageRatePercent: '25', currentRatePercent: '30' });
  });

  it('at maturity: one payout with all three years', () => {
    expect(amounts(declining('at_maturity'))).toEqual(['75000.00']);
  });

  it('every year must be lower than the one before, for every year of the term', () => {
    expect(() => certificateFigures({ ...declining('quarterly'), rateChanges: decliningRateChanges('2029-01-15', 3, ['30', '20']) })).toThrow(/أقل من نسبة السنة السابقة/);
    expect(() => decliningRateChanges('2029-01-15', 3, ['25'])).toThrow(/السنة 3/);
    expect(() => decliningRateChanges('2027-01-15', 1, [])).toThrow(/سنتان/);
    expect(() => certificateFigures({ ...declining('quarterly'), rateChanges: [] })).toThrow(/عائد كل سنة/);
  });
});

describe('floating rate', () => {
  it('is the reference rate plus the margin (which may be negative)', () => {
    expect(floatingRate('27.25', '1.5')).toBe('28.75');
    expect(floatingRate('27.25', '-0.75')).toBe('26.5');
    expect(() => floatingRate('0.5', '-1')).toThrow(/أكبر من صفر/);
  });
});

describe('validation', () => {
  const create = (extra: Record<string, unknown>) =>
    certificateCreateSchema.safeParse({ certificateNumber: 'X', principal: '1000', maturityDate: '2028-01-15', durationYears: 2, ...extra });
  const fields = (r: ReturnType<typeof create>) => (r.success ? [] : r.error.issues.map((i) => i.path.join('.')).sort());

  it('defaults to a fixed rate and still requires the rate', () => {
    const r = create({ annualRatePercent: '20' });
    expect(r.success && r.data).toMatchObject({ rateType: 'fixed', annualRatePercent: '20', referenceRatePercent: null, rateMarginPercent: null, decliningRates: [] });
    expect(fields(create({}))).toEqual(['annualRatePercent']);
    // Reported together with the other missing fields.
    expect(fields(certificateCreateSchema.safeParse({}) as never)).toContain('annualRatePercent');
  });

  it('floating needs the reference rate and the margin; the rate is their sum', () => {
    expect(fields(create({ rateType: 'floating' }))).toEqual(['rateMarginPercent', 'referenceRatePercent']);
    const r = create({ rateType: 'floating', referenceRatePercent: '27.25', rateMarginPercent: '-1.25', annualRatePercent: '99' });
    expect(r.success && r.data).toMatchObject({ annualRatePercent: '26', referenceRatePercent: '27.25', rateMarginPercent: '-1.25' });
    expect(fields(create({ rateType: 'floating', referenceRatePercent: '1', rateMarginPercent: '-2' }))).toEqual(['rateMarginPercent']);
  });

  it('declining needs the later years; other types drop them', () => {
    expect(fields(create({ rateType: 'declining', annualRatePercent: '30' }))).toEqual(['decliningRates']);
    const r = create({ rateType: 'variable', annualRatePercent: '20', decliningRates: ['10'] });
    expect(r.success && r.data.decliningRates).toEqual([]);
  });

  it('rejects an unknown rate type', () => {
    expect(fields(create({ rateType: 'random', annualRatePercent: '20' }))).toEqual(['rateType']);
  });

  it('a rate change needs a new rate', () => {
    expect(certificateRateChangeCreateSchema.safeParse({ effectiveDate: '2026-07-15' }).success).toBe(false);
    expect(certificateRateChangeCreateSchema.safeParse({ effectiveDate: '2026-07-15', ratePercent: '19' }).success).toBe(true);
  });
});
