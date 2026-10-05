/** Gold purchases, the weight-price list and daily market prices. */
import type { GoldPrice, GoldPriceUpsert, GoldTransaction, GoldWeightPriceItem, GoldWeightPriceUpsert } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { buildInsert, buildUpdate, mapRow, mapRows } from '../lib/rows';

type Row = Record<string, unknown>;
export type GoldRow = GoldTransaction & { walletName: string | null };

const SELECT = `SELECT g.*, w.name AS wallet_name FROM gold_transactions g LEFT JOIN wallets w ON w.id = g.wallet_id`;

export async function listPurchases(q: Queryable): Promise<GoldRow[]> {
  const { rows } = await q.query<Row>(`${SELECT} WHERE g.type = 'buy' ORDER BY g.date DESC, g.id DESC`);
  return mapRows<GoldRow>(rows);
}

export async function getPurchase(q: Queryable, id: number, forUpdate = false): Promise<GoldRow | null> {
  const { rows } = await q.query<Row>(`${SELECT} WHERE g.id = $1 AND g.type = 'buy' ${forUpdate ? 'FOR UPDATE OF g' : ''}`, [id]);
  return rows[0] ? mapRow<GoldRow>(rows[0]) : null;
}

export async function insertPurchase(q: Queryable, values: Record<string, unknown>): Promise<number> {
  const { sql, params } = buildInsert('gold_transactions', { ...values, type: 'buy' });
  const { rows } = await q.query<{ id: number }>(sql, params);
  return rows[0]!.id;
}

export async function updatePurchase(q: Queryable, id: number, values: Record<string, unknown>): Promise<void> {
  const stmt = buildUpdate('gold_transactions', id, values);
  if (stmt) await q.query(stmt.sql, stmt.params);
}

export async function deletePurchase(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM gold_transactions WHERE id = $1', [id]);
}

// ---------------------------------------------------------------- weight prices

export async function listWeightPrices(q: Queryable): Promise<GoldWeightPriceItem[]> {
  const { rows } = await q.query<Row>(
    `SELECT p.*,
            (SELECT count(*)::int FROM gold_transactions g
              WHERE g.type = 'buy' AND g.karat = p.karat AND g.weight_grams = p.weight_grams) AS matched_transactions
       FROM gold_weight_prices p
      ORDER BY p.karat DESC, p.weight_grams`,
  );
  return mapRows<GoldWeightPriceItem>(rows);
}

export async function upsertWeightPrice(q: Queryable, input: GoldWeightPriceUpsert): Promise<void> {
  await q.query(
    `INSERT INTO gold_weight_prices (karat, weight_grams, sale_price, label) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, karat, weight_grams) DO UPDATE SET sale_price = EXCLUDED.sale_price, label = EXCLUDED.label`,
    [input.karat, input.weightGrams, input.salePrice, input.label],
  );
}

export async function deleteWeightPrice(q: Queryable, id: number): Promise<boolean> {
  const { rows } = await q.query('DELETE FROM gold_weight_prices WHERE id = $1 RETURNING id', [id]);
  return rows.length > 0;
}

// ---------------------------------------------------------------- market prices

/** Latest recorded price per karat. */
export async function latestPrices(q: Queryable): Promise<GoldPrice[]> {
  const { rows } = await q.query<Row>('SELECT DISTINCT ON (karat) * FROM gold_pricing ORDER BY karat DESC, date DESC');
  return mapRows<GoldPrice>(rows);
}

export async function upsertPrice(q: Queryable, input: GoldPriceUpsert): Promise<void> {
  const { sql, params } = buildInsert('gold_pricing', { ...input });
  await q.query(
    sql.replace(
      ' RETURNING *',
      ` ON CONFLICT (user_id, date, karat) DO UPDATE SET buy_price_per_gram = EXCLUDED.buy_price_per_gram,
        sell_price_per_gram = EXCLUDED.sell_price_per_gram, cashback_per_gram = EXCLUDED.cashback_per_gram RETURNING *`,
    ),
    params,
  );
}
