/** Income, expenses, transfers and the unified wallet-movement ledger. */
import type {
  DateRange,
  ExpenseCreate,
  ExpenseTransaction,
  IncomeCreate,
  IncomeTransaction,
  IsoDate,
  ListQuery,
  TransferCreate,
  WalletMovementKind,
  WalletTransfer,
} from '@pfm/shared';
import type { Queryable } from '../db/client';
import { buildInsert, likePattern, mapRow, mapRows } from '../lib/rows';

type Row = Record<string, unknown>;

export async function insertIncome(q: Queryable, input: IncomeCreate): Promise<IncomeTransaction> {
  const { sql, params } = buildInsert('income_transactions', { ...input });
  const { rows } = await q.query<Row>(sql, params);
  return mapRow<IncomeTransaction>(rows[0]!);
}

export async function insertExpense(q: Queryable, input: ExpenseCreate): Promise<ExpenseTransaction> {
  const { sql, params } = buildInsert('expense_transactions', { ...input });
  const { rows } = await q.query<Row>(sql, params);
  return mapRow<ExpenseTransaction>(rows[0]!);
}

export async function insertTransfer(q: Queryable, input: TransferCreate): Promise<WalletTransfer> {
  const { sql, params } = buildInsert('wallet_transfers', { ...input });
  const { rows } = await q.query<Row>(sql, params);
  return mapRow<WalletTransfer>(rows[0]!);
}

// ---------------------------------------------------------------- paged lists

interface PagedSpec {
  table: string;
  /** Whitelisted sortable columns: api name -> SQL column. */
  sortable: Record<string, string>;
  /** Columns searched with ILIKE. */
  searchable: string[];
}

async function listPaged<T>(
  q: Queryable,
  spec: PagedSpec,
  range: DateRange,
  query: ListQuery,
): Promise<{ items: T[]; total: number }> {
  const params: unknown[] = [range.start, range.endExclusive];
  let where = 'date >= $1 AND date < $2';
  if (query.search) {
    params.push(likePattern(query.search));
    where += ` AND (${spec.searchable.map((c) => `${c} ILIKE $${params.length}`).join(' OR ')})`;
  }
  const sortColumn = spec.sortable[query.sortBy ?? 'date'] ?? 'date';
  const dir = query.sortDir === 'asc' ? 'ASC' : 'DESC';
  const offset = (query.page - 1) * query.pageSize;

  const [{ rows }, count] = await Promise.all([
    q.query<Row>(
      `SELECT * FROM ${spec.table} WHERE ${where} ORDER BY ${sortColumn} ${dir}, id ${dir} LIMIT ${query.pageSize} OFFSET ${offset}`,
      params,
    ),
    q.query<{ total: number }>(`SELECT count(*)::int AS total FROM ${spec.table} WHERE ${where}`, params),
  ]);
  return { items: mapRows<T>(rows), total: count.rows[0]?.total ?? 0 };
}

const amountDate = { date: 'date', amount: 'amount', createdAt: 'created_at' };

export const listTransfers = (q: Queryable, range: DateRange, query: ListQuery) =>
  listPaged<WalletTransfer>(q, { table: 'wallet_transfers', sortable: amountDate, searchable: ['notes'] }, range, query);

// ---------------------------------------------------------------- wallet movements

export interface MovementTotalRow {
  walletId: number;
  kind: WalletMovementKind;
  total: string;
}

/**
 * Exact per-wallet, per-kind movement totals (NUMERIC sums), optionally only
 * up to and including `asOf`.
 */
export async function movementTotals(
  q: Queryable,
  { walletId, asOf }: { walletId?: number; asOf?: IsoDate } = {},
): Promise<MovementTotalRow[]> {
  const { rows } = await q.query<Row>(
    `SELECT wallet_id, kind, sum(amount) AS total
       FROM wallet_movements
      WHERE ($1::int IS NULL OR wallet_id = $1)
        AND ($2::date IS NULL OR date <= $2)
      GROUP BY wallet_id, kind`,
    [walletId ?? null, asOf ?? null],
  );
  return mapRows<MovementTotalRow>(rows);
}

export interface LedgerEntry {
  kind: WalletMovementKind;
  sourceId: number;
  walletId: number;
  walletName: string;
  date: IsoDate;
  amount: string;
  description: string | null;
  createdAt: string;
  /** Transfer rows: the fee recorded with the transfer and who paid it. */
  transferFee: string | null;
  transferFeePayer: 'source' | 'destination' | null;
  /** Expense rows: the fee charged with the expense (its own expense row). */
  expenseFee: string | null;
}

/** Every wallet movement in a date range (the "current month transactions" feed). */
export async function listLedger(
  q: Queryable,
  range: DateRange,
  { walletId, limit = 500 }: { walletId?: number; limit?: number } = {},
): Promise<LedgerEntry[]> {
  const { rows } = await q.query<Row>(
    `SELECT m.kind, m.source_id, m.wallet_id, w.name AS wallet_name, m.date, m.amount, m.description, m.created_at,
            CASE WHEN t.fee_amount > 0 THEN t.fee_amount END AS transfer_fee, t.fee_payer AS transfer_fee_payer,
            CASE WHEN e.fee_amount > 0 THEN e.fee_amount END AS expense_fee
       FROM wallet_movements m
       JOIN wallets w ON w.id = m.wallet_id
       LEFT JOIN wallet_transfers t ON m.kind IN ('transfer_in', 'transfer_out') AND t.id = m.source_id
       LEFT JOIN expense_transactions e ON m.kind = 'expense' AND e.id = m.source_id
      WHERE m.date >= $1 AND m.date < $2
        AND ($3::int IS NULL OR m.wallet_id = $3)
      ORDER BY m.date DESC, m.created_at DESC
      LIMIT $4`,
    [range.start, range.endExclusive, walletId ?? null, limit],
  );
  return mapRows<LedgerEntry>(rows);
}

export interface WalletStatementRow {
  kind: WalletMovementKind;
  sourceId: number;
  date: IsoDate;
  amount: string;
  /** Who/what the movement relates to: source, category, other wallet, person… */
  counterpart: string | null;
  notes: string | null;
  createdAt: string;
  /** Transfer rows: the fee recorded with the transfer and who paid it. */
  transferFee: string | null;
  transferFeePayer: 'source' | 'destination' | null;
  /** Expense rows: the fee charged with the expense (its own expense row). */
  expenseFee: string | null;
}

/** Every movement of one wallet in chronological (then recording) order, with display context. */
export async function walletMovementsDetailed(q: Queryable, walletId: number): Promise<WalletStatementRow[]> {
  const { rows } = await q.query<Record<string, unknown>>(
    `SELECT m.kind, m.source_id, m.date, m.amount, m.created_at,
            CASE m.kind
              WHEN 'income' THEN s.name
              WHEN 'expense' THEN c.name
              WHEN 'transfer_in' THEN fw.name
              WHEN 'transfer_out' THEN tw.name
              WHEN 'loan_repayment_received' THEN l2.borrower_name
              WHEN 'debt_repayment' THEN d2.lender_name
              ELSE m.description
            END AS counterpart,
            COALESCE(i.notes, e.notes, e.description, t.notes, l.notes, lr.notes, d.notes, dr.notes, ap.notes) AS notes,
            CASE WHEN t.fee_amount > 0 THEN t.fee_amount END AS transfer_fee, t.fee_payer AS transfer_fee_payer,
            CASE WHEN e.fee_amount > 0 THEN e.fee_amount END AS expense_fee
       FROM wallet_movements m
       LEFT JOIN income_transactions i ON m.kind = 'income' AND i.id = m.source_id
       LEFT JOIN income_sources s ON s.id = i.income_source_id
       LEFT JOIN expense_transactions e ON m.kind = 'expense' AND e.id = m.source_id
       LEFT JOIN expense_categories c ON c.id = e.category_id
       LEFT JOIN wallet_transfers t ON m.kind IN ('transfer_in', 'transfer_out') AND t.id = m.source_id
       LEFT JOIN wallets fw ON fw.id = t.from_wallet_id
       LEFT JOIN wallets tw ON tw.id = t.to_wallet_id
       LEFT JOIN loans l ON m.kind = 'loan_given' AND l.id = m.source_id
       LEFT JOIN loan_repayments lr ON m.kind = 'loan_repayment_received' AND lr.id = m.source_id
       LEFT JOIN loans l2 ON l2.id = lr.loan_id
       LEFT JOIN debts d ON m.kind = 'debt_received' AND d.id = m.source_id
       LEFT JOIN debt_repayments dr ON m.kind = 'debt_repayment' AND dr.id = m.source_id
       LEFT JOIN debts d2 ON d2.id = dr.debt_id
       LEFT JOIN association_payouts ap ON m.kind = 'association_payout' AND ap.id = m.source_id
      WHERE m.wallet_id = $1
      ORDER BY m.date, m.created_at, m.source_id`,
    [walletId],
  );
  return mapRows<WalletStatementRow>(rows);
}
