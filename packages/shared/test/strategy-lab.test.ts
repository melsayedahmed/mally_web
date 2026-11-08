/**
 * Strategy Lab pure rules: CSV reading, instrument identity, series
 * resolution and differences, corporate-action restatement, the indicator
 * series (equal to the existing point indicators), and the backtest engine
 * (timing, no look-ahead, fees, sizing, gaps, delisting, determinism).
 */
import { describe, expect, it } from 'vitest';
import {
  type BacktestAssumptions,
  type BacktestInput,
  type InstrumentRecord,
  type PriceDateFormatChoice,
  type StoredBar,
  type StrategyDefinition,
  type TradingCalendar,
  addDays,
  adjustmentsFor,
  applyAdjustments,
  barsFingerprintText,
  canonicalJson,
  classifyIdentity,
  conditionSeries,
  diffAgainstSeries,
  macd,
  macdSeries,
  parsePriceCsv,
  resolveSeries,
  rsi,
  rsiSeries,
  runBacktest,
  seriesCoverage,
  sma,
  smaSeries,
  strategyInputSchema,
  weekdayOf,
} from '../src';

const CAL: TradingCalendar = { version: 1, tradingWeekdays: [0, 1, 2, 3, 4], holidays: [] };
const opts: { dateFormat: PriceDateFormatChoice; calendar: TradingCalendar; today: string } = { dateFormat: 'auto', calendar: CAL, today: '2026-11-08' };
const parse = (text: string, o: Partial<typeof opts> & { symbol?: string; priceIsClose?: boolean } = {}) => parsePriceCsv(text, text.length, { ...opts, ...o });

/** `n` consecutive trading days from a Sunday. */
function tradingDays(n: number, start = '2024-01-07'): string[] {
  const out: string[] = [];
  for (let d = start; out.length < n; d = addDays(d, 1)) if (CAL.tradingWeekdays.includes(weekdayOf(d))) out.push(d);
  return out;
}
const bar = (date: string, close: number, open: number | null = null): StoredBar => ({ date, open: open === null ? null : open.toFixed(4), high: null, low: null, close: close.toFixed(4), volume: null });

describe('CSV reading', () => {
  it('maps English and Arabic headers, refuses adjusted close, normalises prices to 4 decimals and Arabic digits', () => {
    const r = parse('الرمز,التاريخ,الإغلاق,Adj Close,Volume,Foo\nCOMI,2024-01-07,٥٠.٥,49,1000,x\nCOMI,2024-01-08,"1,234.5",1,,y');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.file.columns.refused).toEqual(['Adj Close']);
    expect(r.file.columns.ignored).toEqual(['Foo']);
    expect(r.file.bars.map((b) => [b.close, b.volume])).toEqual([
      ['50.5000', '1000'],
      ['1234.5000', null],
    ]);
  });
  it('rejects ambiguous numbers, times, future dates, non-trading days, too many decimals and inconsistent rows — the whole row', () => {
    const r = parse(
      'symbol,date,open,high,low,close\nAAA,2024-01-07,,,,"12,5"\nAAA,2024-01-08 10:00,,,,10\nAAA,2030-01-06,,,,10\nAAA,2024-01-12,,,,10\nAAA,2024-01-09,,,,10.12345\nAAA,2024-01-10,11,10.5,9,10\nAAA,2024-01-11,,,,10',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.file.bars.map((b) => b.date)).toEqual(['2024-01-11']);
    expect(r.file.rejected.map((x) => x.reasons[0])).toEqual(['bad_number', 'time_not_accepted', 'future_date', 'non_trading_day', 'too_many_decimals', 'inconsistent_range']);
  });
  it('refuses an undecidable day/month order unless chosen, accepts day-first when proven, and refuses mixed formats', () => {
    expect(parse('symbol,date,close\nAAA,07/01/2024,10')).toMatchObject({ ok: false, error: 'ambiguous_date_order' });
    const dmy = parse('symbol,date,close\nAAA,07/01/2024,10\nAAA,14/01/2024,11');
    expect(dmy.ok && dmy.file.bars.map((b) => b.date)).toEqual(['2024-01-07', '2024-01-14']);
    const mdy = parse('symbol,date,close\nAAA,01/07/2024,10', { dateFormat: 'mdy' });
    expect(mdy.ok && mdy.file.bars[0]!.date).toBe('2024-01-07');
    expect(parse('symbol,date,close\nAAA,2024-01-07,10\nAAA,08/01/2024,10')).toMatchObject({ ok: false, error: 'mixed_date_formats' });
  });
  it('counts identical repeats once and rejects differing repeats; a "price" column needs confirmation; a fixed symbol needs no column', () => {
    const r = parse('symbol,date,close\nAAA,2024-01-07,10\nAAA,2024-01-07,10\nBBB,2024-01-07,5\nBBB,2024-01-07,6');
    expect(r.ok && [r.file.bars.length, r.file.duplicates, r.file.rejected.length]).toEqual([1, 1, 2]);
    expect(parse('symbol,date,price\nAAA,2024-01-07,10')).toMatchObject({ ok: false, error: 'price_column_needs_confirmation' });
    expect(parse('symbol,date,price\nAAA,2024-01-07,10', { priceIsClose: true }).ok).toBe(true);
    const fixed = parse('date;close\n2024-01-07;10', { symbol: 'comi' });
    expect(fixed.ok && fixed.file.bars[0]!.symbol).toBe('COMI');
  });
});

describe('instrument identity (symbol, ISIN and period)', () => {
  const inst = (over: Partial<InstrumentRecord>): InstrumentRecord => ({ id: 1, symbol: 'OLD', name: 'Old Co', isin: null, listedOn: null, delistedOn: null, status: 'unknown', identityBasis: 'user_declared', identityEvidence: 'symbol_only_confirmed', ...over });
  const rows = (dates: string[], isin: string | null = null) => dates.map((date) => ({ date, isin, name: null }));
  const ref = new Map([['COMI', 'Commercial International Bank']]);
  it('ISIN match, ISIN under another symbol, one covering candidate, the current list, unknown', () => {
    const a = inst({ id: 1, isin: 'EGS60121C018', symbol: 'COMI' });
    expect(classifyIdentity('COMI', rows(['2024-01-07'], 'EGS60121C018'), [a], ref)).toEqual({ kind: 'isin_match', instrumentId: 1 });
    expect(classifyIdentity('XYZ', rows(['2024-01-07'], 'EGS60121C018'), [a], ref)).toMatchObject({ kind: 'conflict', reason: 'isin_other_symbol' });
    expect(classifyIdentity('COMI', rows(['2024-01-07']), [a], ref)).toEqual({ kind: 'confirm', instrumentId: 1 });
    expect(classifyIdentity('COMI', rows(['2024-01-07']), [], ref)).toEqual({ kind: 'reference', name: 'Commercial International Bank' });
    expect(classifyIdentity('GONE', rows(['2024-01-07']), [], ref)).toMatchObject({ kind: 'declare' });
  });
  it('a reused ticker: two periods, rows straddling them are ambiguous; rows inside one confirm that one', () => {
    const before = inst({ id: 1, symbol: 'ABC', listedOn: '2000-01-01', delistedOn: '2010-12-31', status: 'delisted' });
    const after = inst({ id: 2, symbol: 'ABC', listedOn: '2015-01-01' });
    expect(classifyIdentity('ABC', rows(['2005-03-06']), [before, after], ref)).toEqual({ kind: 'confirm', instrumentId: 1 });
    expect(classifyIdentity('ABC', rows(['2005-03-06', '2016-03-06']), [before, after], ref)).toMatchObject({ kind: 'ambiguous' });
  });
});

describe('series: resolution, differences, coverage, adjustments', () => {
  const d = tradingDays(12);
  it('add-missing keeps earlier values; correction replaces only its dates and keeps the old bars as superseded', () => {
    const first = [bar(d[0]!, 10), bar(d[1]!, 11)];
    const second = [bar(d[1]!, 12), bar(d[2]!, 13)];
    const add = resolveSeries(
      [
        { importBatchId: 1, mode: 'add_missing', createdAt: '2026-01-01' },
        { importBatchId: 2, mode: 'add_missing', createdAt: '2026-01-02' },
      ],
      new Map([
        [1, first],
        [2, second],
      ]),
    );
    expect(add.bars.map((b) => b.close)).toEqual(['10.0000', '11.0000', '13.0000']);
    const fix = resolveSeries(
      [
        { importBatchId: 1, mode: 'add_missing', createdAt: '2026-01-01' },
        { importBatchId: 2, mode: 'correction', createdAt: '2026-01-02' },
      ],
      new Map([
        [1, first],
        [2, second],
      ]),
    );
    expect(fix.bars.map((b) => b.close)).toEqual(['10.0000', '12.0000', '13.0000']);
    expect(fix.superseded.map((b) => b.close)).toEqual(['11.0000']);
    expect(fix.contributing).toEqual([1, 2]);
  });
  it('a corrected file: added, changed (highlighted over 0.5%) and dates missing from it, never deleted', () => {
    const diff = diffAgainstSeries([bar(d[0]!, 10), bar(d[1]!, 11), bar(d[2]!, 12)], [bar(d[0]!, 10), bar(d[2]!, 12.5), bar(d[3]!, 13)]);
    expect(diff.added).toEqual([d[3]]);
    expect(diff.changed.map((c) => [c.date, c.closePercent, c.highlighted])).toEqual([[d[2], '4.17', true]]);
    expect(diff.missingFromFile).toEqual([d[1]]);
    expect(diff.identical).toBe(1);
  });
  it('gaps of more than 5 trading days and large moves are reported, nothing filled', () => {
    const c = seriesCoverage([bar(d[0]!, 10), bar(d[7]!, 10), bar(d[8]!, 14)], CAL);
    expect(c.gaps).toEqual([{ from: d[0], to: d[7], missingTradingDays: 6 }]);
    expect(c.largeMoves.map((m) => m.percent)).toEqual(['40.00']);
    expect(c.bars).toBe(3);
  });
  it('an as-traded series is restated by a recorded 2-for-1 split; the stored bars are unchanged', () => {
    const series = [bar(d[0]!, 100), bar(d[1]!, 50)];
    const adj = adjustmentsFor({ id: 9, listedOn: null, delistedOn: null }, [{ id: 3, kind: 'split', date: d[1]!, assetId: 77, ratioFrom: '1', ratioTo: '2', fraction: 'keep', cashInLieu: '0' }]);
    expect(adj).toEqual([{ instrumentId: 9, eventId: 3, kind: 'split', date: d[1], factor: '0.5' }]);
    expect(applyAdjustments(series, adj).map((b) => b.close)).toEqual(['50.0000', '50.0000']);
    expect(series[0]!.close).toBe('100.0000');
  });
});

describe('indicator series equal the existing point indicators on every day', () => {
  const closes = Array.from({ length: 80 }, (_, i) => 50 + 10 * Math.sin(i / 5) + i / 10);
  const bars = tradingDays(80).map((date, i) => ({ date, close: closes[i]! }));
  it('RSI, MACD and SMA', () => {
    const r = rsiSeries(closes);
    const m = macdSeries(closes);
    const s = smaSeries(closes, 20);
    for (let i = 0; i < closes.length; i++) {
      const prefix = bars.slice(0, i + 1);
      const pr = rsi(prefix);
      if (pr.available) expect(Number(r[i]!.toFixed(2))).toBe(pr.value);
      else expect(r[i]).toBeNull();
      const pm = macd(prefix);
      if (pm.available) expect(Number(m[i]!.macd.toFixed(4))).toBe(pm.value.macd);
      const ps = sma(prefix, 20);
      if (ps.available) expect(Number(s[i]!.toFixed(4))).toBe(ps.value);
    }
  });
});

// ---------------------------------------------------------------- engine

const BREAKOUT: StrategyDefinition = { version: 1, entry: [{ kind: 'close_breakout_high', lookback: 2 }], exit: [{ kind: 'close_breakdown_low', lookback: 2 }], stopLossPercent: null, takeProfitPercent: null, maxHoldingDays: null };
const ASSUME: BacktestAssumptions = { initialCapital: 10000, feePercent: 1, minFee: 5, slippagePercent: 0, sizing: { kind: 'equal_slots' }, maxOpenPositions: 1, unexplainedJumps: 'exclude' };
function input(closes: (number | [number, number])[], over: Partial<BacktestInput> = {}): BacktestInput {
  const days = tradingDays(closes.length);
  const bars = closes.map((c, i) => (Array.isArray(c) ? bar(days[i]!, c[0], c[1]) : bar(days[i]!, c)));
  return { strategy: BREAKOUT, assumptions: ASSUME, instruments: [{ id: 1, symbol: 'AAA', name: 'A', delistedOn: null, bars }], periodFrom: days[0]!, periodTo: days.at(-1)!, calendar: CAL, benchmark: null, ...over };
}

describe('backtest engine', () => {
  it('signals on a close, fills at the next bar’s open (never the same bar); fees and whole shares', () => {
    const out = runBacktest(input([10, 10, 10, [11, 11], [100, 100], [102, 103], [90, 95], [80, 85], 70]));
    expect(out.status).toBe('completed');
    if (out.status !== 'completed') return;
    const t = out.results.trades[0]!;
    const days = tradingDays(9);
    expect([t.entrySignalDate, t.entryDate, t.entryPrice, t.entryFill]).toEqual([days[3], days[4], '100.0000', 'open']);
    // equal slots, one position: floor(10000 / (100 × 1.01)) = 99 shares, value 9,900, fee 99.
    expect([t.quantity, t.entryValue, t.entryFee]).toEqual([99, '9900.00', '99.00']);
    // breakdown below the last two closes on day 6 (90 < 100) → sold at day 7's open 85.
    expect([t.exitSignalDate, t.exitDate, t.exitPrice, t.reason]).toEqual([days[6], days[7], '85.0000', 'exit_signal']);
    expect(t.exitFee).toBe('84.15');
    expect(t.profit).toBe('-1668.15');
    expect(out.results.metrics.finalCapital).toBe('8331.85');
    expect(out.results.metrics.trades).toBe(1);
    expect(out.results.metrics.winRatePercent).toBe('0.00');
    expect(out.results.notOffered).toEqual(['sharpe', 'beta']);
  });
  it('no look-ahead: changing prices after a day leaves every decision before it unchanged', () => {
    const base = [10, 11, 12, 11, 13, 14, 12, 11, 15, 16, 14, 13, 17, 18, 16, 15];
    const a = runBacktest(input(base));
    const changed = [...base.slice(0, 9), 1, 99, 1, 99, 1, 99, 1];
    const b = runBacktest(input(changed));
    if (a.status !== 'completed' || b.status !== 'completed') throw new Error('expected runs');
    const cut = tradingDays(base.length)[9]!;
    expect(a.results.equity.filter((p) => p.date < cut)).toEqual(b.results.equity.filter((p) => p.date < cut));
    expect(a.results.trades.filter((t) => t.exitDate < cut)).toEqual(b.results.trades.filter((t) => t.exitDate < cut));
  });
  it('is deterministic: the same input gives byte-identical results', () => {
    const i = input([10, 11, 12, 11, 13, 14, 12, 11, 15, 16, 14, 13]);
    expect(canonicalJson(runBacktest(i))).toBe(canonicalJson(runBacktest(structuredClone(i))));
  });
  it('without an open the fill is at the next close and the run says so; a stop-loss sells on the next bar', () => {
    const out = runBacktest(input([10, 10, 10, 11, 12, 6, 6, 6], { strategy: { ...BREAKOUT, exit: [], stopLossPercent: 10 } }));
    if (out.status !== 'completed') throw new Error('expected run');
    const t = out.results.trades[0]!;
    expect([t.entryFill, t.entryPrice, t.reason]).toEqual(['close', '12.0000', 'stop_loss']);
    expect(out.results.limitations).toContain('fills_at_close');
  });
  it('a buy whose next bar is after a gap of more than 5 trading days is cancelled; indicators restart after the gap', () => {
    const days = tradingDays(20);
    const bars = [bar(days[0]!, 10), bar(days[1]!, 10), bar(days[2]!, 11), bar(days[10]!, 12), bar(days[11]!, 12)];
    const out = runBacktest({ ...input([1]), instruments: [{ id: 1, symbol: 'AAA', name: 'A', delistedOn: null, bars }], periodFrom: days[0]!, periodTo: days[11]! });
    if (out.status !== 'completed') throw new Error('expected run');
    expect(out.results.skipped).toEqual([{ date: days[2], instrumentId: 1, symbol: 'AAA', reason: 'gap_before_fill' }]);
    expect(out.results.trades).toEqual([]);
    expect(out.results.limitations).toContain('gaps_present');
    expect(conditionSeries({ kind: 'close_breakout_high', lookback: 2 }, bars, CAL)).toEqual([null, null, true, null, null]);
  });
  it('a delisted stock is sold at its last close on or before the delisting date', () => {
    const i = input([10, 10, 10, 11, 12, 13, 14]);
    const days = tradingDays(7);
    const out = runBacktest({ ...i, instruments: [{ ...i.instruments[0]!, delistedOn: days[5]!, bars: i.instruments[0]!.bars.slice(0, 6) }], strategy: { ...BREAKOUT, exit: [] } });
    if (out.status !== 'completed') throw new Error('expected run');
    expect(out.results.trades.map((t) => [t.reason, t.exitDate, t.exitPrice])).toEqual([['delisted', days[5], '13.0000']]);
    expect(out.results.limitations).toContain('delisted_present');
  });
  it('too few bars for the strategy is refused, never estimated', () => {
    const out = runBacktest(input([10, 11], { strategy: { ...BREAKOUT, entry: [{ kind: 'rsi_below', period: 14, value: 30 }] } }));
    expect(out).toMatchObject({ status: 'insufficient_data', minimumBars: 15 });
  });
  it('percent-of-equity sizing, max open positions and slippage', () => {
    const i = input([10, 10, 10, 11, 12, 13]);
    const two = { ...i, instruments: [i.instruments[0]!, { ...i.instruments[0]!, id: 2, symbol: 'BBB' }], assumptions: { ...ASSUME, sizing: { kind: 'percent_of_equity' as const, percent: 10 }, maxOpenPositions: 1, slippagePercent: 1, feePercent: 0, minFee: 0 } };
    const out = runBacktest(two);
    if (out.status !== 'completed') throw new Error('expected run');
    expect(out.results.trades.map((t) => t.symbol)).toEqual(['AAA']);
    expect(out.results.skipped.some((s) => s.symbol === 'BBB' && s.reason === 'max_positions')).toBe(true);
    // 10% of 10,000 at 12 × 1.01 = 12.12 → 82 shares.
    expect([out.results.trades[0]!.entryPrice, out.results.trades[0]!.quantity]).toEqual(['12.1200', 82]);
  });
  it('the data fingerprint text is fixed: instrument then date order, every field', () => {
    expect(barsFingerprintText([{ instrumentId: 2, bars: [bar('2024-01-07', 1)] }, { instrumentId: 1, bars: [bar('2024-01-07', 2, 2)] }])).toBe('1|2024-01-07|2.0000|||2.0000|\n2|2024-01-07||||1.0000|');
  });
});

describe('strategy definition', () => {
  it('needs a way out, and the short period below the long one', () => {
    const base = { name: 'x', definition: { version: 1, entry: [{ kind: 'rsi_below', value: 30 }] } };
    expect(strategyInputSchema.safeParse(base).success).toBe(false);
    expect(strategyInputSchema.safeParse({ ...base, definition: { ...base.definition, stopLossPercent: 5 } }).success).toBe(true);
    expect(strategyInputSchema.safeParse({ name: 'x', definition: { version: 1, entry: [{ kind: 'sma_cross_above', fast: 50, slow: 20 }], stopLossPercent: 5 } }).success).toBe(false);
  });
});
