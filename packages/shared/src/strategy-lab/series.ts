/**
 * Strategy Lab: imported price series. Pure rules used by the import preview,
 * the confirm step and the backtest:
 * - instrument identity by symbol, ISIN and listing period (proposal A4);
 * - the series of one source, resolved from its imports (A6, rule version 1);
 * - coverage, gaps and large moves (A3, A8);
 * - differences against the same source and across sources (A6, A7);
 * - corporate-action restatement of an as-traded series (A9, rule version 1).
 * Gaps stay gaps: nothing is filled in.
 */
import { type IsoDate, addDays } from '../dates';
import { EGX_COMPANIES } from '../investments/egx-companies.data';
import { type CorporateEvent, eventPriceFactor } from '../investments/engine';
import { FinanceDecimal } from '../money';
import { PRICE_CSV_LIMITS, type ParsedBar, type TradingCalendar, isTradingDay } from './csv';

export const RESOLUTION_RULE_VERSION = 1;

/** The app's current EGX list (ticker → name): a symbol on it can be confirmed without declaring it. */
export const EGX_REFERENCE_NAMES: ReadonlyMap<string, string> = new Map(EGX_COMPANIES.map(([s, n]) => [s, n] as const));
export const ADJUSTMENT_RULE_VERSION = 1;

/** A stored daily bar (prices fixed 4-decimal text). */
export interface StoredBar {
  date: IsoDate;
  open: string | null;
  high: string | null;
  low: string | null;
  close: string;
  volume: string | null;
}
export interface SeriesBar extends StoredBar {
  importBatchId: number;
}

// ---------------------------------------------------------------- identity

export interface InstrumentRecord {
  id: number;
  symbol: string;
  name: string;
  isin: string | null;
  listedOn: IsoDate | null;
  delistedOn: IsoDate | null;
  status: 'listed' | 'delisted' | 'unknown';
  identityBasis: 'reference_list' | 'user_declared';
  identityEvidence: 'isin' | 'symbol_and_period' | 'symbol_only_confirmed';
}

export type IdentityCase =
  /** File ISIN equals an instrument's ISIN and every date is in its period: assigned. */
  | { kind: 'isin_match'; instrumentId: number }
  /** One candidate covers every date: shown for confirmation. */
  | { kind: 'confirm'; instrumentId: number }
  /** Not among your instruments, on the current EGX list: confirm to create it. */
  | { kind: 'reference'; name: string }
  /** Unknown: declare a historical instrument (name required). */
  | { kind: 'declare'; isin: string | null; name: string | null }
  /** Several candidates or dates outside every known period: choose one or skip. */
  | { kind: 'ambiguous'; candidateIds: number[] }
  /** ISIN contradicts the candidate, the same ISIN is under another symbol, or the file gives two ISINs: not imported. */
  | { kind: 'conflict'; reason: 'isin_mismatch' | 'isin_other_symbol' | 'several_isins'; instrumentId: number | null };

export const inPeriod = (i: Pick<InstrumentRecord, 'listedOn' | 'delistedOn'>, date: IsoDate) => (i.listedOn === null || date >= i.listedOn) && (i.delistedOn === null || date <= i.delistedOn);

/** Classifies one symbol's rows of a file against your instruments and the current list (proposal A4). Never guesses. */
export function classifyIdentity(symbol: string, rows: readonly Pick<ParsedBar, 'date' | 'isin' | 'name'>[], instruments: readonly InstrumentRecord[], reference: ReadonlyMap<string, string>): IdentityCase {
  const isins = [...new Set(rows.map((r) => r.isin).filter((x): x is string => !!x))];
  const dates = rows.map((r) => r.date);
  const covers = (i: InstrumentRecord) => dates.every((d) => inPeriod(i, d));
  const bySymbol = instruments.filter((i) => i.symbol === symbol);
  if (isins.length > 1) return { kind: 'conflict', reason: 'several_isins', instrumentId: null };
  const fileIsin = isins[0] ?? null;
  if (fileIsin) {
    const owner = instruments.find((i) => i.isin === fileIsin);
    if (owner && owner.symbol !== symbol) return { kind: 'conflict', reason: 'isin_other_symbol', instrumentId: owner.id };
    if (owner) return covers(owner) ? { kind: 'isin_match', instrumentId: owner.id } : { kind: 'ambiguous', candidateIds: [owner.id] };
    const covering = bySymbol.filter(covers);
    if (covering.length === 1 && covering[0]!.isin && covering[0]!.isin !== fileIsin) return { kind: 'conflict', reason: 'isin_mismatch', instrumentId: covering[0]!.id };
    if (covering.length === 1 && !covering[0]!.isin) return { kind: 'confirm', instrumentId: covering[0]!.id };
    if (covering.length > 1) return { kind: 'ambiguous', candidateIds: covering.map((i) => i.id) };
    const name = rows.find((r) => r.name)?.name ?? null;
    return { kind: 'declare', isin: fileIsin, name: name ?? reference.get(symbol) ?? null };
  }
  const covering = bySymbol.filter(covers);
  if (covering.length === 1) return { kind: 'confirm', instrumentId: covering[0]!.id };
  if (covering.length > 1 || bySymbol.length) return { kind: 'ambiguous', candidateIds: (covering.length ? covering : bySymbol).map((i) => i.id) };
  const listed = reference.get(symbol);
  if (listed) return { kind: 'reference', name: listed };
  return { kind: 'declare', isin: null, name: rows.find((r) => r.name)?.name ?? null };
}

/** Two instruments with the same symbol may not have overlapping listing periods (an unknown end is open). */
export function periodsOverlap(a: Pick<InstrumentRecord, 'listedOn' | 'delistedOn'>, b: Pick<InstrumentRecord, 'listedOn' | 'delistedOn'>): boolean {
  const aStart = a.listedOn ?? '0000-01-01';
  const aEnd = a.delistedOn ?? '9999-12-31';
  const bStart = b.listedOn ?? '0000-01-01';
  const bEnd = b.delistedOn ?? '9999-12-31';
  return aStart <= bEnd && bStart <= aEnd;
}

// ---------------------------------------------------------------- resolution

export interface ImportForResolution {
  importBatchId: number;
  mode: 'add_missing' | 'correction';
  createdAt: string;
}

/**
 * The series of one instrument from one source (rule version 1): its imports
 * that aren't undone, oldest first; `add_missing` adds only dates not yet in
 * the series, `correction` replaces the dates it contains. Superseded bars
 * stay stored and are returned apart. Nothing is filled in between dates.
 */
export function resolveSeries(imports: readonly ImportForResolution[], barsByImport: ReadonlyMap<number, readonly StoredBar[]>): { bars: SeriesBar[]; superseded: SeriesBar[]; contributing: number[] } {
  const ordered = [...imports].sort((a, b) => (a.createdAt === b.createdAt ? a.importBatchId - b.importBatchId : a.createdAt < b.createdAt ? -1 : 1));
  const series = new Map<IsoDate, SeriesBar>();
  const superseded: SeriesBar[] = [];
  for (const imp of ordered) {
    for (const b of barsByImport.get(imp.importBatchId) ?? []) {
      const prev = series.get(b.date);
      if (!prev) series.set(b.date, { ...b, importBatchId: imp.importBatchId });
      else if (imp.mode === 'correction') {
        superseded.push(prev);
        series.set(b.date, { ...b, importBatchId: imp.importBatchId });
      }
    }
  }
  const bars = [...series.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
  return { bars, superseded, contributing: [...new Set(bars.map((b) => b.importBatchId))].sort((a, b) => a - b) };
}

// ---------------------------------------------------------------- coverage

/** Trading days strictly between two dates by the calendar. */
export function tradingDaysBetween(cal: TradingCalendar, from: IsoDate, to: IsoDate): number {
  let n = 0;
  for (let d = addDays(from, 1); d < to; d = addDays(d, 1)) if (isTradingDay(cal, d)) n++;
  return n;
}

export interface SeriesGap {
  /** Last bar before the gap and first bar after it. */
  from: IsoDate;
  to: IsoDate;
  missingTradingDays: number;
}
export interface LargeMove {
  date: IsoDate;
  previousClose: string;
  close: string;
  percent: string;
}
export interface SeriesCoverage {
  firstDate: IsoDate | null;
  lastDate: IsoDate | null;
  bars: number;
  /** Trading days between the first and last bar with no bar. */
  missingTradingDays: number;
  longestGap: number;
  /** Gaps of more than PRICE_CSV_LIMITS.gapTradingDays: possible suspension or missing data. */
  gaps: SeriesGap[];
  fields: { open: number; high: number; low: number; volume: number };
  largeMoves: LargeMove[];
}

export function seriesCoverage(bars: readonly StoredBar[], cal: TradingCalendar): SeriesCoverage {
  const out: SeriesCoverage = { firstDate: bars[0]?.date ?? null, lastDate: bars.at(-1)?.date ?? null, bars: bars.length, missingTradingDays: 0, longestGap: 0, gaps: [], fields: { open: 0, high: 0, low: 0, volume: 0 }, largeMoves: [] };
  bars.forEach((b, i) => {
    if (b.open !== null) out.fields.open++;
    if (b.high !== null) out.fields.high++;
    if (b.low !== null) out.fields.low++;
    if (b.volume !== null) out.fields.volume++;
    if (i === 0) return;
    const prev = bars[i - 1]!;
    const missing = tradingDaysBetween(cal, prev.date, b.date);
    out.missingTradingDays += missing;
    out.longestGap = Math.max(out.longestGap, missing);
    if (missing > PRICE_CSV_LIMITS.gapTradingDays) out.gaps.push({ from: prev.date, to: b.date, missingTradingDays: missing });
    const pct = new FinanceDecimal(b.close).dividedBy(prev.close).minus(1).times(100);
    if (pct.abs().greaterThan(PRICE_CSV_LIMITS.largeMovePercent)) out.largeMoves.push({ date: b.date, previousClose: prev.close, close: b.close, percent: pct.toFixed(2) });
  });
  return out;
}

// ---------------------------------------------------------------- differences

export interface BarChange {
  date: IsoDate;
  before: StoredBar;
  after: StoredBar;
  /** Close difference, percent of the earlier close. */
  closePercent: string;
  highlighted: boolean;
}
export interface SeriesDiff {
  added: IsoDate[];
  changed: BarChange[];
  /** Dates the source already has inside the file's range that the file doesn't contain (never deleted). */
  missingFromFile: IsoDate[];
  identical: number;
}

const sameBar = (a: StoredBar, b: StoredBar) => a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close && a.volume === b.volume;

/** A file's bars against the source's current series for the same instrument (proposal A7). */
export function diffAgainstSeries(series: readonly StoredBar[], file: readonly StoredBar[]): SeriesDiff {
  const current = new Map(series.map((b) => [b.date, b]));
  const inFile = new Set(file.map((b) => b.date));
  const out: SeriesDiff = { added: [], changed: [], missingFromFile: [], identical: 0 };
  for (const b of file) {
    const prev = current.get(b.date);
    if (!prev) out.added.push(b.date);
    else if (sameBar(prev, b)) out.identical++;
    else {
      const pct = new FinanceDecimal(b.close).dividedBy(prev.close).minus(1).times(100);
      out.changed.push({ date: b.date, before: prev, after: b, closePercent: pct.toFixed(2), highlighted: pct.abs().greaterThan(PRICE_CSV_LIMITS.differencePercent) });
    }
  }
  const first = file[0]?.date;
  const last = file.at(-1)?.date;
  if (first && last) for (const b of series) if (b.date >= first && b.date <= last && !inFile.has(b.date)) out.missingFromFile.push(b.date);
  return out;
}

export interface CrossSourceSummary {
  overlapDays: number;
  differingDays: number;
  largest: { date: IsoDate; percent: string } | null;
}

/** Information only: how two sources' closes differ on common days (nothing is chosen or merged). */
export function crossSourceSummary(a: readonly StoredBar[], b: readonly StoredBar[]): CrossSourceSummary {
  const other = new Map(b.map((x) => [x.date, x]));
  let overlapDays = 0;
  let differingDays = 0;
  let largest: CrossSourceSummary['largest'] = null;
  for (const x of a) {
    const y = other.get(x.date);
    if (!y) continue;
    overlapDays++;
    const pct = new FinanceDecimal(x.close).dividedBy(y.close).minus(1).times(100);
    if (pct.abs().greaterThan(PRICE_CSV_LIMITS.differencePercent)) differingDays++;
    if (!largest || pct.abs().greaterThan(new FinanceDecimal(largest.percent).abs())) largest = { date: x.date, percent: pct.toFixed(2) };
  }
  return { overlapDays, differingDays, largest };
}

// ---------------------------------------------------------------- corporate actions

/** One restatement factor applied in a run (stored with the experiment). */
export interface AppliedAdjustment {
  instrumentId: number;
  eventId: number;
  kind: 'split' | 'bonus';
  date: IsoDate;
  factor: string;
}

/**
 * The split and bonus factors recorded for an instrument (rule version 1):
 * your corporate actions on investment stocks with the same symbol, inside
 * the instrument's listing period, once per date and kind.
 */
export function adjustmentsFor(instrument: Pick<InstrumentRecord, 'id' | 'listedOn' | 'delistedOn'>, events: readonly CorporateEvent[]): AppliedAdjustment[] {
  const seen = new Set<string>();
  const out: AppliedAdjustment[] = [];
  for (const e of [...events].sort((a, b) => (a.date === b.date ? a.id - b.id : a.date < b.date ? -1 : 1))) {
    if (e.kind !== 'split' && e.kind !== 'bonus') continue;
    if (!inPeriod(instrument, e.date)) continue;
    const factor = eventPriceFactor(e);
    if (!factor) continue;
    const key = `${e.date}|${e.kind}|${factor.toString()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ instrumentId: instrument.id, eventId: e.id, kind: e.kind, date: e.date, factor: factor.toString() });
  }
  return out;
}

/**
 * Restates an as-traded series to the last date's terms: a bar before a split
 * or bonus is multiplied by the factors effective after it (prices, 4
 * decimals) and its volume divided by them. The stored bars never change.
 */
export function applyAdjustments<T extends StoredBar>(bars: readonly T[], adjustments: readonly AppliedAdjustment[]): T[] {
  if (!adjustments.length) return [...bars];
  return bars.map((b) => {
    let f = new FinanceDecimal(1);
    for (const a of adjustments) if (a.date > b.date) f = f.times(a.factor);
    if (f.equals(1)) return b;
    const p = (x: string | null) => (x === null ? null : new FinanceDecimal(x).times(f).toFixed(4));
    return { ...b, open: p(b.open), high: p(b.high), low: p(b.low), close: p(b.close)!, volume: b.volume === null ? null : new FinanceDecimal(b.volume).dividedBy(f).toFixed(0) };
  });
}
