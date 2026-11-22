/**
 * Watchlist: the stocks in your portfolios you do not hold now — ones you only watch, and closed positions you keep
 * pricing to see how they did after you sold. Read-only figures from your recorded prices; nothing is estimated.
 */
import { FinanceDecimal } from '../money';
import type { IsoDate } from '../dates';

export interface WatchlistRow {
  assetId: number;
  portfolioId: number;
  portfolioName: string;
  name: string;
  symbol: string | null;
  sector: string | null;
  /** closed: you held it and sold everything; watched: never held. */
  kind: 'closed' | 'watched';
  price: { price: string; date: IsoDate; source: 'manual' | 'provider' } | null;
  /** From the previous recorded close / the close 30+ days before the latest (percent, 2 decimals). */
  dayChange: string | null;
  monthChange: string | null;
  /** The last sale of a closed position, restated to today's share basis (bonus shares / splits since). */
  lastSale: { date: IsoDate; price: string; quantity: string } | null;
  /** Latest price against the last sale price (same share basis), percent. */
  sinceSale: string | null;
  activeAlerts: number;
}

export interface Watchlist {
  asOf: IsoDate;
  rows: WatchlistRow[];
}

/** (now ÷ then − 1) × 100, 2 decimals; null without both or with a zero base. */
export function percentChange(now: string | number, then: string | number | null): string | null {
  if (then === null || Number(then) === 0) return null;
  return new FinanceDecimal(now).dividedBy(then).minus(1).times(100).toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP).toFixed(2);
}
