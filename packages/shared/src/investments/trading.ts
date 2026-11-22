/**
 * Trading-journal statistics (EGX upgrade, phase 6): every recorded sale as a closed trade — its realized result (the
 * same figure the realized report shows), how long the shares were held (first in, first out), your classification —
 * with win rate, average win and loss, expectancy and profit factor, and "if I had held": the sale against the
 * stock's latest recorded price on the same share basis. Read-only; nothing is estimated without a price.
 */
import { z } from 'zod';
import type { IsoDate } from '../dates';
import { FinanceDecimal } from '../money';
import { optionalText } from '../validation/primitives';
import { t } from '../i18n';
import { type CorporateEvent, eventPriceFactor } from './engine';

export const TRADE_SETUPS = ['breakout', 'pullback', 'long_term', 'swing', 'dividend', 'news', 'ipo', 'rights', 'other'] as const;
export type TradeSetup = (typeof TRADE_SETUPS)[number];
export const TRADE_SETUP_LABELS: Readonly<Record<TradeSetup, string>> = {
  breakout: t('اختراق'),
  pullback: t('ارتداد'),
  long_term: t('استثمار طويل'),
  swing: t('مضاربة قصيرة'),
  dividend: t('من أجل التوزيعات'),
  news: t('خبر أو حدث'),
  ipo: t('اكتتاب'),
  rights: t('حق أولوية'),
  other: t('أخرى'),
};
export const TRADE_EXIT_REASONS = ['target', 'stop', 'thesis_broken', 'rebalance', 'need_cash', 'time', 'emotion', 'other'] as const;
export type TradeExitReason = (typeof TRADE_EXIT_REASONS)[number];
export const TRADE_EXIT_REASON_LABELS: Readonly<Record<TradeExitReason, string>> = {
  target: t('وصل للهدف'),
  stop: t('وقف خسارة'),
  thesis_broken: t('سبب الشراء انتهى'),
  rebalance: t('إعادة توازن'),
  need_cash: t('احتجت السيولة'),
  time: t('طالت المدة'),
  emotion: t('قرار عاطفي'),
  other: t('أخرى'),
};

export const tradeReviewSchema = z
  .object({
    setup: z.enum(TRADE_SETUPS, { error: t('اختر قيمة من القائمة') }).nullable().optional().transform((v) => v ?? null),
    exitReason: z.enum(TRADE_EXIT_REASONS, { error: t('اختر قيمة من القائمة') }).nullable().optional().transform((v) => v ?? null),
    notes: optionalText(1000),
  });
export type TradeReviewInput = z.output<typeof tradeReviewSchema>;

// ---------------------------------------------------------------- holding period (FIFO)

export interface LotTx {
  id: number;
  type: 'buy' | 'sell';
  date: IsoDate;
  quantity: string;
}

/**
 * For each sale, the quantity-weighted days its shares were held, matching the oldest open purchases first. Bonus
 * shares and splits multiply the open lots (they keep their purchase date). Sales beyond the shares bought (data
 * recorded elsewhere) count only the matched part.
 */
export function holdingDays(txs: readonly LotTx[], events: readonly CorporateEvent[], assetId: number): Map<number, number> {
  const lots: { date: IsoDate; qty: FinanceDecimal }[] = [];
  const out = new Map<number, number>();
  const evs = events.filter((e) => e.assetId === assetId && eventPriceFactor(e)).sort((a, b) => a.date.localeCompare(b.date));
  let ei = 0;
  const day = (d: IsoDate) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
  for (const tx of [...txs].sort((a, b) => a.date.localeCompare(b.date) || (a.type === b.type ? a.id - b.id : a.type === 'buy' ? -1 : 1))) {
    while (ei < evs.length && evs[ei]!.date <= tx.date) {
      const m = new FinanceDecimal(1).dividedBy(eventPriceFactor(evs[ei]!)!);
      for (const l of lots) l.qty = l.qty.times(m);
      ei++;
    }
    if (tx.type === 'buy') {
      lots.push({ date: tx.date, qty: new FinanceDecimal(tx.quantity) });
      continue;
    }
    let left = new FinanceDecimal(tx.quantity);
    let weighted = 0;
    let matched = new FinanceDecimal(0);
    while (left.gt(0) && lots.length) {
      const l = lots[0]!;
      const take = FinanceDecimal.min(l.qty, left);
      weighted += take.toNumber() * (day(tx.date) - day(l.date));
      matched = matched.plus(take);
      l.qty = l.qty.minus(take);
      left = left.minus(take);
      if (l.qty.lte(0.00005)) lots.shift();
    }
    if (matched.gt(0)) out.set(tx.id, Number((weighted / matched.toNumber()).toFixed(1)));
  }
  return out;
}

// ---------------------------------------------------------------- statistics

export interface ClosedTrade {
  transactionId: number;
  assetId: number;
  name: string;
  symbol: string | null;
  date: IsoDate;
  quantity: string;
  sellPrice: string;
  averageCost: string;
  proceeds: string;
  realized: string;
  /** realized ÷ cost of the shares sold, percent. */
  returnPercent: string | null;
  holdingDays: number | null;
  setup: TradeSetup | null;
  exitReason: TradeExitReason | null;
  notes: string | null;
  /** The sale against the latest recorded price on the same share basis (after later splits / bonus shares). */
  ifHeld:
    | { available: true; priceNow: string; priceDate: IsoDate; sellPriceAdjusted: string; changePercent: string; difference: string; verdict: 'sold_early' | 'good_exit' | 'about_same' }
    | { available: false; reason: 'no_later_price' };
}

export interface TradeStats {
  trades: number;
  wins: number;
  losses: number;
  winRate: string | null;
  averageWin: string | null;
  averageLoss: string | null;
  averageWinPercent: string | null;
  averageLossPercent: string | null;
  /** Average result per trade: win rate × average win − loss rate × average loss (money). */
  expectancy: string | null;
  expectancyPercent: string | null;
  /** Gross wins ÷ gross losses (null without a loss). */
  profitFactor: string | null;
  averageHoldingDays: number | null;
  totalRealized: string;
}

const money = (d: FinanceDecimal) => d.toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP).toFixed(2);

export function tradeStats(trades: readonly ClosedTrade[]): TradeStats {
  const wins = trades.filter((x) => Number(x.realized) > 0);
  const losses = trades.filter((x) => Number(x.realized) < 0);
  const sum = (xs: readonly ClosedTrade[], f: (x: ClosedTrade) => string | null) => xs.reduce((s, x) => s.plus(f(x) ?? '0'), new FinanceDecimal(0));
  const avg = (xs: readonly ClosedTrade[], f: (x: ClosedTrade) => string | null) => (xs.length ? sum(xs, f).dividedBy(xs.length) : null);
  const n = trades.length;
  const winRate = n ? wins.length / n : null;
  const aw = avg(wins, (x) => x.realized);
  const al = avg(losses, (x) => x.realized);
  const awp = avg(wins, (x) => x.returnPercent);
  const alp = avg(losses, (x) => x.returnPercent);
  const expectancy = n ? sum(trades, (x) => x.realized).dividedBy(n) : null;
  const pctTrades = trades.filter((x) => x.returnPercent !== null);
  const expectancyPct = pctTrades.length ? sum(pctTrades, (x) => x.returnPercent).dividedBy(pctTrades.length) : null;
  const gw = sum(wins, (x) => x.realized);
  const gl = sum(losses, (x) => x.realized).abs();
  const held = trades.filter((x) => x.holdingDays !== null);
  return {
    trades: n,
    wins: wins.length,
    losses: losses.length,
    winRate: winRate === null ? null : (100 * winRate).toFixed(1),
    averageWin: aw ? money(aw) : null,
    averageLoss: al ? money(al) : null,
    averageWinPercent: awp ? awp.toDecimalPlaces(2).toFixed(2) : null,
    averageLossPercent: alp ? alp.toDecimalPlaces(2).toFixed(2) : null,
    expectancy: expectancy ? money(expectancy) : null,
    expectancyPercent: expectancyPct ? expectancyPct.toDecimalPlaces(2).toFixed(2) : null,
    profitFactor: gl.gt(0) ? gw.dividedBy(gl).toDecimalPlaces(2).toFixed(2) : null,
    averageHoldingDays: held.length ? Number((held.reduce((s, x) => s + x.holdingDays!, 0) / held.length).toFixed(1)) : null,
    totalRealized: money(sum(trades, (x) => x.realized)),
  };
}

/** A sale is "sold early" when the price is now more than this much higher (same share basis), a good exit when lower. */
export const IF_HELD_MARGIN_PERCENT = 5;

export function ifHeldVerdict(changePercent: number): 'sold_early' | 'good_exit' | 'about_same' {
  if (changePercent > IF_HELD_MARGIN_PERCENT) return 'sold_early';
  if (changePercent < -IF_HELD_MARGIN_PERCENT) return 'good_exit';
  return 'about_same';
}

export interface TradingJournal {
  portfolioId: number;
  asOf: IsoDate;
  trades: ClosedTrade[];
  overall: TradeStats;
  bySetup: { setup: TradeSetup | null; stats: TradeStats }[];
  byExit: { exitReason: TradeExitReason | null; stats: TradeStats }[];
  /** "If I had held" over every sale with a later price: what selling cost (−) or saved (+) at today's prices. */
  ifHeldTotal: { trades: number; difference: string; soldEarly: number; goodExits: number };
}
