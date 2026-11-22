import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SALARY_SCHEDULE,
  type RecurringRuleForPlan,
  type SalaryDeductionRule,
  type SalaryPlanInput,
  type SalarySchedule,
  adjustForWeekend,
  buildSalaryPlan,
  recurringOccurrencesBetween,
  salaryDeductionSchema,
  salaryMonthTotals,
  salaryScheduleLabel,
  salaryScheduleSchema,
  scheduledPayments,
  splitEvenly,
} from '../src';

const schedule = (s: Partial<SalarySchedule>): SalarySchedule => ({
  frequency: 'semi_monthly',
  anchorDate: '2026-01-01',
  slots: [
    { day: 1, amount: '15000.00' },
    { day: 16, amount: '10000.00' },
  ],
  amountSource: 'per_payment',
  weekendRule: 'none',
  weekendDays: [5, 6],
  associationTiming: 'first_payment',
  ...s,
});

const dates = (s: Partial<SalarySchedule>, from: string, to: string) => scheduledPayments(schedule(s), from, to).map((p) => p.scheduledDate);

const plan = (over: Partial<SalaryPlanInput>) =>
  buildSalaryPlan({
    schedule: schedule({}),
    today: '2026-10-01',
    from: '2026-10-01',
    to: '2026-10-31',
    monthlyIncome: {},
    payments: [],
    receipts: [],
    deductions: [],
    deductionAmounts: [],
    deductionPayments: [],
    recurring: [],
    associations: [],
    ...over,
  });

let nextId = 1;
const deduction = (d: Partial<SalaryDeductionRule>): SalaryDeductionRule => ({
  id: nextId++,
  name: 'خصم',
  kind: 'fixed',
  amount: '100.00',
  percent: null,
  timing: 'every_payment',
  dayOfMonth: null,
  intervalMonths: 1,
  startDate: '2026-01-01',
  endDate: null,
  active: true,
  action: 'none',
  categoryId: null,
  categoryName: null,
  walletName: null,
  recurringId: null,
  ...d,
});

const rule = (r: Partial<RecurringRuleForPlan>): RecurringRuleForPlan => ({
  id: 1,
  name: 'إيجار',
  kind: 'expense',
  amount: '5000.00',
  status: 'active',
  startDate: '2026-10-05',
  frequency: 'monthly',
  interval: 1,
  endDate: null,
  maxOccurrences: null,
  nextIndex: 0,
  autoCreate: true,
  included: true,
  categoryId: 3,
  categoryName: 'سكن',
  walletName: 'البنك',
  toWalletName: null,
  ...r,
});

describe('salary schedules', () => {
  it('once a month on a chosen day, from the first expected date', () => {
    expect(dates({ frequency: 'monthly', slots: [{ day: 25, amount: '20000' }], anchorDate: '2026-10-25' }, '2026-09-01', '2026-12-31')).toEqual([
      '2026-10-25',
      '2026-11-25',
      '2026-12-25',
    ]);
  });

  it('twice a month on any two days (not only the 1st and 16th)', () => {
    expect(dates({}, '2026-10-01', '2026-11-30')).toEqual(['2026-10-01', '2026-10-16', '2026-11-01', '2026-11-16']);
    expect(dates({ slots: [{ day: 15, amount: '1' }, { day: 30, amount: '1' }] }, '2026-10-01', '2026-10-31')).toEqual(['2026-10-15', '2026-10-30']);
  });

  it('weekly on the first date’s weekday and biweekly every 14 days', () => {
    // 2026-10-01 is a Thursday.
    expect(dates({ frequency: 'weekly', anchorDate: '2026-10-01', slots: [{ day: null, amount: '5000' }] }, '2026-10-01', '2026-10-31')).toEqual([
      '2026-10-01',
      '2026-10-08',
      '2026-10-15',
      '2026-10-22',
      '2026-10-29',
    ]);
    expect(dates({ frequency: 'biweekly', anchorDate: '2026-10-01', slots: [{ day: null, amount: '5000' }] }, '2026-10-10', '2026-11-30')).toEqual([
      '2026-10-15',
      '2026-10-29',
      '2026-11-12',
      '2026-11-26',
    ]);
    expect(salaryScheduleLabel(schedule({ frequency: 'weekly', anchorDate: '2026-10-01' }))).toBe('كل الخميس');
  });

  it('custom: up to four days a month, each with its own amount', () => {
    const s = { frequency: 'custom' as const, slots: [{ day: 5, amount: '1' }, { day: 12, amount: '2' }, { day: 19, amount: '3' }, { day: 26, amount: '4' }] };
    expect(dates(s, '2026-10-01', '2026-10-31')).toEqual(['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26']);
    const p = plan({ schedule: schedule(s) });
    expect(p.map((x) => x.expectedAmount)).toEqual(['1.00', '2.00', '3.00', '4.00']);
  });

  it('month ends: a day the month lacks is its last day — 28, 29, 30 and 31-day months, leap years', () => {
    const s = { frequency: 'monthly' as const, slots: [{ day: 31, amount: '1' }] };
    expect(dates(s, '2026-01-01', '2026-06-30')).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30']);
    expect(dates({ ...s, anchorDate: '2028-01-01' }, '2028-02-01', '2028-02-29')).toEqual(['2028-02-29']);
    expect(dates({ slots: [{ day: 15, amount: '1' }, { day: 30, amount: '1' }] }, '2026-02-01', '2026-02-28')).toEqual(['2026-02-15', '2026-02-28']);
    expect(dates({ frequency: 'monthly', anchorDate: '2024-01-01', slots: [{ day: 29, amount: '1' }] }, '2024-02-01', '2024-03-31')).toEqual(['2024-02-29', '2024-03-29']);
  });

  it('weekend rule moves the expected date (not the scheduled one) to the previous or next working day', () => {
    // 2026-10-16 is a Friday; Friday and Saturday are the weekend.
    expect(adjustForWeekend('2026-10-16', 'previous', [5, 6])).toBe('2026-10-15');
    expect(adjustForWeekend('2026-10-16', 'next', [5, 6])).toBe('2026-10-18');
    expect(adjustForWeekend('2026-10-16', 'none', [5, 6])).toBe('2026-10-16');
    const p = plan({ schedule: schedule({ weekendRule: 'previous' }) });
    expect(p.map((x) => [x.scheduledDate, x.expectedDate])).toEqual([
      ['2026-10-01', '2026-10-01'],
      ['2026-10-16', '2026-10-15'],
    ]);
  });

  it('validation: the shape each frequency needs, and no two days that can fall on the same date', () => {
    const base = { anchorDate: '2026-10-01', amountSource: 'per_payment' };
    expect(salaryScheduleSchema.safeParse({ ...base, frequency: 'semi_monthly', slots: [{ day: 16, amount: '10' }, { day: 1, amount: '15' }] }).data?.slots).toEqual([
      { day: 1, amount: '15.00' },
      { day: 16, amount: '10.00' },
    ]);
    expect(salaryScheduleSchema.safeParse({ ...base, frequency: 'semi_monthly', slots: [{ day: 1, amount: '1' }] }).success).toBe(false);
    expect(salaryScheduleSchema.safeParse({ ...base, frequency: 'custom', slots: [{ day: 29, amount: '1' }, { day: 31, amount: '1' }] }).success).toBe(false);
    expect(salaryScheduleSchema.safeParse({ ...base, frequency: 'monthly', slots: [{ day: 25, amount: null }] }).success).toBe(false);
    expect(salaryScheduleSchema.safeParse({ ...base, amountSource: 'income_plan', frequency: 'monthly', slots: [{ day: 25 }] }).success).toBe(true);
    expect(salaryScheduleSchema.safeParse({ ...base, frequency: 'weekly', slots: [{ day: 3, amount: '500' }] }).data?.slots).toEqual([{ day: null, amount: '500.00' }]);
  });
});

describe('salary amounts', () => {
  it('different amounts per payment (15,000 on the 1st, 10,000 on the 16th)', () => {
    const p = plan({});
    expect(p.map((x) => x.expectedAmount)).toEqual(['15000.00', '10000.00']);
    expect(salaryMonthTotals({ year: 2026, month: 10 }, p)).toMatchObject({ expected: '25000.00', payments: 2 });
  });

  it('from Income Planning: the month split over its payments, leftover piasters on the first', () => {
    expect(splitEvenly('1000.01', 2)).toEqual(['500.01', '500.00']);
    expect(splitEvenly('20000', 4)).toEqual(['5000.00', '5000.00', '5000.00', '5000.00']);
    expect(splitEvenly('100', 3)).toEqual(['33.34', '33.33', '33.33']);
    const weekly = plan({
      schedule: schedule({ frequency: 'weekly', anchorDate: '2026-10-01', amountSource: 'income_plan', slots: [{ day: null, amount: null }] }),
      monthlyIncome: { '2026-10': '20000.00' },
    });
    expect(weekly.map((x) => x.expectedAmount)).toEqual(['4000.00', '4000.00', '4000.00', '4000.00', '4000.00']);
  });

  it('the original plan (no schedule saved): 1st and 16th, half of the month’s expected income each', () => {
    const p = plan({ schedule: DEFAULT_SALARY_SCHEDULE, monthlyIncome: { '2026-10': '15000.01' } });
    expect(p.map((x) => [x.expectedDate, x.expectedAmount])).toEqual([
      ['2026-10-01', '7500.01'],
      ['2026-10-16', '7500.00'],
    ]);
    expect(plan({ schedule: DEFAULT_SALARY_SCHEDULE }).map((x) => x.expectedAmount)).toEqual([null, null]);
  });

  it('a single payment’s own date / amount replaces the schedule’s, and a recorded receipt marks it received', () => {
    const p = plan({
      today: '2026-10-20',
      payments: [{ scheduledDate: '2026-10-16', expectedDate: '2026-10-14', expectedAmount: '9000.00', note: 'عيد', plannedDate: '2026-10-16', plannedAmount: '10000.00' }],
      receipts: [{ scheduledDate: '2026-10-01', incomeTransactionId: 7, date: '2026-10-01', amount: '15000.00', walletName: 'البنك' }],
    });
    expect(p[0]).toMatchObject({ status: 'received', received: '15000.00' });
    expect(p[1]).toMatchObject({ expectedDate: '2026-10-14', expectedAmount: '9000.00', amountOverridden: true, dateOverridden: true, status: 'overdue', note: 'عيد' });
  });
});

describe('deductions', () => {
  it('the example: rent and internet on the 1st, loan on the 16th, 10% savings from each payment', () => {
    const p = plan({
      deductions: [
        deduction({ name: 'إيجار', amount: '5000', timing: 'first_payment_of_month' }),
        deduction({ name: 'إنترنت', amount: '500', timing: 'first_payment_of_month' }),
        deduction({ name: 'قسط القرض', amount: '2000', timing: 'second_payment_of_month' }),
        deduction({ name: 'ادخار', kind: 'percent_gross', amount: null, percent: '10' }),
      ],
    });
    expect(p[0]!.deductions.map((l) => [l.name, l.amount])).toEqual([
      ['ادخار', '1500.00'],
      ['إنترنت', '500.00'],
      ['إيجار', '5000.00'],
    ]);
    expect(p[0]!.totals).toMatchObject({ deductions: '7000.00', planned: '7000.00', remainingPlanned: '8000.00', paid: '0.00', remainingActual: '0.00' });
    expect(p[1]!.deductions.map((l) => [l.name, l.amount])).toEqual([
      ['ادخار', '1000.00'],
      ['قسط القرض', '2000.00'],
    ]);
    expect(p[1]!.totals.remainingPlanned).toBe('7000.00');
  });

  it('percent of net comes after the payment’s other deductions; variable amounts are entered per payment', () => {
    const v = deduction({ name: 'كهرباء', kind: 'variable', amount: '300' });
    const p = plan({
      deductions: [
        deduction({ name: 'إيجار', amount: '5000', timing: 'first_payment_of_month' }),
        v,
        deduction({ name: 'ادخار من الصافي', kind: 'percent_net', amount: null, percent: '10' }),
      ],
      deductionAmounts: [{ deductionId: v.id, dueDate: '2026-10-01', amount: '450.00' }],
    });
    const first = p[0]!.deductions;
    expect(first.find((l) => l.name === 'كهرباء')!.amount).toBe('450.00');
    expect(first.find((l) => l.name === 'ادخار من الصافي')!.amount).toBe('955.00'); // 10% × (15000 − 5000 − 450)
    expect(p[1]!.deductions.find((l) => l.name === 'كهرباء')!.amount).toBe('300.00'); // the estimate
    expect(p[1]!.deductions.find((l) => l.name === 'ادخار من الصافي')!.amount).toBe('970.00');
  });

  it('a percentage without a salary amount, or a variable amount without an estimate, needs an amount', () => {
    const p = plan({
      schedule: DEFAULT_SALARY_SCHEDULE,
      deductions: [deduction({ kind: 'percent_gross', amount: null, percent: '10' }), deduction({ name: 'متغير', kind: 'variable', amount: null })],
    });
    expect(p[0]!.deductions.map((l) => l.status)).toEqual(['needs_amount', 'needs_amount']);
    expect(p[0]!.totals).toMatchObject({ planned: '0.00', remainingPlanned: null, hasUnknown: true });
  });

  it('a day of the month belongs to the payment whose period contains it', () => {
    const p = plan({ deductions: [deduction({ name: 'فاتورة الهاتف', amount: '250', timing: 'day_of_month', dayOfMonth: 20 })] });
    expect(p[0]!.deductions).toEqual([]);
    expect(p[1]!.deductions).toMatchObject([{ name: 'فاتورة الهاتف', dueDate: '2026-10-20', onPaymentDate: false }]);
  });

  it('weekly salary: a monthly deduction is taken once a month, from the month’s first payment or by its day', () => {
    const weekly = schedule({ frequency: 'weekly', anchorDate: '2026-10-01', slots: [{ day: null, amount: '5000' }] });
    const p = plan({
      schedule: weekly,
      deductions: [
        deduction({ name: 'إيجار', amount: '4000', timing: 'first_payment_of_month' }),
        deduction({ name: 'نادي', amount: '300', timing: 'day_of_month', dayOfMonth: 10 }),
        deduction({ name: 'ادخار', amount: '500', timing: 'every_payment' }),
      ],
    });
    expect(p.map((x) => x.deductions.map((l) => l.name).sort())).toEqual([['إيجار', 'ادخار'], ['ادخار', 'نادي'], ['ادخار'], ['ادخار'], ['ادخار']]);
    expect(salaryMonthTotals({ year: 2026, month: 10 }, p)).toMatchObject({ expected: '25000.00', deductions: '6800.00', remainingPlanned: '18200.00' });
  });

  it('every N months, once, start / end dates and inactive deductions', () => {
    const p = plan({
      from: '2026-10-01',
      to: '2027-03-31',
      deductions: [
        deduction({ name: 'تأمين ربع سنوي', amount: '900', timing: 'day_of_month', dayOfMonth: 3, intervalMonths: 3, startDate: '2026-10-01' }),
        deduction({ name: 'رسوم مدرسة', amount: '7000', timing: 'once', startDate: '2026-11-20' }),
        deduction({ name: 'ينتهي', amount: '100', timing: 'first_payment_of_month', endDate: '2026-11-30' }),
        deduction({ name: 'موقوف', amount: '100', active: false }),
      ],
    });
    const due = p.flatMap((x) => x.deductions.map((l) => `${l.name}@${l.dueDate}`));
    expect([...due].sort()).toEqual(['تأمين ربع سنوي@2026-10-03', 'تأمين ربع سنوي@2027-01-03', 'رسوم مدرسة@2026-11-20', 'ينتهي@2026-10-01', 'ينتهي@2026-11-01'].sort());
  });

  it('paid deductions keep what was paid, even when the deduction changed afterwards', () => {
    const d = deduction({ name: 'إيجار', amount: '6000', timing: 'first_payment_of_month' });
    const p = plan({
      today: '2026-10-05',
      deductions: [d],
      deductionPayments: [
        { deductionId: d.id, dueDate: '2026-10-01', paidDate: '2026-10-02', amount: '5000.00', transaction: { type: 'expense', id: 9 } },
        // Paid when the deduction was on the 16th (its timing changed since).
        { deductionId: d.id, dueDate: '2026-10-16', paidDate: '2026-10-16', amount: '1.00', transaction: null },
      ],
    });
    expect(p[0]!.deductions[0]).toMatchObject({ status: 'paid', amount: '6000.00', paidAmount: '5000.00', transaction: { type: 'expense', id: 9 } });
    expect(p[0]!.totals).toMatchObject({ deductions: '5000.00', paid: '5000.00' });
    expect(p[1]!.deductions[0]).toMatchObject({ status: 'paid', paidAmount: '1.00' });
  });

  it('validation clears what the kind / timing / action doesn’t use, and requires what it needs', () => {
    const ok = salaryDeductionSchema.parse({ name: 'ادخار', kind: 'percent_gross', percent: '10', amount: '50', timing: 'every_payment', startDate: '2026-10-01', action: 'transfer', toWalletId: 2, walletId: 1, categoryId: 4 });
    expect(ok).toMatchObject({ amount: null, percent: '10', categoryId: null, toWalletId: 2 });
    expect(salaryDeductionSchema.safeParse({ name: 'x', kind: 'fixed', timing: 'every_payment', startDate: '2026-10-01' }).success).toBe(false);
    expect(salaryDeductionSchema.safeParse({ name: 'x', kind: 'fixed', amount: '1', timing: 'day_of_month', startDate: '2026-10-01' }).success).toBe(false);
    expect(salaryDeductionSchema.safeParse({ name: 'x', kind: 'fixed', amount: '1', timing: 'every_payment', startDate: '2026-10-01', action: 'expense' }).success).toBe(false);
    const linked = salaryDeductionSchema.parse({ name: 'إيجار', recurringId: 5, startDate: '2026-10-01', kind: 'variable', action: 'expense' });
    expect(linked).toMatchObject({ recurringId: 5, kind: 'fixed', amount: null, action: 'none', categoryId: null });
  });
});

describe('recurring transactions in the plan', () => {
  const recurring = (r: Partial<RecurringRuleForPlan>, records: Parameters<typeof recurringOccurrencesBetween>[1] = []) =>
    recurringOccurrencesBetween(rule(r), records, '2026-09-01', '2026-12-31');

  it('occurrences come from the recurring schedule; recorded ones keep their status and actual amount', () => {
    const occ = recurring({ nextIndex: 1 }, [{ id: 3, date: '2026-10-05', status: 'created', transactionId: 44, transactionAmount: '5100.00' }]);
    expect(occ.map((o) => [o.date, o.state, o.amount])).toEqual([
      ['2026-10-05', 'paid', '5100.00'],
      ['2026-11-05', 'scheduled', '5000.00'],
      ['2026-12-05', 'scheduled', '5000.00'],
    ]);
    expect(recurring({ status: 'paused' })).toEqual([]);
    expect(recurring({ endDate: '2026-11-30' }).map((o) => o.date)).toEqual(['2026-10-05', '2026-11-05']);
  });

  it('each obligation belongs to the salary period it falls in (between this payment and the next)', () => {
    const p = plan({
      recurring: [
        ...recurring({}),
        ...recurring({ id: 2, name: 'نتفليكس', amount: '250.00', startDate: '2026-10-20' }),
        ...recurring({ id: 3, name: 'ادخار شهري', kind: 'transfer', amount: '1000.00', startDate: '2026-10-01', categoryId: null, categoryName: null, toWalletName: 'الادخار' }),
      ],
    });
    expect(p[0]!.obligations.map((o) => [o.name, o.dueDate, o.onPaymentDate])).toEqual([
      ['ادخار شهري', '2026-10-01', true],
      ['إيجار', '2026-10-05', false],
    ]);
    expect(p[1]!.obligations.map((o) => o.name)).toEqual(['نتفليكس']);
    expect(p[0]!.totals).toMatchObject({ obligations: '6000.00', remainingPlanned: '9000.00' });
    expect(p[1]!.periodEnd).toBe('2026-11-01');
  });

  it('a recurring transaction left out of the plan is listed apart and not counted', () => {
    const p = plan({ recurring: recurring({ included: false }) });
    expect(p[0]!.obligations).toEqual([]);
    expect(p[0]!.excluded.map((o) => o.name)).toEqual(['إيجار']);
    expect(p[0]!.totals.planned).toBe('0.00');
  });

  it('a deduction linked to a recurring transaction is one obligation — never counted twice', () => {
    const linked = deduction({ name: 'الإيجار', amount: null, recurringId: 1 });
    const p = plan({ deductions: [linked], recurring: recurring({}) });
    expect(p[0]!.obligations).toEqual([]);
    expect(p[0]!.deductions).toMatchObject([{ name: 'الإيجار', detail: 'إيجار', amount: '5000.00', recurringId: 1, deductionId: linked.id, status: 'planned' }]);
    expect(p[0]!.totals.planned).toBe('5000.00');
    // Inactive link: the recurring transaction is back on its own.
    const off = plan({ deductions: [{ ...linked, active: false }], recurring: recurring({}) });
    expect(off[0]!.deductions).toEqual([]);
    expect(off[0]!.obligations.map((o) => o.name)).toEqual(['إيجار']);
  });

  it('an unlinked deduction that looks like a recurring obligation is flagged as a possible duplicate', () => {
    const p = plan({ deductions: [deduction({ name: 'إيجار', amount: '5000', timing: 'first_payment_of_month' })], recurring: recurring({}) });
    expect(p[0]!.obligations[0]!.duplicateOf).toBe('إيجار');
  });

  it('when the recurring transaction is paid, the plan shows it paid with the recorded amount', () => {
    const p = plan({ today: '2026-10-10', recurring: recurring({ nextIndex: 1 }, [{ id: 3, date: '2026-10-05', status: 'created', transactionId: 44, transactionAmount: '5000.00' }]) });
    expect(p[0]!.obligations[0]).toMatchObject({ status: 'paid', paidAmount: '5000.00', transaction: { type: 'expense', id: 44 }, overdue: false });
    expect(p[0]!.totals).toMatchObject({ paid: '5000.00', planned: '5000.00' });
    const skipped = plan({ recurring: recurring({ nextIndex: 1 }, [{ id: 3, date: '2026-10-05', status: 'skipped', transactionId: null, transactionAmount: null }]) });
    expect(skipped[0]!.totals.planned).toBe('0.00');
  });

  it('association installments: all of the month’s from its first payment (the original rule), or by due date', () => {
    const associations = [
      { associationId: 1, name: 'جمعية الشغل', installmentNumber: 3, dueDate: '2026-10-01', amount: '2000.00', paid: false },
      { associationId: 2, name: 'جمعية العيلة', installmentNumber: 1, dueDate: '2026-10-20', amount: '750.50', paid: true },
    ];
    const first = plan({ associations });
    expect(first[0]!.obligations.map((o) => o.name)).toEqual(['جمعية الشغل', 'جمعية العيلة']);
    expect(first[0]!.totals).toMatchObject({ obligations: '2750.50', paid: '750.50' });
    const byDue = plan({ associations, schedule: schedule({ associationTiming: 'due_date' }) });
    expect(byDue.map((x) => x.obligations.map((o) => o.name))).toEqual([['جمعية الشغل'], ['جمعية العيلة']]);
    expect(plan({ associations, schedule: schedule({ associationTiming: 'none' }) })[0]!.obligations).toEqual([]);
  });

  it('a partly paid association installment plans only what is left of it', () => {
    const [p] = plan({ associations: [{ associationId: 1, name: 'جمعية الشغل', installmentNumber: 3, dueDate: '2026-10-01', amount: '2000.00', paid: false, paidAmount: '500.00' }] });
    expect(p!.obligations[0]).toMatchObject({ amount: '1500.00', status: 'planned', detail: 'القسط 3 — متبقٍ من 2000.00' });
    expect(p!.totals).toMatchObject({ obligations: '1500.00' });
  });

  it('a postponed association installment or card payment is counted on the payday it moved to, and listed on its own', () => {
    const associations = [{ associationId: 1, name: 'جمعية الشغل', installmentNumber: 3, dueDate: '2026-10-20', amount: '2000.00', paid: false }];
    const cardDues = [{ cardId: 4, cardName: 'الأهلي', dueDate: '2026-10-05', amount: '900.00', remaining: '900.00', projected: false }];
    const moved = plan({
      associations,
      cardDues,
      postponements: [
        { key: 'a:1:3', fromDate: '2026-10-20', toDate: '2026-10-16' }, // first_payment timing: from the 1st payday to the 16th
        { key: 'c:4:2026-10-05', fromDate: '2026-10-05', toDate: '2026-10-16' },
      ],
    });
    expect(moved[0]!.obligations).toEqual([]);
    expect(moved[0]!.totals.obligations).toBe('0.00');
    expect(moved[0]!.postponed.map((l) => [l.key, l.postponedTo])).toEqual([
      ['c:4:2026-10-05', '2026-10-16'],
      ['a:1:3', '2026-10-16'],
    ]);
    expect(moved[1]!.obligations.map((l) => [l.key, l.dueDate, l.postponedFrom, l.postponable]).sort()).toEqual([
      ['a:1:3', '2026-10-16', '2026-10-20', true],
      ['c:4:2026-10-05', '2026-10-16', '2026-10-05', true],
    ]);
    expect(moved[1]!.totals.obligations).toBe('2900.00');
    // Without the postponements: both on the 1st payday, postponable.
    expect(plan({ associations, cardDues })[0]!.obligations.map((l) => [l.key, l.postponable])).toEqual([
      ['c:4:2026-10-05', true],
      ['a:1:3', true],
    ]);
  });
});

describe('history', () => {
  it('a payment received under an earlier schedule stays in the plan after the schedule changes', () => {
    const p = plan({
      schedule: schedule({ frequency: 'monthly', slots: [{ day: 25, amount: '25000' }] }),
      payments: [{ scheduledDate: '2026-10-01', expectedDate: null, expectedAmount: null, note: null, plannedDate: '2026-10-01', plannedAmount: '15000.00' }],
      receipts: [{ scheduledDate: '2026-10-01', incomeTransactionId: 7, date: '2026-10-01', amount: '15000.00', walletName: 'البنك' }],
    });
    expect(p.map((x) => [x.scheduledDate, x.expectedAmount, x.fromEarlierSchedule, x.status])).toEqual([
      ['2026-10-01', '15000.00', true, 'received'],
      ['2026-10-25', '25000.00', false, 'upcoming'],
    ]);
  });
});
