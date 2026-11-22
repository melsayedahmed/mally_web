/**
 * Technical analysis (EGX upgrade, phase 4): the series a stock chart draws (moving averages 20 / 50 / 200, RSI,
 * MACD, relative strength against an index) and the scanner's summary of each stock. Computed from the recorded,
 * split-adjusted bars; a series without enough data is null there — never extended or interpolated.
 */
import type { IsoDate } from '../dates';
import { type PriceBar, macdSeries, rsiSeries, smaSeries } from './intelligence';

/** Sessions of relative strength the scanner compares (about three months). */
export const RS_SESSIONS = 63;
/** Sessions of volume the "usual" volume is averaged over. */
export const VOLUME_SESSIONS = 20;
/** Today's volume this many times the usual counts as high. */
export const HIGH_VOLUME_RATIO = 1.5;

export interface IndexClose {
  date: IsoDate;
  close: number;
}

/**
 * The stock's close ÷ the index's close, rebased to 100 on the first date both have — rising means the stock is doing
 * better than the market. One value per bar (null on days the index has no close).
 */
export function relativeStrengthSeries(bars: readonly PriceBar[], index: readonly IndexClose[]): (number | null)[] {
  const idx = new Map(index.map((p) => [p.date, p.close]));
  let base: number | null = null;
  return bars.map((b) => {
    const m = idx.get(b.date);
    if (!m || m <= 0 || b.close <= 0) return null;
    const ratio = b.close / m;
    if (base === null) base = ratio;
    return Number(((100 * ratio) / base).toFixed(2));
  });
}

export interface TechnicalSummary {
  sma50: number | null;
  sma200: number | null;
  /** Last close above its 200-session average (null with fewer than 200 sessions). */
  aboveSma200: boolean | null;
  /** The last session's volume ÷ the average of the 20 before it (null without volume). */
  volumeRatio: number | null;
  highVolume: boolean | null;
  /** Over the last ~3 months of sessions both traded: the stock's change, the index's, and the difference (points). */
  relativeStrength: { stock: string; index: string; difference: string; from: IsoDate; to: IsoDate } | null;
}

export function technicalSummary(bars: readonly PriceBar[], index: readonly IndexClose[] = []): TechnicalSummary {
  const closes = bars.map((b) => b.close);
  const last = closes.at(-1) ?? null;
  const sma50 = smaSeries(closes, 50).at(-1) ?? null;
  const sma200 = smaSeries(closes, 200).at(-1) ?? null;
  const vols = bars.map((b) => b.volume).filter((v): v is number => v !== null && v !== undefined && v >= 0);
  let volumeRatio: number | null = null;
  const lastVol = bars.at(-1)?.volume;
  if (lastVol !== null && lastVol !== undefined && vols.length > 10) {
    const prior = vols.slice(-VOLUME_SESSIONS - 1, -1);
    const avg = prior.reduce((s, v) => s + v, 0) / prior.length;
    volumeRatio = avg > 0 ? Number((lastVol / avg).toFixed(2)) : null;
  }
  let relativeStrength: TechnicalSummary['relativeStrength'] = null;
  const idx = new Map(index.map((p) => [p.date, p.close]));
  const common = bars.filter((b) => idx.has(b.date)).slice(-RS_SESSIONS - 1);
  if (common.length >= 20) {
    const a = common[0]!;
    const b = common[common.length - 1]!;
    const s = (100 * (b.close / a.close - 1));
    const m = (100 * (idx.get(b.date)! / idx.get(a.date)! - 1));
    relativeStrength = { stock: s.toFixed(2), index: m.toFixed(2), difference: (s - m).toFixed(2), from: a.date, to: b.date };
  }
  return {
    sma50: sma50 === null ? null : Number(sma50.toFixed(4)),
    sma200: sma200 === null ? null : Number(sma200.toFixed(4)),
    aboveSma200: sma200 === null || last === null ? null : last > sma200,
    volumeRatio,
    highVolume: volumeRatio === null ? null : volumeRatio >= HIGH_VOLUME_RATIO,
    relativeStrength,
  };
}

export interface TechnicalChartData {
  assetId: number;
  name: string;
  symbol: string | null;
  fund: boolean;
  /** Split-adjusted daily bars (open / high / low only where you entered them). */
  bars: { date: IsoDate; open: number | null; high: number | null; low: number | null; close: number; volume: number | null }[];
  sma20: (number | null)[];
  sma50: (number | null)[];
  sma200: (number | null)[];
  rsi: (number | null)[];
  macd: ({ macd: number; signal: number; histogram: number } | null)[];
  /** Relative strength against `benchmark` (100 = equal since the first common day). */
  benchmark: string;
  relativeStrength: (number | null)[];
  /** Your recorded purchases and sales at their split-adjusted price (where you traded on the chart). */
  trades: { date: IsoDate; type: 'buy' | 'sell'; quantity: string; price: number }[];
  /** Your average cost per share of the open position (on today's share basis, fees included); null when not held. */
  averageCost: number | null;
  summary: TechnicalSummary;
  adjusted: boolean;
}

/** The chart's indicator series over a stock's bars. */
export function chartSeries(bars: readonly PriceBar[], index: readonly IndexClose[]) {
  const closes = bars.map((b) => b.close);
  const round = (v: number | null) => (v === null ? null : Number(v.toFixed(4)));
  return {
    sma20: smaSeries(closes, 20).map(round),
    sma50: smaSeries(closes, 50).map(round),
    sma200: smaSeries(closes, 200).map(round),
    rsi: rsiSeries(closes).map((v) => (v === null ? null : Number(v.toFixed(2)))),
    macd: macdSeries(closes).map((v) => (v ? { macd: Number(v.macd.toFixed(4)), signal: Number(v.signal.toFixed(4)), histogram: Number(v.histogram.toFixed(4)) } : null)),
    relativeStrength: relativeStrengthSeries(bars, index),
  };
}
