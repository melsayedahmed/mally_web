/** Associations and their recorded installment payments (each linked to an expense). */
import type { Association, AssociationPayment, AssociationPaymentItem, AssociationPayout, AssociationPayoutItem, AssociationStatus } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { buildUpdate, mapRow, mapRows } from '../lib/rows';

type Row = Record<string, unknown>;

/** share_amount is NULL on associations created before shares existed (read as installment ÷ shares). */
export type AssociationRow = Omit<Association, 'shareAmount'> & {
  shareAmount: string | null;
  recordedPaymentsCount: number;
  receivedAmount: string;
  defaultWalletName: string | null;
};

const SELECT = `
  SELECT a.*, w.name AS default_wallet_name,
         (SELECT count(*)::int FROM association_payments p WHERE p.association_id = a.id) AS recorded_payments_count,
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

export async function getAssociation(q: Queryable, id: number, forUpdate = false): Promise<AssociationRow | null> {
  const { rows } = await q.query<Row>(`${SELECT} WHERE a.id = $1 ${forUpdate ? 'FOR UPDATE OF a' : ''}`, [id]);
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

/** Delete an association with its payments and the expenses they created (reverses every wallet effect). */
export async function deleteAssociation(q: Queryable, id: number): Promise<void> {
  const { rows } = await q.query<{ expense_transaction_id: number }>(
    'DELETE FROM association_payments WHERE association_id = $1 RETURNING expense_transaction_id',
    [id],
  );
  if (rows.length) {
    await q.query('DELETE FROM expense_transactions WHERE id = ANY($1::int[])', [rows.map((r) => r.expense_transaction_id)]);
  }
  await q.query('DELETE FROM associations WHERE id = $1', [id]);
}

// ---------------------------------------------------------------- payments

export async function listPayments(q: Queryable, associationId: number): Promise<Omit<AssociationPaymentItem, 'dueDate'>[]> {
  const { rows } = await q.query<Row>(
    `SELECT p.*, w.name AS wallet_name
       FROM association_payments p JOIN wallets w ON w.id = p.wallet_id
      WHERE p.association_id = $1
      ORDER BY p.installment_number`,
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

export async function insertPayment(
  q: Queryable,
  values: Omit<AssociationPayment, 'id' | 'createdAt' | 'updatedAt'>,
): Promise<void> {
  await q.query(
    `INSERT INTO association_payments (association_id, installment_number, date, amount, wallet_id, expense_transaction_id, notes)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [values.associationId, values.installmentNumber, values.date, values.amount, values.walletId, values.expenseTransactionId, values.notes],
  );
}

/** Keep a payment and its expense in sync (date / wallet / notes). */
export async function updatePaymentAndExpense(
  q: Queryable,
  payment: AssociationPayment,
  patch: { date?: string; walletId?: number; notes?: string | null },
): Promise<void> {
  const values = { date: patch.date, walletId: patch.walletId, notes: patch.notes };
  const p = buildUpdate('association_payments', payment.id, values);
  if (p) await q.query(p.sql, p.params);
  const e = buildUpdate('expense_transactions', payment.expenseTransactionId, values);
  if (e) await q.query(e.sql, e.params);
}

export async function deletePaymentAndExpense(q: Queryable, payment: AssociationPayment): Promise<void> {
  await q.query('DELETE FROM association_payments WHERE id = $1', [payment.id]);
  await q.query('DELETE FROM expense_transactions WHERE id = $1', [payment.expenseTransactionId]);
}

/**
 * Re-number recorded payments to follow the installments paid before tracking:
 * prior + 1, prior + 2, … Two passes (via a temporary +1000 offset, beyond the
 * 120-installment maximum) keep clear of the (association, number) unique key.
 */
export async function renumberPayments(q: Queryable, associationId: number, priorPaidCount: number): Promise<void> {
  await q.query('UPDATE association_payments SET installment_number = installment_number + 1000 WHERE association_id = $1', [
    associationId,
  ]);
  await q.query(
    `UPDATE association_payments p SET installment_number = n.rn + $2
       FROM (SELECT id, row_number() OVER (ORDER BY installment_number, id) AS rn
               FROM association_payments WHERE association_id = $1) n
      WHERE p.id = n.id`,
    [associationId, priorPaidCount],
  );
}

export async function earliestPaymentDate(q: Queryable, associationId: number): Promise<string | null> {
  const { rows } = await q.query<{ d: string | null }>('SELECT min(date) AS d FROM association_payments WHERE association_id = $1', [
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
  await q.query('INSERT INTO association_payouts (association_id, date, amount, wallet_id, notes) VALUES ($1, $2, $3, $4, $5)', [
    values.associationId,
    values.date,
    values.amount,
    values.walletId,
    values.notes,
  ]);
}

export async function deletePayout(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM association_payouts WHERE id = $1', [id]);
}

export async function earliestPayoutDate(q: Queryable, associationId: number): Promise<string | null> {
  const { rows } = await q.query<{ d: string | null }>('SELECT min(date) AS d FROM association_payouts WHERE association_id = $1', [associationId]);
  return rows[0]?.d ?? null;
}
