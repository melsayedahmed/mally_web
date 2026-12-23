/**
 * Income and expense transactions: filtered/paged lists with display names
 * joined at read time, single-row access, edits, deletes and the exact
 * NUMERIC aggregates behind the monthly summaries.
 */
import { hasSubcategories } from './reference.repo';
import type {
  DateBounds,
  DateRange,
  ExpenseListItem,
  ExpenseUpdate,
  IncomeListItem,
  IncomeUpdate,
  MasterStatus,
  Period,
} from '@pfm/shared';
import type { Queryable } from '../db/client';
import { normalizeRate } from '@pfm/shared';
import { buildUpdate, likePattern, mapRow, mapRows } from '../lib/rows';
import { type ReportView, viewJoin } from '../services/currency.service';
import { spendingSource } from './spending.repo';

type Row = Record<string, unknown>;

interface TxSpec {
  table: 'income_transactions' | 'expense_transactions';
  /** FROM … JOIN clause producing the list columns. */
  from: string;
  select: string;
  /** Column for the reference filter (source / category). */
  refColumn: string;
  sortColumns: Record<string, string>;
  searchColumns: string[];
  /** The record kind's tag links (transaction colour tags). */
  tagTable: 'income_transaction_tags' | 'expense_transaction_tags';
}

/** The record's tags as [{ id, name, color }], by name (organising only: read here, never summed). */
const tagsOf = (tagTable: TxSpec['tagTable']) =>
  `coalesce((SELECT json_agg(json_build_object('id', g.id, 'name', g.name, 'color', g.color) ORDER BY normalize_name(g.name), g.id)
              FROM ${tagTable} tl JOIN transaction_tags g ON g.id = tl.tag_id WHERE tl.transaction_id = t.id), '[]'::json) AS tags`;

/** The record's payment instrument (P1·S5): read here for display and filtering, never summed. */
const INSTRUMENT_SELECT = 'pi.name AS instrument_name, pi.kind AS instrument_kind';
const INSTRUMENT_JOIN = 'LEFT JOIN payment_instruments pi ON pi.id = t.instrument_id';

const INCOME: TxSpec = {
  table: 'income_transactions',
  select: `t.*, w.name AS wallet_name, w.color AS wallet_color, w.currency AS currency, s.name AS income_source_name, ${INSTRUMENT_SELECT},
    CASE WHEN EXISTS (SELECT 1 FROM certificate_returns cr WHERE cr.income_transaction_id = t.id)
           OR EXISTS (SELECT 1 FROM bank_certificates bc WHERE bc.maturity_income_transaction_id = t.id)
         THEN 'certificate'
         WHEN EXISTS (SELECT 1 FROM freelance_receipts fr WHERE fr.income_transaction_id = t.id) THEN 'freelance'
         WHEN EXISTS (SELECT 1 FROM association_payouts ap WHERE ap.income_transaction_id = t.id) THEN 'association' END AS linked_to,
    ${tagsOf('income_transaction_tags')}`,
  from: `income_transactions t
    JOIN wallets w ON w.id = t.wallet_id
    JOIN income_sources s ON s.id = t.income_source_id
    ${INSTRUMENT_JOIN}`,
  refColumn: 't.income_source_id',
  sortColumns: { date: 't.date', amount: 't.amount', wallet: 'w.name', source: 's.name', createdAt: 't.created_at' },
  searchColumns: ['t.notes', 't.description', 'w.name', 's.name', 't.amount::text', 'pi.name'],
  tagTable: 'income_transaction_tags',
};

/** The expense list, with its subcategory's name once migration 0140 is applied (API tests build older databases). */
const expenseSpec = (sub: boolean): TxSpec => ({
  table: 'expense_transactions',
  select: `t.*, w.name AS wallet_name, w.color AS wallet_color, w.currency AS currency, c.name AS category_name, c.color AS category_color, ${sub ? 'sc.name' : 'NULL::text'} AS subcategory_name, ${INSTRUMENT_SELECT},
    CASE WHEN EXISTS (SELECT 1 FROM association_payments ap WHERE ap.expense_transaction_id = t.id) THEN 'association'
         WHEN t.transfer_id IS NOT NULL THEN 'transfer'
         WHEN t.fee_for_expense_id IS NOT NULL THEN 'expense_fee'
         WHEN EXISTS (SELECT 1 FROM credit_card_installment_plans ip WHERE t.id IN (ip.purchase_expense_id, ip.interest_expense_id, ip.fees_expense_id)) THEN 'installment_plan'
         WHEN EXISTS (SELECT 1 FROM debt_repayments dr WHERE dr.cost_expense_id = t.id) THEN 'debt'
         WHEN EXISTS (SELECT 1 FROM asset_payments xp WHERE xp.cost_expense_id = t.id) THEN 'asset' END AS linked_to,
    fe.id AS fee_expense_id, pe.amount AS parent_amount,
    tr.amount AS transfer_amount, tr.fee_payer AS transfer_fee_payer,
    CASE WHEN tr.fee_payer = 'source' THEN (tr.amount + t.amount)::numeric(14,2) END AS outgoing_total,
    ${tagsOf('expense_transaction_tags')}`,
  // A transfer fee shows the whole operation (transfer + fee); `amount` — what is summed — stays the fee.
  from: `expense_transactions t
    JOIN wallets w ON w.id = t.wallet_id
    JOIN expense_categories c ON c.id = t.category_id
    ${sub ? 'LEFT JOIN expense_subcategories sc ON sc.id = t.subcategory_id' : ''}
    LEFT JOIN wallet_transfers tr ON tr.id = t.transfer_id
    LEFT JOIN expense_transactions fe ON fe.fee_for_expense_id = t.id
    LEFT JOIN expense_transactions pe ON pe.id = t.fee_for_expense_id
    ${INSTRUMENT_JOIN}`,
  refColumn: 't.category_id',
  sortColumns: { date: 't.date', amount: 't.amount', wallet: 'w.name', category: 'c.name', createdAt: 't.created_at' },
  searchColumns: ['t.notes', 't.description', 'w.name', 'c.name', 't.amount::text', 'pi.name', ...(sub ? ['sc.name'] : [])],
  tagTable: 'expense_transaction_tags',
});
const EXPENSE_SPECS = { with: expenseSpec(true), without: expenseSpec(false) };
const expenseSpecFor = async (q: Queryable) => ((await hasSubcategories(q)) ? EXPENSE_SPECS.with : EXPENSE_SPECS.without);

export interface TxFilter {
  bounds: DateBounds;
  walletId?: number;
  currency?: string;
  refId?: number;
  /** Expenses: only this subcategory. */
  subcategoryId?: number;
  /** Only records made with this payment instrument. */
  instrumentId?: number;
  search?: string;
  /** Only records carrying any of these tags. */
  tagIds?: readonly number[];
  sortBy: string;
  sortDir: 'asc' | 'desc';
  page: number;
  pageSize: number;
}

function whereClause(spec: TxSpec, f: Omit<TxFilter, 'sortBy' | 'sortDir' | 'page' | 'pageSize'>) {
  const params: unknown[] = [];
  const conds: string[] = [];
  const add = (sql: (p: string) => string, value: unknown) => {
    params.push(value);
    conds.push(sql(`$${params.length}`));
  };
  if (f.bounds.start) add((p) => `t.date >= ${p}`, f.bounds.start);
  if (f.bounds.endExclusive) add((p) => `t.date < ${p}`, f.bounds.endExclusive);
  if (f.walletId) add((p) => `t.wallet_id = ${p}`, f.walletId);
  if (f.currency) add((p) => `w.currency = ${p}`, f.currency);
  if (f.refId) add((p) => `${spec.refColumn} = ${p}`, f.refId);
  if (f.subcategoryId) add((p) => `t.subcategory_id = ${p}`, f.subcategoryId);
  if (f.instrumentId) add((p) => `t.instrument_id = ${p}`, f.instrumentId);
  if (f.search) add((p) => `(${spec.searchColumns.map((c) => `${c} ILIKE ${p}`).join(' OR ')})`, likePattern(f.search));
  if (f.tagIds?.length) add((p) => `EXISTS (SELECT 1 FROM ${spec.tagTable} tl WHERE tl.transaction_id = t.id AND tl.tag_id = ANY(${p}::int[]))`, f.tagIds);
  return { where: conds.length ? conds.join(' AND ') : 'TRUE', params };
}

async function listTx<T>(q: Queryable, spec: TxSpec, f: TxFilter) {
  const { where, params } = whereClause(spec, f);
  const sort = spec.sortColumns[f.sortBy] ?? 't.date';
  const dir = f.sortDir === 'asc' ? 'ASC' : 'DESC';
  const offset = (f.page - 1) * f.pageSize;
  const [{ rows }, agg] = await Promise.all([
    q.query<Row>(
      `SELECT ${spec.select} FROM ${spec.from} WHERE ${where}
        ORDER BY ${sort} ${dir}, t.id ${dir} LIMIT ${f.pageSize} OFFSET ${offset}`,
      params,
    ),
    // Per currency (amounts of different currencies are never added); the account's first.
    q.query<{ currency: string; n: number; amount: string; account: boolean }>(
      `SELECT w.currency, count(*)::int AS n, sum(t.amount)::numeric(20,2) AS amount, w.currency = account_currency() AS account
         FROM ${spec.from} WHERE ${where} GROUP BY w.currency ORDER BY (w.currency = account_currency()) DESC, w.currency`,
      params,
    ),
  ]);
  const totals = agg.rows.map((r) => ({ currency: r.currency.trim(), amount: r.amount, count: r.n }));
  return {
    items: mapRows<T>(rows),
    total: totals.reduce((n, r) => n + r.count, 0),
    totalAmount: agg.rows.find((r) => r.account)?.amount ?? '0.00',
    totals,
    page: f.page,
    pageSize: f.pageSize,
  };
}

async function getTx<T>(q: Queryable, spec: TxSpec, id: number, forUpdate = false): Promise<T | null> {
  const { rows } = await q.query<Row>(
    `SELECT ${spec.select} FROM ${spec.from} WHERE t.id = $1 ${forUpdate ? 'FOR UPDATE OF t' : ''}`,
    [id],
  );
  return rows[0] ? mapRow<T>(rows[0]) : null;
}

export const listIncome = (q: Queryable, f: TxFilter) => listTx<IncomeListItem>(q, INCOME, f);
/** A rate as typed ("54", not the column's "54.000000"); a database before 0142 has none (null). */
const withForeign = (e: ExpenseListItem): ExpenseListItem => ({
  ...e,
  originalAmount: e.originalAmount ?? null,
  originalCurrency: e.originalCurrency ?? null,
  originalRate: e.originalRate ? normalizeRate(e.originalRate) : null,
});
export const listExpenses = async (q: Queryable, f: TxFilter) => {
  const page = await listTx<ExpenseListItem>(q, await expenseSpecFor(q), f);
  return { ...page, items: page.items.map(withForeign) };
};
export const getIncome = (q: Queryable, id: number, forUpdate = false) => getTx<IncomeListItem>(q, INCOME, id, forUpdate);
export const getExpense = async (q: Queryable, id: number, forUpdate = false) => {
  const row = await getTx<ExpenseListItem>(q, await expenseSpecFor(q), id, forUpdate);
  return row ? withForeign(row) : row;
};

export async function updateIncome(q: Queryable, id: number, patch: IncomeUpdate): Promise<void> {
  const stmt = buildUpdate('income_transactions', id, { ...patch });
  if (stmt) await q.query(stmt.sql, stmt.params);
}

export async function updateExpense(
  q: Queryable,
  id: number,
  patch: Omit<ExpenseUpdate, 'foreign'> & { feeAmount?: string; feeRule?: string | null },
  /** Paid in another currency (0142): given, its three columns are written (null clears them); omitted, kept. */
  foreign?: { amount: string; currency: string; rate: string } | null,
): Promise<void> {
  const original =
    foreign === undefined ? {} : { originalAmount: foreign?.amount ?? null, originalCurrency: foreign?.currency ?? null, originalRate: foreign?.rate ?? null };
  const stmt = buildUpdate('expense_transactions', id, { ...patch, ...original });
  if (stmt) await q.query(stmt.sql, stmt.params);
}

export interface ExpenseValues {
  date: string;
  amount: string;
  walletId: number;
  categoryId: number;
  /** Its subcategory (of categoryId); null/omitted: the category alone. */
  subcategoryId?: number | null;
  description: string | null;
  notes: string | null;
  applyFee: boolean;
  feeAmount: string;
  feeRule: unknown;
  requestId: string | null;
  /** The payment instrument (expenses screen only; every other caller records none). */
  instrumentId?: number | null;
  /** Paid in another currency (0142; the expenses screen only): what was paid, its currency and the rate. */
  foreign?: { amount: string; currency: string; rate: string } | null;
}

/**
 * Insert an expense once per request id: a retry (even a concurrent one)
 * finds the expense the first request created. Returns its id and whether
 * this call created it.
 */
export async function insertExpenseOnce(q: Queryable, v: ExpenseValues): Promise<{ id: number; created: boolean }> {
  // Optional columns only when used (a database before 0140 / 0142 has none of them).
  const extra: [string, unknown][] = [];
  if (v.subcategoryId) extra.push(['subcategory_id', v.subcategoryId]);
  if (v.foreign) extra.push(['original_amount', v.foreign.amount], ['original_currency', v.foreign.currency], ['original_rate', v.foreign.rate]);
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO expense_transactions (date, amount, wallet_id, category_id, description, notes, apply_fee, fee_amount, fee_rule, request_id, instrument_id${extra.map(([c]) => `, ${c}`).join('')})
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11${extra.map((_, i) => `, $${12 + i}`).join('')})
     ON CONFLICT (user_id, request_id) WHERE request_id IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      v.date, v.amount, v.walletId, v.categoryId, v.description, v.notes, v.applyFee, v.feeAmount, v.feeRule === null ? null : JSON.stringify(v.feeRule), v.requestId, v.instrumentId ?? null,
      ...extra.map(([, value]) => value),
    ],
  );
  if (rows[0]) return { id: rows[0].id, created: true };
  return { id: (await findExpenseByRequestId(q, v.requestId!))!, created: false };
}

export async function findExpenseByRequestId(q: Queryable, requestId: string): Promise<number | null> {
  const { rows } = await q.query<{ id: number }>('SELECT id FROM expense_transactions WHERE request_id = $1', [requestId]);
  return rows[0]?.id ?? null;
}

/** The fee row of an expense, kept equal to its recorded fee (removed when there is none). */
export async function syncExpenseFeeRow(
  q: Queryable,
  expenseId: number,
  fee: { amount: string; walletId: number; date: string; categoryId: number; description: string } | null,
): Promise<void> {
  if (!fee) {
    await q.query('DELETE FROM expense_transactions WHERE fee_for_expense_id = $1', [expenseId]);
    return;
  }
  const { rows } = await q.query<{ id: number }>(
    'UPDATE expense_transactions SET amount = $2, wallet_id = $3, date = $4, description = $5 WHERE fee_for_expense_id = $1 RETURNING id',
    [expenseId, fee.amount, fee.walletId, fee.date, fee.description],
  );
  if (rows[0]) return;
  await q.query(
    'INSERT INTO expense_transactions (date, amount, wallet_id, category_id, description, fee_for_expense_id) VALUES ($1, $2, $3, $4, $5, $6)',
    [fee.date, fee.amount, fee.walletId, fee.categoryId, fee.description, expenseId],
  );
}

/** Hard delete; the audit trigger keeps the full deleted row in audit_log. */
export async function deleteIncome(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM income_transactions WHERE id = $1', [id]);
}

export async function deleteExpense(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM expense_transactions WHERE id = $1', [id]);
}

// ---------------------------------------------------------------- aggregates
// Each reads amounts through a report view (currency.service): one currency's
// own rows (by default the account's currency), or every currency converted
// into one: each row converted, `round(t.amount * fx.factor, 2)`, after joining the view on the wallet's currency.

/** Expenses are read as spending: less refunds, in the refund's month (P1·S10). */
const totalsFrom = async (q: Queryable, table: TxSpec['table']) => (table === 'expense_transactions' ? spendingSource(q) : table);

export async function sumInRange(q: Queryable, table: TxSpec['table'], range: DateRange, view: ReportView): Promise<string> {
  const from = await totalsFrom(q, table);
  const { rows } = await q.query<{ total: string }>(
    `SELECT coalesce(sum(round(t.amount * fx.factor, 2)), 0)::numeric(20,2) AS total
       FROM ${from} t JOIN wallets w ON w.id = t.wallet_id ${viewJoin(view, 'w')}
      WHERE t.date >= $1 AND t.date < $2`,
    [range.start, range.endExclusive],
  );
  return rows[0]!.total;
}

export async function countInRange(q: Queryable, table: TxSpec['table'], range: DateRange, view: ReportView): Promise<number> {
  const { rows } = await q.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM ${table} t JOIN wallets w ON w.id = t.wallet_id ${viewJoin(view, 'w')} WHERE t.date >= $1 AND t.date < $2`,
    [range.start, range.endExclusive],
  );
  return rows[0]!.n;
}

export async function dailyInRange(
  q: Queryable,
  table: TxSpec['table'],
  range: DateRange,
  view: ReportView,
): Promise<{ date: string; amount: string; count: number }[]> {
  const from = await totalsFrom(q, table);
  const { rows } = await q.query<{ date: string; amount: string; count: number }>(
    `SELECT t.date, sum(round(t.amount * fx.factor, 2))::numeric(20,2) AS amount, count(*) FILTER (WHERE t.amount > 0)::int AS count
       FROM ${from} t JOIN wallets w ON w.id = t.wallet_id ${viewJoin(view, 'w')}
      WHERE t.date >= $1 AND t.date < $2 GROUP BY t.date`,
    [range.start, range.endExclusive],
  );
  return rows;
}

export async function walletTotalsInRange(
  q: Queryable,
  table: TxSpec['table'],
  range: DateRange,
  view: ReportView,
): Promise<{ id: number; name: string; amount: string; count: number }[]> {
  const from = await totalsFrom(q, table);
  const { rows } = await q.query<{ id: number; name: string; amount: string; count: number }>(
    `SELECT w.id, w.name, sum(round(t.amount * fx.factor, 2))::numeric(20,2) AS amount, count(*) FILTER (WHERE t.amount > 0)::int AS count
       FROM ${from} t JOIN wallets w ON w.id = t.wallet_id ${viewJoin(view, 'w')}
      WHERE t.date >= $1 AND t.date < $2
      GROUP BY w.id, w.name`,
    [range.start, range.endExclusive],
  );
  return rows;
}

/** Every income source with its actual total in the range and its plan for the period. */
export async function sourceTotalsForPeriod(q: Queryable, range: DateRange, period: Period, view: ReportView) {
  const { rows } = await q.query<Row>(
    `SELECT s.id, s.name, s.status, s.expected_monthly_amount, p.expected_amount AS period_plan,
            coalesce(sum(t.amount), 0)::numeric(20,2) AS amount, count(t.id)::int AS count
       FROM income_sources s
       LEFT JOIN (SELECT t.id, t.income_source_id, round(t.amount * fx.factor, 2) AS amount
                    FROM income_transactions t JOIN wallets w ON w.id = t.wallet_id ${viewJoin(view, 'w')}
                   WHERE t.date >= $1 AND t.date < $2) t ON t.income_source_id = s.id
       LEFT JOIN income_plans p ON p.income_source_id = s.id AND p.year = $3 AND p.month = $4
      GROUP BY s.id, p.expected_amount`,
    [range.start, range.endExclusive, period.year, period.month],
  );
  return mapRows<{
    id: number;
    name: string;
    status: MasterStatus;
    expectedMonthlyAmount: string | null;
    periodPlan: string | null;
    amount: string;
    count: number;
  }>(rows);
}

/** Every category with its actual spending in the range and its budget for the period. */
export async function categoryTotalsForPeriod(q: Queryable, range: DateRange, period: Period, view: ReportView) {
  // Spending: expenses less refunds in this month (P1·S10); `count` is the expense records.
  const spending = await spendingSource(q);
  const { rows } = await q.query<Row>(
    `SELECT c.id, c.name, c.color, c.status, c.monthly_budget, b.amount AS period_budget,
            coalesce(sum(t.amount), 0)::numeric(20,2) AS amount, count(t.id) FILTER (WHERE t.amount > 0)::int AS count
       FROM expense_categories c
       LEFT JOIN (SELECT t.id, t.category_id, round(t.amount * fx.factor, 2) AS amount
                    FROM ${spending} t JOIN wallets w ON w.id = t.wallet_id ${viewJoin(view, 'w')}
                   WHERE t.date >= $1 AND t.date < $2) t ON t.category_id = c.id
       LEFT JOIN budgets b ON b.category_id = c.id AND b.year = $3 AND b.month = $4
      GROUP BY c.id, b.amount
      ORDER BY c.sort_order, c.id`,
    [range.start, range.endExclusive, period.year, period.month],
  );
  return mapRows<{
    id: number;
    name: string;
    color: string;
    status: MasterStatus;
    monthlyBudget: string | null;
    periodBudget: string | null;
    amount: string;
    count: number;
  }>(rows);
}

/**
 * Each subcategory's spending in the period (expenses less refunds, in the view's currency) and its own budget:
 * part of its category's, never added again. Empty before migration 0140.
 */
export async function subcategoryTotalsForPeriod(q: Queryable, range: DateRange, view: ReportView) {
  if (!(await hasSubcategories(q))) return [];
  const spending = await spendingSource(q);
  const { rows } = await q.query<Row>(
    `SELECT s.id, s.category_id, s.name, s.monthly_budget,
            coalesce(sum(t.amount), 0)::numeric(20,2) AS amount, count(t.id) FILTER (WHERE t.amount > 0)::int AS count
       FROM expense_subcategories s
       LEFT JOIN (SELECT t.id, t.subcategory_id, round(t.amount * fx.factor, 2) AS amount
                    FROM ${spending} t JOIN wallets w ON w.id = t.wallet_id ${viewJoin(view, 'w')}
                   WHERE t.date >= $1 AND t.date < $2 AND t.subcategory_id IS NOT NULL) t ON t.subcategory_id = s.id
      GROUP BY s.id
      ORDER BY s.category_id, s.sort_order, s.id`,
    [range.start, range.endExclusive],
  );
  return mapRows<{ id: number; categoryId: number; name: string; monthlyBudget: string | null; amount: string; count: number }>(rows);
}

/**
 * Individual expenses in the range, the input of the top-5 ranking: `amount`
 * in the view's currency (ranked by it), with the amount as recorded and its
 * currency (they differ only in a consolidated view).
 */
export async function expensesForRanking(q: Queryable, range: DateRange, view: ReportView) {
  const { rows } = await q.query<Row>(
    `SELECT t.id, t.date, round(t.amount * fx.factor, 2) AS amount, t.amount AS original_amount, w.currency,
            t.category_id, c.name AS category_name, c.color AS category_color,
            w.name AS wallet_name, t.notes, t.description
       FROM expense_transactions t
       JOIN expense_categories c ON c.id = t.category_id
       JOIN wallets w ON w.id = t.wallet_id ${viewJoin(view, 'w')}
      WHERE t.date >= $1 AND t.date < $2`,
    [range.start, range.endExclusive],
  );
  return mapRows<{
    id: number;
    date: string;
    amount: string;
    originalAmount: string;
    currency: string;
    categoryId: number;
    categoryName: string;
    categoryColor: string;
    walletName: string;
    notes: string | null;
    description: string | null;
  }>(rows);
}
