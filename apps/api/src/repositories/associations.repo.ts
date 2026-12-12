/**
 * Associations and their recorded installment payments (each linked to an
 * expense). An installment may take several payments; it is paid once they
 * add up to the installment amount (at most the next one is partly paid).
 * A reversed payment stays in the table for the history but counts nowhere:
 * every total below reads active payments only (reversed_at IS NULL).
 */
import type { Association, AssociationPayment, AssociationPaymentItem, AssociationPayout, AssociationPayoutItem, AssociationStatus, TransferFeeRule } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { buildUpdate, mapRow, mapRows } from '../lib/rows';

type Row = Record<string, unknown>;

/** share_amount is NULL on associations created before shares existed (read as installment ÷ shares). */
export type AssociationRow = Omit<Association, 'shareAmount'> & {
  shareAmount: string | null;
  /** Payment rows (transactions). */
  recordedPaymentsCount: number;
  /** Installments with at least one payment. */
  recordedInstallmentsCount: number;
  /** Installments whose payments reach the installment amount. */
  paidInstallmentsCount: number;
  /** Paid towards an installment not yet fully paid ("0.00" when none). */
  openInstallmentPaid: string;
  receivedAmount: string;
  defaultWalletName: string | null;
};

/** Installments of association \`a\` whose recorded payments reach the installment amount (SQL, shared with reminders). */
export const PAID_INSTALLMENTS_SQL = `(SELECT count(*)::int FROM (SELECT 1 FROM association_payments p WHERE p.association_id = a.id AND p.reversed_at IS NULL
    GROUP BY p.installment_number HAVING sum(p.amount) >= a.installment_amount) paid_installments)`;

const SELECT = `
  SELECT a.*, w.name AS default_wallet_name,
         (SELECT count(*)::int FROM association_payments p WHERE p.association_id = a.id AND p.reversed_at IS NULL) AS recorded_payments_count,
         (SELECT count(DISTINCT p.installment_number)::int FROM association_payments p WHERE p.association_id = a.id AND p.reversed_at IS NULL) AS recorded_installments_count,
         ${PAID_INSTALLMENTS_SQL} AS paid_installments_count,
         COALESCE((SELECT sum(p.amount) FROM association_payments p WHERE p.association_id = a.id AND p.reversed_at IS NULL
                    GROUP BY p.installment_number HAVING sum(p.amount) < a.installment_amount
                    ORDER BY p.installment_number DESC LIMIT 1), 0)::numeric(20,2) AS open_installment_paid,
         (SELECT COALESCE(sum(o.amount), 0)::numeric(20,2) FROM association_payouts o WHERE o.association_id = a.id) AS received_amount
    FROM associations a
    LEFT JOIN wallets w ON w.id = a.default_wallet_id`;

export async function listAssociations(q: Queryable, status?: AssociationStatus): Promise<AssociationRow[]> {
  const { rows } = await q.query<Row>(
    `${SELECT} WHERE ($1::text IS NULL OR a.status = $1) ORDER BY a.status, a.start_date DESC, a.id DESC`,
    [status ?? null],
  );
  return mapRows<AssociationRow>(rows);
}

/**
 * forUpdate locks the association row first, then reads it in a new
 * statement: under READ COMMITTED that read sees every payment committed by a
 * transaction that held the lock before (one SELECT … FOR UPDATE would wait
 * for the lock but compute its payment totals from the older snapshot).
 */
export async function getAssociation(q: Queryable, id: number, forUpdate = false): Promise<AssociationRow | null> {
  if (forUpdate && !(await q.query('SELECT id FROM associations WHERE id = $1 FOR UPDATE', [id])).rows.length) return null;
  const { rows } = await q.query<Row>(`${SELECT} WHERE a.id = $1`, [id]);
  return rows[0] ? mapRow<AssociationRow>(rows[0]) : null;
}

export async function insertAssociation(q: Queryable, values: Record<string, unknown>): Promise<number> {
  const entries = Object.entries(values).filter(([, v]) => v !== undefined);
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO associations (${entries.map(([k]) => k).join(', ')})
     VALUES (${entries.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
    entries.map(([, v]) => v),
  );
  return rows[0]!.id;
}

export async function updateAssociation(q: Queryable, id: number, values: Record<string, unknown>): Promise<void> {
  const stmt = buildUpdate('associations', id, values);
  if (stmt) await q.query(stmt.sql, stmt.params);
}

/** The expenses an association's active installment payments created (a reversed payment's expense is already gone). */
export async function paymentExpenseIds(q: Queryable, id: number): Promise<number[]> {
  const { rows } = await q.query<{ id: number }>(
    'SELECT expense_transaction_id AS id FROM association_payments WHERE association_id = $1 AND expense_transaction_id IS NOT NULL',
    [id],
  );
  return rows.map((r) => r.id);
}

/** Delete an association with its payments and the expenses they created (reverses every wallet effect). */
export async function deleteAssociation(q: Queryable, id: number): Promise<void> {
  const { rows } = await q.query<{ expense_transaction_id: number | null }>(
    'DELETE FROM association_payments WHERE association_id = $1 RETURNING expense_transaction_id',
    [id],
  );
  const expenseIds = rows.flatMap((r) => (r.expense_transaction_id === null ? [] : [r.expense_transaction_id]));
  if (expenseIds.length) await q.query('DELETE FROM expense_transactions WHERE id = ANY($1::int[])', [expenseIds]);
  // Collections booked as income leave with their income records.
  const payouts = await q.query<{ income_transaction_id: number | null }>('DELETE FROM association_payouts WHERE association_id = $1 RETURNING income_transaction_id', [id]);
  const incomeIds = payouts.rows.flatMap((r) => (r.income_transaction_id === null ? [] : [r.income_transaction_id]));
  if (incomeIds.length) await q.query('DELETE FROM income_transactions WHERE id = ANY($1::int[])', [incomeIds]);
  await q.query('DELETE FROM associations WHERE id = $1', [id]);
}

// ---------------------------------------------------------------- payments

export async function listPayments(q: Queryable, associationId: number): Promise<Omit<AssociationPaymentItem, 'dueDate'>[]> {
  const { rows } = await q.query<Row>(
    `SELECT p.*, w.name AS wallet_name, COALESCE(e.apply_fee, false) AS apply_fee, COALESCE(e.fee_amount, 0::numeric(14,2)) AS fee_amount,
            e.instrument_id, i.name AS instrument_name
       FROM association_payments p JOIN wallets w ON w.id = p.wallet_id
       LEFT JOIN expense_transactions e ON e.id = p.expense_transaction_id
       LEFT JOIN payment_instruments i ON i.id = e.instrument_id
      WHERE p.association_id = $1
      ORDER BY p.installment_number, p.id`,
    [associationId],
  );
  return mapRows(rows);
}

export async function getPayment(q: Queryable, associationId: number, id: number): Promise<AssociationPayment | null> {
  const { rows } = await q.query<Row>('SELECT * FROM association_payments WHERE id = $1 AND association_id = $2 FOR UPDATE', [
    id,
    associationId,
  ]);
  return rows[0] ? mapRow<AssociationPayment>(rows[0]) : null;
}

/** A new payment is always active, with the expense it created. */
type NewPayment = Pick<AssociationPayment, 'associationId' | 'installmentNumber' | 'date' | 'amount' | 'walletId' | 'notes'> & { expenseTransactionId: number; requestId?: string | null };

export async function insertPayment(
  q: Queryable,
  values: NewPayment,
): Promise<void> {
  await q.query(
    `INSERT INTO association_payments (association_id, installment_number, date, amount, wallet_id, expense_transaction_id, notes, request_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [values.associationId, values.installmentNumber, values.date, values.amount, values.walletId, values.expenseTransactionId, values.notes, values.requestId ?? null],
  );
}

/** Keep a payment and its expense in sync (date / wallet / notes); the payment method is on the expense only. */
export async function updatePaymentAndExpense(
  q: Queryable,
  payment: AssociationPayment,
  patch: { date?: string; walletId?: number; notes?: string | null; instrumentId?: number | null },
): Promise<void> {
  const values = { date: patch.date, walletId: patch.walletId, notes: patch.notes };
  const p = buildUpdate('association_payments', payment.id, values);
  if (p) await q.query(p.sql, p.params);
  const e = payment.expenseTransactionId === null ? null : buildUpdate('expense_transactions', payment.expenseTransactionId, { ...values, instrumentId: patch.instrumentId });
  if (e) await q.query(e.sql, e.params);
}

/** The most recent active payment (the only one that can be removed: installments are paid in order). */
export async function latestPaymentId(q: Queryable, associationId: number): Promise<number | null> {
  const { rows } = await q.query<{ id: number }>(
    'SELECT id FROM association_payments WHERE association_id = $1 AND reversed_at IS NULL ORDER BY installment_number DESC, id DESC LIMIT 1',
    [associationId],
  );
  return rows[0]?.id ?? null;
}

/** The installment the most recent active payments belong to (only its payments can be reversed). */
export async function latestActiveInstallment(q: Queryable, associationId: number): Promise<number | null> {
  const { rows } = await q.query<{ n: number | null }>(
    'SELECT max(installment_number)::int AS n FROM association_payments WHERE association_id = $1 AND reversed_at IS NULL',
    [associationId],
  );
  return rows[0]?.n ?? null;
}

export async function deletePaymentAndExpense(q: Queryable, payment: AssociationPayment): Promise<void> {
  await q.query('DELETE FROM association_payments WHERE id = $1', [payment.id]);
  if (payment.expenseTransactionId !== null) await q.query('DELETE FROM expense_transactions WHERE id = $1', [payment.expenseTransactionId]);
}

/** The fee recorded on a payment's expense, and its fee row (an edit keeps it unless the wallet or the choice changes). */
export async function getPaymentFee(
  q: Queryable,
  expenseId: number,
): Promise<{ applyFee: boolean; feeAmount: string; feeRule: TransferFeeRule | null; feeExpenseId: number | null; instrumentId: number | null }> {
  const { rows } = await q.query<Row>(
    `SELECT e.apply_fee, e.fee_amount, e.fee_rule, f.id AS fee_expense_id, e.instrument_id
       FROM expense_transactions e LEFT JOIN expense_transactions f ON f.fee_for_expense_id = e.id
      WHERE e.id = $1 FOR UPDATE OF e`,
    [expenseId],
  );
  return rows[0] ? mapRow(rows[0]) : { applyFee: false, feeAmount: '0.00', feeRule: null, feeExpenseId: null, instrumentId: null };
}

/** Record the fee worked out for a payment's expense (its fee row is synced by the caller). */
export async function setPaymentFee(q: Queryable, expenseId: number, fee: { applyFee: boolean; amount: string; rule: TransferFeeRule | null }): Promise<void> {
  await q.query('UPDATE expense_transactions SET apply_fee = $2, fee_amount = $3, fee_rule = $4 WHERE id = $1', [
    expenseId,
    fee.applyFee,
    fee.amount,
    fee.rule === null ? null : JSON.stringify(fee.rule),
  ]);
}

/** The linked expense as it stands now (checked against the payment before a reversal). */
export async function getPaymentExpense(q: Queryable, expenseId: number): Promise<{ id: number; amount: string; walletId: number } | null> {
  const { rows } = await q.query<Row>('SELECT id, amount, wallet_id FROM expense_transactions WHERE id = $1 FOR UPDATE', [expenseId]);
  return rows[0] ? mapRow(rows[0]) : null;
}

/**
 * Reverse one payment: the row stays (marked, with the reason and the id of
 * its expense) and the expense leaves the ledger — the audit trigger keeps
 * its copy. Returns false when the payment was already reversed (a
 * concurrent request got there first), in which case nothing changes.
 */
export async function reversePayment(q: Queryable, payment: AssociationPayment, reason: string | null): Promise<boolean> {
  const { rows } = await q.query(
    `UPDATE association_payments
        SET reversed_at = now(), reversal_reason = $2, reversed_expense_id = expense_transaction_id, expense_transaction_id = NULL
      WHERE id = $1 AND reversed_at IS NULL AND expense_transaction_id = $3
      RETURNING id`,
    [payment.id, reason, payment.expenseTransactionId],
  );
  if (!rows.length) return false;
  await q.query('DELETE FROM expense_transactions WHERE id = $1', [payment.expenseTransactionId]);
  return true;
}

/**
 * Re-number recorded installments to follow the installments paid before
 * tracking: prior + 1, prior + 2, … (the payments of one installment keep
 * sharing its number). Two passes, via a temporary +1000 offset beyond the
 * 120-installment maximum, so installments never mix while moving.
 */
export async function renumberPayments(q: Queryable, associationId: number, priorPaidCount: number): Promise<void> {
  await q.query('UPDATE association_payments SET installment_number = installment_number + 1000 WHERE association_id = $1', [
    associationId,
  ]);
  await q.query(
    `UPDATE association_payments p SET installment_number = n.rn + $2
       FROM (SELECT id, dense_rank() OVER (ORDER BY installment_number) AS rn
               FROM association_payments WHERE association_id = $1) n
      WHERE p.id = n.id`,
    [associationId, priorPaidCount],
  );
}

export async function earliestPaymentDate(q: Queryable, associationId: number): Promise<string | null> {
  const { rows } = await q.query<{ d: string | null }>('SELECT min(date) AS d FROM association_payments WHERE association_id = $1 AND reversed_at IS NULL', [
    associationId,
  ]);
  return rows[0]?.d ?? null;
}

export async function setStatus(q: Queryable, id: number, status: AssociationStatus): Promise<void> {
  await q.query('UPDATE associations SET status = $1 WHERE id = $2 AND status <> $1', [status, id]);
}

// ---------------------------------------------------------------- payouts (استلام الجمعية)

export async function listPayouts(q: Queryable, associationId: number): Promise<AssociationPayoutItem[]> {
  const { rows } = await q.query<Row>(
    `SELECT o.*, w.name AS wallet_name
       FROM association_payouts o JOIN wallets w ON w.id = o.wallet_id
      WHERE o.association_id = $1
      ORDER BY o.date, o.id`,
    [associationId],
  );
  return mapRows(rows);
}

export async function getPayout(q: Queryable, associationId: number, id: number): Promise<AssociationPayout | null> {
  const { rows } = await q.query<Row>('SELECT * FROM association_payouts WHERE id = $1 AND association_id = $2 FOR UPDATE', [id, associationId]);
  return rows[0] ? mapRow<AssociationPayout>(rows[0]) : null;
}

export async function insertPayout(q: Queryable, values: Omit<AssociationPayout, 'id' | 'createdAt' | 'updatedAt'>): Promise<void> {
  await q.query(
    'INSERT INTO association_payouts (association_id, turn_id, date, amount, wallet_id, notes, income_transaction_id, request_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
    [values.associationId, values.turnId, values.date, values.amount, values.walletId, values.notes, values.incomeTransactionId, values.requestId],
  );
}

/** A collection already recorded with this idempotency key (a retry), on any association. */
export async function findPayoutByRequest(q: Queryable, requestId: string): Promise<AssociationPayout | null> {
  const { rows } = await q.query<Row>('SELECT * FROM association_payouts WHERE request_id = $1', [requestId]);
  return rows[0] ? mapRow<AssociationPayout>(rows[0]) : null;
}

export async function deletePayout(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM association_payouts WHERE id = $1', [id]);
}

// ---------------------------------------------------------------- collection turns (أدوار الاستلام)

export interface TurnRow {
  id: number;
  associationId: number;
  turnNumber: number;
  periodNumber: number;
  /** "1" or "0.5" */
  weight: string;
  /** Σ payouts recorded for this turn. */
  linkedReceived: string;
}

/** The turns of these associations, in share order, with what was collected for each. */
export async function listTurns(q: Queryable, associationIds: number[]): Promise<TurnRow[]> {
  if (!associationIds.length) return [];
  const { rows } = await q.query<Row>(
    `SELECT t.id, t.association_id, t.turn_number, t.period_number, t.weight::float8::text AS weight,
            (SELECT COALESCE(sum(o.amount), 0)::numeric(20,2) FROM association_payouts o WHERE o.turn_id = t.id) AS linked_received
       FROM association_turns t
      WHERE t.association_id = ANY($1::int[])
      ORDER BY t.association_id, t.turn_number`,
    [associationIds],
  );
  return mapRows<TurnRow>(rows);
}

/** Replace an association's turns: one row per share, in share order (weights "1" / "0.5"). */
export async function replaceTurns(q: Queryable, associationId: number, periods: number[], weights: string[]): Promise<void> {
  await q.query('DELETE FROM association_turns WHERE association_id = $1', [associationId]);
  for (const [i, period] of periods.entries()) {
    await q.query('INSERT INTO association_turns (association_id, turn_number, period_number, weight) VALUES ($1, $2, $3, $4)', [
      associationId,
      i + 1,
      period,
      weights[i],
    ]);
  }
}

export async function earliestPayoutDate(q: Queryable, associationId: number): Promise<string | null> {
  const { rows } = await q.query<{ d: string | null }>('SELECT min(date) AS d FROM association_payouts WHERE association_id = $1', [associationId]);
  return rows[0]?.d ?? null;
}
