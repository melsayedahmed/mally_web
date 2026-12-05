/**
 * Pending orders (migration 0128). Every query runs in the signed-in user's Row Level Security scope: another
 * account's order, stock or transaction is simply not found.
 */
import type { IsoDate, PendingOrderInput, PendingOrderSide, PendingOrderStatus, PendingOrderUpdate } from '@pfm/shared';
import type { Queryable } from '../db/client';

export interface PendingOrderRow {
  id: number;
  portfolioId: number;
  portfolioName: string;
  assetId: number;
  assetName: string;
  symbol: string | null;
  side: PendingOrderSide;
  quantity: string;
  targetPrice: string;
  orderDate: IsoDate;
  expiresOn: IsoDate | null;
  status: PendingOrderStatus;
  statusDate: IsoDate | null;
  executedTransactionId: number | null;
  alertPercent: string;
  alertArmedAt: string;
  alertedAt: string | null;
  alertedPrice: string | null;
  alertedPriceDate: IsoDate | null;
  note: string | null;
  createdAt: string;
}

const COLUMNS = `o.id, o.portfolio_id, p.name AS portfolio_name, o.asset_id, a.name AS asset_name, a.symbol, o.side,
  o.quantity::text, o.target_price::text, o.order_date::text, o.expires_on::text, o.status, o.status_date::text,
  o.executed_transaction_id, o.alert_percent::text, o.alert_armed_at, o.alerted_at, o.alerted_price::text,
  o.alerted_price_date::text, o.note, o.created_at`;
const FROM = `investment_pending_orders o
  JOIN investment_assets a ON a.id = o.asset_id AND a.user_id = o.user_id
  JOIN investment_portfolios p ON p.id = o.portfolio_id AND p.user_id = o.user_id`;

type Raw = Record<string, unknown>;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v === null || v === undefined ? null : String(v));
function toRow(r: Raw): PendingOrderRow {
  const trim = (v: unknown) => (v === null || v === undefined ? null : String(v).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''));
  return {
    id: Number(r.id),
    portfolioId: Number(r.portfolio_id),
    portfolioName: String(r.portfolio_name),
    assetId: Number(r.asset_id),
    assetName: String(r.asset_name),
    symbol: (r.symbol as string | null) ?? null,
    side: r.side as PendingOrderSide,
    quantity: trim(r.quantity)!,
    targetPrice: trim(r.target_price)!,
    orderDate: r.order_date as IsoDate,
    expiresOn: (r.expires_on as IsoDate | null) ?? null,
    status: r.status as PendingOrderStatus,
    statusDate: (r.status_date as IsoDate | null) ?? null,
    executedTransactionId: r.executed_transaction_id === null ? null : Number(r.executed_transaction_id),
    alertPercent: trim(r.alert_percent)!,
    alertArmedAt: iso(r.alert_armed_at)!,
    alertedAt: iso(r.alerted_at),
    alertedPrice: trim(r.alerted_price),
    alertedPriceDate: (r.alerted_price_date as IsoDate | null) ?? null,
    note: (r.note as string | null) ?? null,
    createdAt: iso(r.created_at)!,
  };
}

export async function list(q: Queryable, filter: { portfolioId?: number; assetId?: number; status?: PendingOrderStatus } = {}): Promise<PendingOrderRow[]> {
  const { rows } = await q.query<Raw>(
    `SELECT ${COLUMNS} FROM ${FROM}
      WHERE ($1::int IS NULL OR o.portfolio_id = $1) AND ($2::int IS NULL OR o.asset_id = $2) AND ($3::text IS NULL OR o.status = $3)
      ORDER BY (o.status = 'pending') DESC, o.order_date DESC, o.id DESC`,
    [filter.portfolioId ?? null, filter.assetId ?? null, filter.status ?? null],
  );
  return rows.map(toRow);
}

export async function get(q: Queryable, id: number, lock = false): Promise<PendingOrderRow | null> {
  const { rows } = await q.query<Raw>(`SELECT ${COLUMNS} FROM ${FROM} WHERE o.id = $1${lock ? ' FOR UPDATE OF o' : ''}`, [id]);
  return rows[0] ? toRow(rows[0]) : null;
}

export async function byRequest(q: Queryable, requestId: string): Promise<number | null> {
  const { rows } = await q.query<{ id: number }>('SELECT id FROM investment_pending_orders WHERE request_id = $1', [requestId]);
  return rows[0]?.id ?? null;
}

export async function insert(q: Queryable, portfolioId: number, v: PendingOrderInput): Promise<number> {
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO investment_pending_orders (portfolio_id, asset_id, side, quantity, target_price, order_date, expires_on, alert_percent, note, request_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [portfolioId, v.assetId, v.side, v.quantity, v.targetPrice, v.orderDate, v.expiresOn, v.alertPercent, v.note, v.requestId],
  );
  return rows[0]!.id;
}

/** New terms; a changed target or threshold re-arms the alert (a new price must come near it again). */
export async function update(q: Queryable, id: number, v: PendingOrderUpdate): Promise<void> {
  await q.query(
    `UPDATE investment_pending_orders
        SET quantity = $2, order_date = $3, expires_on = $4, note = $5,
            alert_armed_at = CASE WHEN target_price <> $6::numeric OR alert_percent <> $7::numeric THEN clock_timestamp() ELSE alert_armed_at END,
            alerted_at = CASE WHEN target_price <> $6::numeric OR alert_percent <> $7::numeric THEN NULL ELSE alerted_at END,
            alerted_price = CASE WHEN target_price <> $6::numeric OR alert_percent <> $7::numeric THEN NULL ELSE alerted_price END,
            alerted_price_date = CASE WHEN target_price <> $6::numeric OR alert_percent <> $7::numeric THEN NULL ELSE alerted_price_date END,
            target_price = $6, alert_percent = $7
      WHERE id = $1`,
    [id, v.quantity, v.orderDate, v.expiresOn, v.note, v.targetPrice, v.alertPercent],
  );
}

/** A new status. Back to pending re-arms the alert and unlinks the transaction. */
export async function setStatus(q: Queryable, id: number, status: PendingOrderStatus, date: IsoDate | null, transactionId: number | null): Promise<void> {
  await q.query(
    `UPDATE investment_pending_orders
        SET status = $2, status_date = $3, executed_transaction_id = $4,
            alert_armed_at = CASE WHEN $2 = 'pending' THEN clock_timestamp() ELSE alert_armed_at END,
            alerted_at = CASE WHEN $2 = 'pending' THEN NULL ELSE alerted_at END,
            alerted_price = CASE WHEN $2 = 'pending' THEN NULL ELSE alerted_price END,
            alerted_price_date = CASE WHEN $2 = 'pending' THEN NULL ELSE alerted_price_date END
      WHERE id = $1`,
    [id, status, status === 'pending' ? null : date, status === 'executed' ? transactionId : null],
  );
}

export async function remove(q: Queryable, id: number): Promise<boolean> {
  const { rows } = await q.query<{ id: number }>('DELETE FROM investment_pending_orders WHERE id = $1 RETURNING id', [id]);
  return rows.length > 0;
}

/** Pending orders past their expiry become expired (the day after the last valid day). Returns how many. */
export async function expireDue(q: Queryable, today: IsoDate): Promise<number> {
  const { rows } = await q.query<{ id: number }>(
    `UPDATE investment_pending_orders SET status = 'expired', status_date = expires_on + 1
      WHERE status = 'pending' AND expires_on IS NOT NULL AND expires_on < $1 RETURNING id`,
    [today],
  );
  return rows.length;
}

/** Pending orders whose alert has not fired since it was armed (optionally of these stocks). */
export async function listArmed(q: Queryable, assetIds?: readonly number[]): Promise<PendingOrderRow[]> {
  const { rows } = await q.query<Raw>(
    `SELECT ${COLUMNS} FROM ${FROM} WHERE o.status = 'pending' AND o.alerted_at IS NULL AND ($1::int[] IS NULL OR o.asset_id = ANY($1::int[])) ORDER BY o.id`,
    [assetIds ? [...assetIds] : null],
  );
  return rows.map(toRow);
}

/** Record the alert once per arming (atomic: a concurrent check cannot fire it twice). */
export async function markAlerted(q: Queryable, id: number, armedAt: string, price: string, date: string): Promise<boolean> {
  const { rows } = await q.query<{ id: number }>(
    `UPDATE investment_pending_orders SET alerted_at = clock_timestamp(), alerted_price = $3, alerted_price_date = $4
      WHERE id = $1 AND date_trunc('milliseconds', alert_armed_at) = $2::timestamptz AND status = 'pending' AND alerted_at IS NULL RETURNING id`,
    [id, armedAt, price, date],
  );
  return rows.length > 0;
}

export async function notify(q: Queryable, id: number, title: string, message: string): Promise<boolean> {
  const { rows } = await q.query<{ created: boolean }>('SELECT notify_pending_order($1, $2, $3) AS created', [id, title, message]);
  return rows[0]?.created ?? false;
}

/** Transaction ids already linked to an order. */
export async function linkedTransactions(q: Queryable): Promise<Set<number>> {
  const { rows } = await q.query<{ id: number }>('SELECT executed_transaction_id AS id FROM investment_pending_orders WHERE executed_transaction_id IS NOT NULL');
  return new Set(rows.map((r) => r.id));
}

/** Users with pending orders whose alert can still fire (for the daily check). */
export async function usersWithArmedOrders(q: Queryable): Promise<number[]> {
  const { rows } = await q.query<{ user_id: number }>("SELECT DISTINCT user_id FROM investment_pending_orders WHERE status = 'pending' AND alerted_at IS NULL ORDER BY user_id");
  return rows.map((r) => r.user_id);
}
