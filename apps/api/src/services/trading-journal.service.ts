/**
 * Trading-journal statistics of a portfolio (EGX upgrade, phase 6): each recorded sale as a closed trade with its
 * realized result (the engine's own figure), holding period, your classification and "if I had held"; statistics
 * overall, by setup and by exit reason. Read-only, except the classification you save for a trade.
 */
import {
  type ClosedTrade,
  FinanceDecimal,
  type IsoDate,
  type PricePoint,
  type TradeReviewInput,
  type TradeSetup,
  type TradeExitReason,
  type TradingJournal,
  holdingDays,
  ifHeldVerdict,
  priceAdjustment,
  t,
  tradeStats,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import type { MarketData } from '../market-data/provider';
import { loadComputed, requirePortfolio } from './investments.service';

export async function tradingJournal(q: Queryable, market: MarketData, portfolioId: number, today: IsoDate): Promise<TradingJournal> {
  const portfolio = await requirePortfolio(q, portfolioId);
  const { l, c } = await loadComputed(q, market, portfolio, today);
  const live = l.transactions.filter((x) => !x.reversedAt && x.assetId !== null && (x.type === 'buy' || x.type === 'sell') && x.quantity);
  const sales = live.filter((x) => x.type === 'sell');
  const { rows: reviews } = await q.query<{ transaction_id: number; setup: TradeSetup | null; exit_reason: TradeExitReason | null; notes: string | null }>(
    'SELECT transaction_id, setup, exit_reason, notes FROM investment_trade_reviews WHERE transaction_id = ANY($1::int[])',
    [live.map((x) => x.id)],
  );
  const reviewOf = new Map(reviews.map((r) => [r.transaction_id, r]));
  const days = new Map<number, number>();
  for (const assetId of new Set(live.map((x) => x.assetId!))) {
    for (const [id, d] of holdingDays(live.filter((x) => x.assetId === assetId).map((x) => ({ id: x.id, type: x.type as 'buy' | 'sell', date: x.tradeDate, quantity: x.quantity! })), l.events, assetId)) days.set(id, d);
  }
  // A sale's setup is its own classification, else the one of the purchase it closes (the most recent before it).
  const setupOf = (sale: (typeof sales)[number]): TradeSetup | null =>
    reviewOf.get(sale.id)?.setup ??
    live
      .filter((x) => x.type === 'buy' && x.assetId === sale.assetId && x.tradeDate <= sale.tradeDate && reviewOf.get(x.id)?.setup)
      .sort((x, y) => y.tradeDate.localeCompare(x.tradeDate))
      .map((x) => reviewOf.get(x.id)!.setup)[0] ??
    null;
  const trades: ClosedTrade[] = [];
  for (const s of sales) {
    const result = c.state.sales.get(s.id);
    if (!result) continue;
    const asset = l.assets.find((a) => a.id === s.assetId)!;
    const cost = new FinanceDecimal(result.costOfSold);
    const realized = new FinanceDecimal(result.realized);
    const points: readonly PricePoint[] = c.series.get(s.assetId!) ?? [];
    const later = [...points].reverse().find((p) => p.date > s.tradeDate) ?? null;
    let ifHeld: ClosedTrade['ifHeld'] = { available: false, reason: 'no_later_price' };
    if (later) {
      // The sale restated to the latest price's share basis (a later 1-for-2 bonus makes 100 sold shares 150 now).
      const f = priceAdjustment(l.events, s.assetId!, s.tradeDate, later.date);
      const sellAdj = new FinanceDecimal(s.unitPrice!).times(f);
      const now = new FinanceDecimal(later.price);
      const change = now.dividedBy(sellAdj).minus(1).times(100);
      const difference = new FinanceDecimal(s.quantity!).dividedBy(f).times(now).minus(new FinanceDecimal(s.quantity!).times(s.unitPrice!));
      ifHeld = {
        available: true,
        priceNow: later.price,
        priceDate: later.date,
        sellPriceAdjusted: sellAdj.toDecimalPlaces(4).toFixed(),
        changePercent: change.toDecimalPlaces(2).toFixed(2),
        difference: difference.toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP).toFixed(2),
        verdict: ifHeldVerdict(change.toNumber()),
      };
    }
    const own = reviewOf.get(s.id);
    trades.push({
      transactionId: s.id,
      assetId: s.assetId!,
      name: asset.name,
      symbol: asset.symbol,
      date: s.tradeDate,
      quantity: s.quantity!,
      sellPrice: s.unitPrice!,
      averageCost: result.averageCost,
      proceeds: result.proceeds,
      realized: result.realized,
      returnPercent: cost.gt(0) ? realized.dividedBy(cost).times(100).toDecimalPlaces(2).toFixed(2) : null,
      holdingDays: days.get(s.id) ?? null,
      setup: setupOf(s),
      exitReason: own?.exit_reason ?? null,
      notes: own?.notes ?? null,
      ifHeld,
    });
  }
  trades.sort((a, b) => b.date.localeCompare(a.date) || b.transactionId - a.transactionId);
  const group = <K extends string | null>(key: (x: ClosedTrade) => K) => {
    const m = new Map<K, ClosedTrade[]>();
    for (const x of trades) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
    return [...m];
  };
  const withPrice = trades.filter((x) => x.ifHeld.available);
  return {
    portfolioId,
    asOf: today,
    trades,
    overall: tradeStats(trades),
    bySetup: group((x) => x.setup).map(([setup, xs]) => ({ setup, stats: tradeStats(xs) })),
    byExit: group((x) => x.exitReason).map(([exitReason, xs]) => ({ exitReason, stats: tradeStats(xs) })),
    ifHeldTotal: {
      trades: withPrice.length,
      difference: withPrice.reduce((s, x) => s.plus(x.ifHeld.available ? x.ifHeld.difference : '0'), new FinanceDecimal(0)).toFixed(2),
      soldEarly: withPrice.filter((x) => x.ifHeld.available && x.ifHeld.verdict === 'sold_early').length,
      goodExits: withPrice.filter((x) => x.ifHeld.available && x.ifHeld.verdict === 'good_exit').length,
    },
  };
}

/** Classify a recorded purchase or sale (an empty classification removes it). The transaction itself never changes. */
export async function saveTradeReview(db: Database, transactionId: number, input: TradeReviewInput): Promise<void> {
  await db.transaction(async (tx) => {
    const { rows } = await tx.query<{ type: string }>('SELECT type FROM investment_transactions WHERE id = $1 AND reversed_at IS NULL', [transactionId]);
    if (!rows.length || (rows[0]!.type !== 'buy' && rows[0]!.type !== 'sell')) throw new NotFoundError(t('العملية غير موجودة'));
    if (!input.setup && !input.exitReason && !input.notes) {
      await tx.query('DELETE FROM investment_trade_reviews WHERE transaction_id = $1', [transactionId]);
      return;
    }
    await tx.query(
      `INSERT INTO investment_trade_reviews (transaction_id, setup, exit_reason, notes) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, transaction_id) DO UPDATE SET setup = EXCLUDED.setup, exit_reason = EXCLUDED.exit_reason, notes = EXCLUDED.notes`,
      [transactionId, input.setup, rows[0]!.type === 'sell' ? input.exitReason : null, input.notes],
    );
  });
}
