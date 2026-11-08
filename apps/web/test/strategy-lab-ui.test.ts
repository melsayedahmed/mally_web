/**
 * Strategy Lab views (static markup): saved results with their limitations,
 * unavailable metrics shown as not available (never 0), Sharpe and beta not
 * offered, comparisons that name what differs, refused runs that say why,
 * unavailable indicators — in Arabic and English.
 */
import { type Experiment, type StoredBar, registerTranslations, runBacktest, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { type ReactElement, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { UnavailableIndicators, conditionSummary } from '../src/features/strategy-lab/builder';
import { ComparisonView, ExperimentView, InsufficientNotice } from '../src/features/strategy-lab/experiments';

afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));
const render = (el: ReactElement) => renderToStaticMarkup(createElement(MemoryRouter, null, el));

const days = ['2024-01-07', '2024-01-08', '2024-01-09', '2024-01-10', '2024-01-11', '2024-01-14', '2024-01-15', '2024-01-16', '2024-01-17'];
const bar = (date: string, close: number, open: number | null = null): StoredBar => ({ date, open: open === null ? null : open.toFixed(4), high: null, low: null, close: close.toFixed(4), volume: null });
const definition = { version: 1 as const, entry: [{ kind: 'close_breakout_high' as const, lookback: 2 }], exit: [{ kind: 'close_breakdown_low' as const, lookback: 2 }], stopLossPercent: null, takeProfitPercent: null, maxHoldingDays: null };
const assumptions = { initialCapital: 10000, feePercent: 1, minFee: 5, slippagePercent: 0, sizing: { kind: 'equal_slots' as const }, maxOpenPositions: 1, unexplainedJumps: 'exclude' as const };

function experiment(closes: (number | [number, number])[], over: Partial<Experiment> = {}): Experiment {
  const bars = closes.map((c, i) => (Array.isArray(c) ? bar(days[i]!, c[0], c[1]) : bar(days[i]!, c)));
  const out = runBacktest({ strategy: definition, assumptions, instruments: [{ id: 1, symbol: 'AAA', name: 'A', delistedOn: null, bars }], periodFrom: days[0]!, periodTo: days[closes.length - 1]!, calendar: { version: 1, tradingWeekdays: [0, 1, 2, 3, 4], holidays: [] }, benchmark: null });
  if (out.status !== 'completed') throw new Error('expected a run');
  return {
    id: 1,
    name: 'تجربة الاختراق',
    notes: null,
    strategyId: 1,
    strategyName: 'اختراق',
    strategyRevision: 2,
    sourceId: 1,
    sourceName: 'نشرة البورصة',
    priceBasis: 'source_adjusted',
    periodFrom: days[0]!,
    periodTo: days[closes.length - 1]!,
    instrumentCount: 1,
    status: 'completed',
    metrics: out.results.metrics,
    createdAt: '2026-11-08T10:00:00.000Z',
    strategySnapshot: { name: 'اختراق', definition, definitionVersion: 1 },
    instruments: [{ id: 1, symbol: 'AAA', name: 'A', isin: null, listedOn: null, delistedOn: null, status: 'listed', identityBasis: 'reference_list', identityEvidence: 'symbol_only_confirmed', identityConfirmedAt: '2026-11-08T09:00:00.000Z' }],
    assumptions,
    benchmarkInstrumentId: null,
    calendar: { version: 1, tradingWeekdays: [0, 1, 2, 3, 4], holidays: [] },
    adjustments: [],
    dataCoverage: { instruments: [{ instrumentId: 1, bars: closes.length, firstDate: days[0]!, lastDate: days[closes.length - 1]! }], excludedByBasis: [], excludedForJumps: [], jumpWarnings: [] },
    dataAsOf: '2026-11-08T10:00:00.000Z',
    adjustmentRuleVersion: 1,
    engineVersion: '1.0.0',
    dataRulesVersion: 1,
    resolutionRuleVersion: 1,
    inputHash: 'a'.repeat(64),
    dataFingerprint: 'b'.repeat(64),
    resultHash: 'c'.repeat(64),
    results: out.results,
    importBatchIds: [5],
    ...over,
  };
}

describe('experiment results', () => {
  it('shows the figures, the trade with its signal and fill dates, the limitations, and that Sharpe and beta are not calculated', () => {
    const html = render(createElement(ExperimentView, { e: experiment([10, 10, 10, [11, 11], [100, 100], [102, 103], [90, 95], [80, 85], 70]) }));
    expect(html).toContain('8,331.85');
    expect(html).toContain('2024-01-10');
    expect(html).toContain('2024-01-11');
    expect(html).toContain('شرط خروج');
    expect(html).toContain('عائد سعري فقط');
    expect(html).toContain('لا تُحسب نسبة شارب ولا معامل بيتا');
    expect(html).toContain('لم تُختر سلسلة للمقارنة');
    expect(html).toContain('#5');
  });
  it('with no trades, the win rate and averages are "not available", never 0%', () => {
    const html = render(createElement(ExperimentView, { e: experiment([10, 9, 8, 7, 6]) }));
    expect(html).toContain('لم تتحقق شروط الدخول في هذه الفترة.');
    // Win rate, average profit, profit factor and the comparison have no value: each says so.
    expect(html.match(/غير متاح/g)?.length).toBeGreaterThanOrEqual(4);
  });
});

describe('comparison, refusals and indicators', () => {
  it('a comparison names what differs', () => {
    const a = experiment([10, 10, 10, 11, 12, 13]);
    const b = experiment([10, 10, 10, 11, 12, 13], { id: 2, name: 'أخرى', assumptions: { ...assumptions, feePercent: 0.5 } });
    const html = render(createElement(ComparisonView, { data: { experiments: [a, b], differences: ['assumptions'] } }));
    expect(html).toContain('ليست مقارنة متطابقة الشروط');
    expect(html).toContain('الافتراضات');
    expect(render(createElement(ComparisonView, { data: { experiments: [a, b], differences: [] } }))).toContain('نفس المصدر والفترة');
  });
  it('a refused run says why and that nothing was saved or estimated', () => {
    const html = render(createElement(InsufficientNotice, { d: { minimumBars: 15, excluded: [{ instrumentId: 1, symbol: 'AAA', reason: 'too_few_bars' }], excludedByBasis: [{ instrumentId: 2, symbol: 'BBB' }], excludedForJumps: [] } }));
    expect(html).toContain('لم تُحفظ التجربة ولم تُقدّر أي نتيجة');
    expect(html).toContain('15');
    expect(html).toContain('BBB: أسعاره بأساس تسعير آخر');
  });
  it('indicators that need high/low or volume are listed as unavailable with the reason', () => {
    const html = render(createElement(UnavailableIndicators));
    expect(html).toContain('MFI');
    expect(html).toContain('يحتاج حجم التداول');
    expect(conditionSummary({ kind: 'rsi_below', period: 14, value: 30 })).toContain('30');
  });
});

describe('English', () => {
  it('every fixed text is translated; only names stay as written', () => {
    registerTranslations('en', en);
    setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
    const e = experiment([10, 10, 10, [11, 11], [100, 100], [102, 103], [90, 95], [80, 85], 70]);
    const html = [
      render(createElement(ExperimentView, { e })),
      render(createElement(ComparisonView, { data: { experiments: [e, { ...e, id: 2 }], differences: ['period'] } })),
      render(createElement(InsufficientNotice, { d: { minimumBars: 15, excluded: [{ instrumentId: 1, symbol: 'AAA', reason: 'no_bars_in_period' }], excludedByBasis: [], excludedForJumps: [] } })),
      render(createElement(UnavailableIndicators)),
    ].join('');
    for (const x of ['Final capital', 'Net return', 'Winning trades', 'Price return only', 'No Sharpe ratio or beta', 'Not a like-for-like comparison', 'Not enough data', 'Needs trading volume']) expect(html, x).toContain(x);
    const visible = html.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ').replace(/تجربة الاختراق|اختراق|نشرة البورصة/g, '');
    expect(visible.match(/[^\s]*[؀-ۿ]+[^\s]*/g) ?? []).toEqual([]);
  });
});
