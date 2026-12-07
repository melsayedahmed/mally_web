/** Income, expenses, transfers and the unified wallet-movement ledger. */
import {
  type ConversionSide,
  type DateRange,
  type ExpenseCreate,
  type ExpenseTransaction,
  type IncomeCreate,
  type IncomeTransaction,
  type IsoDate,
  type TransferCreate,
  type WalletMovementKind,
  type WalletTransfer,
  normalizeRate,
} from '@pfm/shared';
import type { Queryable } from '../db/client';
import { buildInsert, mapRow, mapRows } from '../lib/rows';

type Row = Record<string, unknown>;

export async function insertIncome(q: Queryable, input: IncomeCreate): Promise<IncomeTransaction> {
  const { sql, params } = buildInsert('income_transactions', { ...input });
  const { rows } = await q.query<Row>(sql, params);
  return mapRow<IncomeTransaction>(rows[0]!);
}

/**
 * An income the user entered once: a second request with the same requestId
 * (a retry, a double tap) adds nothing and returns the first one's id.
 */
export async function insertIncomeOnce(q: Queryable, input: IncomeCreate): Promise<{ id: number; created: boolean }> {
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO income_transactions (date, amount, wallet_id, income_source_id, description, notes, request_id, instrument_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (user_id, request_id) WHERE request_id IS NOT NULL DO NOTHING
     RETURNING id`,
    [input.date, input.amount, input.walletId, input.incomeSourceId, input.description ?? null, input.notes ?? null, input.requestId ?? null, input.instrumentId ?? null],
  );
  if (rows[0]) return { id: rows[0].id, created: true };
  return { id: (await findIncomeByRequestId(q, input.requestId!))!, created: false };
}

export async function findIncomeByRequestId(q: Queryable, requestId: string): Promise<number | null> {
  const { rows } = await q.query<{ id: number }>('SELECT id FROM income_transactions WHERE request_id = $1', [requestId]);
  return rows[0]?.id ?? null;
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

/**
 * Per-wallet, per-day, per-kind movement totals for the days after `after`
 * up to and including `upTo` — one grouped query for every wallet (the
 * wallet cards' trends). Only sums: no record details are read.
 */
export async function dailyMovementTotals(q: Queryable, after: IsoDate, upTo: IsoDate): Promise<{ walletId: number; date: IsoDate; kind: WalletMovementKind; total: string }[]> {
  const { rows } = await q.query<Row>(
    `SELECT wallet_id, date, kind, sum(amount) AS total
       FROM wallet_movements
      WHERE date > $1 AND date <= $2
      GROUP BY wallet_id, date, kind`,
    [after, upTo],
  );
  return mapRows(rows);
}

export interface LedgerEntry {
  kind: WalletMovementKind;
  sourceId: number;
  walletId: number;
  walletName: string;
  /** The wallet's currency: `amount` is in it. */
  currency: string;
  date: IsoDate;
  amount: string;
  description: string | null;
  createdAt: string;
  /** Transfer rows: the fee recorded with the transfer and who paid it. */
  transferFee: string | null;
  transferFeePayer: 'source' | 'destination' | null;
  /** Expense rows: the fee charged with the expense (its own expense row). */
  expenseFee: string | null;
  /** A conversion: the other wallet's side and the rate applied (1 rateBase = rate rateQuote). */
  conversion: ConversionSide | null;
}


/** Transfer columns a movement row needs to show its conversion (joined as t, fw, tw). */
const CONVERSION_COLUMNS = `t.amount AS transfer_amount, t.to_amount AS transfer_to_amount, t.exchange_rate::text AS transfer_rate,
            t.rate_base AS transfer_rate_base, t.rate_quote AS transfer_rate_quote, fw.currency AS transfer_from_currency, tw.currency AS transfer_to_currency`;

interface ConversionColumns {
  kind: WalletMovementKind;
  transferAmount?: string | null;
  transferToAmount?: string | null;
  transferRate?: string | null;
  transferRateBase?: string | null;
  transferRateQuote?: string | null;
  transferFromCurrency?: string | null;
  transferToCurrency?: string | null;
}

/** A movement row's conversion (its other side), and the row without the raw transfer columns. */
export function withConversion<T extends ConversionColumns>(row: T): Omit<T, keyof Omit<ConversionColumns, 'kind'>> & { conversion: ConversionSide | null } {
  const { transferAmount, transferToAmount, transferRate, transferRateBase, transferRateQuote, transferFromCurrency, transferToCurrency, ...rest } = row;
  const conversion =
    transferToAmount && transferRate && transferRateBase && transferRateQuote
      ? row.kind === 'transfer_in'
        ? { amount: transferAmount!, currency: transferFromCurrency!.trim(), rate: normalizeRate(transferRate), rateBase: transferRateBase.trim(), rateQuote: transferRateQuote.trim() }
        : { amount: transferToAmount, currency: transferToCurrency!.trim(), rate: normalizeRate(transferRate), rateBase: transferRateBase.trim(), rateQuote: transferRateQuote.trim() }
      : null;
  return { ...rest, conversion };
}

/** Every wallet movement in a date range (the "current month transactions" feed). */
export async function listLedger(
  q: Queryable,
  range: DateRange,
  { walletId, limit = 500 }: { walletId?: number; limit?: number } = {},
): Promise<LedgerEntry[]> {
  const { rows } = await q.query<Row>(
    `SELECT m.kind, m.source_id, m.wallet_id, w.name AS wallet_name, w.currency, m.date, m.amount, m.description, m.created_at,
            CASE WHEN t.fee_amount > 0 THEN t.fee_amount END AS transfer_fee, t.fee_payer AS transfer_fee_payer,
            CASE WHEN e.fee_amount > 0 THEN e.fee_amount END AS expense_fee,
            ${CONVERSION_COLUMNS}
       FROM wallet_movements m
       JOIN wallets w ON w.id = m.wallet_id
       LEFT JOIN wallet_transfers t ON m.kind IN ('transfer_in', 'transfer_out') AND t.id = m.source_id
       LEFT JOIN wallets fw ON fw.id = t.from_wallet_id
       LEFT JOIN wallets tw ON tw.id = t.to_wallet_id
       LEFT JOIN expense_transactions e ON m.kind = 'expense' AND e.id = m.source_id
      WHERE m.date >= $1 AND m.date < $2
        AND ($3::int IS NULL OR m.wallet_id = $3)
      ORDER BY m.date DESC, m.created_at DESC
      LIMIT $4`,
    [range.start, range.endExclusive, walletId ?? null, limit],
  );
  return mapRows<Omit<LedgerEntry, 'conversion'> & ConversionColumns>(rows).map((r) => ({ ...withConversion(r), currency: r.currency.trim() }));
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
  /** A conversion: the other wallet's side and the rate applied. */
  conversion: ConversionSide | null;
  /** The payment instrument of this wallet's side (P1·S5): read for display only, never part of any figure. */
  instrumentId: number | null;
  instrumentName: string | null;
}

/** The instrument of a movement's own side: the record's, or a transfer's source side (out) or destination side (in). */
const MOVEMENT_INSTRUMENT = `CASE m.kind WHEN 'income' THEN i.instrument_id WHEN 'expense' THEN e.instrument_id
              WHEN 'transfer_out' THEN t.from_instrument_id WHEN 'transfer_in' THEN t.to_instrument_id END`;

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
            CASE WHEN e.fee_amount > 0 THEN e.fee_amount END AS expense_fee,
            ${MOVEMENT_INSTRUMENT} AS instrument_id, pi.name AS instrument_name,
            ${CONVERSION_COLUMNS}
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
       LEFT JOIN payment_instruments pi ON pi.id = ${MOVEMENT_INSTRUMENT}
      WHERE m.wallet_id = $1
      ORDER BY m.date, m.created_at, m.source_id`,
    [walletId],
  );
  return mapRows<Omit<WalletStatementRow, 'conversion'> & ConversionColumns>(rows).map((r) => withConversion(r));
}
