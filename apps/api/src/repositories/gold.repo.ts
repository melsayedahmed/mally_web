/**
 * Gold and silver purchases and sales, the (gold) weight-price list and daily
 * market prices. Lists and prices are always of one metal; without one, gold
 * (what every caller meant before silver existed: zakat, imports, admin).
 */
import type { GoldCalculatorRow, GoldKarat, Metal, MetalPurity, GoldPrice, GoldPriceUpsert, GoldTransaction, GoldTransactionType, GoldWeightPriceItem, GoldWeightPriceUpsert, IsoDate, GramsString, MoneyString } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { readMemo } from '../lib/read-memo';
import { buildInsert, buildUpdate, mapRow, mapRows } from '../lib/rows';

type Row = Record<string, unknown>;
export type GoldRow = GoldTransaction & { walletName: string | null };
export type GoldSaleRow = GoldRow & {
  sourceDate: IsoDate | null;
  sourceWeightGrams: GramsString | null;
  sourcePurchasePrice: MoneyString | null;
  sourceDescription: string | null;
};

const SELECT = `SELECT g.*, w.name AS wallet_name FROM gold_transactions g LEFT JOIN wallets w ON w.id = g.wallet_id`;
const SALE_SELECT = `SELECT g.*, w.name AS wallet_name, p.date AS source_date, p.weight_grams AS source_weight_grams,
         p.purchase_price AS source_purchase_price, p.description AS source_description
    FROM gold_transactions g
    LEFT JOIN wallets w ON w.id = g.wallet_id
    LEFT JOIN gold_transactions p ON p.id = g.source_purchase_id`;

export async function listPurchases(q: Queryable, metal: Metal = 'gold'): Promise<GoldRow[]> {
  const { rows } = await q.query<Row>(`${SELECT} WHERE g.type = 'buy' AND g.metal = $1 ORDER BY g.date DESC, g.id DESC`, [metal]);
  return mapRows<GoldRow>(rows);
}

export async function getPurchase(q: Queryable, id: number, forUpdate = false): Promise<GoldRow | null> {
  const { rows } = await q.query<Row>(`${SELECT} WHERE g.id = $1 AND g.type = 'buy' ${forUpdate ? 'FOR UPDATE OF g' : ''}`, [id]);
  return rows[0] ? mapRow<GoldRow>(rows[0]) : null;
}

export async function listSales(q: Queryable, metal: Metal = 'gold'): Promise<GoldSaleRow[]> {
  const { rows } = await q.query<Row>(`${SALE_SELECT} WHERE g.type = 'sell' AND g.metal = $1 ORDER BY g.date DESC, g.id DESC`, [metal]);
  return mapRows<GoldSaleRow>(rows);
}

export async function getSale(q: Queryable, id: number, forUpdate = false): Promise<GoldSaleRow | null> {
  const { rows } = await q.query<Row>(`${SALE_SELECT} WHERE g.id = $1 AND g.type = 'sell' ${forUpdate ? 'FOR UPDATE OF g' : ''}`, [id]);
  return rows[0] ? mapRow<GoldSaleRow>(rows[0]) : null;
}

/** Weights of a piece's sales (to check what is left of it). */
export async function salesOf(q: Queryable, purchaseId: number): Promise<{ id: number; weightGrams: GramsString; date: IsoDate }[]> {
  const { rows } = await q.query<Row>(`SELECT id, weight_grams, date FROM gold_transactions WHERE type = 'sell' AND source_purchase_id = $1`, [purchaseId]);
  return mapRows(rows);
}

/**
 * Insert a purchase or a sale. With a request id, a retry of a submission
 * already recorded inserts nothing and returns the first record's id.
 */
export async function insertOnce(q: Queryable, type: GoldTransactionType, values: Record<string, unknown>): Promise<{ id: number; type: GoldTransactionType; created: boolean }> {
  const { sql, params } = buildInsert('gold_transactions', { ...values, type });
  const { rows } = await q.query<{ id: number }>(
    values.requestId ? sql.replace(' RETURNING *', ' ON CONFLICT (user_id, request_id) WHERE request_id IS NOT NULL DO NOTHING RETURNING id') : sql,
    params,
  );
  if (rows[0]) return { id: rows[0].id, type, created: true };
  const existing = await findByRequestId(q, String(values.requestId));
  return { ...existing!, created: false };
}

export async function findByRequestId(q: Queryable, requestId: string): Promise<{ id: number; type: GoldTransactionType } | null> {
  const { rows } = await q.query<{ id: number; type: GoldTransactionType }>('SELECT id, type FROM gold_transactions WHERE request_id = $1', [requestId]);
  return rows[0] ?? null;
}

export async function updateRow(q: Queryable, id: number, values: Record<string, unknown>): Promise<void> {
  const stmt = buildUpdate('gold_transactions', id, values);
  if (stmt) await q.query(stmt.sql, stmt.params);
}

export async function deleteRow(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM gold_transactions WHERE id = $1', [id]);
}

// ---------------------------------------------------------------- weight prices

export async function listWeightPrices(q: Queryable): Promise<GoldWeightPriceItem[]> {
  const { rows } = await q.query<Row>(
    `SELECT p.*,
            (SELECT count(*)::int FROM gold_transactions g
              WHERE g.type = 'buy' AND g.metal = 'gold' AND g.karat = p.karat AND g.weight_grams = p.weight_grams) AS matched_transactions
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

/**
 * Copy the automatic prices fetched since the account last saw them (metal_prices, 0144) into its own prices: each
 * reading becomes an update in gold_price_updates (once — metal_price_id), and each day's latest reading becomes that
 * day's price in gold_pricing. Readings older than 400 days are not copied. Once per request; a no-op on a database
 * older than 0144 or when nothing new was fetched.
 */
export async function syncAutoPrices(q: Queryable): Promise<void> {
  return readMemo('syncAutoMetalPrices', async () => {
    const { rows: has } = await q.query<{ ok: boolean }>(`SELECT to_regclass('metal_prices') IS NOT NULL AS ok`);
    if (!has[0]?.ok) return;
    await q.query(
      `WITH seen AS (SELECT coalesce(max(metal_price_id), 0) AS id FROM gold_price_updates WHERE metal_price_id IS NOT NULL),
       fresh AS (SELECT m.* FROM metal_prices m, seen WHERE m.id > seen.id AND m.price_date >= current_date - 400),
       updates AS (
         INSERT INTO gold_price_updates (date, karat, buy_price_per_gram, sell_price_per_gram, cashback_per_gram, source, metal, auto_source, metal_price_id, recorded_at)
         SELECT price_date, purity, buy_per_gram, sell_per_gram, 0, 'auto', metal, source, id, fetched_at FROM fresh
         ON CONFLICT (user_id, metal_price_id) WHERE metal_price_id IS NOT NULL DO NOTHING
       )
       INSERT INTO gold_pricing (date, karat, buy_price_per_gram, sell_price_per_gram, cashback_per_gram, metal, auto_source)
       SELECT DISTINCT ON (m.metal, m.purity, m.price_date) m.price_date, m.purity, m.buy_per_gram, m.sell_per_gram, 0, m.metal, m.source
         FROM metal_prices m
        WHERE (m.metal, m.purity, m.price_date) IN (SELECT metal, purity, price_date FROM fresh)
        ORDER BY m.metal, m.purity, m.price_date, m.fetched_at DESC, m.id DESC
       ON CONFLICT (user_id, date, karat) DO UPDATE SET buy_price_per_gram = EXCLUDED.buy_price_per_gram,
         sell_price_per_gram = EXCLUDED.sell_price_per_gram, cashback_per_gram = EXCLUDED.cashback_per_gram, auto_source = EXCLUDED.auto_source
       WHERE (gold_pricing.buy_price_per_gram, gold_pricing.sell_price_per_gram, gold_pricing.cashback_per_gram, gold_pricing.auto_source)
         IS DISTINCT FROM (EXCLUDED.buy_price_per_gram, EXCLUDED.sell_price_per_gram, EXCLUDED.cashback_per_gram, EXCLUDED.auto_source)`,
    );
  });
}

/** Latest recorded price per karat (gold) or fineness (silver). */
export async function latestPrices(q: Queryable, metal: Metal = 'gold'): Promise<GoldPrice[]> {
  const { rows } = await q.query<Row>('SELECT DISTINCT ON (karat) * FROM gold_pricing WHERE metal = $1 ORDER BY karat DESC, date DESC', [metal]);
  return mapRows<GoldPrice>(rows);
}

/**
 * Save the day's price of a karat. Returns false when the day already has
 * exactly these figures (nothing written — a repeated or double-sent update
 * is not a new price).
 */
export async function upsertPrice(q: Queryable, input: GoldPriceUpsert): Promise<boolean> {
  const { rows } = await q.query(
    `INSERT INTO gold_pricing (date, karat, buy_price_per_gram, sell_price_per_gram, cashback_per_gram, metal) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (user_id, date, karat) DO UPDATE SET buy_price_per_gram = EXCLUDED.buy_price_per_gram,
       sell_price_per_gram = EXCLUDED.sell_price_per_gram, cashback_per_gram = EXCLUDED.cashback_per_gram
     WHERE (gold_pricing.buy_price_per_gram, gold_pricing.sell_price_per_gram, gold_pricing.cashback_per_gram)
       IS DISTINCT FROM (EXCLUDED.buy_price_per_gram, EXCLUDED.sell_price_per_gram, EXCLUDED.cashback_per_gram)
     RETURNING id`,
    [input.date, input.karat, input.buyPricePerGram, input.sellPricePerGram, input.cashbackPerGram, input.metal],
  );
  return rows.length > 0;
}

/** Keep the update as entered (append-only history). */
export async function insertPriceUpdate(q: Queryable, input: GoldPriceUpsert): Promise<void> {
  await q.query(
    `INSERT INTO gold_price_updates (date, karat, buy_price_per_gram, sell_price_per_gram, cashback_per_gram, source, metal) VALUES ($1, $2, $3, $4, $5, 'manual', $6)`,
    [input.date, input.karat, input.buyPricePerGram, input.sellPricePerGram, input.cashbackPerGram, input.metal],
  );
}

/** One karat's daily prices, oldest first. */
export async function priceDays(
  q: Queryable,
  metal: Metal,
  karat: MetalPurity,
): Promise<{ date: IsoDate; buyPricePerGram: MoneyString; sellPricePerGram: MoneyString; cashbackPerGram: MoneyString; savedAt: string; autoSource: string | null }[]> {
  const { rows } = await q.query<Row>(
    `SELECT date, buy_price_per_gram, sell_price_per_gram, cashback_per_gram, updated_at AS saved_at, to_jsonb(g) ->> 'auto_source' AS auto_source
       FROM gold_pricing g WHERE metal = $1 AND karat = $2 ORDER BY date`,
    [metal, karat],
  );
  return mapRows(rows);
}

/** One karat's recorded updates, by day then in the order they were made. */
export async function priceUpdates(
  q: Queryable,
  metal: Metal,
  karat: MetalPurity,
): Promise<{ date: IsoDate; recordedAt: string; buyPricePerGram: MoneyString; sellPricePerGram: MoneyString; cashbackPerGram: MoneyString; source: 'manual' | 'auto'; autoSource: string | null }[]> {
  const { rows } = await q.query<Row>(
    `SELECT date, recorded_at, buy_price_per_gram, sell_price_per_gram, cashback_per_gram, source, to_jsonb(u) ->> 'auto_source' AS auto_source
       FROM gold_price_updates u WHERE metal = $1 AND karat = $2 ORDER BY date, recorded_at, id`,
    [metal, karat],
  );
  return mapRows(rows);
}

/** Days with a recorded price, per karat of one metal. */
export async function priceDaysByKarat(q: Queryable, metal: Metal): Promise<{ karat: MetalPurity; days: number }[]> {
  const { rows } = await q.query<{ karat: MetalPurity; days: number }>('SELECT karat, count(*)::int AS days FROM gold_pricing WHERE metal = $1 GROUP BY karat', [metal]);
  return rows;
}

// ---------------------------------------------------------------- calculator table (حاسبة الذهب)

/** NUMERIC without a scale: every value comes back exactly as stored. (buy_price / sell_price are unused since 0053.) */
const CALCULATOR_SELECT = `SELECT id, karat::int AS karat, weight_grams::text AS weight_grams, commission_per_gram::text AS commission_per_gram,
         cashback_per_gram::text AS cashback_per_gram, created_at, updated_at
    FROM gold_calculator_rows`;

export type CalculatorRowRecord = GoldCalculatorRow & { id: number; createdAt: string; updatedAt: string };

/** The account's starting rows, the first time only (no-op once seeded, even if every row was deleted). */
export async function seedCalculator(q: Queryable): Promise<void> {
  await q.query('SELECT seed_gold_calculator()');
}

/** Every row (all karats), or one karat's. */
export async function listCalculatorRows(q: Queryable, karat?: GoldKarat): Promise<CalculatorRowRecord[]> {
  const { rows } = await q.query<Row>(
    `${CALCULATOR_SELECT} WHERE ($1::int IS NULL OR karat = $1) ORDER BY gold_calculator_rows.karat DESC, gold_calculator_rows.weight_grams, gold_calculator_rows.id`,
    [karat ?? null],
  );
  return mapRows<CalculatorRowRecord>(rows);
}

/** How many rows each karat has. */
export async function calculatorRowCounts(q: Queryable): Promise<{ karat: GoldKarat; rows: number }[]> {
  const { rows } = await q.query<{ karat: GoldKarat; rows: number }>('SELECT karat::int AS karat, count(*)::int AS rows FROM gold_calculator_rows GROUP BY karat');
  return rows;
}

export async function getCalculatorRow(q: Queryable, id: number): Promise<CalculatorRowRecord | null> {
  const { rows } = await q.query<Row>(`${CALCULATOR_SELECT} WHERE id = $1 FOR UPDATE`, [id]);
  return rows[0] ? mapRow<CalculatorRowRecord>(rows[0]) : null;
}

/** Another row of the same karat and weight (2.5 = 2.50), if any. */
export async function calculatorWeightTaken(q: Queryable, karat: GoldKarat, weightGrams: string, exceptId: number | null): Promise<boolean> {
  const { rows } = await q.query('SELECT 1 FROM gold_calculator_rows WHERE karat = $1 AND weight_grams = $2::numeric AND id <> COALESCE($3::int, 0)', [karat, weightGrams, exceptId]);
  return rows.length > 0;
}

export async function insertCalculatorRow(q: Queryable, r: GoldCalculatorRow & { karat: GoldKarat }): Promise<void> {
  await q.query(
    `INSERT INTO gold_calculator_rows (karat, weight_grams, commission_per_gram, cashback_per_gram) VALUES ($1, $2::numeric, $3::numeric, $4::numeric)`,
    [r.karat, r.weightGrams, r.commissionPerGram, r.cashbackPerGram],
  );
}

export async function updateCalculatorRow(q: Queryable, id: number, r: GoldCalculatorRow): Promise<void> {
  await q.query('UPDATE gold_calculator_rows SET weight_grams = $2::numeric, commission_per_gram = $3::numeric, cashback_per_gram = $4::numeric WHERE id = $1', [
    id,
    r.weightGrams,
    r.commissionPerGram,
    r.cashbackPerGram,
  ]);
}

export async function deleteCalculatorRow(q: Queryable, id: number): Promise<boolean> {
  const { rows } = await q.query('DELETE FROM gold_calculator_rows WHERE id = $1 RETURNING id', [id]);
  return rows.length > 0;
}
