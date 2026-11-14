import { describe, expect, it } from 'vitest';
import {
  FinancialRuleError,
  buildMonthCalendar,
  certificateDaysRemaining,
  certificateFigures,
  certificateIssueDate,
  certificateReturnMonths,
  certificateStatus,
  certificateReturnOutstanding,
  compareMonths,
  dailyTotals,
  pickTopWallet,
  quarterlyReturn,
  certificateReturnSchedule,
  returnDifference,
  savingsOverview,
  summarizeCashflow,
  summarizeCertificates,
  weekdayOf,
} from '../src';

const cert = { principal: '100000.00', annualRatePercent: '27', maturityDate: '2029-01-15', durationYears: 3 };

describe('certificate figures', () => {
  it('quarterly return = principal × annual rate ÷ 4', () => {
    expect(quarterlyReturn('100000', '27')).toBe('6750.00');
    expect(quarterlyReturn('10000', '19.25')).toBe('481.25');
    expect(quarterlyReturn('333.33', '17.5')).toBe('14.5831875'); // exact, as in the workbook (no rounding)
  });

  it('total return = quarterly × 4 × years; maturity principal = principal; total received = return + principal', () => {
    expect(certificateFigures(cert)).toMatchObject({
      payoutFrequency: 'quarterly',
      periodicReturn: '6750.00',
      totalReturn: '81000.00',
      maturityPrincipal: '100000.00',
      totalReceived: '181000.00',
    });
  });

  it('issue date = EDATE(maturity, −years × 12)', () => {
    expect(certificateIssueDate('2029-01-15', 3)).toBe('2026-01-15');
    expect(certificateIssueDate('2028-02-29', 1)).toBe('2027-02-28');
    expect(certificateIssueDate('2027-03-31', 1)).toBe('2026-03-31');
    expect(certificateFigures(cert).issueDate).toBe('2026-01-15');
  });

  it('days remaining = maturity − today', () => {
    expect(certificateDaysRemaining('2029-01-15', '2026-10-05')).toBe(833);
    expect(certificateDaysRemaining('2026-10-05', '2026-10-05')).toBe(0);
    expect(certificateDaysRemaining('2026-10-04', '2026-10-05')).toBe(-1);
  });

  it('status boundaries: ≤ 0 مستحقة, ≤ 90 قريبة الاستحقاق, otherwise نشطة', () => {
    expect(certificateStatus(-5)).toBe('matured');
    expect(certificateStatus(0)).toBe('matured');
    expect(certificateStatus(1)).toBe('near_maturity');
    expect(certificateStatus(90)).toBe('near_maturity');
    expect(certificateStatus(91)).toBe('active');
  });

  it('quarterly dates fall in the issue month, +3, +6, +9 (real calendar arithmetic)', () => {
    expect(certificateReturnMonths('2026-01-15')).toEqual([1, 4, 7, 10]);
    expect(certificateReturnMonths('2026-11-30')).toEqual([11, 2, 5, 8]);
    const s = certificateReturnSchedule({ ...cert, maturityDate: '2027-11-30', durationYears: 1 });
    expect(s.map((r) => r.dueDate)).toEqual(['2027-02-28', '2027-05-30', '2027-08-30', '2027-11-30']);
    expect(certificateReturnSchedule(cert)).toHaveLength(12);
    expect(certificateReturnSchedule(cert)[11]).toEqual({ sequence: 12, dueDate: '2029-01-15', expectedAmount: '6750.00' });
  });

  it('the last return always falls on the maturity date (29 February maturity)', () => {
    const leap = { principal: '50000', annualRatePercent: '19.25', maturityDate: '2028-02-29', durationYears: 2 };
    expect(certificateIssueDate(leap.maturityDate, 2)).toBe('2026-02-28');
    const s = certificateReturnSchedule(leap);
    expect(s.map((r) => r.dueDate)).toEqual(['2026-05-29', '2026-08-29', '2026-11-29', '2027-02-28', '2027-05-29', '2027-08-29', '2027-11-29', '2028-02-29']);
    expect(s.at(-1)!.dueDate).toBe(leap.maturityDate);
    // Months are still the issue month + 3, +6, +9.
    expect(new Set(s.map((r) => Number(r.dueDate.slice(5, 7))))).toEqual(new Set(certificateReturnMonths('2026-02-28')));
  });

  it('actual return difference = actual − expected', () => {
    expect(returnDifference('6750.00', '6750.00')).toBe('0.00');
    expect(returnDifference('6750.00', '6700.50')).toBe('-49.50');
    expect(returnDifference('6750.00', null)).toBeNull();
  });

  it('rejects invalid terms', () => {
    expect(() => certificateFigures({ ...cert, durationYears: 0 })).toThrow(FinancialRuleError);
    expect(() => certificateFigures({ ...cert, durationYears: 1.5 })).toThrow(FinancialRuleError);
    expect(() => certificateFigures({ ...cert, principal: '0' })).toThrow(FinancialRuleError);
    expect(() => certificateFigures({ ...cert, annualRatePercent: '0' })).toThrow(FinancialRuleError);
  });

  it('summarises totals and status counts', () => {
    expect(
      summarizeCertificates([
        { principal: '100000', totalReturn: '81000', totalReceived: '181000', status: 'active' },
        { principal: '50000', totalReturn: '12500', totalReceived: '62500', status: 'near_maturity' },
        { principal: '20000', totalReturn: '5000', totalReceived: '25000', status: 'matured', redeemed: true },
      ]),
    ).toEqual({
      count: 3,
      totalPrincipal: '170000.00',
      totalExpectedReturns: '98500.00',
      totalMaturityValue: '268500.00',
      heldPrincipal: '150000.00', // the redeemed certificate's principal is back in a wallet
      openCount: 2,
      remainingReturns: '0.00', // no outstanding returns passed in this fixture
      remainingValue: '150000.00',
      totalAnnualReturn: '0.00', // no annual figures passed in this fixture
      totalReceivedReturns: '0.00',
      activeCount: 1,
      nearMaturityCount: 1,
      maturedCount: 0, // redeemed: no longer an outstanding matured certificate
      redeemedCount: 1,
    });
  });

  it("status: 'redeemed' once the principal is received, whatever the days remaining", () => {
    expect(certificateStatus(-5, true)).toBe('redeemed');
    expect(certificateStatus(200, true)).toBe('redeemed'); // redeemed early
    expect(certificateStatus(-5, false)).toBe('matured');
    expect(certificateStatus(200)).toBe('active');
  });

  it('a return is still owed while the principal is held, and once redeemed only if due on or before the redemption date', () => {
    const due = (dueDate: string, status: 'expected' | 'received' = 'expected') => ({ dueDate, status });
    expect(certificateReturnOutstanding(due('2027-01-15'), null)).toBe(true);
    expect(certificateReturnOutstanding(due('2026-01-15', 'received'), null)).toBe(false);
    expect(certificateReturnOutstanding(due('2026-06-15'), '2026-06-15')).toBe(true); // due on the redemption date
    expect(certificateReturnOutstanding(due('2026-06-01'), '2026-06-15')).toBe(true); // due before it, not received: owed
    expect(certificateReturnOutstanding(due('2026-09-15'), '2026-06-15')).toBe(false); // after it: never comes
    expect(certificateReturnOutstanding(due('2026-06-01', 'received'), '2026-06-15')).toBe(false);
  });

  it('active, matured-unreceived and fully received: each counted once, in the right figure', () => {
    const s = summarizeCertificates([
      // Active: 100,000, 6,000 received, 18,000 still to come, earning 24,000 a year.
      { principal: '100000', totalReturn: '24000', totalReceived: '124000', status: 'active', annualReturn: '24000', receivedTotal: '6000', outstandingReturns: '18000' },
      // Matured, principal and its 10,000 return not received yet: still held, still owed, no longer earning.
      { principal: '50000', totalReturn: '10000', totalReceived: '60000', status: 'matured', annualReturn: '10000', receivedTotal: '0', outstandingReturns: '10000' },
      // Fully received: principal and its 8,000 return back in a wallet.
      { principal: '40000', totalReturn: '8000', totalReceived: '48000', status: 'redeemed', redeemed: true, annualReturn: '8000', receivedTotal: '8000', outstandingReturns: '0' },
    ]);
    expect(s).toEqual({
      count: 3,
      openCount: 2,
      totalPrincipal: '190000.00',
      totalExpectedReturns: '42000.00',
      totalMaturityValue: '232000.00',
      heldPrincipal: '150000.00',
      remainingReturns: '28000.00',
      remainingValue: '178000.00',
      totalAnnualReturn: '24000.00', // the active one only
      totalReceivedReturns: '14000.00', // history: the redeemed certificate's return included
      activeCount: 1,
      nearMaturityCount: 0,
      maturedCount: 1,
      redeemedCount: 1,
    });
    // Nothing counted twice: what is held and still owed, plus what was received, is the whole of the open
    // certificates' value plus the received certificate's return (its principal is back in the wallet).
    expect(Number(s.remainingValue) + Number(s.totalReceivedReturns)).toBe(124000 + 60000 + 8000);
  });
});

describe('dashboard building blocks', () => {
  it('savings and rate; income 0 → rate is null ("-")', () => {
    expect(savingsOverview(summarizeCashflow('10000', '7500'))).toEqual({ savings: '2500.00', ratePercent: '25.00', state: 'surplus', deficit: null });
    expect(savingsOverview(summarizeCashflow('0', '0'))).toEqual({ savings: '0.00', ratePercent: null, state: 'break_even', deficit: null });
  });

  it('deficit when expenses exceed income', () => {
    expect(savingsOverview(summarizeCashflow('5000', '6200.50'))).toMatchObject({ state: 'deficit', deficit: '1200.50', savings: '-1200.50' });
  });

  it('compares with the previous month with direction and favourability', () => {
    const items = compareMonths(summarizeCashflow('12000', '9000'), summarizeCashflow('10000', '10000'));
    const by = Object.fromEntries(items.map((i) => [i.key, i]));
    expect(by.income).toMatchObject({ current: '12000.00', previous: '10000.00', change: '2000.00', changePercent: '20.00', direction: 'up', favorable: true });
    expect(by.expenses).toMatchObject({ change: '-1000.00', changePercent: '-10.00', direction: 'down', favorable: true });
    expect(by.savings).toMatchObject({ current: '3000.00', previous: '0.00', changePercent: null, direction: 'up', favorable: true });
    expect(by.savingsRate).toMatchObject({ current: '25.00', previous: '0.00', change: '25.00', unit: 'percent', direction: 'up' });
  });

  it('expenses going up is unfavourable; unknown rate has no direction', () => {
    const items = compareMonths(summarizeCashflow('0', '500'), summarizeCashflow('0', '400'));
    expect(items.find((i) => i.key === 'expenses')).toMatchObject({ direction: 'up', favorable: false, changePercent: '25.00' });
    expect(items.find((i) => i.key === 'savingsRate')).toMatchObject({ current: null, change: null, direction: 'same', favorable: null });
  });

  it('calendar starts on the real weekday and shows only the month’s days', () => {
    // 2026-10-01 is a Thursday → column 5 of a Saturday-first week.
    expect(weekdayOf('2026-10-01')).toBe(4);
    const period = { year: 2026, month: 10 };
    const cal = buildMonthCalendar(period, dailyTotals({ start: '2026-10-01', end: '2026-10-31' }, [{ date: '2026-10-03', amount: '120.50' }]));
    expect(cal.weekdayLabels[0]).toBe('السبت');
    expect(cal.weeks[0]!.slice(0, 5)).toEqual([null, null, null, null, null]);
    expect(cal.weeks[0]![5]).toMatchObject({ day: 1, date: '2026-10-01' });
    expect(cal.weeks[0]![6]).toMatchObject({ day: 2 });
    expect(cal.weeks[1]![0]).toMatchObject({ day: 3, total: '120.50', count: 1 });
    const realDays = cal.weeks.flat().filter((c) => c !== null);
    expect(realDays).toHaveLength(31);
    expect(cal.weeks.every((w) => w.length === 7)).toBe(true);
    expect(cal.max).toBe('120.50');
    // February 2026 starts on a Sunday → column 1.
    const feb = buildMonthCalendar({ year: 2026, month: 2 }, []);
    expect(feb.weeks[0]![0]).toBeNull();
    expect(feb.weeks[0]![1]).toMatchObject({ day: 1 });
    expect(feb.weeks.flat().filter(Boolean)).toHaveLength(28);
  });

  it('picks the wallet with the highest balance', () => {
    expect(
      pickTopWallet([
        { walletId: 1, name: 'كاش', balance: '3000.00' },
        { walletId: 2, name: 'فوري', balance: '3000.01' },
        { walletId: 3, name: 'بنك', balance: '-50.00' },
      ]),
    ).toEqual({ walletId: 2, name: 'فوري', balance: '3000.01' });
    expect(pickTopWallet([])).toBeNull();
  });
});

describe('workbook certificates: exact quarterly returns, no rounding drift', () => {
  // The owner's 9 certificates (3 years each).
  const certs = [
    { principal: '5000', annualRatePercent: '19', maturityDate: '2026-11-12', q: '237.50', total: '2850.00' },
    { principal: '10000', annualRatePercent: '21.25', maturityDate: '2027-03-11', q: '531.25', total: '6375.00' },
    { principal: '10000', annualRatePercent: '21.25', maturityDate: '2027-03-11', q: '531.25', total: '6375.00' },
    { principal: '10000', annualRatePercent: '21.25', maturityDate: '2027-03-11', q: '531.25', total: '6375.00' },
    { principal: '3000', annualRatePercent: '21.25', maturityDate: '2027-12-23', q: '159.375', total: '1912.50' },
    { principal: '3000', annualRatePercent: '21.25', maturityDate: '2028-01-20', q: '159.375', total: '1912.50' },
    { principal: '2000', annualRatePercent: '21.25', maturityDate: '2028-02-18', q: '106.25', total: '1275.00' },
    { principal: '7000', annualRatePercent: '21.25', maturityDate: '2028-08-10', q: '371.875', total: '4462.50' },
    { principal: '5000', annualRatePercent: '21.25', maturityDate: '2028-08-10', q: '265.625', total: '3187.50' },
  ].map((c) => ({ ...c, durationYears: 3 }));

  it('quarterly = principal × rate ÷ 4 exactly; total = principal × rate × years', () => {
    for (const c of certs) {
      const f = certificateFigures(c);
      expect([f.periodicReturn, f.totalReturn]).toEqual([c.q, c.total]);
    }
  });

  it('scheduled payments are in piasters and add up to the exact total (159.38, 159.37, …)', () => {
    const s = certificateReturnSchedule(certs[4]!);
    expect(s.slice(0, 4).map((r) => r.expectedAmount)).toEqual(['159.38', '159.37', '159.38', '159.37']);
    const sum = s.reduce((acc, r) => acc + Math.round(Number(r.expectedAmount) * 100), 0);
    expect(sum).toBe(191250);
    expect(certificateReturnSchedule(certs[7]!).reduce((acc, r) => acc + Math.round(Number(r.expectedAmount) * 100), 0)).toBe(446250);
  });

  it('totals: principal 55,000 · quarterly 2,893.75 · returns 34,725 · at maturity 89,725', () => {
    const s = summarizeCertificates(
      certs.map((c) => ({ ...certificateFigures(c), principal: c.principal, status: 'active' as const })),
    );
    expect(s).toMatchObject({
      count: 9,
      totalPrincipal: '55000.00',
      totalAnnualReturn: '11575.00', // = the workbook's quarterly 2,893.75 × 4
      totalExpectedReturns: '34725.00',
      totalMaturityValue: '89725.00',
      totalReceivedReturns: '0.00',
    });
  });
});
