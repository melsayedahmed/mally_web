import { describe, expect, it } from 'vitest';
import {
  type ConcentrationHolding,
  type RealizedSale,
  type StoredConcentrationAlert,
  CONCENTRATION_DEFAULTS,
  concentrationMessage,
  concentrationReport,
  dividendGoalAmount,
  dividendWindowStart,
  filterRealized,
  goalProgress,
  goalState,
  investmentConcentrationSettingsSchema,
  investmentGoalSchema,
  investmentRealizedQuerySchema,
  normalizeSector,
  planConcentrationAlerts,
  realizedCsvRows,
  realizedSummary,
  realizedTotals,
} from '../src';

describe('goal progress', () => {
  it('current, remaining, percent, bar and days left', () => {
    expect(goalProgress('20000.00', '25000.00', '2026-10-12', '2026-11-11')).toEqual({ current: '20000.00', target: '25000.00', remaining: '5000.00', percent: '80.00', bar: 80, reached: false, daysLeft: 30 });
    expect(goalProgress('26000', '25000', '2026-10-12', '2026-10-01')).toMatchObject({ remaining: '0.00', percent: '104.00', bar: 100, reached: true, daysLeft: -11 });
    expect(goalProgress('25000.00', '25000.00', '2026-10-12', null)).toMatchObject({ reached: true, daysLeft: null });
    // A realized loss: negative progress, empty bar.
    expect(goalProgress('-300.00', '1000.00', '2026-10-12', null)).toMatchObject({ percent: '-30.00', bar: 0, remaining: '1300.00', reached: false });
    // Not measurable: never shown as zero progress.
    expect(goalProgress(null, '1000.00', '2026-10-12', null)).toMatchObject({ current: null, remaining: null, percent: null, bar: 0, reached: false });
  });

  it('completed only while reached unless locked; archived stays archived', () => {
    expect(goalState('active', true)).toBe('completed');
    expect(goalState('active', false)).toBe('active');
    expect(goalState('locked', false)).toBe('completed');
    expect(goalState('archived', true)).toBe('archived');
  });

  it('dividend windows and amounts (received only, net)', () => {
    expect(dividendWindowStart('calendar_year', '2026-10-12', null)).toBe('2026-01-01');
    expect(dividendWindowStart('trailing_12m', '2026-10-12', null)).toBe('2025-10-13');
    expect(dividendWindowStart('since_start', '2026-10-12', '2026-03-01')).toBe('2026-03-01');
    const received = [
      { date: '2025-10-12', net: '500.00' }, // exactly a year ago: outside the last 12 months
      { date: '2025-12-01', net: '1200.00' },
      { date: '2026-06-01', net: '1200.00' },
      { date: '2026-11-01', net: '999.00' }, // future: never counted
    ];
    expect(dividendGoalAmount(received, 'trailing_12m', '2026-10-12', null)).toBe('2400.00');
    expect(dividendGoalAmount(received, 'monthly_average', '2026-10-12', null)).toBe('200.00');
    expect(dividendGoalAmount(received, 'calendar_year', '2026-10-12', null)).toBe('1200.00');
    expect(dividendGoalAmount(received, 'since_start', '2026-10-12', '2025-12-01')).toBe('2400.00');
    expect(dividendGoalAmount([{ date: '2026-01-01', net: '100.00' }], 'monthly_average', '2026-10-12', null)).toBe('8.33');
  });

  it('goal validation per type', () => {
    const base = { name: ' هدف ', targetAmount: '1000' };
    expect(investmentGoalSchema.safeParse({ ...base, goalType: 'portfolio_value', portfolioIds: [] }).success).toBe(false);
    const ok = investmentGoalSchema.parse({ ...base, goalType: 'portfolio_value', portfolioIds: [3, 3], dividendPeriod: 'trailing_12m', startDate: '2026-01-01', targetDate: '' });
    expect(ok).toMatchObject({ name: 'هدف', targetAmount: '1000.00', portfolioIds: [3], dividendPeriod: null, startDate: null, targetDate: null });
    expect(investmentGoalSchema.parse({ ...base, goalType: 'realized_profit', startDate: '2026-01-01' }).startDate).toBe('2026-01-01');
    expect(investmentGoalSchema.safeParse({ ...base, goalType: 'dividend_income' }).success).toBe(false);
    expect(investmentGoalSchema.safeParse({ ...base, goalType: 'dividend_income', dividendPeriod: 'since_start' }).success).toBe(false);
    expect(investmentGoalSchema.safeParse({ ...base, goalType: 'realized_profit', startDate: '2026-05-01', targetDate: '2026-04-01' }).success).toBe(false);
    expect(investmentGoalSchema.safeParse({ ...base, goalType: 'combined_value', targetAmount: '-5' }).success).toBe(false);
  });
});

const sale = (over: Partial<RealizedSale>): RealizedSale => ({
  kind: 'sale',
  provisional: false,
  transactionId: 1,
  portfolioId: 1,
  portfolioName: 'أ',
  portfolioArchived: false,
  assetId: 1,
  assetName: 'سهم',
  symbol: null,
  symbolVerified: false,
  date: '2026-01-10',
  quantity: '10',
  unitPrice: '10.0000',
  gross: '100.00',
  fees: '1.00',
  taxes: '0.50',
  proceeds: '98.50',
  costOfSold: '80.00',
  averageCost: '8.0000',
  realized: '18.50',
  returnPercent: '23.13',
  ...over,
});

describe('realized report', () => {
  const rows = [
    sale({ transactionId: 1 }),
    sale({ transactionId: 2, assetId: 2, assetName: 'سهم ب', date: '2026-02-03', gross: '50.00', fees: '0.00', taxes: '0.00', proceeds: '50.00', costOfSold: '70.00', realized: '-20.00' }),
    sale({ transactionId: 3, portfolioId: 2, portfolioName: 'ب', date: '2025-12-20', realized: '0.00', proceeds: '80.00', fees: '0.00', taxes: '0.00', gross: '80.00' }),
  ];

  it('profit and loss apart, net, fees and taxes, return on cost sold', () => {
    expect(realizedTotals(rows)).toEqual({ sales: 3, profit: '18.50', loss: '20.00', net: '-1.50', gross: '230.00', fees: '1.00', taxes: '0.50', proceeds: '228.50', costOfSold: '230.00', returnPercent: '-0.65' });
    expect(realizedTotals([])).toMatchObject({ sales: 0, net: '0.00', returnPercent: null });
  });

  it('filters and groups', () => {
    expect(filterRealized(rows, { result: 'loss' }).map((r) => r.transactionId)).toEqual([2]);
    expect(filterRealized(rows, { result: 'profit' }).map((r) => r.transactionId)).toEqual([1]); // a zero result is neither
    expect(filterRealized(rows, { portfolioId: 1 }).map((r) => r.transactionId)).toEqual([2, 1]); // newest first
    expect(filterRealized(rows, { from: '2026-01-01', to: '2026-01-31' }).map((r) => r.transactionId)).toEqual([1]);
    const s = realizedSummary(rows);
    expect(s.byYear.map((g) => [g.key, g.sales, g.net])).toEqual([
      ['2026', 2, '-1.50'],
      ['2025', 1, '0.00'],
    ]);
    expect(s.byMonth.map((g) => g.key)).toEqual(['2026-02', '2026-01', '2025-12']);
    expect(s.byPortfolio.map((g) => [g.label, g.net])).toEqual([
      ['ب', '0.00'],
      ['أ', '-1.50'],
    ]);
  });

  it('CSV rows: one per sale, then the totals of exactly those rows', () => {
    const csv = realizedCsvRows(filterRealized(rows, { result: 'loss' }));
    expect(csv).toHaveLength(1 + 1 + 1 + 1 + 4);
    expect(csv[1]).toContain('-20.00');
    expect(csv.find((r) => r[0] === 'إجمالي الخسائر')).toEqual(['إجمالي الخسائر', '20.00']);
    expect(csv.find((r) => r[0] === 'صافي الربح/الخسارة المحققة')).toEqual(['صافي الربح/الخسارة المحققة', '-20.00']);
  });

  it('query validation', () => {
    expect(investmentRealizedQuerySchema.parse({ portfolioId: '3', result: 'loss' })).toMatchObject({ portfolioId: 3, result: 'loss' });
    expect(investmentRealizedQuerySchema.safeParse({ from: '2026-02-01', to: '2026-01-01' }).success).toBe(false);
    expect(investmentRealizedQuerySchema.safeParse({ result: 'gain' }).success).toBe(false);
  });
});

const h = (over: Partial<ConcentrationHolding>): ConcentrationHolding => ({
  assetId: 1,
  name: 'سهم',
  symbol: null,
  sector: null,
  marketValue: '0.00',
  costBasis: '0.00',
  priced: true,
  stale: false,
  priceDate: '2026-10-01',
  priceSource: 'manual',
  ...over,
});

describe('concentration', () => {
  const settings = { ...CONCENTRATION_DEFAULTS };

  it('one base (priced holdings + cash); levels; top five; sectors normalized', () => {
    const r = concentrationReport(
      [
        h({ assetId: 1, name: 'أ', marketValue: '4500.00', sector: 'بنوك' }),
        h({ assetId: 2, name: 'ب', marketValue: '3000.00', sector: ' البنوك ' }),
        h({ assetId: 3, name: 'ج', marketValue: '1000.00', sector: 'بنوك  ' }),
        h({ assetId: 4, name: 'د', marketValue: '500.00' }),
        h({ assetId: 5, name: 'هـ', marketValue: '300.00', sector: 'عقارات' }),
        h({ assetId: 6, name: 'و', marketValue: '200.00', sector: 'عقارات', priceDate: '2026-09-01' }),
      ],
      '500.00',
      settings,
    );
    expect(r.total).toBe('10000.00');
    expect(r.items.map((i) => [i.name, i.weight, i.level])).toEqual([
      ['أ', '45.00', 'high'],
      ['ب', '30.00', 'warning'],
      ['ج', '10.00', null],
      ['د', '5.00', null],
      ['هـ', '3.00', null],
      ['و', '2.00', null],
    ]);
    expect(r.top5Weight).toBe('93.00');
    expect(r.sectors.map((s) => [s.label, s.weight, s.holdings, s.level])).toEqual([
      ['بنوك', '55.00', 2, 'warning'],
      ['البنوك', '30.00', 1, null],
      ['عقارات', '5.00', 2, null],
    ]);
    expect(normalizeSector('  بنوك   ')).toBe(normalizeSector('بنوك'));
    expect(r.unclassified).toEqual({ holdings: 1, value: '500.00', weight: '5.00' });
    expect(r.oldestPriceDate).toBe('2026-09-01');
    expect(r.breaches.map((b) => [b.scope, b.label, b.level, b.threshold])).toEqual([
      ['stock', 'أ', 'high', '40.00'],
      ['stock', 'ب', 'warning', '25.00'],
      ['sector', 'بنوك', 'warning', '50.00'],
    ]);
    // Exactly at a threshold is not above it.
    expect(concentrationReport([h({ marketValue: '25.00' })], '75.00', settings).items[0]!.level).toBeNull();
  });

  it('missing prices are left out and disclosed; stale prices flagged; negative cash counts as zero; nothing priced → no items', () => {
    const r = concentrationReport([h({ assetId: 1, marketValue: '3000.00', stale: true }), h({ assetId: 2, name: 'بلا سعر', priced: false, marketValue: '1000.00', costBasis: '1000.00' })], '1000.00', settings);
    expect(r).toMatchObject({ total: '4000.00', complete: false, unpriced: { holdings: 1, cost: '1000.00', names: ['بلا سعر'] }, stale: { holdings: 1, value: '3000.00' }, unreliableWeight: '80.00' });
    expect(r.items.map((i) => i.weight)).toEqual(['75.00']);
    expect(concentrationReport([h({ marketValue: '100.00' })], '-50.00', settings).cash).toBe('0.00');
    const empty = concentrationReport([], '0.00', settings);
    expect(empty).toMatchObject({ items: [], largest: null, top5Weight: null, sectors: [], unreliableWeight: null, complete: true, breaches: [] });
  });

  it('message names the holding, its share, your threshold and the portfolio', () => {
    expect(concentrationMessage({ scope: 'stock', label: 'سهم أ', weight: '32.00', threshold: '25.00' }, 'طويلة الأجل')).toBe('سهم «سهم أ» يمثل 32.00% من محفظة «طويلة الأجل»، متجاوزاً حد التركّز الذي حددته (25.00%).');
    expect(concentrationMessage({ scope: 'sector', label: 'بنوك', weight: '55.00', threshold: '50.00' }, 'م')).toContain('حسب تصنيفك');
  });

  it('thresholds validation', () => {
    expect(investmentConcentrationSettingsSchema.parse({ stockWarning: '25', stockHigh: 40, sectorWarning: '50.5' })).toEqual({ stockWarning: '25.00', stockHigh: '40.00', sectorWarning: '50.50' });
    expect(investmentConcentrationSettingsSchema.safeParse({ stockWarning: '40', stockHigh: '40', sectorWarning: '50' }).success).toBe(false);
    expect(investmentConcentrationSettingsSchema.safeParse({ stockWarning: '4', stockHigh: '40', sectorWarning: '50' }).success).toBe(false);
    expect(investmentConcentrationSettingsSchema.safeParse({ stockWarning: '25', stockHigh: '101', sectorWarning: '50' }).success).toBe(false);
  });
});

describe('concentration alert lifecycle', () => {
  const breach = (key: string, weight: string, level: 'warning' | 'high' = 'warning') => ({ scope: 'stock' as const, key, label: key, weight, threshold: '25.00', level, priceDate: null, stale: false });
  const stored = (over: Partial<StoredConcentrationAlert>): StoredConcentrationAlert => ({ id: 1, scope: 'stock', key: '1', state: 'open', level: 'warning', weight: '30.00', acknowledgedWeight: null, acknowledgedLevel: null, ...over });

  it('create once; same figures → a silent update; gone → resolved', () => {
    expect(planConcentrationAlerts([], [breach('1', '30.00')]).map((c) => c.kind)).toEqual(['create']);
    expect(planConcentrationAlerts([stored({})], [breach('1', '31.00')]).map((c) => c.kind)).toEqual(['update']);
    expect(planConcentrationAlerts([stored({})], [])).toEqual([{ kind: 'resolve', id: 1 }]);
    expect(planConcentrationAlerts([stored({ state: 'resolved' })], [])).toEqual([]);
  });

  it('reopen: over again after ending, a higher level, or a material increase since acknowledged', () => {
    expect(planConcentrationAlerts([stored({ state: 'resolved' })], [breach('1', '26.00')]).map((c) => c.kind)).toEqual(['reopen']);
    expect(planConcentrationAlerts([stored({})], [breach('1', '41.00', 'high')]).map((c) => c.kind)).toEqual(['reopen']);
    const ack = stored({ state: 'acknowledged', acknowledgedWeight: '30.00', acknowledgedLevel: 'warning' });
    expect(planConcentrationAlerts([ack], [breach('1', '34.99')]).map((c) => c.kind)).toEqual(['update']);
    expect(planConcentrationAlerts([ack], [breach('1', '35.00')]).map((c) => c.kind)).toEqual(['reopen']);
    expect(planConcentrationAlerts([ack], [breach('1', '29.00')]).map((c) => c.kind)).toEqual(['update']);
    expect(planConcentrationAlerts([ack], [breach('1', '31.00', 'high')]).map((c) => c.kind)).toEqual(['reopen']);
  });
});
