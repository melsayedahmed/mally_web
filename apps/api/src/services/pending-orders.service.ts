/**
 * Pending orders: record the buy / sell orders you placed with your broker, follow them against the current price,
 * and mark them executed (linked to the purchase / sale you recorded), cancelled or expired. The "near your target"
 * alert is checked with the price alerts, whenever a price is recorded (evaluateAlerts).
 *
 * Records only: nothing here talks to a broker or executes, changes or cancels an order there.
 */
import {
  FinancialRuleError,
  type IsoDate,
  type PendingOrder,
  type PendingOrderInput,
  type PendingOrderStatus,
  type PendingOrderStatusInput,
  type PendingOrderUpdate,
  FinanceDecimal,
  pendingOrderDistance,
  pendingOrderNear,
  tradeGross,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import type { MarketData } from '../market-data/provider';
import * as repo from '../repositories/investments.repo';
import * as ordersRepo from '../repositories/pending-orders.repo';
import { currentPrices, requireAsset, requirePortfolio } from './investments.service';

export interface PendingOrderFilter {
  portfolioId?: number;
  assetId?: number;
  status?: PendingOrderStatus;
}

/** The orders (pending first), each with the stock's current price, its distance from the target and whether it is near. */
export async function listPendingOrders(q: Queryable, market: MarketData, today: IsoDate, filter: PendingOrderFilter = {}): Promise<PendingOrder[]> {
  await ordersRepo.expireDue(q, today);
  const rows = await ordersRepo.list(q, filter);
  if (!rows.length) return [];
  const ids = new Set(rows.map((r) => r.assetId));
  const current = await currentPrices(
    q,
    market,
    (await repo.listAssets(q)).filter((a) => ids.has(a.id)),
    today,
  );
  const pending = rows.filter((r) => r.status === 'pending');
  const linked = pending.length ? await ordersRepo.linkedTransactions(q) : new Set<number>();
  const txs = pending.length ? (await repo.listAllTransactions(q)).filter((t) => !t.reversedAt && !linked.has(t.id)) : [];
  const offered = new Set<number>();
  return rows.map((r): PendingOrder => {
    const c = current.get(r.assetId) ?? null;
    const isPending = r.status === 'pending';
    // A purchase / sale of this stock since the order date, of the same quantity, not linked yet: probably this order.
    const suggestion = isPending
      ? txs
          .filter((t) => t.assetId === r.assetId && t.type === r.side && t.tradeDate >= r.orderDate && t.quantity !== null && new FinanceDecimal(t.quantity).eq(r.quantity) && !offered.has(t.id))
          .sort((a, b) => a.tradeDate.localeCompare(b.tradeDate) || a.id - b.id)[0]
      : undefined;
    if (suggestion) offered.add(suggestion.id);
    return {
      id: r.id,
      portfolioId: r.portfolioId,
      portfolioName: r.portfolioName,
      assetId: r.assetId,
      assetName: r.assetName,
      symbol: r.symbol,
      side: r.side,
      quantity: r.quantity,
      targetPrice: r.targetPrice,
      orderDate: r.orderDate,
      expiresOn: r.expiresOn,
      status: r.status,
      statusDate: r.statusDate,
      executedTransactionId: r.executedTransactionId,
      alertPercent: r.alertPercent,
      alertedAt: r.alertedAt,
      alertedPrice: r.alertedPrice,
      alertedPriceDate: r.alertedPriceDate,
      note: r.note,
      createdAt: r.createdAt,
      current: c ? { price: c.point.price, date: c.point.date, time: c.point.time ?? null, source: c.point.source, stale: c.stale } : null,
      distancePercent: c ? pendingOrderDistance(r.targetPrice, c.point.price) : null,
      near: Boolean(isPending && c && pendingOrderNear(r.side, r.targetPrice, c.point.price, r.alertPercent)),
      value: tradeGross(r.quantity, r.targetPrice),
      suggestedTransactionId: suggestion?.id ?? null,
    };
  });
}

function notFuture(date: IsoDate, today: IsoDate, field: string) {
  if (date > today) throw new FinancialRuleError('INVALID_INPUT', 'التاريخ لا يمكن أن يكون في المستقبل', { field });
}

async function requireOrder(q: Queryable, id: number, lock = false) {
  const o = await ordersRepo.get(q, id, lock);
  if (!o) throw new NotFoundError('الأمر غير موجود');
  return o;
}

/** Record an order of a stock of this portfolio. The same request sent again returns the first order. */
export async function createPendingOrder(db: Database, portfolioId: number, input: PendingOrderInput, today: IsoDate): Promise<number> {
  return db.transaction(async (tx) => {
    const portfolio = await requirePortfolio(tx, portfolioId, true);
    if (input.requestId) {
      const existing = await ordersRepo.byRequest(tx, input.requestId);
      if (existing !== null) return existing;
    }
    if (portfolio.status !== 'active') throw new FinancialRuleError('INVALID_STATE', 'المحفظة الاستثمارية مؤرشفة؛ أعد تفعيلها أولاً');
    const asset = await requireAsset(tx, input.assetId);
    if (asset.portfolioId !== portfolioId) throw new FinancialRuleError('INVALID_REFERENCE', 'السهم المحدد لا يخص هذه المحفظة', { field: 'assetId' });
    notFuture(input.orderDate, today, 'orderDate');
    return ordersRepo.insert(tx, portfolioId, input);
  });
}

/** New terms of a pending order (stock and side stay). */
export async function updatePendingOrder(db: Database, id: number, input: PendingOrderUpdate, today: IsoDate): Promise<number> {
  return db.transaction(async (tx) => {
    const o = await requireOrder(tx, id, true);
    await requirePortfolio(tx, o.portfolioId, true);
    if (o.status !== 'pending') throw new FinancialRuleError('INVALID_STATE', 'يُعدَّل الأمر المعلق فقط؛ أعده معلقًا أولاً');
    notFuture(input.orderDate, today, 'orderDate');
    await ordersRepo.update(tx, id, input);
    return o.portfolioId;
  });
}

/**
 * Executed (with the purchase / sale it became, optional: same portfolio, stock and side, not reversed, not linked to
 * another order), cancelled or expired on a date from the order date to today — or pending again.
 */
export async function setPendingOrderStatus(db: Database, id: number, input: PendingOrderStatusInput, today: IsoDate): Promise<number> {
  return db.transaction(async (tx) => {
    const o = await requireOrder(tx, id, true);
    await requirePortfolio(tx, o.portfolioId, true);
    const date = input.date ?? today;
    if (input.status !== 'pending') {
      notFuture(date, today, 'date');
      if (date < o.orderDate) throw new FinancialRuleError('INVALID_INPUT', 'التاريخ قبل تاريخ الأمر', { field: 'date' });
    }
    if (input.transactionId !== null) {
      if (input.status !== 'executed') throw new FinancialRuleError('INVALID_INPUT', 'العملية تُربط بأمر منفذ فقط', { field: 'transactionId' });
      const t = await repo.getTransaction(tx, input.transactionId);
      if (!t || t.reversedAt) throw new FinancialRuleError('INVALID_REFERENCE', 'العملية غير موجودة أو معكوسة', { field: 'transactionId' });
      if (t.portfolioId !== o.portfolioId || t.assetId !== o.assetId || t.type !== o.side) {
        throw new FinancialRuleError('INVALID_REFERENCE', o.side === 'buy' ? 'اربط الأمر بعملية شراء لنفس السهم في نفس المحفظة' : 'اربط الأمر بعملية بيع لنفس السهم في نفس المحفظة', { field: 'transactionId' });
      }
      const linked = await ordersRepo.linkedTransactions(tx);
      if (linked.has(t.id) && o.executedTransactionId !== t.id) throw new FinancialRuleError('DUPLICATE', 'هذه العملية مربوطة بأمر آخر', { field: 'transactionId' });
    }
    await ordersRepo.setStatus(tx, id, input.status, date, input.transactionId);
    return o.portfolioId;
  });
}

export async function deletePendingOrder(db: Database, id: number): Promise<number> {
  return db.transaction(async (tx) => {
    const o = await requireOrder(tx, id, true);
    await requirePortfolio(tx, o.portfolioId, true);
    await ordersRepo.remove(tx, id);
    return o.portfolioId;
  });
}
