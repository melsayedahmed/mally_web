/**
 * Investment Intelligence: pure, read-only calculations over the investments
 * module's own figures. Nothing here records a transaction, a price, a balance,
 * a notification or XP; holdings, cost and cash always come from the engine.
 *
 * - Price provenance: where a price came from, when, and how far to trust it.
 *   Freshness is derived when read, since a stored value would go out of date.
 *   Only a real-time quote stamped within the last few minutes counts as live.
 * - Indicators: technical readings over recorded closes. They describe the
 *   past and are not forecasts. A reading that lacks the data it needs says
 *   why instead of guessing (no volume, no high / low, too few or too sparse
 *   prices). They are display figures (plain numbers), never used for money.
 * - Findings and evidence: what the data shows, with its limits. No advice.
 * - Proposal: how a hypothetical buy would change cash and concentration,
 *   using the module's own concentration report so both use the same base.
 */
import { z } from 'zod';
import { type IsoDate, daysBetween } from '../dates';
import { t as tl } from '../i18n';
import { FinanceDecimal, Money, type MoneyString } from '../money';
import { MAX_MEDIAN_GAP_DAYS } from './insights';
import { type PricePoint, type ResolvedPrice, resolvePrice, tradeGross, type QuoteDataType } from './engine';
import { type ConcentrationHolding, type ConcentrationLevel, type ConcentrationReport, type ConcentrationSettings, concentrationReport } from './planning';
import { type InvestmentAccountFigures } from './account';
import { type MarketDataStatus, shareQuantity, sharePrice } from './schemas';
import type { Drawdown, Volatility } from './insights';
import type { BenchmarkStatus, InvestmentPerformanceAnalysis, InvestmentPeriodComparison } from './insights-schemas';
import type { RiskLevel, RiskScore } from './risk';

// ---------------------------------------------------------------- price provenance

export type PriceFreshness = 'live' | 'current' | 'aging' | 'stale';
/** How far a price can be trusted: its origin, downgraded when it is old. */
export type PriceConfidence = 'licensed_provider' | 'user_entered' | 'low';

export interface PriceProvenance {
  source: 'manual' | 'provider';
  provider: string | null;
  dataType: QuoteDataType;
  /** The market's own time when the source gave one, otherwise the price's date. */
  sourceTimestamp: string;
  /** When the price reached this app: fetched from the provider, or saved by you. */
  fetchedAt: string | null;
  ageDays: number;
  freshness: PriceFreshness;
  confidence: PriceConfidence;
}

/** A real-time quote stamped longer ago than this is no longer live. */
export const LIVE_QUOTE_MAX_MINUTES = 15;
/** After this many days a price that is not yet stale is shown as aging. */
export const PRICE_AGING_AFTER_DAYS: Readonly<Record<'manual' | 'provider', number>> = { manual: 7, provider: 1 };

/** The indicators' fixed settings (read-only in Intelligence Settings). */
export const INDICATOR_SETTINGS = {
  rsi: { period: 14, high: 70, low: 30 },
  macd: { fast: 12, slow: 26, signal: 9 },
  sma: { short: 20, long: 50 },
  mfi: { period: 14 },
  volumeSpike: { period: 20, ratio: 2 },
  levels: { swing: 2, needed: 20, tolerancePercent: 1.5 },
} as const;

export const PRICE_FRESHNESS_LABELS: Readonly<Record<PriceFreshness, string>> = {
  live: tl('لحظي'),
  current: tl('حديث'),
  aging: tl('يتقادم'),
  stale: tl('قديم'),
};
export const PRICE_CONFIDENCE_LABELS: Readonly<Record<PriceConfidence, string>> = {
  licensed_provider: tl('مصدر أسعار تلقائي'),
  user_entered: tl('أدخلته بنفسك'),
  low: tl('ثقة منخفضة'),
};

export function priceProvenance(point: PricePoint, times: { marketTime?: string | null; savedAt?: string | null }, today: IsoDate, now: Date): PriceProvenance {
  const r = resolvePrice(point, today) as ResolvedPrice;
  const marketTime = times.marketTime ?? null;
  const minutes = marketTime ? (now.getTime() - Date.parse(marketTime)) / 60_000 : Number.POSITIVE_INFINITY;
  const live = point.dataType === 'real_time' && minutes >= 0 && minutes <= LIVE_QUOTE_MAX_MINUTES;
  const freshness: PriceFreshness = r.stale ? 'stale' : live ? 'live' : r.ageDays > PRICE_AGING_AFTER_DAYS[point.source] ? 'aging' : 'current';
  return {
    source: point.source,
    provider: point.provider,
    dataType: point.dataType,
    sourceTimestamp: marketTime ?? point.date,
    fetchedAt: point.retrievedAt ?? times.savedAt ?? null,
    ageDays: r.ageDays,
    freshness,
    confidence: r.stale ? 'low' : point.source === 'provider' ? 'licensed_provider' : 'user_entered',
  };
}

// ---------------------------------------------------------------- indicators

/** One recorded day, oldest first, already adjusted for splits and bonus shares. */
export interface PriceBar {
  date: IsoDate;
  close: number;
  open?: number | null;
  high?: number | null;
  low?: number | null;
  volume?: number | null;
}

export type IndicatorGap = 'too_few_prices' | 'irregular_prices' | 'no_volume' | 'no_high_low';
export type Reading<T> = { available: true; value: T } | { available: false; reason: IndicatorGap; needed?: number; have?: number };

const gap = (reason: IndicatorGap, needed?: number, have?: number): { available: false; reason: IndicatorGap; needed?: number; have?: number } => ({
  available: false,
  reason,
  ...(needed !== undefined ? { needed } : {}),
  ...(have !== undefined ? { have } : {}),
});
const round = (n: number, places = 2) => Number(n.toFixed(places));

/** Prices entered weeks apart cannot feed a daily indicator: the recent median gap must be near daily. */
function sparse(bars: readonly PriceBar[]): boolean {
  const gaps: number[] = [];
  for (let i = 1; i < bars.length; i++) gaps.push(daysBetween(bars[i - 1]!.date, bars[i]!.date));
  if (!gaps.length) return false;
  const sorted = [...gaps].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]! > MAX_MEDIAN_GAP_DAYS;
}

function closeSeriesGap(bars: readonly PriceBar[], needed: number): Reading<never> | null {
  if (bars.length < needed) return gap('too_few_prices', needed, bars.length);
  return sparse(bars.slice(-needed)) ? gap('irregular_prices') : null;
}

/**
 * Wilder's relative strength index for every day (unrounded), null until
 * `period + 1` prices exist. The one RSI calculation: `rsi()` reads its last
 * value, and the Strategy Lab's backtest reads each day's.
 */
export function rsiSeries(closes: readonly number[], period: number = INDICATOR_SETTINGS.rsi.period): (number | null)[] {
  const out: (number | null)[] = closes.length ? [null] : [];
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < closes.length; i++) {
    const change = closes[i]! - closes[i - 1]!;
    const up = Math.max(change, 0);
    const down = Math.max(-change, 0);
    if (i <= period) {
      gain += up / period;
      loss += down / period;
    } else {
      gain = (gain * (period - 1) + up) / period;
      loss = (loss * (period - 1) + down) / period;
    }
    out.push(i < period ? null : gain === 0 && loss === 0 ? 50 : loss === 0 ? 100 : 100 - 100 / (1 + gain / loss));
  }
  return out;
}

/** Wilder's relative strength index, 0 to 100. */
export function rsi(bars: readonly PriceBar[], period: number = INDICATOR_SETTINGS.rsi.period): Reading<number> {
  const missing = closeSeriesGap(bars, period + 1);
  if (missing) return missing;
  return { available: true, value: round(rsiSeries(bars.map((b) => b.close), period).at(-1)!) };
}

/** Exponential average seeded with the simple average of its first `period` values; null until then. */
export function emaSeries(values: readonly number[], period: number): (number | null)[] {
  const k = 2 / (period + 1);
  const out: (number | null)[] = [];
  let current: number | null = null;
  values.forEach((v, i) => {
    if (i + 1 < period) out.push(null);
    else {
      current = current === null ? values.slice(0, period).reduce((a, b) => a + b, 0) / period : (v - current) * k + current;
      out.push(current);
    }
  });
  return out;
}

export interface MacdValue {
  macd: number;
  signal: number;
  histogram: number;
}

/** MACD line, signal and histogram for every day (unrounded); null until `slow + signal - 1` prices exist. */
export function macdSeries(closes: readonly number[], fast: number = INDICATOR_SETTINGS.macd.fast, slow: number = INDICATOR_SETTINGS.macd.slow, signalPeriod: number = INDICATOR_SETTINGS.macd.signal): (MacdValue | null)[] {
  if (closes.length < slow) return closes.map(() => null);
  const f = emaSeries(closes, fast);
  const s = emaSeries(closes, slow);
  const line = closes.slice(slow - 1).map((_, i) => f[i + slow - 1]! - s[i + slow - 1]!);
  const signal = emaSeries(line, signalPeriod);
  return closes.map((_, i) => {
    const j = i - (slow - 1);
    if (j < 0 || signal[j] === null) return null;
    return { macd: line[j]!, signal: signal[j]!, histogram: line[j]! - signal[j]! };
  });
}

export function macd(bars: readonly PriceBar[], fast: number = INDICATOR_SETTINGS.macd.fast, slow: number = INDICATOR_SETTINGS.macd.slow, signalPeriod: number = INDICATOR_SETTINGS.macd.signal): Reading<MacdValue> {
  const missing = closeSeriesGap(bars, slow + signalPeriod - 1);
  if (missing) return missing;
  const v = macdSeries(bars.map((b) => b.close), fast, slow, signalPeriod).at(-1)!;
  return { available: true, value: { macd: round(v.macd, 4), signal: round(v.signal, 4), histogram: round(v.macd - v.signal, 4) } };
}

/** Simple average of the last `period` closes for every day (unrounded), null until `period` prices exist. */
export function smaSeries(closes: readonly number[], period: number): (number | null)[] {
  return closes.map((_, i) => (i + 1 < period ? null : closes.slice(i + 1 - period, i + 1).reduce((a, b) => a + b, 0) / period));
}

export function sma(bars: readonly PriceBar[], period: number): Reading<number> {
  const missing = closeSeriesGap(bars, period);
  if (missing) return missing;
  return { available: true, value: round(smaSeries(bars.map((b) => b.close), period).at(-1)!, 4) };
}

const hasVolume = (b: PriceBar) => typeof b.volume === 'number' && Number.isFinite(b.volume) && b.volume >= 0;

export interface ObvValue {
  obv: number;
  /** Direction over the last `lookback` recorded days. */
  trend: 'rising' | 'falling' | 'flat';
}

/** On-balance volume over the most recent unbroken run of days that have a volume. */
export function obv(bars: readonly PriceBar[], lookback = 20): Reading<ObvValue> {
  let start = bars.length;
  while (start > 0 && hasVolume(bars[start - 1]!)) start--;
  const run = bars.slice(start);
  if (!run.length) return gap('no_volume');
  if (run.length < lookback + 1) return gap('too_few_prices', lookback + 1, run.length);
  if (sparse(run.slice(-(lookback + 1)))) return gap('irregular_prices');
  const totals = [0];
  for (let i = 1; i < run.length; i++) {
    const sign = Math.sign(run[i]!.close - run[i - 1]!.close);
    totals.push(totals[i - 1]! + sign * run[i]!.volume!);
  }
  const last = totals.at(-1)!;
  const before = totals.at(-1 - lookback)!;
  return { available: true, value: { obv: round(last, 0), trend: last > before ? 'rising' : last < before ? 'falling' : 'flat' } };
}

/** Money flow index, 0 to 100. Needs a high, a low and a volume for each day. */
export function mfi(bars: readonly PriceBar[], period: number = INDICATOR_SETTINGS.mfi.period): Reading<number> {
  const window = bars.slice(-(period + 1));
  if (!window.some(hasVolume)) return gap('no_volume');
  if (window.some((b) => typeof b.high !== 'number' || typeof b.low !== 'number')) return gap('no_high_low');
  const missing = closeSeriesGap(bars, period + 1);
  if (missing) return missing;
  if (!window.every(hasVolume)) return gap('no_volume');
  const typical = window.map((b) => (b.high! + b.low! + b.close) / 3);
  let up = 0;
  let down = 0;
  for (let i = 1; i < window.length; i++) {
    const flow = typical[i]! * window[i]!.volume!;
    if (typical[i]! > typical[i - 1]!) up += flow;
    else if (typical[i]! < typical[i - 1]!) down += flow;
  }
  if (up === 0 && down === 0) return { available: true, value: 50 };
  return { available: true, value: round(down === 0 ? 100 : 100 - 100 / (1 + up / down)) };
}

export interface VolumeSpikeValue {
  /** The latest day's volume ÷ the average of the days before it. */
  ratio: number;
  spike: boolean;
}

export const VOLUME_SPIKE_RATIO = INDICATOR_SETTINGS.volumeSpike.ratio;

export function volumeSpike(bars: readonly PriceBar[], period: number = INDICATOR_SETTINGS.volumeSpike.period): Reading<VolumeSpikeValue> {
  const window = bars.slice(-(period + 1));
  if (!window.some(hasVolume)) return gap('no_volume');
  if (window.length < period + 1) return gap('too_few_prices', period + 1, window.length);
  if (!window.every(hasVolume)) return gap('no_volume');
  if (sparse(window)) return gap('irregular_prices');
  const average = window.slice(0, -1).reduce((a, b) => a + b.volume!, 0) / period;
  if (average <= 0) return gap('no_volume');
  const ratio = window.at(-1)!.volume! / average;
  return { available: true, value: { ratio: round(ratio), spike: ratio >= VOLUME_SPIKE_RATIO } };
}

export interface PriceLevel {
  price: number;
  /** How many swing points fell near this level. */
  touches: number;
}
export interface LevelsValue {
  support: PriceLevel | null;
  resistance: PriceLevel | null;
}

const LEVEL_TOLERANCE = INDICATOR_SETTINGS.levels.tolerancePercent / 100;

/** Swing points grouped when within 1.5% of the group's first point: unrounded average and touches, lowest first. */
function groupLevels(points: readonly number[]): { price: number; touches: number }[] {
  const groups: number[][] = [];
  for (const p of [...points].sort((a, b) => a - b)) {
    const g = groups.at(-1);
    if (g && p <= g[0]! * (1 + LEVEL_TOLERANCE)) g.push(p);
    else groups.push([p]);
  }
  return groups.map((g) => ({ price: g.reduce((a, b) => a + b, 0) / g.length, touches: g.length }));
}

/** Every grouped swing low and swing high of the closes (a close below / above the `swing` closes on each side), lowest first. */
export function swingLevels(bars: readonly PriceBar[], swing: number = INDICATOR_SETTINGS.levels.swing): { lows: PriceLevel[]; highs: PriceLevel[] } {
  const lows: number[] = [];
  const highs: number[] = [];
  for (let i = swing; i < bars.length - swing; i++) {
    const around = [...bars.slice(i - swing, i), ...bars.slice(i + 1, i + swing + 1)].map((b) => b.close);
    const c = bars[i]!.close;
    if (around.every((x) => x > c)) lows.push(c);
    if (around.every((x) => x < c)) highs.push(c);
  }
  const out = (g: { price: number; touches: number }[]) => g.map((x) => ({ price: round(x.price, 4), touches: x.touches }));
  return { lows: out(groupLevels(lows)), highs: out(groupLevels(highs)) };
}

/** The nearest swing lows below and swing highs above the last close, grouped when within 1.5%. Closes only. */
export function supportResistance(bars: readonly PriceBar[], swing: number = INDICATOR_SETTINGS.levels.swing, needed: number = INDICATOR_SETTINGS.levels.needed): Reading<LevelsValue> {
  const missing = closeSeriesGap(bars, needed);
  if (missing) return missing;
  const last = bars.at(-1)!.close;
  const lows: number[] = [];
  const highs: number[] = [];
  for (let i = swing; i < bars.length - swing; i++) {
    const around = [...bars.slice(i - swing, i), ...bars.slice(i + 1, i + swing + 1)].map((b) => b.close);
    const c = bars[i]!.close;
    if (around.every((x) => x > c)) lows.push(c);
    if (around.every((x) => x < c)) highs.push(c);
  }
  const nearest = (points: number[], pick: (level: number) => boolean, better: (a: number, b: number) => boolean): PriceLevel | null => {
    let best: PriceLevel | null = null;
    for (const g of groupLevels(points)) {
      if (pick(g.price) && (!best || better(g.price, best.price))) best = { price: round(g.price, 4), touches: g.touches };
    }
    return best;
  };
  return {
    available: true,
    value: {
      support: nearest(lows, (p) => p < last, (a, b) => a > b),
      resistance: nearest(highs, (p) => p > last, (a, b) => a < b),
    },
  };
}

export interface StockIndicators {
  rsi: Reading<number>;
  macd: Reading<MacdValue>;
  sma20: Reading<number>;
  sma50: Reading<number>;
  obv: Reading<ObvValue>;
  mfi: Reading<number>;
  volumeSpike: Reading<VolumeSpikeValue>;
  levels: Reading<LevelsValue>;
}

export function stockIndicators(bars: readonly PriceBar[]): StockIndicators {
  return {
    rsi: rsi(bars),
    macd: macd(bars),
    sma20: sma(bars, INDICATOR_SETTINGS.sma.short),
    sma50: sma(bars, INDICATOR_SETTINGS.sma.long),
    obv: obv(bars),
    mfi: mfi(bars),
    volumeSpike: volumeSpike(bars),
    levels: supportResistance(bars),
  };
}

// ---------------------------------------------------------------- evidence

export type EvidenceTone = 'attention' | 'info';
export interface EvidenceItem {
  code: string;
  tone: EvidenceTone;
  text: string;
}

const RSI_HIGH = INDICATOR_SETTINGS.rsi.high;
const RSI_LOW = INDICATOR_SETTINGS.rsi.low;

/** What the readings show, each with its limit. It never says buy, sell or what the price will do. */
export function stockEvidence(indicators: StockIndicators, provenance: PriceProvenance | null, position: { unrealizedPercent: string | null } | null): EvidenceItem[] {
  const out: EvidenceItem[] = [];
  if (!provenance) out.push({ code: 'no_price', tone: 'attention', text: tl('لا يوجد سعر مسجل لهذا السهم، فلا يمكن تقدير أي مؤشر.') });
  else if (provenance.freshness === 'stale') out.push({ code: 'stale_price', tone: 'attention', text: tl('آخر سعر عمره {0} يوم: القراءات أدناه لا تصف السوق اليوم.', [provenance.ageDays]) });
  const { rsi: r, macd: m, obv: o, volumeSpike: v, levels: l } = indicators;
  if (r.available && r.value >= RSI_HIGH) out.push({ code: 'rsi_high', tone: 'info', text: tl('مؤشر القوة النسبية {0}: فوق 70، وهو نطاق تشبّع شرائي تاريخيًا، وقد يستمر السعر في الصعود رغم ذلك.', [r.value]) });
  if (r.available && r.value <= RSI_LOW) out.push({ code: 'rsi_low', tone: 'info', text: tl('مؤشر القوة النسبية {0}: تحت 30، وهو نطاق تشبّع بيعي تاريخيًا، وقد يستمر السعر في الهبوط رغم ذلك.', [r.value]) });
  if (m.available) {
    out.push(
      m.value.histogram >= 0
        ? { code: 'macd_above', tone: 'info', text: tl('خط MACD فوق خط الإشارة: الزخم الأخير إيجابي، وهي قراءة متأخرة بطبيعتها.') }
        : { code: 'macd_below', tone: 'info', text: tl('خط MACD تحت خط الإشارة: الزخم الأخير سلبي، وهي قراءة متأخرة بطبيعتها.') },
    );
  }
  if (o.available && o.value.trend !== 'flat') {
    out.push({ code: `obv_${o.value.trend}`, tone: 'info', text: o.value.trend === 'rising' ? tl('الحجم التراكمي (OBV) صاعد خلال آخر 20 يومًا مسجلًا.') : tl('الحجم التراكمي (OBV) هابط خلال آخر 20 يومًا مسجلًا.') });
  }
  if (v.available && v.value.spike) out.push({ code: 'volume_spike', tone: 'attention', text: tl('حجم آخر يوم {0} ضعف متوسط الأيام العشرين السابقة، ولا يوضح الحجم وحده السبب أو الاتجاه.', [v.value.ratio]) });
  if (l.available && (l.value.support || l.value.resistance)) out.push({ code: 'levels', tone: 'info', text: tl('مستويات الدعم والمقاومة مستنتجة من الإغلاقات المسجلة فقط، وقد تُكسر في أي وقت.') });
  if (position?.unrealizedPercent && new FinanceDecimal(position.unrealizedPercent).lte(-20)) {
    out.push({ code: 'deep_loss', tone: 'attention', text: tl('خسارتك غير المحققة {0}% من متوسط تكلفتك. راجع سبب شرائك وحدود المخاطرة.', [position.unrealizedPercent]) });
  }
  return out;
}

// ---------------------------------------------------------------- portfolio findings

export interface PortfolioFinding {
  code: 'negative_cash' | 'unpriced' | 'stale_prices' | 'stock_concentration' | 'sector_concentration';
  tone: EvidenceTone;
  text: string;
  /** The stock it concerns, when it concerns one. */
  assetId: number | null;
}

/** What needs a look in a portfolio, from the figures its own page shows. */
export function portfolioFindings(cash: MoneyString, report: ConcentrationReport): PortfolioFinding[] {
  const out: PortfolioFinding[] = [];
  if (Money.of(cash).isNegative()) out.push({ code: 'negative_cash', tone: 'attention', text: tl('النقد المسجل في المحفظة بالسالب: قد تكون هناك عملية إيداع لم تُسجل.'), assetId: null });
  if (report.unpriced.holdings > 0) out.push({ code: 'unpriced', tone: 'attention', text: tl('{0} سهم بدون سعر ويُقيَّم بالتكلفة: {1}', [report.unpriced.holdings, report.unpriced.names.join('، ')]), assetId: null });
  if (report.stale.holdings > 0) out.push({ code: 'stale_prices', tone: 'attention', text: tl('{0} سهم بسعر قديم: القيمة والأوزان قد لا تعكس السوق.', [report.stale.holdings]), assetId: null });
  for (const b of report.breaches) {
    out.push(
      b.scope === 'stock'
        ? { code: 'stock_concentration', tone: 'attention', text: tl('«{0}» يمثل {1}% من المحفظة، فوق حدك {2}%.', [b.label, b.weight, b.threshold]), assetId: Number(b.key) }
        : { code: 'sector_concentration', tone: 'attention', text: tl('قطاع «{0}» يمثل {1}% من المحفظة، فوق حدك {2}%.', [b.label, b.weight, b.threshold]), assetId: null },
    );
  }
  return out;
}

// ---------------------------------------------------------------- proposal

export interface InvestmentProposal {
  /** A stock already in the portfolio, or a name for one that is not. */
  assetId: number | null;
  name: string | null;
  quantity: string;
  price: string;
  fees: MoneyString;
}

export interface ProposalImpact {
  gross: MoneyString;
  fees: MoneyString;
  cost: MoneyString;
  cashBefore: MoneyString;
  cashAfter: MoneyString;
  /** What the available cash does not cover (no borrowing or deposit is assumed). */
  shortfall: MoneyString;
  weightBefore: string;
  weightAfter: string;
  levelAfter: ConcentrationLevel | null;
  /** Weighted average cost per share after the buy, fees included. */
  averageCostAfter: string;
  /** Other holdings' weights and the proposal's after the buy, largest first. */
  after: ConcentrationReport['items'];
  /** Limits this buy would newly cross. */
  newBreaches: ConcentrationReport['breaches'];
  settings: ConcentrationSettings;
}

const PROPOSAL_ID = -1;

/** Current holdings → the same holdings with the proposed buy, through the module's own concentration report. */
export function proposalImpact(
  holdings: readonly (ConcentrationHolding & { quantity: string })[],
  cash: MoneyString,
  settings: ConcentrationSettings,
  proposal: InvestmentProposal,
): ProposalImpact {
  const gross = tradeGross(proposal.quantity, proposal.price);
  const fees = Money.of(proposal.fees);
  const cost = Money.of(gross).plus(fees);
  const cashBefore = Money.of(cash);
  const cashAfter = cashBefore.minus(cost);
  const available = cashBefore.isNegative() ? Money.zero() : cashBefore;
  const shortfall = cost.minus(available);
  const existing = proposal.assetId === null ? undefined : holdings.find((h) => h.assetId === proposal.assetId);
  const before = concentrationReport(holdings, cash, settings);
  const targetId = existing?.assetId ?? PROPOSAL_ID;
  const heldQuantity = existing ? new FinanceDecimal(existing.quantity) : new FinanceDecimal(0);
  const addition: ConcentrationHolding = {
    assetId: targetId,
    name: existing?.name ?? proposal.name ?? '',
    symbol: existing?.symbol ?? null,
    sector: existing?.sector ?? null,
    // A held stock without a price is valued whole at the proposed price, its only known price.
    marketValue: existing?.priced ? Money.of(existing.marketValue).plus(gross).toString() : Money.fromDecimal(heldQuantity.plus(proposal.quantity).times(proposal.price)).toString(),
    costBasis: Money.of(existing?.costBasis ?? '0').plus(cost).toString(),
    priced: true,
    stale: existing?.priced ? existing.stale : false,
    priceDate: existing?.priced ? existing.priceDate : null,
    priceSource: existing?.priced ? existing.priceSource : null,
  };
  const others = holdings.filter((h) => h.assetId !== targetId);
  const after = concentrationReport([...others, addition], cashAfter.isNegative() ? Money.zero().toString() : cashAfter.toString(), settings);
  const breachKey = (b: ConcentrationReport['breaches'][number]) => `${b.scope}:${b.key}:${b.level}`;
  const known = new Set(before.breaches.map(breachKey));
  const target = after.items.find((i) => i.assetId === targetId);
  const totalQuantity = heldQuantity.plus(proposal.quantity);
  return {
    gross,
    fees: fees.toString(),
    cost: cost.toString(),
    cashBefore: cashBefore.toString(),
    cashAfter: cashAfter.toString(),
    shortfall: shortfall.isPositive() ? shortfall.toString() : Money.zero().toString(),
    weightBefore: before.items.find((i) => i.assetId === targetId)?.weight ?? '0.00',
    weightAfter: target?.weight ?? '0.00',
    levelAfter: target?.level ?? null,
    averageCostAfter: Money.of(addition.costBasis).toDecimal().dividedBy(totalQuantity).toDecimalPlaces(4).toFixed(4),
    after: after.items,
    newBreaches: after.breaches.filter((b) => !known.has(breachKey(b))),
    settings,
  };
}

const proposalFees = z
  .string()
  .trim()
  .regex(/^\d{1,12}(\.\d{1,2})?$/, { error: tl('الرسوم رقم موجب بحد أقصى منزلتين عشريتين') })
  .optional()
  .transform((v) => v ?? '0');

/** GET /investments/intelligence/news?q= — the news search (company, ticker or headline). */
export const marketIntelQuerySchema = z.object({
  q: z.string().max(500, { error: tl('نص البحث طويل جدًا') }).optional(),
});

export const investmentProposalQuerySchema = z
  .object({
    assetId: z.coerce.number({ error: tl('قيمة غير صالحة') }).int().positive().optional(),
    name: z.string().trim().min(1).max(120, { error: tl('الاسم طويل جدًا') }).optional(),
    quantity: shareQuantity,
    price: sharePrice,
    fees: proposalFees,
  })
  .refine((v) => (v.assetId === undefined) !== (v.name === undefined), { error: tl('اختر سهمًا من المحفظة أو اكتب اسم سهم جديد'), path: ['name'] });

// ---------------------------------------------------------------- API types

export interface MetalOverview {
  grams: string;
  invested: MoneyString;
  value: MoneyString;
}

export interface IntelligenceHolding {
  assetId: number;
  name: string;
  symbol: string | null;
  sector: string | null;
  quantity: string;
  averageCost: string | null;
  costBasis: MoneyString;
  marketValue: MoneyString;
  priced: boolean;
  unrealized: MoneyString | null;
  unrealizedPercent: string | null;
  /** Share of priced holdings + cash; null when unpriced. */
  weight: string | null;
  level: ConcentrationLevel | null;
  price: string | null;
  provenance: PriceProvenance | null;
}

export interface FreshnessCounts {
  live: number;
  current: number;
  aging: number;
  stale: number;
  unpriced: number;
}

export interface PortfolioIntelligence {
  portfolioId: number;
  name: string;
  status: 'active' | 'archived';
  value: MoneyString | null;
  cash: MoneyString;
  realized: MoneyString;
  unrealized: MoneyString | null;
  dividends: MoneyString;
  account: InvestmentAccountFigures;
  holdings: IntelligenceHolding[];
  concentration: ConcentrationReport;
  findings: PortfolioFinding[];
  freshness: FreshnessCounts;
  alerts: { pending: number; triggered: number };
  market: MarketDataStatus;
  /** Step H1: the performance analysis, called as a service (its route records stock interactions; this doesn't). */
  performance: PortfolioPerformanceSummary;
  /** Step H1: the Risk & Exit Manager's score for this portfolio, from the same report. */
  risk: PortfolioRiskSummary;
}

/**
 * Metrics deliberately not computed, with the reason the page shows. Sharpe
 * needs a risk-free rate series and enough daily returns; beta needs a
 * reliable benchmark series matched to the portfolio's dates. Neither exists.
 */
export const NOT_OFFERED_METRICS = [
  { metric: 'sharpe', reason: 'no_risk_free_rate' },
  { metric: 'beta', reason: 'no_benchmark_series' },
] as const;
export type NotOfferedMetric = (typeof NOT_OFFERED_METRICS)[number];

/** The performance analysis' own readings, unchanged: each carries its availability and reason. */
export interface PortfolioPerformanceSummary {
  /** Time-weighted return per period; a period's benchmark comparison only when its own benchmark reading is available. */
  periods: InvestmentPeriodComparison[];
  benchmark: BenchmarkStatus;
  volatility: Volatility;
  maxDrawdown: Drawdown;
  coverage: InvestmentPerformanceAnalysis['coverage'];
  notOffered: readonly NotOfferedMetric[];
}

export interface PortfolioRiskSummary {
  /** The same score the Risk & Exit Manager shows (null below its coverage minimum; factors say what is missing). */
  score: RiskScore;
  level: RiskLevel;
  openHoldings: number;
  elevatedHoldings: number;
}

export interface CommandCenter {
  totals: {
    portfolios: number;
    value: MoneyString;
    cash: MoneyString;
    realized: MoneyString;
    unrealized: MoneyString;
    dividends: MoneyString;
    openHoldings: number;
  };
  /** Each metal on its own, valued by its own rules; never summed with stocks here. */
  metals: { gold: MetalOverview; silver: MetalOverview };
  portfolios: { portfolioId: number; name: string; value: MoneyString | null; cash: MoneyString; openHoldings: number; findings: PortfolioFinding[]; freshness: FreshnessCounts; alerts: { pending: number; triggered: number }; /** The portfolio's own concentration thresholds (%), as set on its page. */ limits: ConcentrationSettings }[];
  market: MarketDataStatus;
}

export interface StockAnalysis {
  assetId: number;
  portfolioId: number;
  name: string;
  symbol: string | null;
  holding: IntelligenceHolding | null;
  /** Recorded prices used; nothing is filled in between. */
  observations: number;
  firstDate: IsoDate | null;
  lastDate: IsoDate | null;
  lastClose: string | null;
  /** Earlier prices were restated for a split or bonus (the stored prices are unchanged). */
  adjustedForCorporateActions: boolean;
  provenance: PriceProvenance | null;
  indicators: StockIndicators;
  evidence: EvidenceItem[];
}
