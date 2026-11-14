/** Settings and master data: categories, wallets, income sources. */
import type {
  CategoryCreate,
  CategoryUpdate,
  ExpenseCategory,
  ExpenseCategoryListItem,
  IncomeSource,
  IncomeSourceCreate,
  IncomeSourceListItem,
  IncomeSourceUpdate,
  MasterListQuery,
  MasterStatus,
  Settings,
  SettingsUpdateInput,
  StatusCount,
  Wallet,
  WalletCreate,
  WalletUpdate,
} from '@pfm/shared';
import { appTimeZone } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { buildInsert, buildUpdate, mapRow, mapRows } from '../lib/rows';

type Row = Record<string, unknown>;

export type MasterTable = 'expense_categories' | 'wallets' | 'income_sources';

/** WHERE fragment for a master-data status filter. Values are from a validated enum. */
function statusWhere(status: MasterListQuery['status'], alias = ''): string {
  const col = `${alias}status`;
  if (status === 'all') return 'TRUE';
  if (status === 'current') return `${col} <> 'archived'`;
  return `${col} = '${status}'`;
}

async function one<T>(q: Queryable, sql: string, params: unknown[]): Promise<T | null> {
  const { rows } = await q.query<Row>(sql, params);
  return rows[0] ? mapRow<T>(rows[0]) : null;
}

// ---------------------------------------------------------------- settings

export async function getSettings(q: Queryable): Promise<Settings> {
  const { rows } = await q.query<Row>(
    'SELECT currency_code, language, locale, numbering_system, payday_day, updated_at FROM settings WHERE id = 1',
  );
  // The timezone is system configuration (APP_TIMEZONE), not a stored setting.
  return { ...mapRow<Settings>(rows[0]!), timezone: appTimeZone() };
}

export async function updateSettings(q: Queryable, patch: SettingsUpdateInput): Promise<Settings> {
  const stmt = buildUpdate('settings', 1, patch);
  if (stmt) await q.query(stmt.sql, stmt.params);
  return getSettings(q);
}

// ---------------------------------------------------------------- shared helpers

/**
 * Another row whose normalised name equals `name` (see normalize_name() in
 * migration 0003). `includeArchived` decides whether archived rows count.
 */
export async function findNameConflict(
  q: Queryable,
  table: MasterTable,
  name: string,
  { excludeId, includeArchived }: { excludeId?: number; includeArchived: boolean },
): Promise<{ id: number; name: string; status: MasterStatus } | null> {
  return one(
    q,
    `SELECT id, name, status FROM ${table}
      WHERE normalize_name(name) = normalize_name($1)
        AND ($2::int IS NULL OR id <> $2)
        AND ($3 OR status <> 'archived')
      LIMIT 1`,
    [name, excludeId ?? null, includeArchived],
  );
}

// ---------------------------------------------------------------- categories

const CATEGORY_USAGE =
  '((SELECT count(*) FROM expense_transactions e WHERE e.category_id = c.id) + (SELECT count(*) FROM recurring_transactions r WHERE r.category_id = c.id) + (SELECT count(*) FROM salary_deductions sd WHERE sd.category_id = c.id))::int';

export async function listCategories(
  q: Queryable,
  status: MasterListQuery['status'] = 'all',
): Promise<ExpenseCategoryListItem[]> {
  const { rows } = await q.query<Row>(
    `SELECT c.*, ${CATEGORY_USAGE} AS usage_count
       FROM expense_categories c
      WHERE ${statusWhere(status, 'c.')}
      ORDER BY c.status = 'archived', c.sort_order, c.id`,
  );
  return mapRows<ExpenseCategoryListItem>(rows);
}

export const getCategory = (q: Queryable, id: number) =>
  one<ExpenseCategory>(q, 'SELECT * FROM expense_categories WHERE id = $1', [id]);

export const getCategoryWithUsage = (q: Queryable, id: number) =>
  one<ExpenseCategoryListItem>(q, `SELECT c.*, ${CATEGORY_USAGE} AS usage_count FROM expense_categories c WHERE c.id = $1`, [id]);

export const getSystemCategory = (q: Queryable, name: string) =>
  one<ExpenseCategory>(q, 'SELECT * FROM expense_categories WHERE is_system AND name = $1', [name]);

export async function insertCategory(q: Queryable, input: CategoryCreate): Promise<ExpenseCategory> {
  const { sql, params } = buildInsert('expense_categories', { ...input });
  return (await one<ExpenseCategory>(q, sql, params))!;
}

export async function updateCategory(q: Queryable, id: number, patch: CategoryUpdate): Promise<ExpenseCategory | null> {
  const stmt = buildUpdate('expense_categories', id, { ...patch });
  return stmt ? one<ExpenseCategory>(q, stmt.sql, stmt.params) : getCategory(q, id);
}

/** Hard delete of an unused category. Planning rows (budgets, plan items) go with it. */
export async function deleteCategory(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM budgets WHERE category_id = $1', [id]);
  await q.query('UPDATE payday_plan_items SET category_id = NULL WHERE category_id = $1', [id]);
  await q.query('DELETE FROM expense_categories WHERE id = $1', [id]);
}

// ---------------------------------------------------------------- wallets

/** Every financial record touching the wallet (the movement ledger) plus associations paying from it. */
const WALLET_USAGE = `(
  (SELECT count(*) FROM wallet_movements m WHERE m.wallet_id = w.id) +
  (SELECT count(*) FROM associations a WHERE a.default_wallet_id = w.id) +
  (SELECT count(*) FROM recurring_transactions r WHERE r.wallet_id = w.id OR r.to_wallet_id = w.id) +
  (SELECT count(*) FROM bank_certificates c WHERE c.return_wallet_id = w.id OR c.maturity_wallet_id = w.id) +
  (SELECT count(*) FROM certificate_returns cr WHERE cr.destination_wallet_id = w.id AND cr.status = 'expected') +
  (SELECT count(*) FROM salary_deductions sd WHERE sd.wallet_id = w.id OR sd.to_wallet_id = w.id) +
  (SELECT count(*) FROM salary_schedules ss WHERE ss.wallet_id = w.id) +
  (SELECT count(*) FROM credit_cards cc WHERE cc.wallet_id = w.id)
)::int`;

export async function listWallets(
  q: Queryable,
  status: MasterListQuery['status'] = 'all',
): Promise<(Wallet & { usageCount: number })[]> {
  const { rows } = await q.query<Row>(
    `SELECT w.*, ${WALLET_USAGE} AS usage_count, EXISTS (SELECT 1 FROM credit_cards cc WHERE cc.wallet_id = w.id) AS is_credit_card
       FROM wallets w
      WHERE ${statusWhere(status, 'w.')}
      ORDER BY w.status = 'archived', ${WALLET_ORDER}`,
  );
  return mapRows<Wallet & { usageCount: number }>(rows);
}

/**
 * The account's custom wallet order (settings.wallet_order); wallets not in it
 * — new ones, or all of them before the user arranges them — follow in
 * creation order. Correlated on the row's owner, so it holds in any scope.
 */
export const WALLET_ORDER = `array_position((SELECT s.wallet_order FROM settings s WHERE s.user_id = w.user_id), w.id) NULLS LAST, w.id`;

/** `isCreditCard`: a credit card record is linked to the wallet (never decided by its type). */
export const getWallet = (q: Queryable, id: number) =>
  one<Wallet>(q, 'SELECT w.*, EXISTS (SELECT 1 FROM credit_cards cc WHERE cc.wallet_id = w.id) AS is_credit_card FROM wallets w WHERE w.id = $1', [id]);

export const getWalletUsage = async (q: Queryable, id: number): Promise<number> =>
  (await one<{ usageCount: number }>(q, `SELECT ${WALLET_USAGE} AS usage_count FROM wallets w WHERE w.id = $1`, [id]))
    ?.usageCount ?? 0;

export async function insertWallet(q: Queryable, input: WalletCreate): Promise<Wallet> {
  const { sql, params } = buildInsert('wallets', { ...input });
  return (await one<Wallet>(q, sql, params))!;
}

export async function updateWallet(q: Queryable, id: number, patch: WalletUpdate): Promise<Wallet | null> {
  const stmt = buildUpdate('wallets', id, { ...patch });
  return stmt ? one<Wallet>(q, stmt.sql, stmt.params) : getWallet(q, id);
}

export async function deleteWallet(q: Queryable, id: number): Promise<void> {
  await q.query('UPDATE payday_plan_items SET wallet_id = NULL WHERE wallet_id = $1', [id]);
  await q.query('DELETE FROM wallets WHERE id = $1', [id]);
}

/** Earliest dated movement for a wallet — guards against moving the opening date past history. */
export async function earliestMovementDate(q: Queryable, walletId: number): Promise<string | null> {
  const { rows } = await q.query<{ d: string | null }>('SELECT min(date) AS d FROM wallet_movements WHERE wallet_id = $1', [
    walletId,
  ]);
  return rows[0]?.d ?? null;
}

// ---------------------------------------------------------------- income sources

const SOURCE_USAGE =
  '((SELECT count(*) FROM income_transactions t WHERE t.income_source_id = s.id) + (SELECT count(*) FROM recurring_transactions r WHERE r.income_source_id = s.id) + (SELECT count(*) FROM salary_schedules ss WHERE ss.income_source_id = s.id))::int';

export async function listIncomeSources(
  q: Queryable,
  status: MasterListQuery['status'] = 'all',
): Promise<IncomeSourceListItem[]> {
  const { rows } = await q.query<Row>(
    `SELECT s.*, ${SOURCE_USAGE} AS usage_count
       FROM income_sources s
      WHERE ${statusWhere(status, 's.')}
      ORDER BY s.status = 'archived', s.is_system, s.id`,
  );
  return mapRows<IncomeSourceListItem>(rows);
}

export const getIncomeSource = (q: Queryable, id: number) =>
  one<IncomeSource>(q, 'SELECT * FROM income_sources WHERE id = $1', [id]);

export const getIncomeSourceWithUsage = (q: Queryable, id: number) =>
  one<IncomeSourceListItem>(q, `SELECT s.*, ${SOURCE_USAGE} AS usage_count FROM income_sources s WHERE s.id = $1`, [id]);

export async function insertIncomeSource(q: Queryable, input: IncomeSourceCreate): Promise<IncomeSource> {
  const { sql, params } = buildInsert('income_sources', { ...input });
  return (await one<IncomeSource>(q, sql, params))!;
}

export async function updateIncomeSource(q: Queryable, id: number, patch: IncomeSourceUpdate): Promise<IncomeSource | null> {
  const stmt = buildUpdate('income_sources', id, { ...patch });
  return stmt ? one<IncomeSource>(q, stmt.sql, stmt.params) : getIncomeSource(q, id);
}

export async function deleteIncomeSource(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM income_plans WHERE income_source_id = $1', [id]);
  await q.query('DELETE FROM income_sources WHERE id = $1', [id]);
}

// ---------------------------------------------------------------- status overview

export async function statusCounts(q: Queryable): Promise<StatusCount[]> {
  const { rows } = await q.query<StatusCount>(
    `SELECT 'loan' AS domain, status, count(*)::int AS count FROM loans GROUP BY status
     UNION ALL SELECT 'debt', status, count(*)::int FROM debts GROUP BY status
     UNION ALL SELECT 'association', status, count(*)::int FROM associations GROUP BY status
     UNION ALL SELECT 'category', status, count(*)::int FROM expense_categories GROUP BY status
     UNION ALL SELECT 'wallet', status, count(*)::int FROM wallets GROUP BY status
     UNION ALL SELECT 'incomeSource', status, count(*)::int FROM income_sources GROUP BY status`,
  );
  return rows;
}
