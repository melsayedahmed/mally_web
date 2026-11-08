/**
 * Strategy Lab: a strategy's rules (definition version 1) and a run's
 * assumptions. Conditions use only what close prices support (RSI, MACD,
 * simple and exponential averages, closing-price breakouts), computed by the
 * same indicator functions as Stock Deep Analysis. Indicators that need
 * high/low or volume are listed as unavailable, never approximated.
 */
import { z } from 'zod';
import { t as tl } from '../i18n';
import { INDICATOR_SETTINGS } from '../investments/intelligence';

export const STRATEGY_DEFINITION_VERSION = 1;

const int = (min: number, max: number) => z.number({ error: tl('أدخل رقمًا') }).int({ error: tl('أدخل رقمًا صحيحًا') }).min(min, { error: tl('القيمة أقل من المسموح') }).max(max, { error: tl('القيمة أكبر من المسموح') });
const num = (min: number, max: number) => z.number({ error: tl('أدخل رقمًا') }).min(min, { error: tl('القيمة أقل من المسموح') }).max(max, { error: tl('القيمة أكبر من المسموح') });

const rsiCond = (kind: 'rsi_below' | 'rsi_above') => z.object({ kind: z.literal(kind), period: int(2, 100).default(INDICATOR_SETTINGS.rsi.period), value: num(1, 99) });
const macdCond = (kind: 'macd_cross_above' | 'macd_cross_below' | 'macd_above_signal' | 'macd_below_signal') =>
  z.object({ kind: z.literal(kind), fast: int(2, 100).default(INDICATOR_SETTINGS.macd.fast), slow: int(3, 200).default(INDICATOR_SETTINGS.macd.slow), signal: int(2, 100).default(INDICATOR_SETTINGS.macd.signal) });
const avgCond = (kind: 'price_above_sma' | 'price_below_sma' | 'price_cross_above_sma' | 'price_cross_below_sma' | 'price_above_ema' | 'price_below_ema') => z.object({ kind: z.literal(kind), period: int(2, 250) });
const crossCond = (kind: 'sma_cross_above' | 'sma_cross_below') => z.object({ kind: z.literal(kind), fast: int(2, 250), slow: int(3, 250) });
const breakCond = (kind: 'close_breakout_high' | 'close_breakdown_low') => z.object({ kind: z.literal(kind), lookback: int(2, 250) });

export const strategyConditionSchema = z
  .discriminatedUnion('kind', [
    rsiCond('rsi_below'),
    rsiCond('rsi_above'),
    macdCond('macd_cross_above'),
    macdCond('macd_cross_below'),
    macdCond('macd_above_signal'),
    macdCond('macd_below_signal'),
    avgCond('price_above_sma'),
    avgCond('price_below_sma'),
    avgCond('price_cross_above_sma'),
    avgCond('price_cross_below_sma'),
    avgCond('price_above_ema'),
    avgCond('price_below_ema'),
    crossCond('sma_cross_above'),
    crossCond('sma_cross_below'),
    breakCond('close_breakout_high'),
    breakCond('close_breakdown_low'),
  ])
  .refine((c) => !('fast' in c && 'slow' in c) || c.fast < c.slow, { error: tl('الفترة القصيرة يجب أن تكون أقل من الطويلة') });
export type StrategyCondition = z.infer<typeof strategyConditionSchema>;
export type StrategyConditionKind = StrategyCondition['kind'];

export const strategyDefinitionSchema = z.object({
  version: z.literal(STRATEGY_DEFINITION_VERSION),
  /** All must hold on a day's close to buy at the next bar. */
  entry: z.array(strategyConditionSchema).min(1, { error: tl('أضف شرط دخول واحدًا على الأقل') }).max(5, { error: tl('خمسة شروط بحد أقصى') }),
  /** Any one on a day's close sells at the next bar. */
  exit: z.array(strategyConditionSchema).max(5, { error: tl('خمسة شروط بحد أقصى') }).default([]),
  /** Percent below the entry price, checked on each close. */
  stopLossPercent: num(0.1, 90).nullable().default(null),
  takeProfitPercent: num(0.1, 1000).nullable().default(null),
  /** Sell after this many of the stock's trading days held. */
  maxHoldingDays: int(1, 2000).nullable().default(null),
});
export type StrategyDefinition = z.infer<typeof strategyDefinitionSchema>;

const nameText = (max: number) => z.string({ error: tl('الاسم مطلوب') }).trim().min(1, { error: tl('الاسم مطلوب') }).max(max, { error: tl('الاسم طويل جدًا') });

export const strategyInputSchema = z
  .object({
    name: nameText(80),
    description: z.string().trim().max(500).nullable().default(null).transform((v) => v || null),
    definition: strategyDefinitionSchema,
  })
  .refine((s) => s.definition.exit.length > 0 || s.definition.stopLossPercent !== null || s.definition.takeProfitPercent !== null || s.definition.maxHoldingDays !== null, {
    error: tl('حدد طريقة خروج: شرط خروج أو وقف خسارة أو جني ربح أو مدة احتفاظ'),
    path: ['definition', 'exit'],
  });
export type StrategyInput = z.infer<typeof strategyInputSchema>;

/** Bars a condition needs before its first reading (inclusive of the day itself; crosses need the day before too). */
export function conditionLookback(c: StrategyCondition): number {
  switch (c.kind) {
    case 'rsi_below':
    case 'rsi_above':
      return c.period + 1;
    case 'macd_cross_above':
    case 'macd_cross_below':
      return c.slow + c.signal;
    case 'macd_above_signal':
    case 'macd_below_signal':
      return c.slow + c.signal - 1;
    case 'price_above_sma':
    case 'price_below_sma':
    case 'price_above_ema':
    case 'price_below_ema':
      return c.period;
    case 'price_cross_above_sma':
    case 'price_cross_below_sma':
      return c.period + 1;
    case 'sma_cross_above':
    case 'sma_cross_below':
      return c.slow + 1;
    case 'close_breakout_high':
    case 'close_breakdown_low':
      return c.lookback + 1;
  }
}

export const strategyLookback = (d: StrategyDefinition) => Math.max(...[...d.entry, ...d.exit].map(conditionLookback), 2);

/** Labels built at render time, in the reader's language. */
export const conditionLabel = (k: StrategyConditionKind): string =>
  ({
    rsi_below: tl('مؤشر القوة النسبية RSI أقل من'),
    rsi_above: tl('مؤشر القوة النسبية RSI أعلى من'),
    macd_cross_above: tl('خط MACD يعبر فوق خط الإشارة'),
    macd_cross_below: tl('خط MACD يعبر تحت خط الإشارة'),
    macd_above_signal: tl('خط MACD فوق خط الإشارة'),
    macd_below_signal: tl('خط MACD تحت خط الإشارة'),
    price_above_sma: tl('الإغلاق فوق المتوسط البسيط'),
    price_below_sma: tl('الإغلاق تحت المتوسط البسيط'),
    price_cross_above_sma: tl('الإغلاق يعبر فوق المتوسط البسيط'),
    price_cross_below_sma: tl('الإغلاق يعبر تحت المتوسط البسيط'),
    price_above_ema: tl('الإغلاق فوق المتوسط الأسي'),
    price_below_ema: tl('الإغلاق تحت المتوسط الأسي'),
    sma_cross_above: tl('المتوسط القصير يعبر فوق الطويل'),
    sma_cross_below: tl('المتوسط القصير يعبر تحت الطويل'),
    close_breakout_high: tl('الإغلاق أعلى من أعلى إغلاق في الأيام السابقة'),
    close_breakdown_low: tl('الإغلاق أقل من أدنى إغلاق في الأيام السابقة'),
  })[k];

export const CONDITION_KINDS: readonly StrategyConditionKind[] = [
  'rsi_below',
  'rsi_above',
  'macd_cross_above',
  'macd_cross_below',
  'macd_above_signal',
  'macd_below_signal',
  'price_above_sma',
  'price_below_sma',
  'price_cross_above_sma',
  'price_cross_below_sma',
  'price_above_ema',
  'price_below_ema',
  'sma_cross_above',
  'sma_cross_below',
  'close_breakout_high',
  'close_breakdown_low',
];

/** Indicators not offered: they need fields close-only data lacks, and none is approximated. */
export const UNAVAILABLE_INDICATORS = [
  { key: 'atr', needs: 'high_low' },
  { key: 'stochastic', needs: 'high_low' },
  { key: 'high_low_levels', needs: 'high_low' },
  { key: 'obv', needs: 'volume' },
  { key: 'volume_spike', needs: 'volume' },
  { key: 'liquidity_filter', needs: 'volume' },
  { key: 'mfi', needs: 'high_low_volume' },
] as const;
export type UnavailableIndicator = (typeof UNAVAILABLE_INDICATORS)[number];

// ---------------------------------------------------------------- run assumptions

export const sizingSchema = z.discriminatedUnion('kind', [
  /** Equity at the signal ÷ the maximum open positions. */
  z.object({ kind: z.literal('equal_slots') }),
  z.object({ kind: z.literal('fixed_amount'), amount: num(1, 1e11) }),
  z.object({ kind: z.literal('percent_of_equity'), percent: num(0.1, 100) }),
]);
export type PositionSizing = z.infer<typeof sizingSchema>;

export const backtestAssumptionsSchema = z.object({
  initialCapital: num(100, 1e11).refine((v) => /^\d+(\.\d{1,2})?$/.test(String(v)), { error: tl('قرشان بحد أقصى') }),
  /** Commission per side, percent of the trade value. */
  feePercent: num(0, 5),
  /** Minimum commission per order (EGP). */
  minFee: num(0, 100_000).default(0),
  /** Price worsened by this percent on every fill (buy higher, sell lower). */
  slippagePercent: num(0, 5).default(0),
  sizing: sizingSchema,
  maxOpenPositions: int(1, 50),
  /** A close more than 30% from the day before with no recorded split or bonus: leave the stock out, or keep it with a warning. */
  unexplainedJumps: z.enum(['exclude', 'include']).default('exclude'),
});
export type BacktestAssumptions = z.infer<typeof backtestAssumptionsSchema>;
