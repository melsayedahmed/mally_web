/**
 * Assets & properties: the user's own records (row-level security), valued by
 * their estimates. Nothing here writes a wallet, income, expense or any other
 * financial record: adding, revaluing, selling or archiving an asset only
 * changes the asset and its valuation history. A linked income source is
 * read only (the rent stays ordinary income, recorded by the user).
 *
 * The current value is always the latest estimate in the history (by date,
 * then entry order), so a back-dated estimate lands in its place.
 */
import {
  ASSET_HISTORY_YEARS,
  type AssetCreate,
  type AssetDetail,
  type AssetDetails,
  type AssetItem,
  type AssetRevalue,
  type AssetSell,
  type AssetStatus,
  type AssetUpdate,
  type AssetValuation,
  type AssetValueBasis,
  type AssetsOverview,
  type AssetsSummary,
  FinancialRuleError,
  type IsoDate,
  Money,
  type AssetPlan,
  assetFigures,
  planSummaryOf,
  summarizeAssets,
  today,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { plansFor } from './asset-plans.service';

interface AssetRow {
  id: number;
  category: AssetItem['category'];
  subtype: string;
  name: string;
  purchase_date: string | null;
  purchase_price: string | null;
  current_value: string;
  valued_on: string | null;
  value_basis: AssetValueBasis;
  ownership_percent: string;
  status: AssetStatus;
  sold_on: string | null;
  sale_price: string | null;
  include_in_net_worth: boolean;
  income_source_id: number | null;
  income_source_name: string | null;
  details: AssetDetails;
  notes: string | null;
  created_at: Date;
  updated_at: Date;
}

const SELECT = `
  SELECT a.id, a.category, a.subtype, a.name, a.purchase_date::text AS purchase_date, a.purchase_price, a.current_value,
         (SELECT max(v.valued_on)::text FROM asset_valuations v WHERE v.asset_id = a.id) AS valued_on,
         a.value_basis, a.ownership_percent, a.status, a.sold_on::text AS sold_on, a.sale_price, a.include_in_net_worth,
         a.income_source_id, s.name AS income_source_name, a.details, a.notes, a.created_at, a.updated_at
    FROM assets a LEFT JOIN income_sources s ON s.id = a.income_source_id`;

const money = (v: string | null) => (v === null ? null : Money.of(v).toString());
const percent = (v: string) => Money.of(v).toString();

function toItem(r: AssetRow, duplicateOf: number | null = null, plan: AssetPlan | null = null): AssetItem {
  const base = {
    currentValue: Money.of(r.current_value).toString(),
    purchasePrice: money(r.purchase_price),
    ownershipPercent: percent(r.ownership_percent),
    valueBasis: r.value_basis,
    status: r.status,
    salePrice: money(r.sale_price),
  };
  return {
    id: r.id,
    category: r.category,
    subtype: r.subtype,
    name: r.name,
    purchaseDate: r.purchase_date,
    valuedOn: r.valued_on,
    soldOn: r.sold_on,
    includeInNetWorth: r.include_in_net_worth,
    incomeSourceId: r.income_source_id,
    incomeSourceName: r.income_source_name,
    details: r.details ?? {},
    notes: r.notes,
    duplicateOf,
    plan: plan ? planSummaryOf(plan) : null,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
    ...base,
    ...assetFigures(base),
  };
}

/** An owned asset with the same category and name as an earlier owned one: possibly entered twice. */
function duplicates(rows: AssetRow[]): Map<number, number> {
  const first = new Map<string, number>();
  const out = new Map<number, number>();
  for (const r of [...rows].sort((a, b) => a.id - b.id)) {
    if (r.status !== 'owned') continue;
    const key = `${r.category}|${r.name.trim().toLowerCase().replace(/\s+/g, ' ')}`;
    const seen = first.get(key);
    if (seen === undefined) first.set(key, r.id);
    else out.set(r.id, seen);
  }
  return out;
}

async function row(q: Queryable, id: number, lock = false): Promise<AssetRow> {
  if (lock) await q.query('SELECT id FROM assets WHERE id = $1 FOR UPDATE', [id]);
  const { rows } = await q.query<AssetRow>(`${SELECT} WHERE a.id = $1`, [id]);
  if (!rows[0]) throw new NotFoundError('الأصل غير موجود');
  return rows[0];
}

const notFuture = (date: IsoDate | null, field: string, todayDate: IsoDate) => {
  if (date && date > todayDate) throw new FinancialRuleError('INVALID_INPUT', 'لا يمكن أن يكون التاريخ في المستقبل', { field });
};

async function assertIncomeSource(q: Queryable, id: number | null): Promise<void> {
  if (id === null) return;
  const { rows } = await q.query('SELECT 1 FROM income_sources WHERE id = $1', [id]);
  if (!rows[0]) throw new FinancialRuleError('INVALID_INPUT', 'مصدر الدخل غير موجود', { field: 'incomeSourceId' });
}

// ---------------------------------------------------------------- reading

/**
 * The value at the end of each of the last five calendar years (this year: today), oldest first —
 * the same assets and the same share as net worth (owned or sold, not archived, counted in net
 * worth), each at its latest estimate recorded on or before that day. No estimate by then is
 * never today's value carried back: such an asset is counted as missing for that year (bought
 * after that day, or sold by then, it simply wasn't held). A year with nothing valued but
 * something missing has no value (null): its history is unknown, not zero.
 */
async function history(q: Queryable, rows: AssetRow[], todayDate: IsoDate): Promise<AssetsSummary['history']> {
  const eligible = rows.filter((r) => r.status !== 'archived' && r.include_in_net_worth);
  const { rows: vals } = eligible.length
    ? await q.query<{ asset_id: number; valued_on: string; new_value: string }>(
        'SELECT asset_id, valued_on::text AS valued_on, new_value FROM asset_valuations WHERE asset_id = ANY ($1) ORDER BY valued_on, id',
        [eligible.map((r) => r.id)],
      )
    : { rows: [] };
  const thisYear = Number(todayDate.slice(0, 4));
  return Array.from({ length: ASSET_HISTORY_YEARS }, (_, i) => {
    const year = thisYear - (ASSET_HISTORY_YEARS - 1) + i;
    const asOf = year === thisYear ? todayDate : `${year}-12-31`;
    let total = Money.of(0);
    let valued = 0;
    let missing = 0;
    for (const r of eligible) {
      if ((r.sold_on && r.sold_on <= asOf) || (r.purchase_date && r.purchase_date > asOf)) continue;
      const latest = vals.filter((v) => v.asset_id === r.id && v.valued_on <= asOf).at(-1);
      if (!latest) {
        missing++;
        continue;
      }
      valued++;
      total = total.plus(assetFigures({ currentValue: latest.new_value, purchasePrice: null, ownershipPercent: r.ownership_percent, valueBasis: r.value_basis, status: 'owned', salePrice: null }).attributableValue);
    }
    return { year, asOf, value: valued === 0 && missing > 0 ? null : total.toString(), valued, missing };
  });
}

export async function overview(q: Queryable, todayDate: IsoDate = today()): Promise<AssetsOverview> {
  const { rows } = await q.query<AssetRow>(`${SELECT} ORDER BY (a.status = 'owned') DESC, a.category, a.id`);
  const dup = duplicates(rows);
  const plans = await plansFor(q, rows.map((r) => ({ id: r.id, details: r.details ?? {} })), todayDate);
  const assets = rows.map((r) => toItem(r, dup.get(r.id) ?? null, plans.get(r.id) ?? null));
  return { assets, summary: summarizeAssets(assets, await history(q, rows, todayDate)) };
}

/** The dashboard's figures (same rule as the assets page). */
export async function summary(q: Queryable, todayDate: IsoDate = today()): Promise<AssetsSummary> {
  return (await overview(q, todayDate)).summary;
}

export async function getAsset(q: Queryable, id: number, todayDate: IsoDate = today()): Promise<AssetDetail> {
  const r = await row(q, id);
  const { rows: all } = await q.query<AssetRow>(`${SELECT} WHERE a.category = $1`, [r.category]);
  const { rows: vals } = await q.query<{ id: number; valued_on: string; previous_value: string | null; new_value: string; note: string | null; created_at: Date }>(
    'SELECT id, valued_on::text AS valued_on, previous_value, new_value, note, created_at FROM asset_valuations WHERE asset_id = $1 ORDER BY valued_on DESC, id DESC',
    [id],
  );
  const valuations: AssetValuation[] = vals.map((v) => ({ id: v.id, valuedOn: v.valued_on, previousValue: money(v.previous_value), newValue: Money.of(v.new_value).toString(), note: v.note, createdAt: new Date(v.created_at).toISOString() }));
  let rental: AssetDetail['rental'] = null;
  if (r.income_source_id !== null) {
    const yearAgo = new Date(Date.UTC(Number(todayDate.slice(0, 4)) - 1, Number(todayDate.slice(5, 7)) - 1, Number(todayDate.slice(8, 10)))).toISOString().slice(0, 10);
    const { rows: rent } = await q.query<{ total: string | null; recent: string | null; n: number }>(
      `SELECT sum(amount) AS total, sum(amount) FILTER (WHERE date > $2) AS recent, count(*)::int AS n FROM income_transactions WHERE income_source_id = $1`,
      [r.income_source_id, yearAgo],
    );
    rental = {
      incomeSourceId: r.income_source_id,
      incomeSourceName: r.income_source_name ?? '',
      total: Money.of(rent[0]?.total ?? 0).toString(),
      last12Months: Money.of(rent[0]?.recent ?? 0).toString(),
      count: rent[0]?.n ?? 0,
    };
  }
  const plan = (await plansFor(q, [{ id: r.id, details: r.details ?? {} }], todayDate)).get(r.id) ?? null;
  return { asset: toItem(r, duplicates(all).get(r.id) ?? null, plan), valuations, rental };
}

// ---------------------------------------------------------------- writing

export function createAsset(db: Database, input: AssetCreate, todayDate: IsoDate = today()): Promise<AssetDetail> {
  return db.transaction(async (tx) => {
    const valuedOn = input.valuedOn ?? todayDate;
    notFuture(input.purchaseDate, 'purchaseDate', todayDate);
    notFuture(valuedOn, 'valuedOn', todayDate);
    await assertIncomeSource(tx, input.incomeSourceId);
    const { rows } = await tx.query<{ id: number }>(
      `INSERT INTO assets (category, subtype, name, purchase_date, purchase_price, current_value, value_basis, ownership_percent, include_in_net_worth, income_source_id, details, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12) RETURNING id`,
      [input.category, input.subtype, input.name, input.purchaseDate, input.purchasePrice, input.currentValue, input.valueBasis, input.ownershipPercent, input.includeInNetWorth, input.incomeSourceId, JSON.stringify(input.details), input.notes],
    );
    const id = rows[0]!.id;
    await tx.query('INSERT INTO asset_valuations (asset_id, valued_on, previous_value, new_value, note) VALUES ($1, $2, NULL, $3, NULL)', [id, valuedOn, input.currentValue]);
    return getAsset(tx, id, todayDate);
  });
}

export function updateAsset(db: Database, id: number, input: AssetUpdate, todayDate: IsoDate = today()): Promise<AssetDetail> {
  return db.transaction(async (tx) => {
    await row(tx, id, true);
    notFuture(input.purchaseDate, 'purchaseDate', todayDate);
    await assertIncomeSource(tx, input.incomeSourceId);
    await tx.query(
      `UPDATE assets SET category = $2, subtype = $3, name = $4, purchase_date = $5, purchase_price = $6, value_basis = $7, ownership_percent = $8,
              include_in_net_worth = $9, income_source_id = $10, details = $11::jsonb, notes = $12
        WHERE id = $1`,
      [id, input.category, input.subtype, input.name, input.purchaseDate, input.purchasePrice, input.valueBasis, input.ownershipPercent, input.includeInNetWorth, input.incomeSourceId, JSON.stringify(input.details), input.notes],
    );
    return getAsset(tx, id, todayDate);
  });
}

/** A new estimate: added to the history; the current value becomes the latest one. */
export function revalueAsset(db: Database, id: number, input: AssetRevalue, todayDate: IsoDate = today()): Promise<AssetDetail> {
  return db.transaction(async (tx) => {
    const r = await row(tx, id, true);
    if (r.status !== 'owned') throw new FinancialRuleError('INVALID_STATE', 'لا يمكن تقييم أصل مُباع أو مؤرشف — استعده أولاً');
    notFuture(input.valuedOn, 'valuedOn', todayDate);
    const { rows: before } = await tx.query<{ new_value: string }>(
      'SELECT new_value FROM asset_valuations WHERE asset_id = $1 AND valued_on <= $2 ORDER BY valued_on DESC, id DESC LIMIT 1',
      [id, input.valuedOn],
    );
    await tx.query('INSERT INTO asset_valuations (asset_id, valued_on, previous_value, new_value, note) VALUES ($1, $2, $3, $4, $5)', [id, input.valuedOn, before[0]?.new_value ?? null, input.value, input.note]);
    await tx.query('UPDATE assets SET current_value = (SELECT new_value FROM asset_valuations WHERE asset_id = $1 ORDER BY valued_on DESC, id DESC LIMIT 1) WHERE id = $1', [id]);
    return getAsset(tx, id, todayDate);
  });
}

/** Sold: leaves current holdings and net worth; its history stays. No transaction is created. */
export function sellAsset(db: Database, id: number, input: AssetSell, todayDate: IsoDate = today()): Promise<AssetDetail> {
  return db.transaction(async (tx) => {
    const r = await row(tx, id, true);
    if (r.status !== 'owned') throw new FinancialRuleError('INVALID_STATE', 'يمكن بيع أصل مملوك فقط');
    notFuture(input.soldOn, 'soldOn', todayDate);
    if (r.purchase_date && input.soldOn < r.purchase_date) throw new FinancialRuleError('INVALID_INPUT', 'تاريخ البيع قبل تاريخ الشراء', { field: 'soldOn' });
    await tx.query(`UPDATE assets SET status = 'sold', sold_on = $2, sale_price = $3 WHERE id = $1`, [id, input.soldOn, input.salePrice]);
    return getAsset(tx, id, todayDate);
  });
}

/** Undo a sale recorded by mistake: owned again, as before. */
export function unsellAsset(db: Database, id: number, todayDate: IsoDate = today()): Promise<AssetDetail> {
  return db.transaction(async (tx) => {
    const r = await row(tx, id, true);
    if (r.status !== 'sold') throw new FinancialRuleError('INVALID_STATE', 'الأصل ليس مُباعاً');
    await tx.query(`UPDATE assets SET status = 'owned', sold_on = NULL, sale_price = NULL WHERE id = $1`, [id]);
    return getAsset(tx, id, todayDate);
  });
}

/** Archive (out of holdings and net worth, history kept) or bring back from the archive. */
export function setAssetStatus(db: Database, id: number, status: 'owned' | 'archived', todayDate: IsoDate = today()): Promise<AssetDetail> {
  return db.transaction(async (tx) => {
    const r = await row(tx, id, true);
    if (status === 'archived' && r.status !== 'owned') throw new FinancialRuleError('INVALID_STATE', r.status === 'sold' ? 'الأصل مُباع بالفعل ولا يُحتسب' : 'الأصل مؤرشف بالفعل');
    if (status === 'owned' && r.status !== 'archived') throw new FinancialRuleError('INVALID_STATE', 'الأصل ليس مؤرشفاً');
    await tx.query('UPDATE assets SET status = $2 WHERE id = $1', [id, status]);
    return getAsset(tx, id, todayDate);
  });
}

