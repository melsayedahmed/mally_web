/**
 * Certificate payout frequencies: a certificate pays its return monthly,
 * quarterly, semi-annually, annually or once at maturity. The return per
 * payout follows the frequency; the total over the term does not.
 */
import { describe, expect, it } from 'vitest';
import {
  PAYOUT_FREQUENCIES,
  type PayoutFrequency,
  certificateCreateSchema,
  certificateFigures,
  certificateReturnLabel,
  certificateReturnMonths,
  certificateReturnSchedule,
  certificateUpdateSchema,
} from '../src';

// 100,000 at 24% for 2 years, maturing 2028-01-15 (issued 2026-01-15).
const base = { principal: '100000', annualRatePercent: '24', maturityDate: '2028-01-15', durationYears: 2 };
const at = (payoutFrequency: PayoutFrequency) => ({ ...base, payoutFrequency });
const cents = (s: { expectedAmount: string }[]) => s.reduce((acc, r) => acc + Math.round(Number(r.expectedAmount) * 100), 0);

describe('return per payout follows the frequency; the total does not', () => {
  it.each([
    ['monthly', 1, 24, '2000.00'],
    ['quarterly', 3, 8, '6000.00'],
    ['semi_annual', 6, 4, '12000.00'],
    ['annual', 12, 2, '24000.00'],
    ['at_maturity', 24, 1, '48000.00'],
  ] as const)('%s: every %i months, %i payouts of %s, 48,000 in all', (frequency, months, count, perPayout) => {
    const f = certificateFigures(at(frequency));
    expect(f).toMatchObject({
      issueDate: '2026-01-15',
      payoutFrequency: frequency,
      payoutMonths: months,
      payoutsCount: count,
      periodicReturn: perPayout,
      annualReturn: '24000.00',
      totalReturn: '48000.00',
      maturityPrincipal: '100000.00',
      totalReceived: '148000.00',
    });
    const schedule = certificateReturnSchedule(at(frequency));
    expect(schedule).toHaveLength(count);
    expect(schedule.every((r) => r.expectedAmount === perPayout)).toBe(true);
    expect(cents(schedule)).toBe(4_800_000);
  });

  it('a certificate without a frequency is quarterly, exactly as before', () => {
    expect(certificateFigures(base)).toEqual(certificateFigures(at('quarterly')));
    expect(certificateReturnSchedule(base)).toEqual(certificateReturnSchedule(at('quarterly')));
  });
});

describe('payout dates', () => {
  it('monthly: the 15th of every month from February 2026; the last on maturity', () => {
    const s = certificateReturnSchedule(at('monthly'));
    expect(s.slice(0, 3).map((r) => r.dueDate)).toEqual(['2026-02-15', '2026-03-15', '2026-04-15']);
    expect(s.at(-1)!.dueDate).toBe('2028-01-15');
    expect(s.map((r) => r.sequence)).toEqual(Array.from({ length: 24 }, (_, i) => i + 1));
  });

  it('semi-annual: July and January; annual: each January; at maturity: one payout on maturity', () => {
    expect(certificateReturnSchedule(at('semi_annual')).map((r) => r.dueDate)).toEqual(['2026-07-15', '2027-01-15', '2027-07-15', '2028-01-15']);
    expect(certificateReturnSchedule(at('annual')).map((r) => r.dueDate)).toEqual(['2027-01-15', '2028-01-15']);
    expect(certificateReturnSchedule(at('at_maturity'))).toEqual([{ sequence: 1, dueDate: '2028-01-15', expectedAmount: '48000.00' }]);
  });

  it('a 29 February maturity keeps the last monthly payout on the 29th', () => {
    const s = certificateReturnSchedule({ ...at('monthly'), maturityDate: '2028-02-29' });
    expect(s.slice(-2).map((r) => r.dueDate)).toEqual(['2028-01-29', '2028-02-29']);
  });

  it('return months of the year follow the frequency', () => {
    expect(certificateReturnMonths('2026-01-15', 'monthly')).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(certificateReturnMonths('2026-11-15', 'quarterly')).toEqual([11, 2, 5, 8]);
    expect(certificateReturnMonths('2026-11-15', 'semi_annual')).toEqual([11, 5]);
    expect(certificateReturnMonths('2026-11-15', 'annual')).toEqual([11]);
    expect(certificateReturnMonths('2026-11-15', 'at_maturity')).toEqual([11]);
    expect(certificateFigures(at('semi_annual')).returnMonths).toEqual([1, 7]);
  });
});

describe('exact amounts', () => {
  it('3,000 at 21.25% monthly = 53.125 exactly; payments in piasters still add up to 1,912.50 over 3 years', () => {
    const t = { principal: '3000', annualRatePercent: '21.25', maturityDate: '2027-12-23', durationYears: 3, payoutFrequency: 'monthly' as const };
    expect(certificateFigures(t)).toMatchObject({ periodicReturn: '53.125', totalReturn: '1912.50', payoutsCount: 36 });
    const s = certificateReturnSchedule(t);
    expect(s.slice(0, 4).map((r) => r.expectedAmount)).toEqual(['53.13', '53.12', '53.13', '53.12']);
    expect(cents(s)).toBe(191_250);
  });

  it('the same certificate totals the same under every frequency', () => {
    const t = { principal: '7000', annualRatePercent: '21.25', maturityDate: '2028-08-10', durationYears: 3 };
    for (const f of PAYOUT_FREQUENCIES) {
      expect(certificateFigures({ ...t, payoutFrequency: f }).totalReturn).toBe('4462.50');
      expect(cents(certificateReturnSchedule({ ...t, payoutFrequency: f }))).toBe(446_250);
    }
  });

  it('a monthly payout under one piaster is refused', () => {
    expect(() => certificateFigures({ principal: '1', annualRatePercent: '1', maturityDate: '2027-01-01', durationYears: 1, payoutFrequency: 'monthly' })).toThrow(/قرش/);
    // Paid once at maturity, the same certificate is fine.
    expect(certificateFigures({ principal: '1', annualRatePercent: '1', maturityDate: '2027-01-01', durationYears: 1, payoutFrequency: 'at_maturity' }).totalReturn).toBe('0.01');
  });
});

describe('labels and validation', () => {
  it('names the return by its frequency', () => {
    expect(PAYOUT_FREQUENCIES.map(certificateReturnLabel)).toEqual(['العائد الشهري', 'العائد الربع سنوي', 'العائد النصف سنوي', 'العائد السنوي', 'العائد في نهاية المدة']);
  });

  it('create defaults to quarterly, accepts every frequency and rejects anything else', () => {
    const input = { certificateNumber: 'X', principal: '1000', annualRatePercent: '20', maturityDate: '2027-01-01', durationYears: 1 };
    expect(certificateCreateSchema.parse(input).payoutFrequency).toBe('quarterly');
    for (const f of PAYOUT_FREQUENCIES) expect(certificateCreateSchema.parse({ ...input, payoutFrequency: f }).payoutFrequency).toBe(f);
    const bad = certificateCreateSchema.safeParse({ ...input, payoutFrequency: 'weekly' });
    expect(bad.success).toBe(false);
    expect(bad.error!.issues[0]!.path).toEqual(['payoutFrequency']);
    expect(certificateUpdateSchema.parse({}).payoutFrequency).toBeUndefined();
  });
});
