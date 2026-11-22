/**
 * The watchlist: every stock of your active portfolios you do not hold now — watched ones and closed positions —
 * with its latest recorded price, the day and month change, and for a closed position how the price moved since
 * your last sale (on the same share basis). Read-only.
 */
import { type IsoDate, type Watchlist, type WatchlistRow, addDays, percentChange, priceAdjustment } from '@pfm/shared';
import type { Queryable } from '../db/client';
import type { MarketData } from '../market-data/provider';
import { overviewWith } from './investments.service';

export async function watchlist(q: Queryable, market: MarketData, today: IsoDate): Promise<Watchlist> {
  const { items } = await overviewWith(q, market, today);
  const { rows: alerts } = await q.query<{ asset_id: number; n: number }>('SELECT asset_id, count(*)::int AS n FROM investment_alerts WHERE enabled AND triggered_at IS NULL GROUP BY asset_id');
  const alertsOf = new Map(alerts.map((a) => [a.asset_id, a.n]));
  const rows: WatchlistRow[] = [];
  for (const { l, c } of items) {
    if (l.portfolio.status !== 'active') continue;
    for (const a of l.assets) {
      const h = c.holdings.find((x) => x.asset.id === a.id);
      if (h?.open) continue;
      const points = c.series.get(a.id) ?? [];
      const last = points.at(-1) ?? null;
      // Earlier prices restated to the latest one's share basis, so a bonus or split is not a "move".
      const restated = (p: (typeof points)[number]) => (last ? priceAdjustment(l.events, a.id, p.date, last.date).times(p.price).toString() : p.price);
      const prev = last ? [...points].reverse().find((p) => p.date < last.date) : undefined;
      const monthAgo = last ? [...points].reverse().find((p) => p.date <= addDays(last.date, -30)) : undefined;
      const sales = l.transactions.filter((x) => !x.reversedAt && x.assetId === a.id && x.type === 'sell' && x.unitPrice);
      const sale = sales.at(-1);
      const saleBasis = sale ? priceAdjustment(l.events, a.id, sale.tradeDate, today) : null;
      const lastSale = sale && saleBasis ? { date: sale.tradeDate, price: saleBasis.times(sale.unitPrice!).toDecimalPlaces(4).toFixed(4), quantity: sale.quantity ?? '0' } : null;
      const lastNow = last ? priceAdjustment(l.events, a.id, last.date, today).times(last.price).toString() : null;
      rows.push({
        assetId: a.id,
        portfolioId: l.portfolio.id,
        portfolioName: l.portfolio.name,
        name: a.name,
        symbol: a.symbol,
        sector: a.sector ?? null,
        kind: sales.length ? 'closed' : 'watched',
        price: last ? { price: last.price, date: last.date, source: last.source } : null,
        dayChange: last && prev ? percentChange(last.price, restated(prev)) : null,
        monthChange: last && monthAgo ? percentChange(last.price, restated(monthAgo)) : null,
        lastSale,
        sinceSale: lastSale && lastNow && (!last || last.date >= lastSale.date) ? percentChange(lastNow, lastSale.price) : null,
        activeAlerts: alertsOf.get(a.id) ?? 0,
      });
    }
  }
  rows.sort((x, y) => (x.kind === y.kind ? x.name.localeCompare(y.name, 'ar') : x.kind === 'watched' ? -1 : 1));
  return { asOf: today, rows };
}
