import type { TechnicalSummary } from './technical';
/**
 * Quant signals and the market scanner (pure, read-only).
 *
 * A signal is a rule met by the latest recorded prices, built on the same
 * indicators as Stock Deep Analysis (RSI, MACD, MFI, OBV, volume spike,
 * support / resistance). Nothing is invented: a check without enough data is
 * reported as unavailable with its reason, never as a signal. Each signal
 * carries its indicator values, why it fired, its strength (how far past its
 * threshold) and the quality of its evidence (price source, freshness, how
 * much history), and the limits of what it says. Signals describe past
 * prices; they are not forecasts or recommendations.
 *
 * Past signals are recomputed from the same recorded prices as of each earlier
 * date (nothing is stored), with what the price did afterwards.
 */
import { t as tl } from '../i18n';
import type { IsoDate } from '../dates';
import type { MoneyString } from '../money';
import {
  INDICATOR_SETTINGS,
  type IndicatorGap,
  type PriceBar,
  type PriceProvenance,
  type Reading,
  macd,
  mfi,
  obv,
  rsi,
  supportResistance,
  volumeSpike,
} from './intelligence';
import type { MarketDataStatus } from './schemas';

export const SIGNAL_CODES = [
  'rsi_oversold',
  'rsi_overbought',
  'macd_cross_up',
  'macd_cross_down',
  'mfi_oversold',
  'mfi_overbought',
  'obv_bullish_divergence',
  'obv_bearish_divergence',
  'volume_spike',
  'resistance_breakout',
  'support_breakdown',
] as const;
export type SignalCode = (typeof SIGNAL_CODES)[number];
export type SignalDirection = 'bullish' | 'bearish' | 'neutral';
export type SignalQuality = 'high' | 'medium' | 'low';
/** The checks the scanner runs on every stock (liquidity is reported, never a signal). */
export type ScanCheck = 'rsi' | 'macd' | 'mfi' | 'obv' | 'volume' | 'levels' | 'liquidity';

export const SIGNAL_LABELS: Readonly<Record<SignalCode, string>> = {
  rsi_oversold: tl('RSI في منطقة التشبع البيعي'),
  rsi_overbought: tl('RSI في منطقة التشبع الشرائي'),
  macd_cross_up: tl('MACD عبر خط الإشارة صعودًا'),
  macd_cross_down: tl('MACD عبر خط الإشارة هبوطًا'),
  mfi_oversold: tl('MFI في منطقة التشبع البيعي'),
  mfi_overbought: tl('MFI في منطقة التشبع الشرائي'),
  obv_bullish_divergence: tl('OBV يصعد والسعر يهبط'),
  obv_bearish_divergence: tl('OBV يهبط والسعر يصعد'),
  volume_spike: tl('حجم تداول غير معتاد'),
  resistance_breakout: tl('اختراق مستوى مقاومة'),
  support_breakdown: tl('كسر مستوى دعم'),
};
export const SIGNAL_DIRECTION_LABELS: Readonly<Record<SignalDirection, string>> = { bullish: tl('صاعدة'), bearish: tl('هابطة'), neutral: tl('محايدة') };
export const SIGNAL_QUALITY_LABELS: Readonly<Record<SignalQuality, string>> = { high: tl('أدلة قوية'), medium: tl('أدلة متوسطة'), low: tl('أدلة ضعيفة') };
export const SCAN_CHECK_LABELS: Readonly<Record<ScanCheck, string>> = {
  rsi: 'RSI',
  macd: 'MACD',
  mfi: 'MFI',
  obv: 'OBV',
  volume: tl('حجم التداول'),
  levels: tl('الدعم والمقاومة'),
  liquidity: tl('السيولة'),
};

const OBV_TREND_LABELS = { rising: tl('صاعد'), falling: tl('هابط'), flat: tl('مستقر') } as const;

/** MFI's usual zones (RSI's are in INDICATOR_SETTINGS). */
export const MFI_LOW = 20;
export const MFI_HIGH = 80;
/** OBV and price are said to disagree when the price moved at least this much (%) the other way over the OBV window. */
export const DIVERGENCE_MIN_PRICE_MOVE = 1;
/** Liquidity: the average traded value over this many recorded days. */
export const LIQUIDITY_DAYS = 20;
/** Past signals are looked for in this many recorded prices before the latest. */
export const SIGNAL_HISTORY_BARS = 120;

export interface SignalIndicator {
  name: string;
  value: string;
}

/** A rule met by the prices, before its evidence is rated. */
export interface RawSignal {
  code: SignalCode;
  direction: SignalDirection;
  /** 0–100: how far past its threshold the reading is. */
  strength: number;
  indicators: SignalIndicator[];
  reason: string;
  /** How many recorded prices the rule needs at minimum. */
  needs: number;
}

export interface ScannerSignal extends RawSignal {
  /** Stable for one stock, rule and price date: `<assetId>:<code>:<date>`. */
  key: string;
  quality: SignalQuality;
  /** The price date the signal is built on. */
  asOf: IsoDate;
  limitations: string[];
}

export interface UnavailableCheck {
  check: ScanCheck;
  reason: IndicatorGap;
  needed?: number;
  have?: number;
}

const round = (n: number, places = 2) => Number(n.toFixed(places));
const clamp = (n: number) => Math.max(0, Math.min(100, round(n, 0)));
const fixed = (n: number, d = 2) => n.toFixed(d);
const pct = (from: number, to: number) => ((to - from) / from) * 100;

function unavailable(check: ScanCheck, r: Reading<unknown>): UnavailableCheck | null {
  if (r.available) return null;
  return { check, reason: r.reason, ...(r.needed !== undefined ? { needed: r.needed } : {}), ...(r.have !== undefined ? { have: r.have } : {}) };
}

/** Every rule the latest prices meet, and every check that could not run (with why). Pure. */
export function scanBars(bars: readonly PriceBar[]): { signals: RawSignal[]; unavailable: UnavailableCheck[] } {
  const signals: RawSignal[] = [];
  const missing: UnavailableCheck[] = [];
  const last = bars.at(-1);
  const prev = bars.at(-2);
  const S = INDICATOR_SETTINGS;

  // RSI zones.
  const r = rsi(bars);
  if (r.available) {
    const indicators = [{ name: `RSI (${S.rsi.period})`, value: fixed(r.value) }];
    if (r.value <= S.rsi.low)
      signals.push({ code: 'rsi_oversold', direction: 'bullish', strength: clamp(50 + ((S.rsi.low - r.value) * 50) / S.rsi.low), indicators, needs: S.rsi.period + 1, reason: tl('RSI {0}، عند {1} أو أقل: تراجعت الأسعار بقوة في آخر {2} سعرًا مسجلًا.', [fixed(r.value), S.rsi.low, S.rsi.period]) });
    if (r.value >= S.rsi.high)
      signals.push({ code: 'rsi_overbought', direction: 'bearish', strength: clamp(50 + ((r.value - S.rsi.high) * 50) / (100 - S.rsi.high)), indicators, needs: S.rsi.period + 1, reason: tl('RSI {0}، عند {1} أو أكثر: ارتفعت الأسعار بقوة في آخر {2} سعرًا مسجلًا.', [fixed(r.value), S.rsi.high, S.rsi.period]) });
  } else missing.push(unavailable('rsi', r)!);

  // MACD crossing its signal line on the latest price.
  const m = macd(bars);
  const mPrev = bars.length > 1 ? macd(bars.slice(0, -1)) : m;
  if (m.available && mPrev.available && last) {
    const indicators = [
      { name: 'MACD', value: fixed(m.value.macd, 4) },
      { name: tl('خط الإشارة'), value: fixed(m.value.signal, 4) },
      { name: tl('الفرق السابق'), value: fixed(mPrev.value.histogram, 4) },
      { name: tl('الفرق الحالي'), value: fixed(m.value.histogram, 4) },
    ];
    const strength = clamp(50 + (Math.abs(m.value.histogram) / last.close) * 100 * 50);
    const needs = S.macd.slow + S.macd.signal;
    if (mPrev.value.histogram <= 0 && m.value.histogram > 0)
      signals.push({ code: 'macd_cross_up', direction: 'bullish', strength, indicators, needs, reason: tl('أصبح MACD فوق خط الإشارة في آخر سعر بعد أن كان تحته أو عنده.') });
    if (mPrev.value.histogram >= 0 && m.value.histogram < 0)
      signals.push({ code: 'macd_cross_down', direction: 'bearish', strength, indicators, needs, reason: tl('أصبح MACD تحت خط الإشارة في آخر سعر بعد أن كان فوقه أو عنده.') });
  } else if (!m.available) missing.push(unavailable('macd', m)!);
  else if (!mPrev.available) missing.push(unavailable('macd', mPrev)!);

  // MFI zones (needs each day's high, low and volume).
  const f = mfi(bars);
  if (f.available) {
    const indicators = [{ name: `MFI (${S.mfi.period})`, value: fixed(f.value) }];
    if (f.value <= MFI_LOW) signals.push({ code: 'mfi_oversold', direction: 'bullish', strength: clamp(50 + ((MFI_LOW - f.value) * 50) / MFI_LOW), indicators, needs: S.mfi.period + 1, reason: tl('MFI {0}، عند {1} أو أقل: خرجت أموال أكثر مما دخل في آخر {2} يومًا.', [fixed(f.value), MFI_LOW, S.mfi.period]) });
    if (f.value >= MFI_HIGH) signals.push({ code: 'mfi_overbought', direction: 'bearish', strength: clamp(50 + ((f.value - MFI_HIGH) * 50) / (100 - MFI_HIGH)), indicators, needs: S.mfi.period + 1, reason: tl('MFI {0}، عند {1} أو أكثر: دخلت أموال أكثر مما خرج في آخر {2} يومًا.', [fixed(f.value), MFI_HIGH, S.mfi.period]) });
  } else missing.push(unavailable('mfi', f)!);

  // OBV against the price over the same window.
  const o = obv(bars);
  const window = 20;
  if (o.available && last && bars.length > window) {
    const start = bars[bars.length - 1 - window]!;
    const move = pct(start.close, last.close);
    const indicators = [
      { name: 'OBV', value: String(o.value.obv) },
      { name: tl('اتجاه OBV'), value: OBV_TREND_LABELS[o.value.trend] },
      { name: tl('تغير السعر في آخر {0} يومًا', [window]), value: `${fixed(move)}%` },
    ];
    if (o.value.trend === 'rising' && move <= -DIVERGENCE_MIN_PRICE_MOVE)
      signals.push({ code: 'obv_bullish_divergence', direction: 'bullish', strength: clamp(50 + Math.abs(move) * 5), indicators, needs: window + 1, reason: tl('حجم التداول في أيام الصعود فاق أيام الهبوط بينما تراجع السعر {0}%.', [fixed(Math.abs(move))]) });
    if (o.value.trend === 'falling' && move >= DIVERGENCE_MIN_PRICE_MOVE)
      signals.push({ code: 'obv_bearish_divergence', direction: 'bearish', strength: clamp(50 + move * 5), indicators, needs: window + 1, reason: tl('حجم التداول في أيام الهبوط فاق أيام الصعود بينما ارتفع السعر {0}%.', [fixed(move)]) });
  } else if (!o.available) missing.push(unavailable('obv', o)!);

  // Unusual volume on the latest day.
  const v = volumeSpike(bars);
  if (v.available && last && prev) {
    if (v.value.spike) {
      const change = pct(prev.close, last.close);
      signals.push({
        code: 'volume_spike',
        direction: change > 0 ? 'bullish' : change < 0 ? 'bearish' : 'neutral',
        strength: clamp(50 + (v.value.ratio - S.volumeSpike.ratio) * 25),
        indicators: [
          { name: tl('الحجم ÷ المتوسط'), value: `${fixed(v.value.ratio)}×` },
          { name: tl('تغير السعر في اليوم'), value: `${fixed(change)}%` },
        ],
        needs: S.volumeSpike.period + 1,
        reason: tl('حجم آخر يوم {0} ضعف متوسط آخر {1} يومًا، مع تغير السعر {2}%.', [fixed(v.value.ratio), S.volumeSpike.period, fixed(change)]),
      });
    }
  } else if (!v.available) missing.push(unavailable('volume', v)!);

  // A fresh close beyond the levels found before it.
  const before = bars.length > 1 ? supportResistance(bars.slice(0, -1)) : supportResistance(bars);
  if (before.available && last && prev) {
    const res = before.value.resistance;
    const sup = before.value.support;
    if (res && prev.close <= res.price && last.close > res.price) {
      const beyond = pct(res.price, last.close);
      signals.push({
        code: 'resistance_breakout',
        direction: 'bullish',
        strength: clamp(50 + beyond * 10 + Math.min(res.touches, 3) * 5),
        indicators: [
          { name: tl('المقاومة'), value: fixed(res.price, 4) },
          { name: tl('مرات الاقتراب منها'), value: String(res.touches) },
          { name: tl('آخر سعر'), value: fixed(last.close, 4) },
        ],
        needs: S.levels.needed + 1,
        reason: tl('أغلق آخر سعر عند {0}، فوق مقاومة {1} (+{2}%) بعد أن كان السعر السابق تحتها أو عندها.', [fixed(last.close, 4), fixed(res.price, 4), fixed(beyond)]),
      });
    }
    if (sup && prev.close >= sup.price && last.close < sup.price) {
      const beyond = pct(sup.price, last.close);
      signals.push({
        code: 'support_breakdown',
        direction: 'bearish',
        strength: clamp(50 + Math.abs(beyond) * 10 + Math.min(sup.touches, 3) * 5),
        indicators: [
          { name: tl('الدعم'), value: fixed(sup.price, 4) },
          { name: tl('مرات الاقتراب منه'), value: String(sup.touches) },
          { name: tl('آخر سعر'), value: fixed(last.close, 4) },
        ],
        needs: S.levels.needed + 1,
        reason: tl('أغلق آخر سعر عند {0}، تحت دعم {1} ({2}%) بعد أن كان السعر السابق فوقه أو عنده.', [fixed(last.close, 4), fixed(sup.price, 4), fixed(beyond)]),
      });
    }
  } else if (!before.available) missing.push(unavailable('levels', before)!);

  return { signals, unavailable: missing };
}

/** Average traded value (close × volume) over the last LIQUIDITY_DAYS recorded days; needs a volume for each. */
export function liquidity(bars: readonly PriceBar[]): Reading<{ averageDailyValue: number; days: number }> {
  const window = bars.slice(-LIQUIDITY_DAYS);
  if (window.length < LIQUIDITY_DAYS) return { available: false, reason: 'too_few_prices', needed: LIQUIDITY_DAYS, have: window.length };
  if (window.some((b) => b.volume === null || b.volume === undefined)) return { available: false, reason: 'no_volume' };
  const total = window.reduce((s, b) => s + b.close * (b.volume as number), 0);
  return { available: true, value: { averageDailyValue: round(total / window.length, 0), days: window.length } };
}

const QUALITY_ORDER: Record<SignalQuality, number> = { high: 3, medium: 2, low: 1 };
const lower = (a: SignalQuality, b: SignalQuality): SignalQuality => (QUALITY_ORDER[a] <= QUALITY_ORDER[b] ? a : b);

/**
 * How much to trust a signal's inputs: a licensed provider's fresh prices with
 * ample history are strong evidence; your own manual prices are at most
 * medium; aging prices or a history barely long enough are at most medium;
 * stale prices are weak. Each reason is stated as a limitation.
 */
export function rateSignal(raw: RawSignal, ctx: { assetId: number; asOf: IsoDate; observations: number; provenance: PriceProvenance | null }): ScannerSignal {
  let quality: SignalQuality = 'high';
  const limitations: string[] = [];
  const p = ctx.provenance;
  if (!p || p.freshness === 'stale') {
    quality = 'low';
    limitations.push(tl('آخر سعر قديم: الإشارة تصف وضعًا ربما تغير منذ ذلك الحين.'));
  } else if (p.freshness === 'aging') {
    quality = lower(quality, 'medium');
    limitations.push(tl('آخر سعر بدأ يتقادم.'));
  }
  if (p && p.source === 'manual') {
    quality = lower(quality, 'medium');
    limitations.push(tl('مبنية على أسعار أدخلتها بنفسك، وليست من مزود مرخص.'));
  }
  if (ctx.observations < raw.needs * 2) {
    quality = lower(quality, 'medium');
    limitations.push(tl('السجل يكفي بالكاد: {0} سعرًا مسجلًا، والحد الأدنى {1}.', [ctx.observations, raw.needs]));
  }
  if (raw.code === 'resistance_breakout' || raw.code === 'support_breakdown') limitations.push(tl('المستويات من أسعار الإغلاق فقط، بدون أعلى وأدنى سعر لكل يوم.'));
  limitations.push(tl('تصف أسعارًا مضت، وليست توقعًا ولا توصية بالشراء أو البيع.'));
  return { ...raw, key: `${ctx.assetId}:${raw.code}:${ctx.asOf}`, quality, asOf: ctx.asOf, limitations };
}

/** Strongest evidence first, then the strongest reading. */
export function rankSignals<T extends { quality: SignalQuality; strength: number }>(signals: readonly T[]): T[] {
  return [...signals].sort((a, b) => QUALITY_ORDER[b.quality] - QUALITY_ORDER[a.quality] || b.strength - a.strength);
}

export interface PastSignal {
  code: SignalCode;
  direction: SignalDirection;
  /** The price date it fired on. */
  date: IsoDate;
  closeThen: number;
  closeNow: number;
  /** Price change from then to the latest recorded price (%). */
  changePercent: number;
  /** Recorded price dates since. */
  pricesSince: number;
  /** Whether the price moved the signal's way since; null for a neutral signal. */
  movedWithSignal: boolean | null;
}

/**
 * The signals the same rules gave on earlier dates, each with what the price
 * did up to the latest recorded price. A signal that held for several prices
 * in a row is listed once, on its first date. Newest first.
 */
export function pastSignals(bars: readonly PriceBar[], lookback: number = SIGNAL_HISTORY_BARS): PastSignal[] {
  const last = bars.at(-1);
  if (!last || bars.length < 3) return [];
  const out: PastSignal[] = [];
  const active = new Set<SignalCode>();
  const from = Math.max(2, bars.length - 1 - lookback);
  for (let i = from; i < bars.length - 1; i++) {
    const then = bars[i]!;
    const codes = new Set<SignalCode>();
    for (const s of scanBars(bars.slice(0, i + 1)).signals) {
      codes.add(s.code);
      if (active.has(s.code)) continue;
      const change = pct(then.close, last.close);
      out.push({
        code: s.code,
        direction: s.direction,
        date: then.date,
        closeThen: then.close,
        closeNow: last.close,
        changePercent: round(change),
        pricesSince: bars.length - 1 - i,
        movedWithSignal: s.direction === 'neutral' ? null : s.direction === 'bullish' ? change > 0 : change < 0,
      });
    }
    active.clear();
    for (const c of codes) active.add(c);
  }
  return out.reverse();
}

export interface ScannedStock {
  assetId: number;
  portfolioId: number;
  portfolioName: string;
  name: string;
  symbol: string | null;
  /** Shares held now; false for a stock you only watch. */
  held: boolean;
  observations: number;
  lastDate: IsoDate | null;
  lastClose: MoneyString | null;
  provenance: PriceProvenance | null;
  adjustedForCorporateActions: boolean;
  signals: ScannerSignal[];
  unavailable: UnavailableCheck[];
  liquidity: Reading<{ averageDailyValue: number; days: number }>;
  /** Above its 200-session average, volume against the usual, relative strength against EGX30 (phase 4; not for funds). */
  technical?: TechnicalSummary;
}

export interface ScannerResult {
  /** When these signals were calculated (now: they are derived on every request). */
  calculatedAt: string;
  stocks: ScannedStock[];
  totals: { stocks: number; withSignals: number; signals: number; withoutPrices: number };
  market: MarketDataStatus;
}

export interface SignalDetail {
  calculatedAt: string;
  stock: ScannedStock;
  history: PastSignal[];
}
