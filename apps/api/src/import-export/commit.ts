/**
 * Commit and undo of imports. Runs inside the signed-in user's request
 * transaction (row-level security; every row gets the user's id from the
 * database default — the client never names an owner).
 *
 * Commit
 * - The preview is rebuilt on the server from the submitted rows; only rows
 *   it accepts are written (errors never, duplicates per the chosen option).
 * - An import_batches row is written first; while the import runs, the
 *   transaction-local setting app.import_batch_id tags every created row.
 * - atomic (default): all rows in one savepoint — any failure rolls back
 *   every row of the import and the batch is recorded as failed.
 *   partial: rows are written in chunks; a failing chunk is retried row by
 *   row through the regular services, and only the failing rows are left out.
 * - Income / expenses / transfers are inserted in bulk (one statement per
 *   1,000 rows) after the same checks the services make; gold, certificates
 *   and master data go through their services (certificates need their
 *   return schedule, wallets/categories their name rules).
 *
 * Undo deletes exactly the rows tagged with the batch id. It refuses (and
 * changes nothing) when later activity depends on them — e.g. an imported
 * wallet that has since been used, or an imported certificate whose returns
 * were received.
 */
import {
  type ImportBatchItem,
  type ImportBatchStatus,
  type ImportCommitRequest,
  type ImportFailure,
  type ImportResult,
  categoryCreateSchema,
  incomeSourceCreateSchema,
  type importCommitSchema,
} from '@pfm/shared';
import type { z } from 'zod';
import type { Database, Queryable } from '../db/client';
import { HttpError, NotFoundError, toErrorResponse } from '../lib/errors';
import { mapRow, mapRows } from '../lib/rows';
import * as certificates from '../services/certificates.service';
import * as expenses from '../services/expense.service';
import * as gold from '../services/gold.service';
import * as income from '../services/income.service';
import * as master from '../services/master-data.service';
import * as transfers from '../services/transfer.service';
import * as strategyLab from '../services/strategy-lab.service';
import * as wallets from '../services/wallet.service';
import { type Prepared, type PreparedRow, buildPreview, willImport } from './validate';

type CommitInput = z.output<typeof importCommitSchema>;

const CHUNK = 1000;
const MAX_STORED_ERRORS = 2000;

const messageOf = (err: unknown) => toErrorResponse(err).body.error.message;
const isExpected = (err: unknown) => toErrorResponse(err).status < 500;

async function setBatch(q: Queryable, id: number | null) {
  await q.query(`SELECT set_config('app.import_batch_id', $1, true)`, [id === null ? '' : String(id)]);
}

/** Bulk insert of already-validated income / expense / transfer rows. */
async function insertBulk(q: Queryable, kind: 'income' | 'expense' | 'transfer', records: Prepared[]): Promise<void> {
  for (let i = 0; i < records.length; i += CHUNK) {
    const part = records.slice(i, i + CHUNK);
    if (kind === 'income') {
      const rs = part as Extract<Prepared, { kind: 'income' }>[];
      await q.query(
        `INSERT INTO income_transactions (date, amount, wallet_id, income_source_id, description, notes)
         SELECT * FROM unnest($1::date[], $2::numeric[], $3::int[], $4::int[], $5::text[], $6::text[])`,
        [rs.map((r) => r.input.date), rs.map((r) => r.input.amount), rs.map((r) => r.input.walletId), rs.map((r) => r.input.incomeSourceId), rs.map((r) => r.input.description), rs.map((r) => r.input.notes)],
      );
    } else if (kind === 'expense') {
      const rs = part as Extract<Prepared, { kind: 'expense' }>[];
      await q.query(
        `INSERT INTO expense_transactions (date, amount, wallet_id, category_id, description, notes)
         SELECT * FROM unnest($1::date[], $2::numeric[], $3::int[], $4::int[], $5::text[], $6::text[])`,
        [rs.map((r) => r.input.date), rs.map((r) => r.input.amount), rs.map((r) => r.input.walletId), rs.map((r) => r.input.categoryId), rs.map((r) => r.input.description), rs.map((r) => r.input.notes)],
      );
    } else {
      const rs = part as Extract<Prepared, { kind: 'transfer' }>[];
      await q.query(
        `INSERT INTO wallet_transfers (date, amount, from_wallet_id, to_wallet_id, notes, apply_fee)
         SELECT *, false FROM unnest($1::date[], $2::numeric[], $3::int[], $4::int[], $5::text[])`,
        [rs.map((r) => r.input.date), rs.map((r) => r.input.amount), rs.map((r) => r.input.fromWalletId), rs.map((r) => r.input.toWalletId), rs.map((r) => r.input.notes)],
      );
    }
  }
}

/** One record through its service (same rules as the app's forms). */
async function insertOne(db: Database, r: Prepared): Promise<void> {
  switch (r.kind) {
    case 'income':
      await income.createIncome(db, r.input);
      return;
    case 'expense':
      await expenses.createExpense(db, r.input);
      return;
    case 'transfer':
      // Imported transfers are history: never charged the wallet's current fee (as in the bulk path).
      await transfers.createTransfer(db, { ...r.input, applyFee: false }, { history: true });
      return;
    case 'gold':
      // Imported purchases are history: recorded as they were, with no funds check (as transfers).
      await gold.createPurchase(db, r.input, { history: true });
      return;
    case 'certificate':
      await certificates.createCertificate(db, r.input);
      return;
    case 'wallet':
      await wallets.createWallet(db, r.input);
      return;
    case 'category':
      await master.createCategory(db, r.input);
      return;
    case 'source':
      await master.createIncomeSource(db, r.input);
      return;
  }
}

const BULK_KINDS = new Set<Prepared['kind']>(['income', 'expense', 'transfer']);

/** Writes the rows; returns the rows that failed (partial mode only — atomic throws). */
async function writeRows(db: Database, rows: PreparedRow[], atomic: boolean): Promise<ImportFailure[]> {
  const failures: ImportFailure[] = [];
  // A transfer between two currencies goes through its service (its conversion is recorded and checked there).
  const isBulk = (r: PreparedRow) => BULK_KINDS.has(r.record!.kind) && !(r.record!.kind === 'transfer' && r.record!.input.exchangeRate);
  const bulk = rows.filter(isBulk);
  const single = rows.filter((r) => !isBulk(r));

  for (const kind of ['income', 'expense', 'transfer'] as const) {
    const ofKind = bulk.filter((r) => r.record!.kind === kind);
    for (let i = 0; i < ofKind.length; i += CHUNK) {
      const part = ofKind.slice(i, i + CHUNK);
      if (atomic) {
        await insertBulk(db, kind, part.map((r) => r.record!));
        continue;
      }
      try {
        await db.transaction((tx) => insertBulk(tx, kind, part.map((r) => r.record!)));
      } catch {
        // Find the failing rows one by one; the others are kept.
        for (const r of part) {
          try {
            await db.transaction(() => insertOne(db, r.record!));
          } catch (err) {
            if (!isExpected(err)) throw err;
            failures.push({ row: r.preview.row, messages: [messageOf(err)] });
          }
        }
      }
    }
  }
  for (const r of single) {
    if (atomic) {
      try {
        await insertOne(db, r.record!);
      } catch (err) {
        throw Object.assign(err as object, { importRow: r.preview.row });
      }
      continue;
    }
    try {
      await db.transaction(() => insertOne(db, r.record!));
    } catch (err) {
      if (!isExpected(err)) throw err;
      failures.push({ row: r.preview.row, messages: [messageOf(err)] });
    }
  }
  return failures;
}

/** Missing categories / income sources (only with createMissing), then the ids are filled in. */
async function createPending(
  db: Database,
  pending: { categories: Map<string, string>; incomeSources: Map<string, string> },
  rows: PreparedRow[],
): Promise<{ categories: string[]; incomeSources: string[] }> {
  const categoryIds = new Map<string, number>();
  const sourceIds = new Map<string, number>();
  const needed = (kind: 'expense' | 'income', key: string) =>
    rows.some((r) => (kind === 'expense' ? r.record?.kind === 'expense' && r.record.pendingCategory === key : r.record?.kind === 'income' && r.record.pendingSource === key));
  for (const [norm, name] of pending.categories) {
    if (!needed('expense', norm)) continue;
    categoryIds.set(norm, (await master.createCategory(db, categoryCreateSchema.parse({ name }))).id);
  }
  for (const [norm, name] of pending.incomeSources) {
    if (!needed('income', norm)) continue;
    sourceIds.set(norm, (await master.createIncomeSource(db, incomeSourceCreateSchema.parse({ name }))).id);
  }
  for (const r of rows) {
    const rec = r.record!;
    if (rec.kind === 'expense' && rec.pendingCategory) rec.input = { ...rec.input, categoryId: categoryIds.get(rec.pendingCategory)! };
    if (rec.kind === 'income' && rec.pendingSource) rec.input = { ...rec.input, incomeSourceId: sourceIds.get(rec.pendingSource)! };
  }
  return {
    categories: [...pending.categories].filter(([k]) => categoryIds.has(k)).map(([, v]) => v),
    incomeSources: [...pending.incomeSources].filter(([k]) => sourceIds.has(k)).map(([, v]) => v),
  };
}

export async function commitImport(db: Database, input: CommitInput): Promise<ImportResult> {
  const preview = await buildPreview(db, input);
  const force = new Set(input.forceRows);
  const chosen = preview.prepared.filter((p) => willImport(p, input.options, force));
  const invalid: ImportFailure[] = preview.prepared
    .filter((p) => p.preview.status === 'error')
    .map((p) => ({ row: p.preview.row, messages: p.preview.messages.filter((m) => m.level === 'error').map((m) => m.text) }));
  const skipped = preview.prepared.filter((p) => p.preview.status !== 'error' && !willImport(p, input.options, force)).length;

  const { rows: batchRows } = await db.query<{ id: number }>(
    `INSERT INTO import_batches (dataset, file_name, file_type, file_size, file_hash, sheet_name, rows_total, rows_imported, rows_skipped, rows_failed, status, options)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8, $9, 'failed', $10) RETURNING id`,
    [input.dataset, input.file.name, input.file.type, input.file.size, input.file.hash, input.sheetName, preview.total, skipped, invalid.length, JSON.stringify(input.options)],
  );
  const batchId = batchRows[0]!.id;

  let runtime: ImportFailure[] = [];
  let created = { categories: [] as string[], incomeSources: [] as string[] };
  let errorMessage: string | null = null;
  let imported = 0;
  await setBatch(db, batchId);
  try {
    if (input.options.mode === 'atomic') {
      await db.transaction(async () => {
        created = await createPending(db, preview.pending, chosen);
        await writeRows(db, chosen, true);
      });
      imported = chosen.length;
    } else {
      created = await db.transaction(() => createPending(db, preview.pending, chosen));
      runtime = await writeRows(db, chosen, false);
      imported = chosen.length - runtime.length;
    }
  } catch (err) {
    if (!isExpected(err)) throw err;
    const row = (err as { importRow?: number }).importRow;
    errorMessage = `لم يُستورد أي سجل: ${row ? `الصف ${row}: ` : ''}${messageOf(err)}`;
    created = { categories: [], incomeSources: [] };
    runtime = row ? [{ row, messages: [messageOf(err)] }] : [];
    imported = 0;
  } finally {
    await setBatch(db, null);
  }

  const failures = [...invalid, ...runtime].sort((a, b) => a.row - b.row);
  const failed = errorMessage ? chosen.length + invalid.length : failures.length;
  const status: ImportBatchStatus = errorMessage ? 'failed' : failures.length > 0 ? 'partial' : 'completed';
  await db.query(
    `UPDATE import_batches SET rows_imported = $2, rows_failed = $3, status = $4, error_rows = $5, error_message = $6 WHERE id = $1`,
    [batchId, imported, failed, status, JSON.stringify(failures.slice(0, MAX_STORED_ERRORS)), errorMessage],
  );
  return {
    batchId,
    status,
    total: preview.total,
    imported,
    skipped,
    failed,
    failures,
    errorMessage,
    createdCategories: created.categories,
    createdIncomeSources: created.incomeSources,
  };
}

// ---------------------------------------------------------------- history & undo

const BATCH_COLUMNS = `id, dataset, file_name, file_type, file_size, sheet_name, rows_total, rows_imported, rows_skipped, rows_failed,
  status, error_message, created_at, undone_at`;

const toItem = (row: Record<string, unknown>): ImportBatchItem => {
  const b = mapRow<Omit<ImportBatchItem, 'canUndo'>>(row);
  return { ...b, canUndo: (b.status === 'completed' || b.status === 'partial') && b.rowsImported > 0 };
};

export async function listBatches(q: Queryable, limit = 50): Promise<ImportBatchItem[]> {
  const { rows } = await q.query<Record<string, unknown>>(`SELECT ${BATCH_COLUMNS} FROM import_batches ORDER BY created_at DESC, id DESC LIMIT $1`, [limit]);
  return rows.map(toItem);
}

export async function getBatch(q: Queryable, id: number): Promise<ImportBatchItem & { errorRows: ImportFailure[] }> {
  const { rows } = await q.query<Record<string, unknown>>(`SELECT ${BATCH_COLUMNS}, error_rows FROM import_batches WHERE id = $1`, [id]);
  if (!rows[0]) throw new NotFoundError('عملية الاستيراد غير موجودة');
  const { error_rows: errorRows, ...rest } = rows[0];
  return { ...toItem(rest), errorRows: errorRows as ImportFailure[] };
}

/** Previous imports of the same file content (not undone). */
export async function previousImports(q: Queryable, hash: string) {
  const { rows } = await q.query<Record<string, unknown>>(
    `SELECT id, created_at, dataset, rows_imported, status FROM import_batches
      WHERE file_hash = $1 AND status IN ('completed', 'partial') ORDER BY created_at DESC LIMIT 5`,
    [hash],
  );
  return mapRows<{ id: number; createdAt: string; dataset: ImportBatchItem['dataset']; rowsImported: number; status: ImportBatchStatus }>(rows);
}

const blocked = (message: string) => new HttpError(409, 'CONFLICT', `لا يمكن التراجع عن هذا الاستيراد: ${message}`);

export async function undoImport(db: Database, id: number): Promise<ImportBatchItem> {
  // Historical prices (Strategy Lab) have their own undo: it removes exactly the import's bars and is refused while a saved experiment uses them.
  const kind = await db.query<{ dataset: string }>('SELECT dataset FROM import_batches WHERE id = $1', [id]);
  if (kind.rows[0]?.dataset === 'price_history') {
    await strategyLab.undoPriceImport(db, id);
    const { errorRows: _, ...item } = await getBatch(db, id);
    return item;
  }
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ status: ImportBatchStatus }>('SELECT status FROM import_batches WHERE id = $1 FOR UPDATE', [id]);
    if (!rows[0]) throw new NotFoundError('عملية الاستيراد غير موجودة');
    if (rows[0].status === 'undone') throw new HttpError(409, 'CONFLICT', 'تم التراجع عن هذا الاستيراد من قبل');
    if (rows[0].status === 'failed') throw new HttpError(409, 'CONFLICT', 'هذا الاستيراد فشل ولم يُضف أي سجلات');

    const count = async (sql: string) => (await tx.query<{ n: number }>(sql, [id])).rows[0]?.n ?? 0;
    if (await count('SELECT count(*)::int AS n FROM association_payments p JOIN expense_transactions e ON e.id = p.expense_transaction_id WHERE e.import_batch_id = $1')) {
      throw blocked('بعض المصروفات المستوردة مرتبطة بأقساط جمعيات');
    }
    if (await count(`SELECT count(*)::int AS n FROM certificate_returns r JOIN bank_certificates c ON c.id = r.certificate_id WHERE c.import_batch_id = $1 AND r.status = 'received'`)) {
      throw blocked('تم تسجيل استلام عوائد لشهادة مستوردة. ألغِ استلام العوائد أولاً.');
    }

    // A record billed on a closed card statement is history (the expense and transfer services refuse to delete it too).
    if (
      await count(
        `SELECT count(*)::int AS n FROM credit_card_charges c
          WHERE c.statement_id IS NOT NULL
            AND ((c.movement_kind = 'expense' AND c.source_id IN (
                    SELECT e.id FROM expense_transactions e WHERE e.import_batch_id = $1
                    UNION SELECT e.id FROM expense_transactions e JOIN wallet_transfers t ON t.id = e.transfer_id WHERE t.import_batch_id = $1))
              OR (c.movement_kind = 'transfer_out' AND c.source_id IN (SELECT t.id FROM wallet_transfers t WHERE t.import_batch_id = $1)))`,
      )
    ) {
      throw blocked('بعض العمليات المستوردة ضمن كشف حساب بطاقة ائتمان مغلق');
    }

    // A sale recorded from an imported piece keeps that piece (its cost is the sale's cost).
    const sold = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM gold_transactions s JOIN gold_transactions p ON p.id = s.source_purchase_id
        WHERE p.import_batch_id = $1 AND (s.import_batch_id IS DISTINCT FROM $1)`,
      [id],
    );
    if (sold.rows[0]!.n > 0) throw blocked('بِيع ذهب من مشتريات هذا الاستيراد؛ احذف عمليات البيع أولاً');

    // Records first, then the master data they used (the services refuse to delete master data still in use).
    await tx.query('DELETE FROM income_transactions WHERE import_batch_id = $1', [id]);
    await tx.query('DELETE FROM expense_transactions WHERE import_batch_id = $1', [id]);
    await tx.query('DELETE FROM wallet_transfers WHERE import_batch_id = $1', [id]);
    await tx.query('DELETE FROM gold_transactions WHERE import_batch_id = $1', [id]);
    const certs = await tx.query<{ id: number }>('SELECT id FROM bank_certificates WHERE import_batch_id = $1', [id]);
    for (const c of certs.rows) await certificates.deleteCertificate(db, c.id);
    try {
      for (const c of (await tx.query<{ id: number }>('SELECT id FROM expense_categories WHERE import_batch_id = $1', [id])).rows) await master.deleteCategory(db, c.id);
      for (const s of (await tx.query<{ id: number }>('SELECT id FROM income_sources WHERE import_batch_id = $1', [id])).rows) await master.deleteIncomeSource(db, s.id);
      for (const w of (await tx.query<{ id: number }>('SELECT id FROM wallets WHERE import_batch_id = $1', [id])).rows) await wallets.deleteWallet(db, w.id);
    } catch (err) {
      if (isExpected(err)) throw blocked(messageOf(err));
      throw err;
    }
    const { rows: updated } = await tx.query<Record<string, unknown>>(
      `UPDATE import_batches SET status = 'undone', undone_at = now() WHERE id = $1 RETURNING ${BATCH_COLUMNS}`,
      [id],
    );
    return toItem(updated[0]!);
  });
}

export type { ImportCommitRequest };
