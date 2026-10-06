/** Bank certificates and their return records (one per payout). */
import type { BankCertificate, CertificateReturn } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { buildUpdate, mapRow, mapRows } from '../lib/rows';

type Row = Record<string, unknown>;

export type CertificateRow = BankCertificate & {
  walletName: string | null;
  redemptionWalletName: string | null;
};

export type ReturnRow = CertificateReturn & { walletName: string | null };

const SELECT = `
  SELECT c.id, c.certificate_number, c.bank_name, c.principal, c.annual_rate_percent, c.maturity_date,
         c.duration_years, c.payout_frequency, c.start_date, c.wallet_id, c.redeemed_date, c.redemption_wallet_id, c.notes,
         c.created_at, c.updated_at, w.name AS wallet_name, rw.name AS redemption_wallet_name
    FROM bank_certificates c
    LEFT JOIN wallets w ON w.id = c.wallet_id
    LEFT JOIN wallets rw ON rw.id = c.redemption_wallet_id`;

export async function listCertificates(q: Queryable): Promise<CertificateRow[]> {
  const { rows } = await q.query<Row>(`${SELECT} ORDER BY c.maturity_date, c.id`);
  return mapRows<CertificateRow>(rows);
}

export async function getCertificate(q: Queryable, id: number, forUpdate = false): Promise<CertificateRow | null> {
  const { rows } = await q.query<Row>(`${SELECT} WHERE c.id = $1 ${forUpdate ? 'FOR UPDATE OF c' : ''}`, [id]);
  return rows[0] ? mapRow<CertificateRow>(rows[0]) : null;
}

export async function findByNumber(q: Queryable, number: string, excludeId?: number): Promise<{ id: number } | null> {
  const { rows } = await q.query<{ id: number }>(
    'SELECT id FROM bank_certificates WHERE lower(btrim(certificate_number)) = lower(btrim($1)) AND ($2::int IS NULL OR id <> $2)',
    [number, excludeId ?? null],
  );
  return rows[0] ?? null;
}

export async function insertCertificate(q: Queryable, values: Record<string, unknown>): Promise<number> {
  const entries = Object.entries(values).filter(([, v]) => v !== undefined);
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO bank_certificates (${entries.map(([k]) => k).join(', ')})
     VALUES (${entries.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
    entries.map(([, v]) => v),
  );
  return rows[0]!.id;
}

export async function updateCertificate(q: Queryable, id: number, values: Record<string, unknown>): Promise<void> {
  const stmt = buildUpdate('bank_certificates', id, values);
  if (stmt) await q.query(stmt.sql, stmt.params);
}

/** Delete a certificate with its return records and the income they created. */
export async function deleteCertificate(q: Queryable, id: number): Promise<void> {
  const { rows } = await q.query<{ income_transaction_id: number | null }>(
    'DELETE FROM certificate_returns WHERE certificate_id = $1 RETURNING income_transaction_id',
    [id],
  );
  const incomeIds = rows.flatMap((r) => (r.income_transaction_id ? [r.income_transaction_id] : []));
  if (incomeIds.length) await q.query('DELETE FROM income_transactions WHERE id = ANY($1::int[])', [incomeIds]);
  await q.query('DELETE FROM bank_certificates WHERE id = $1', [id]);
}

// ---------------------------------------------------------------- returns

const RETURN_SELECT = `
  SELECT r.*, w.name AS wallet_name
    FROM certificate_returns r
    LEFT JOIN income_transactions i ON i.id = r.income_transaction_id
    LEFT JOIN wallets w ON w.id = i.wallet_id`;

export async function listReturns(q: Queryable, certificateId?: number): Promise<ReturnRow[]> {
  const { rows } = await q.query<Row>(
    `${RETURN_SELECT} WHERE ($1::int IS NULL OR r.certificate_id = $1) ORDER BY r.certificate_id, r.sequence`,
    [certificateId ?? null],
  );
  return mapRows<ReturnRow>(rows);
}

export async function getReturn(q: Queryable, certificateId: number, id: number): Promise<ReturnRow | null> {
  const { rows } = await q.query<Row>(`${RETURN_SELECT} WHERE r.id = $1 AND r.certificate_id = $2 FOR UPDATE OF r`, [id, certificateId]);
  return rows[0] ? mapRow<ReturnRow>(rows[0]) : null;
}

export async function countReceived(q: Queryable, certificateId: number): Promise<number> {
  const { rows } = await q.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM certificate_returns WHERE certificate_id = $1 AND status = 'received'`,
    [certificateId],
  );
  return rows[0]!.n;
}

/** Replace the (unreceived) schedule. Only called when no return has been received. */
export async function replaceSchedule(
  q: Queryable,
  certificateId: number,
  schedule: { sequence: number; dueDate: string; expectedAmount: string }[],
): Promise<void> {
  await q.query('DELETE FROM certificate_returns WHERE certificate_id = $1', [certificateId]);
  for (const s of schedule) {
    await q.query('INSERT INTO certificate_returns (certificate_id, sequence, due_date, amount) VALUES ($1, $2, $3, $4)', [
      certificateId,
      s.sequence,
      s.dueDate,
      s.expectedAmount,
    ]);
  }
}

export async function markReceived(
  q: Queryable,
  id: number,
  values: { actualAmount: string; receivedDate: string; incomeTransactionId: number; notes: string | null },
): Promise<void> {
  await q.query(
    `UPDATE certificate_returns
        SET status = 'received', actual_amount = $1, received_date = $2, income_transaction_id = $3, notes = $4
      WHERE id = $5`,
    [values.actualAmount, values.receivedDate, values.incomeTransactionId, values.notes, id],
  );
}

export async function markExpected(q: Queryable, id: number): Promise<void> {
  await q.query(
    `UPDATE certificate_returns
        SET status = 'expected', actual_amount = NULL, received_date = NULL, income_transaction_id = NULL
      WHERE id = $1`,
    [id],
  );
}
