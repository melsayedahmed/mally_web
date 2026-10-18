/** Bank certificates, their return records (one per payout) and rate changes. */
import type { BankCertificate, CertificateRateChange, CertificateReturn } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { buildUpdate, mapRow, mapRows } from '../lib/rows';

type Row = Record<string, unknown>;

export type CertificateRow = BankCertificate & {
  walletName: string | null;
  redemptionWalletName: string | null;
  returnWalletName: string | null;
  maturityWalletName: string | null;
  maturityIncomeAmount: string | null;
};

export type ReturnRow = CertificateReturn & { walletName: string | null; destinationWalletName: string | null };

const SELECT = `
  SELECT c.id, c.certificate_number, c.bank_name, c.principal, c.annual_rate_percent, c.rate_type, c.reference_rate_percent, c.rate_margin_percent, c.maturity_date,
         c.duration_years, c.payout_frequency, c.start_date, c.wallet_id, c.redeemed_date, c.redemption_wallet_id, c.notes,
         c.return_wallet_id, c.maturity_wallet_id, c.maturity_income_transaction_id,
         c.created_at, c.updated_at, w.name AS wallet_name, rw.name AS redemption_wallet_name,
         dw.name AS return_wallet_name, mw.name AS maturity_wallet_name, mi.amount AS maturity_income_amount
    FROM bank_certificates c
    LEFT JOIN wallets w ON w.id = c.wallet_id
    LEFT JOIN wallets rw ON rw.id = c.redemption_wallet_id
    LEFT JOIN wallets dw ON dw.id = c.return_wallet_id
    LEFT JOIN wallets mw ON mw.id = c.maturity_wallet_id
    LEFT JOIN income_transactions mi ON mi.id = c.maturity_income_transaction_id`;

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

/** Delete a certificate with its return records and the income they (and its maturity proceeds) created. */
export async function deleteCertificate(q: Queryable, id: number): Promise<void> {
  const { rows } = await q.query<{ income_transaction_id: number | null }>(
    'DELETE FROM certificate_returns WHERE certificate_id = $1 RETURNING income_transaction_id',
    [id],
  );
  const incomeIds = rows.flatMap((r) => (r.income_transaction_id ? [r.income_transaction_id] : []));
  const cert = await q.query<{ maturity_income_transaction_id: number | null }>('DELETE FROM bank_certificates WHERE id = $1 RETURNING maturity_income_transaction_id', [id]);
  const maturityIncome = cert.rows[0]?.maturity_income_transaction_id;
  if (maturityIncome) incomeIds.push(maturityIncome);
  if (incomeIds.length) await q.query('DELETE FROM income_transactions WHERE id = ANY($1::int[])', [incomeIds]);
}

// ---------------------------------------------------------------- returns

const RETURN_SELECT = `
  SELECT r.*, w.name AS wallet_name, dw.name AS destination_wallet_name
    FROM certificate_returns r
    LEFT JOIN income_transactions i ON i.id = r.income_transaction_id
    LEFT JOIN wallets w ON w.id = i.wallet_id
    LEFT JOIN wallets dw ON dw.id = r.destination_wallet_id`;

/** Returns received before the method was recorded each have their income: they were received into a wallet. */
const withMethod = (r: ReturnRow): ReturnRow => ({ ...r, receiptMethod: r.receiptMethod ?? (r.status === 'received' ? 'wallet' : null) });

export async function listReturns(q: Queryable, certificateId?: number): Promise<ReturnRow[]> {
  const { rows } = await q.query<Row>(
    `${RETURN_SELECT} WHERE ($1::int IS NULL OR r.certificate_id = $1) ORDER BY r.certificate_id, r.sequence`,
    [certificateId ?? null],
  );
  return mapRows<ReturnRow>(rows).map(withMethod);
}

export async function getReturn(q: Queryable, certificateId: number, id: number): Promise<ReturnRow | null> {
  const { rows } = await q.query<Row>(`${RETURN_SELECT} WHERE r.id = $1 AND r.certificate_id = $2 FOR UPDATE OF r`, [id, certificateId]);
  return rows[0] ? withMethod(mapRow<ReturnRow>(rows[0])) : null;
}

export async function countReceived(q: Queryable, certificateId: number): Promise<number> {
  const { rows } = await q.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM certificate_returns WHERE certificate_id = $1 AND status = 'received'`,
    [certificateId],
  );
  return rows[0]!.n;
}

/** Replace the (unreceived) schedule, every return planned for `destinationWalletId`. Only called when no return has been received. */
export async function replaceSchedule(
  q: Queryable,
  certificateId: number,
  schedule: { sequence: number; dueDate: string; expectedAmount: string }[],
  destinationWalletId: number | null = null,
): Promise<void> {
  await q.query('DELETE FROM certificate_returns WHERE certificate_id = $1', [certificateId]);
  for (const s of schedule) {
    await q.query('INSERT INTO certificate_returns (certificate_id, sequence, due_date, amount, destination_wallet_id) VALUES ($1, $2, $3, $4, $5)', [
      certificateId,
      s.sequence,
      s.dueDate,
      s.expectedAmount,
      destinationWalletId,
    ]);
  }
}

/** Plan returns not yet received and due on or after `fromDate` for a new wallet. Returns how many moved. */
export async function setReturnDestination(q: Queryable, certificateId: number, walletId: number | null, fromDate: string): Promise<number> {
  const { rows } = await q.query(
    `UPDATE certificate_returns SET destination_wallet_id = $2
      WHERE certificate_id = $1 AND status = 'expected' AND due_date >= $3 RETURNING id`,
    [certificateId, walletId, fromDate],
  );
  return rows.length;
}

export async function markReceived(
  q: Queryable,
  id: number,
  values: { actualAmount: string; receivedDate: string; incomeTransactionId: number | null; notes: string | null },
): Promise<void> {
  // The method follows the income: a receipt with an income is 'wallet', one without is 'no_wallet' (the database checks both).
  await q.query(
    `UPDATE certificate_returns
        SET status = 'received', actual_amount = $1, received_date = $2, income_transaction_id = $3, notes = $4,
            receipt_method = CASE WHEN $3::int IS NULL THEN 'no_wallet' ELSE 'wallet' END
      WHERE id = $5`,
    [values.actualAmount, values.receivedDate, values.incomeTransactionId, values.notes, id],
  );
}

export async function markExpected(q: Queryable, id: number): Promise<void> {
  await q.query(
    `UPDATE certificate_returns
        SET status = 'expected', actual_amount = NULL, received_date = NULL, income_transaction_id = NULL, receipt_method = NULL
      WHERE id = $1`,
    [id],
  );
}

/** Re-price a return that is still expected (after a rate change). */
export async function updateExpectedAmount(q: Queryable, id: number, amount: string): Promise<void> {
  await q.query(`UPDATE certificate_returns SET amount = $1 WHERE id = $2 AND status = 'expected'`, [amount, id]);
}

// ---------------------------------------------------------------- rate changes

export async function listRateChanges(q: Queryable, certificateId?: number): Promise<CertificateRateChange[]> {
  const { rows } = await q.query<Row>(
    `SELECT id, certificate_id, effective_date, rate_percent, reference_rate_percent, notes, created_at
       FROM certificate_rate_changes
      WHERE ($1::int IS NULL OR certificate_id = $1)
      ORDER BY certificate_id, effective_date`,
    [certificateId ?? null],
  );
  return mapRows<CertificateRateChange>(rows);
}

export interface RateChangeValues {
  effectiveDate: string;
  ratePercent: string;
  referenceRatePercent?: string | null;
  notes?: string | null;
}

export async function insertRateChange(q: Queryable, certificateId: number, c: RateChangeValues): Promise<void> {
  await q.query(
    'INSERT INTO certificate_rate_changes (certificate_id, effective_date, rate_percent, reference_rate_percent, notes) VALUES ($1, $2, $3, $4, $5)',
    [certificateId, c.effectiveDate, c.ratePercent, c.referenceRatePercent ?? null, c.notes ?? null],
  );
}

/** Replace all rate changes (terms edited before any return was received). */
export async function replaceRateChanges(q: Queryable, certificateId: number, changes: RateChangeValues[]): Promise<void> {
  await q.query('DELETE FROM certificate_rate_changes WHERE certificate_id = $1', [certificateId]);
  for (const c of changes) await insertRateChange(q, certificateId, c);
}

export async function deleteRateChange(q: Queryable, certificateId: number, id: number): Promise<boolean> {
  const { rows } = await q.query('DELETE FROM certificate_rate_changes WHERE id = $1 AND certificate_id = $2 RETURNING id', [id, certificateId]);
  return rows.length > 0;
}
