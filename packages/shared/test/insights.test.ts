/**
 * Financial intelligence engine (P5), on realistic figures: spending analysis (same days of a running month, drivers
 * that add up), recurring detection (and rules that already cover a habit), anomalies (robust thresholds, minimum
 * history, duplicates, dismissals), the cash-flow forecast (each item once, overdue counted today, confidence),
 * the health score (each factor's rule, missing data never invents a score), recommendations (no investment advice),
 * the weekly / monthly summary and net worth helpers.
 */
import { describe, expect, it } from 'vitest';
import {
  type InsightTransaction,
  type MonthSpending,
  Money,
  NET_WORTH_ASSET_KEYS,
  addDays,
  allocationOf,
  analyzeSpending,
  checkBreakdown,
  detectAnomalies,
  detectRecurring,
  forecastCashFlow,
  forecastConfidence,
  healthScore,
  linearScore,
  netWorthChanges,
  periodSummary,
  recommend,
  spendingPatterns,
  summaryRange,
  thinHistory,
} from '../src';
import { FinanceDecimal } from '../src/money';

const d = (v: string | number) => new FinanceDecimal(v);
let seq = 0;
const tx = (over: Partial<InsightTransaction> & Pick<InsightTransaction, 'date' | 'amount'>): InsightTransaction => ({
  id: ++seq,
  kind: 'expense',
  categoryId: 1,
  categoryName: 'أكل',
  walletId: 10,
  walletName: 'كاش',
  description: null,
  scheduled: false,
  ...over,
});

const month = (year: number, m: number, cats: [number, string, number, number][], daily: [number, string][] = []): MonthSpending => ({
  period: { year, month: m },
  total: Money.sum(cats.map((c) => String(c[2]))).toString(),
  count: cats.reduce((n, c) => n + c[3], 0),
  categories: cats.map(([id, name, amount, count]) => ({ id, name, color: '#000', amount: Money.of(amount).toString(), count })),
  daily: daily.map(([day, total]) => ({ date: `${year}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`, total, count: 1 })),
});

describe('spending analysis', () => {
  const history = [
    month(2026, 6, [[1, 'أكل', 3000, 30], [2, 'مواصلات', 1000, 10]]),
    month(2026, 7, [[1, 'أكل', 3200, 32], [2, 'مواصlات', 1000, 10]]),
    month(2026, 8, [[1, 'أكل', 3400, 34], [2, 'مواصلات', 1000, 10]]),
    month(2026, 9, [[1, 'أكل', 3600, 36], [2, 'مواصلات', 1000, 10]]),
    month(2026, 10, [[1, 'أكل', 4000, 40], [2, 'مواصلات', 1000, 10]]),
  ];

  it('a complete month: against the month before, the average and last year; the change explained exactly', () => {
    const nov = month(2026, 11, [[1, 'أكل', 6000, 50], [2, 'مواصلات', 800, 8]]);
    const a = analyzeSpending([...history, nov], '2026-12-06', month(2025, 11, [[1, 'أكل', 2500, 25]]));
    expect(a.partial).toBe(false);
    expect(a.total).toBe('6800.00');
    expect(a.changeVsPrevious).toEqual({ amount: '1800.00', percent: '36.00', basis: 'full_month' });
    expect(a.average!.total).toBe('4440.00'); // (4000+4200+4400+4600+5000) ÷ 5
    expect(a.changeVsLastYear!.amount).toBe('4300.00');
    const food = a.categories.find((c) => c.id === 1)!;
    // 4000 → 6000: 10 more transactions at the old average of 100 (1000) + larger ones (1000).
    expect(food.drivers).toEqual({ countEffect: '1000.00', sizeEffect: '1000.00' });
    expect(Money.of(food.drivers!.countEffect).plus(food.drivers!.sizeEffect).toString()).toBe(food.changeVsPrevious);
    expect(food.trend).toBe('rising'); // +250 a month on an average of 3440
    expect(a.increases[0]!.id).toBe(1);
    expect(a.decreases[0]!.id).toBe(2);
    expect(a.top.map((c) => c.id)).toEqual([1, 2]);
  });

  it('a running month compares with the same days of the month before (never a half month with a whole one)', () => {
    const oct = month(2026, 10, [[1, 'أكل', 4000, 40]], [[3, '500.00'], [6, '700.00'], [20, '2800.00']]);
    const nov = month(2026, 11, [[1, 'أكل', 1500, 10]]);
    const a = analyzeSpending([oct, nov], '2026-11-06');
    expect(a.partial).toBe(true);
    expect(a.daysElapsed).toBe(6);
    expect(a.previous.sameDays).toBe('1200.00');
    expect(a.changeVsPrevious).toEqual({ amount: '300.00', percent: '25.00', basis: 'same_days' });
    expect(a.pace).toBe('7500.00'); // 1500 ÷ 6 × 30 — labelled an estimate
    expect(a.changeVsAverage).toBeNull();
  });
});

describe('recurring detection', () => {
  const internet = (date: string, amount = '450.00') => tx({ date, amount, categoryId: 5, categoryName: 'إنترنت', description: 'باقة النت 140 جيجا' });

  it('a monthly bill three times in a row is suggested once, with its next date; digits in the text do not split it', () => {
    const list = [internet('2026-09-03'), internet('2026-10-02'), internet('2026-11-03'), tx({ date: '2026-11-04', amount: '30.00' })];
    const [c, ...rest] = detectRecurring(list, [], '2026-12-01');
    expect(rest).toEqual([]);
    expect(c).toMatchObject({ frequency: 'monthly', amount: '450.00', occurrences: 3, confidence: 'high', nextDate: '2026-12-03', categoryName: 'إنترنت' });
  });

  it('never: twice only, irregular gaps, created by a schedule, stopped long ago, or already a recurring rule', () => {
    expect(detectRecurring([internet('2026-10-02'), internet('2026-11-03')], [], '2026-12-01')).toEqual([]);
    expect(detectRecurring([internet('2026-08-01'), internet('2026-08-20'), internet('2026-11-25')], [], '2026-12-01')).toEqual([]);
    expect(detectRecurring([internet('2026-09-03'), internet('2026-10-02'), internet('2026-11-03')].map((t) => ({ ...t, scheduled: true })), [], '2026-12-01')).toEqual([]);
    expect(detectRecurring([internet('2026-03-03'), internet('2026-04-02'), internet('2026-05-03')], [], '2026-12-01')).toEqual([]);
    const rule = { kind: 'expense' as const, name: 'النت', amount: '440.00', categoryId: 5, walletId: 99, status: 'active' };
    expect(detectRecurring([internet('2026-09-03'), internet('2026-10-02'), internet('2026-11-03')], [rule], '2026-12-01')).toEqual([]);
  });

  it('a weekly habit with a varying amount is a medium-confidence suggestion at its median', () => {
    const list = ['2026-11-07', '2026-11-14', '2026-11-21', '2026-11-28'].map((date, i) => tx({ date, amount: ['200.00', '260.00', '180.00', '240.00'][i]!, description: 'سوبر ماركت' }));
    const [c] = detectRecurring(list, [], '2026-12-01');
    expect(c).toMatchObject({ frequency: 'weekly', amount: '220.00', amountVaries: true, confidence: 'medium', nextDate: '2026-12-05' });
    expect(detectRecurring(list, [], '2026-12-01', new Set([c!.key]))).toEqual([]);
  });
});

describe('anomalies', () => {
  const groceries = ['2026-09-02', '2026-09-15', '2026-10-01', '2026-10-12', '2026-10-25', '2026-11-08'].map((date, i) => tx({ date, amount: ['300.00', '320.00', '280.00', '310.00', '290.00', '305.00'][i]! }));

  it('an expense far above its category’s usual is reported with the figures behind it', () => {
    const big = tx({ date: '2026-12-02', amount: '2500.00' });
    const [a] = detectAnomalies([...groceries, big], '2026-12-06').filter((x) => x.kind === 'unusual_expense');
    expect(a).toMatchObject({ kind: 'unusual_expense', key: `unusual:${big.id}`, severity: 'warning', transactionIds: [big.id] });
    expect(a!.reason).toMatchObject({ code: 'unusual_expense', typical: '302.50', history: 6, times: '8.3' });
  });

  it('kept quiet: under the threshold, too little history, created by a schedule, below the minimum amount, or dismissed', () => {
    const unusual = (list: InsightTransaction[], dismissed?: Set<string>) => detectAnomalies(list, '2026-12-06', undefined, dismissed).filter((x) => x.kind === 'unusual_expense');
    expect(unusual([...groceries, tx({ date: '2026-12-02', amount: '500.00' })])).toEqual([]);
    expect(unusual([...groceries.slice(0, 4), tx({ date: '2026-12-02', amount: '2500.00' })])).toEqual([]);
    expect(detectAnomalies([...groceries, tx({ date: '2026-12-02', amount: '2500.00', scheduled: true })], '2026-12-06')).toEqual([]);
    const small = ['2026-09-02', '2026-09-15', '2026-10-01', '2026-10-12', '2026-10-25'].map((date) => tx({ date, amount: '10.00', categoryId: 7 }));
    expect(detectAnomalies([...small, tx({ date: '2026-12-02', amount: '90.00', categoryId: 7 })], '2026-12-06')).toEqual([]);
    const big = tx({ date: '2026-12-02', amount: '2500.00' });
    expect(unusual([...groceries, big], new Set([`unusual:${big.id}`]))).toEqual([]);
  });

  it('a category this month well above the same days of the three months before', () => {
    const prior = ['2026-09-03', '2026-10-04', '2026-11-02'].map((date) => tx({ date, amount: '400.00', categoryId: 3, categoryName: 'ملابس' }));
    const now = [tx({ date: '2026-12-01', amount: '700.00', categoryId: 3, categoryName: 'ملابس' }), tx({ date: '2026-12-04', amount: '300.00', categoryId: 3, categoryName: 'ملابس' })];
    const [a] = detectAnomalies([...prior, ...now], '2026-12-06');
    expect(a).toMatchObject({ kind: 'category_spike', key: 'spike:3:2026-12', amount: '1000.00', severity: 'warning' });
    expect(a!.reason).toEqual({ code: 'category_spike', baseline: '400.00', increasePercent: '150.00', months: 3, day: 6 });
  });

  it('two equal expenses from the same wallet within a day are a possible duplicate', () => {
    const a = tx({ date: '2026-12-03', amount: '850.00', description: 'كارفور' });
    const b = tx({ date: '2026-12-04', amount: '850.00', description: 'كارفور' });
    const other = tx({ date: '2026-12-04', amount: '850.00', walletId: 11 });
    const found = detectAnomalies([a, b, other], '2026-12-06').filter((x) => x.kind === 'possible_duplicate');
    expect(found.map((x) => x.transactionIds)).toEqual([[a.id, b.id]]);
  });
});

describe('cash-flow forecast', () => {
  const base = {
    today: '2026-12-06',
    currency: 'EGP',
    wallets: [
      { walletId: 1, name: 'بنك', balance: '20000.00' },
      { walletId: 2, name: 'كاش', balance: '3000.00' },
    ],
    historyDays: 90,
    unknownAmounts: 0,
    otherCurrency: 0,
    salaryScheduled: true,
  };
  // 90 days of variable spending: 9,000 → 100 a day, all from the cash wallet.
  const variable = Array.from({ length: 90 }, (_, i) => ({ date: addDays('2026-12-06', -(i + 1)), amount: '100.00', walletId: 2 }));

  it('balance = today + scheduled in − scheduled out − variable spending; each item once; overdue counted today', () => {
    const f = forecastCashFlow({
      ...base,
      variable,
      items: [
        { date: '2026-12-01', flow: 'out', amount: '1500.00', walletId: 1, source: 'debt_installment', name: 'قرض', overdue: true },
        { date: '2026-12-25', flow: 'in', amount: '15000.00', walletId: 1, source: 'salary', name: 'المرتب', overdue: false },
        { date: '2026-12-10', flow: 'out', amount: '450.00', walletId: 1, source: 'recurring_expense', name: 'النت', overdue: false },
      ],
    });
    expect(f.startBalance).toBe('23000.00');
    expect(f.dailyVariable).toBe('100.00');
    // Day 0: 23,000 − 1,500 (overdue, today). 7 days: − 7 × 100 − 450.
    expect(f.days[0]).toMatchObject({ date: '2026-12-06', out: '1500.00', variable: '0.00', balance: '21500.00' });
    const [h7, h30, h90] = f.horizons;
    expect(h7).toMatchObject({ days: 7, date: '2026-12-13', balance: '20350.00', scheduledOut: '1950.00', variableOut: '700.00', scheduledIn: '0.00' });
    expect(h30).toMatchObject({ balance: '33050.00', scheduledIn: '15000.00' }); // 21,500 − 30 × 100 − 450 + 15,000
    expect(h90!.balance).toBe(Money.of('23000').plus('15000').minus('1950').minus('9000').toString());
    // The wallets: the salary and bills on the bank, the variable spending on cash (its share of the history).
    expect(f.wallets.find((w) => w.walletId === 1)!.at[30]).toBe('33050.00');
    expect(f.wallets.find((w) => w.walletId === 2)!.at[30]).toBe('0.00');
    expect(f.shortfall).toBeNull();
    expect(f.assumptions.map((a) => a.code)).toEqual(['variable_spending', 'unscheduled_income_excluded', 'cards_excluded', 'overdue_counted_today']);
  });

  it('a shortfall is the first day below zero', () => {
    const f = forecastCashFlow({ ...base, wallets: [{ walletId: 2, name: 'كاش', balance: '500.00' }], variable, items: [] });
    expect(f.shortfall).toEqual({ date: '2026-12-12', balance: '-100.00' });
  });

  it('confidence: stated factors multiplied; shorter history, steadier spending and known items move it the stated way', () => {
    const steady = forecastConfidence({ historyDays: 90, weekly: [d(700), d(700), d(700)], scheduledOut: d(1000), variableOut: d(1000), unknownAmounts: 0, horizon: 7 });
    expect(steady.score).toBe(80); // 1 × 1 × 0.8 × 1 × 1
    const young = forecastConfidence({ historyDays: 45, weekly: [d(700), d(700)], scheduledOut: d(1000), variableOut: d(1000), unknownAmounts: 0, horizon: 7 });
    expect(young.score).toBe(40);
    const far = forecastConfidence({ historyDays: 90, weekly: [d(700), d(700)], scheduledOut: d(1000), variableOut: d(1000), unknownAmounts: 2, horizon: 90 });
    expect(far.score).toBe(54); // 0.8 × 0.9 × 0.75 = 0.54
    expect(far.factors.map((x) => x.key)).toEqual(['history', 'volatility', 'known_share', 'unknown_amounts', 'horizon']);
  });
});

describe('health score', () => {
  const months = [
    { label: 'يونيو', income: '20000.00', expenses: '15000.00' },
    { label: 'يوليو', income: '20000.00', expenses: '16000.00' },
    { label: 'أغسطس', income: '20000.00', expenses: '15500.00' },
    { label: 'سبتمبر', income: '20000.00', expenses: '16000.00' },
    { label: 'أكتوبر', income: '20000.00', expenses: '16000.00' },
    { label: 'نوفمبر', income: '20000.00', expenses: '16000.00' },
  ];

  it('each factor by its stated rule; the total is the weighted average', () => {
    const h = healthScore({ months, liquidity: '48000.00', totalAssets: '500000.00', totalLiabilities: '100000.00', obligations30: '5000.00' });
    const f = Object.fromEntries(h.factors.map((x) => [x.key, x]));
    expect(f.income_vs_expenses!).toMatchObject({ value: '1.2500', score: 100 }); // 60,000 ÷ 48,000
    expect(f.savings_rate!).toMatchObject({ value: '0.2000', score: 100 });
    expect(f.obligations!).toMatchObject({ value: '0.2500', score: 100 });
    expect(f.liquidity!).toMatchObject({ value: '3.00', score: 50 }); // 48,000 ÷ 16,000 = 3 of 6 months
    expect(f.debts!).toMatchObject({ value: '0.2000', score: 100 });
    expect(f.stability!).toMatchObject({ value: '0.0000', score: 100 });
    expect(h.score).toBe(90); // (20+20+15+15+10)×100 + 20×50 = 9000 ÷ 100
    expect(h.grade).toBe('excellent');
    expect(linearScore(d('1.075'), '0.9', '1.25')).toBe(50);
  });

  it('missing data leaves the factor out; under half the weight there is no score at all', () => {
    const h = healthScore({ months: [], liquidity: '0.00', totalAssets: '0.00', totalLiabilities: '0.00', obligations30: '0.00' });
    expect(h.score).toBeNull();
    expect(h.factors.filter((x) => x.score === null).map((x) => x.missing)).toEqual(['short_history', 'short_history', 'short_history', 'short_history', 'short_history']);
    const deficit = healthScore({ months: months.map((m) => ({ ...m, expenses: '25000.00' })), liquidity: '-2000.00', totalAssets: '10000.00', totalLiabilities: '40000.00', obligations30: '14000.00' });
    expect(deficit.score).toBe(4); // every factor 0 but stability: 100 − 6 deficit months × 10 = 40, weight 10 of 100
    expect(deficit.grade).toBe('weak');
  });
});

describe('recommendations', () => {
  it('from the account’s own figures, with what they change; never an investment recommendation', () => {
    const months = [month(2026, 8, [[1, 'أكل', 3000, 30]]), month(2026, 9, [[1, 'أكل', 3000, 30]]), month(2026, 10, [[1, 'أكل', 3000, 30]]), month(2026, 11, [[1, 'أكل', 4500, 40]])];
    const spending = analyzeSpending(months, '2026-12-06');
    const forecast = forecastCashFlow({ today: '2026-12-06', currency: 'EGP', wallets: [{ walletId: 1, name: 'بنك', balance: '2000.00' }], items: [], variable: [], historyDays: 90, unknownAmounts: 0, otherCurrency: 0, salaryScheduled: true });
    const health = healthScore({ months: [{ label: 'x', income: '5000.00', expenses: '4800.00' }], liquidity: '2000.00', totalAssets: '2000.00', totalLiabilities: '0.00', obligations30: '0.00' });
    const list = recommend({
      spending,
      budget: [
        { categoryId: 1, name: 'أكل', budget: '3500.00', actual: '4000.00', status: 'over_budget' },
        { categoryId: 2, name: 'ترفيه', budget: '2000.00', actual: '500.00', status: 'normal' },
      ],
      health,
      forecast,
      recurring: [],
      monthlyExpenses: '4800.00',
      monthlyIncome: '5000.00',
      liquidity: '2000.00',
    });
    const kinds = list.map((r) => r.kind);
    expect(kinds).toEqual(expect.arrayContaining(['over_budget', 'reallocate_budget', 'reduce_category', 'emergency_fund', 'savings_rate']));
    expect(list.find((r) => r.kind === 'reduce_category')!.impact).toEqual({ monthly: '1500.00', yearly: '18000.00' });
    expect(list.find((r) => r.kind === 'reallocate_budget')!.params).toMatchObject({ from: 'ترفيه', to: 'أكل', amount: '500.00' });
    expect(list.find((r) => r.kind === 'emergency_fund')!.params).toMatchObject({ target: '14400.00', gap: '12400.00' });
    expect(list.find((r) => r.kind === 'savings_rate')!.impact).toEqual({ monthly: '300.00', yearly: '3600.00' }); // 10% of 5,000 − 200 saved
    expect(kinds).not.toContain('idle_cash');
    expect(list[0]!.priority).toBe('high');
  });
});

describe('weekly / monthly summary and habits', () => {
  it('this month so far against the same days of the month before, with the categories that explain it', () => {
    expect(summaryRange('month', '2026-03-31')).toEqual({ from: '2026-03-01', to: '2026-03-31', previousFrom: '2026-02-01', previousTo: '2026-02-28' });
    expect(summaryRange('week', '2026-12-06')).toEqual({ from: '2026-11-30', to: '2026-12-06', previousFrom: '2026-11-23', previousTo: '2026-11-29' });
    const list = [
      tx({ kind: 'income', date: '2026-12-01', amount: '10000.00', categoryId: 100 }),
      tx({ date: '2026-12-02', amount: '1200.00' }),
      tx({ date: '2026-12-03', amount: '800.00', categoryId: 2, categoryName: 'مواصلات' }),
      tx({ kind: 'income', date: '2026-11-01', amount: '10000.00', categoryId: 100 }),
      tx({ date: '2026-11-02', amount: '600.00' }),
      tx({ date: '2026-11-05', amount: '800.00', categoryId: 2, categoryName: 'مواصلات' }),
      tx({ date: '2026-11-20', amount: '5000.00' }),
    ];
    const s = periodSummary('month', '2026-12-06', list, { anomalies: 1, upcoming: { count: 2, amount: '900.00', days: 7 }, overBudget: [] });
    expect(s).toMatchObject({ income: '10000.00', expenses: '2000.00', net: '8000.00', previous: { expenses: '1400.00' }, expensesChangePercent: '42.86' });
    expect(s.drivers.map((c) => c.name)).toEqual(['أكل']);
    expect(s.highlights.map((h) => h.code)).toEqual(['expenses_up', 'savings_rate', 'largest_expense', 'anomalies', 'upcoming']);
  });

  it('the busiest weekday and the share of spending in the first ten days', () => {
    const list = Array.from({ length: 84 }, (_, i) => addDays('2026-12-05', -i)).map((date) => tx({ date, amount: new Date(`${date}T00:00:00Z`).getUTCDay() === 5 ? '500.00' : '100.00' }));
    const p = spendingPatterns(list, '2026-12-06');
    expect(p.busiestWeekday).toBe(5); // Friday
    expect(p.weekdays[5]!.average).toBe('500.00');
  });
});

describe('net worth helpers', () => {
  it('parts add up to the totals; allocation; changes from the snapshot on or before each span; thinned history', () => {
    const b = { wallets: '20000.00', cardCredit: '0.00', loans: '5000.00', gold: '40000.00', silver: '6400.00', certificates: '100000.00', stocks: '51680.00', clouds: '0.00', assets: '3800000.00', debts: '10000.00', cardDebt: '2000.00', assetInstallments: '1600000.00' };
    expect(checkBreakdown(b, '4023080.00', '1612000.00')).toBe(true);
    expect(checkBreakdown(b, '4023081.00', '1612000.00')).toBe(false);
    expect(allocationOf(b, '4023080.00').map((a) => a.key)).toEqual([...NET_WORTH_ASSET_KEYS]);
    const points = ['2026-01-31', '2026-06-15', '2026-06-30', '2026-11-20', '2026-12-05'].map((day, i) => ({ day, netWorth: String(1000 * (i + 1)), totalAssets: '0', totalLiabilities: '0', liquidity: '0' }));
    expect(netWorthChanges(points, '6000.00', '2026-12-06')).toEqual([
      { days: 30, from: '2026-06-30', amount: '3000.00', percent: '100.00' },
      { days: 90, from: '2026-06-30', amount: '3000.00', percent: '100.00' },
      { days: 365, from: null, amount: null, percent: null },
    ]);
    expect(thinHistory(points, '2026-12-06').map((p) => p.day)).toEqual(['2026-01-31', '2026-06-30', '2026-11-20', '2026-12-05']);
  });
});
