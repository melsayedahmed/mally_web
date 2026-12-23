/** Zakat settings, saved calculations (snapshots) and recorded payments; and the gold prices a calculation date may use. */
import type { GoldKarat, IsoDate, MoneyString, ZakatExtraSelection, ZakatGoldPriceInput, ZakatResult, ZakatStatus } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { buildInsert, buildUpdate, mapRow, mapRows } from '../lib/rows';
import { syncAutoPrices } from './gold.repo';

type Row = Record<string, unknown>;

export interface SettingsRow {
  nisabGrams: string;
  nisabKarat: GoldKarat;
  ratePercent: string;
  returnsTenthRatePercent: string;
  certificateScenario: string;
  priceSide: string;
  nisabMode: string;
  includeGold: boolean;
  includeCertificates: boolean;
  extra: Partial<ZakatExtraSelection> | null;
  stalePriceDays: number;
  hawlStartDate: IsoDate | null;
  rulesReviewedAt: string | null;
  rulesReviewNote: string | null;
  updatedAt: string;
}

export async function getSettings(q: Queryable, forUpdate = false): Promise<SettingsRow | null> {
  const { rows } = await q.query<Row>(`SELECT * FROM zakat_settings ${forUpdate ? 'FOR UPDATE' : ''}`);
  return rows[0] ? mapRow<SettingsRow>(rows[0]) : null;
}

export async function insertSettings(q: Queryable, values: Record<string, unknown>): Promise<void> {
  const { sql, params } = buildInsert('zakat_settings', values);
  await q.query(sql, params);
}

export async function updateSettings(q: Queryable, values: Record<string, unknown>): Promise<void> {
  const entries = Object.entries(values).filter(([, v]) => v !== undefined);
  if (!entries.length) return;
  const sets = entries.map(([k], i) => `${k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)} = $${i + 1}`);
  // One row per account (row-level security scopes it).
  await q.query(`UPDATE zakat_settings SET ${sets.join(', ')}`, entries.map(([, v]) => v));
}

/** The latest recorded gold price of each karat on or before `date` (never a later one; never a silver price). */
export async function pricesOnOrBefore(q: Queryable, date: IsoDate): Promise<ZakatGoldPriceInput[]> {
  await syncAutoPrices(q);
  const { rows } = await q.query<Row>(
    `SELECT DISTINCT ON (karat) date, karat, buy_price_per_gram, sell_price_per_gram
       FROM gold_pricing WHERE metal = 'gold' AND date <= $1 ORDER BY karat, date DESC`,
    [date],
  );
  return mapRows<ZakatGoldPriceInput>(rows);
}

// ---------------------------------------------------------------- calculations

export interface CalculationRow {
  id: number;
  createdAt: string;
  date: IsoDate;
  label: string | null;
  notes: string | null;
  status: ZakatStatus;
  base: MoneyString;
  estimatedZakat: MoneyString;
  calculatedAmount: MoneyString;
  paid: MoneyString;
  result?: ZakatResult;
}

const CALC_COLUMNS = `c.id, c.created_at, c.date, c.label, c.notes, c.status, c.base, c.estimated_zakat, c.calculated_amount,
  (SELECT coalesce(sum(p.amount), 0)::numeric(14,2) FROM zakat_payments p WHERE p.calculation_id = c.id) AS paid`;

export async function listCalculations(q: Queryable): Promise<CalculationRow[]> {
  const { rows } = await q.query<Row>(`SELECT ${CALC_COLUMNS} FROM zakat_calculations c ORDER BY c.date DESC, c.id DESC`);
  return mapRows<CalculationRow>(rows);
}

export async function getCalculation(q: Queryable, id: number): Promise<CalculationRow | null> {
  const { rows } = await q.query<Row>(`SELECT ${CALC_COLUMNS}, c.result FROM zakat_calculations c WHERE c.id = $1`, [id]);
  return rows[0] ? mapRow<CalculationRow>(rows[0]) : null;
}

export async function insertCalculation(
  q: Queryable,
  v: { date: IsoDate; label: string | null; notes: string | null; result: ZakatResult },
): Promise<number> {
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO zakat_calculations (date, label, notes, status, base, estimated_zakat, calculated_amount, engine_version, result)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb) RETURNING id`,
    [v.date, v.label, v.notes, v.result.status, v.result.combinedBase, v.result.estimatedZakat, v.result.calculatedAmount, v.result.engineVersion, JSON.stringify(v.result)],
  );
  return rows[0]!.id;
}

export async function deleteCalculation(q: Queryable, id: number): Promise<boolean> {
  const { rows } = await q.query('DELETE FROM zakat_calculations WHERE id = $1 RETURNING id', [id]);
  return rows.length > 0;
}

export async function countPaymentsFor(q: Queryable, calculationId: number): Promise<number> {
  const { rows } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM zakat_payments WHERE calculation_id = $1', [calculationId]);
  return rows[0]!.n;
}

// ---------------------------------------------------------------- payments

export interface PaymentRow {
  id: number;
  createdAt: string;
  updatedAt: string;
  date: IsoDate;
  amount: MoneyString;
  notes: string | null;
  calculationId: number | null;
  calculationDate: IsoDate | null;
  expenseTransactionId: number | null;
  expenseDate: IsoDate | null;
  expenseAmount: MoneyString | null;
  expenseDescription: string | null;
  expenseCategoryName: string | null;
}

const PAYMENT_SELECT = `SELECT p.id, p.created_at, p.updated_at, p.date, p.amount, p.notes, p.calculation_id, c.date AS calculation_date,
         p.expense_transaction_id, e.date AS expense_date, e.amount AS expense_amount, e.description AS expense_description, ec.name AS expense_category_name
    FROM zakat_payments p
    LEFT JOIN zakat_calculations c ON c.id = p.calculation_id
    LEFT JOIN expense_transactions e ON e.id = p.expense_transaction_id
    LEFT JOIN expense_categories ec ON ec.id = e.category_id`;

export async function listPayments(q: Queryable): Promise<PaymentRow[]> {
  const { rows } = await q.query<Row>(`${PAYMENT_SELECT} ORDER BY p.date DESC, p.id DESC`);
  return mapRows<PaymentRow>(rows);
}

export async function getPayment(q: Queryable, id: number, forUpdate = false): Promise<PaymentRow | null> {
  const { rows } = await q.query<Row>(`${PAYMENT_SELECT} WHERE p.id = $1 ${forUpdate ? 'FOR UPDATE OF p' : ''}`, [id]);
  return rows[0] ? mapRow<PaymentRow>(rows[0]) : null;
}

export async function insertPayment(q: Queryable, values: Record<string, unknown>): Promise<number> {
  const { sql, params } = buildInsert('zakat_payments', values);
  const { rows } = await q.query<{ id: number }>(sql, params);
  return rows[0]!.id;
}

export async function updatePayment(q: Queryable, id: number, patch: Record<string, unknown>): Promise<void> {
  const u = buildUpdate('zakat_payments', id, patch);
  if (u) await q.query(u.sql, u.params);
}

export async function deletePayment(q: Queryable, id: number): Promise<boolean> {
  const { rows } = await q.query('DELETE FROM zakat_payments WHERE id = $1 RETURNING id', [id]);
  return rows.length > 0;
}

/** Another payment already linked to this expense (null when free). */
export async function paymentForExpense(q: Queryable, expenseId: number, exceptPaymentId: number | null): Promise<number | null> {
  const { rows } = await q.query<{ id: number }>('SELECT id FROM zakat_payments WHERE expense_transaction_id = $1 AND ($2::int IS NULL OR id <> $2)', [expenseId, exceptPaymentId]);
  return rows[0]?.id ?? null;
}

export async function expenseExists(q: Queryable, id: number): Promise<boolean> {
  const { rows } = await q.query('SELECT 1 FROM expense_transactions WHERE id = $1', [id]);
  return rows.length > 0;
}

export async function calculationExists(q: Queryable, id: number): Promise<boolean> {
  const { rows } = await q.query('SELECT 1 FROM zakat_calculations WHERE id = $1', [id]);
  return rows.length > 0;
}
