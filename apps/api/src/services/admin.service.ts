/**
 * Platform analytics for administrators.
 *
 * Every figure is computed in PostgreSQL as an aggregate and only the totals
 * leave the database — no user's records are sent to the browser. Queries run
 * with the API's own rights (outside any user's row-level-security scope), so
 * these functions must only be reachable from routes that verified the admin
 * role server-side.
 *
 * Valuation follows the same rules as each user's own dashboard:
 * - wallet balance = opening balance + Σ signed movements up to today
 *   (signs from the engine's WALLET_MOVEMENT_EFFECT, the single source);
 * - gold = each owner's gold current value (engine goldPurchaseSaleValue +
 *   summarizeGoldPortfolio, mirrored in SQL): a 24K purchase whose exact
 *   weight is in the owner's calculator is worth S = (latest 24K sell price +
 *   cash back) × weight, rounded half-up to the piaster; otherwise the
 *   owner's weight-price list (karat + exact weight); a purchase with no
 *   price counts at what was paid (and is reported as unpriced);
 * - certificates = Σ principal not yet redeemed.
 */
import {
  type ActivityItem,
  type SecurityEventItem,
  type AdminHealth,
  type AdminOverview,
  type AdminRange,
  type AdminTransactionStats,
  type AdminUserDetail,
  type AdminUserList,
  type AdminUserRow,
  type AdminUserStats,
  type FeatureUsage,
  type MonthlyActivityPoint,
  type PlatformWealth,
  type UserGrowth,
  WALLET_MOVEMENT_EFFECT,
  type WealthHistory,
  appTimeZone,
  ADMIN_MIN_CONTRIBUTORS,
  type AdminFinancialPrivacy,
} from '@pfm/shared';
import type { Queryable } from '../db/client';
import { HttpError } from '../lib/errors';

export const ACTIVE_WINDOW_DAYS = 30;

const SIGNED_AMOUNT = `CASE m.kind ${Object.entries(WALLET_MOVEMENT_EFFECT)
  .map(([kind, sign]) => `WHEN '${kind}' THEN ${sign}`)
  .join(' ')} END * m.amount`;

const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());

// ---------------------------------------------------------------- wealth

/** Tracked wealth for the whole platform, or for one user. */
export async function wealth(q: Queryable, userId: number | null = null): Promise<PlatformWealth> {
  const { rows } = await q.query<{
    cash: string;
    bank: string;
    wallets: string;
    gold: string;
    gold_grams: string;
    gold_unvalued: number;
    certificates: string;
    certificates_count: number;
  }>(
    `WITH balances AS (
       SELECT w.type, w.opening_balance + coalesce(sum(${SIGNED_AMOUNT}), 0) AS balance
         FROM wallets w
         LEFT JOIN wallet_movements m ON m.wallet_id = w.id AND m.date <= current_date
        WHERE w.status <> 'archived' AND ($1::int IS NULL OR w.user_id = $1)
        GROUP BY w.id
     ),
     gold_values AS (
       SELECT g.weight_grams, g.purchase_price,
              COALESCE(
                (SELECT round((l.sell_price_per_gram + c.cashback_per_gram) * c.weight_grams, 2)
                   FROM gold_calculator_rows c
                   JOIN LATERAL (SELECT gp.sell_price_per_gram FROM gold_pricing gp
                                  WHERE gp.user_id = g.user_id AND gp.karat = 24 ORDER BY gp.date DESC LIMIT 1) l ON true
                  WHERE g.karat = 24 AND c.user_id = g.user_id AND c.weight_grams = g.weight_grams),
                (SELECT p.sale_price FROM gold_weight_prices p
                  WHERE p.user_id = g.user_id AND p.karat = g.karat AND p.weight_grams = g.weight_grams)
              ) AS sale_value
         FROM gold_transactions g
        WHERE g.type = 'buy' AND ($1::int IS NULL OR g.user_id = $1)
     ),
     gold AS (
       SELECT coalesce(sum(coalesce(sale_value, purchase_price)), 0) AS value,
              coalesce(sum(weight_grams), 0) AS grams,
              count(*) FILTER (WHERE sale_value IS NULL)::int AS unvalued
         FROM gold_values
     ),
     certs AS (
       SELECT coalesce(sum(principal), 0) AS principal, count(*)::int AS n
         FROM bank_certificates
        WHERE redeemed_date IS NULL AND ($1::int IS NULL OR user_id = $1)
     )
     SELECT coalesce((SELECT sum(balance) FROM balances WHERE type = 'cash'), 0)::numeric(20,2) AS cash,
            coalesce((SELECT sum(balance) FROM balances WHERE type = 'bank'), 0)::numeric(20,2) AS bank,
            coalesce((SELECT sum(balance) FROM balances WHERE type NOT IN ('cash', 'bank')), 0)::numeric(20,2) AS wallets,
            gold.value::numeric(20,2) AS gold, gold.grams::numeric(20,3)::text AS gold_grams, gold.unvalued AS gold_unvalued,
            certs.principal::numeric(20,2) AS certificates, certs.n AS certificates_count
       FROM gold, certs`,
    [userId],
  );
  const r = rows[0]!;
  const { rows: sums } = await q.query<{ liquid: string; investments: string; total: string }>(
    `SELECT ($3::numeric + $4::numeric + $5::numeric)::numeric(20,2) AS liquid,
            ($1::numeric + $2::numeric)::numeric(20,2) AS investments,
            ($1::numeric + $2::numeric + $3::numeric + $4::numeric + $5::numeric)::numeric(20,2) AS total`,
    [r.gold, r.certificates, r.cash, r.bank, r.wallets],
  );
  return {
    cash: r.cash,
    bank: r.bank,
    wallets: r.wallets,
    gold: r.gold,
    certificates: r.certificates,
    liquid: sums[0]!.liquid,
    investments: sums[0]!.investments,
    total: sums[0]!.total,
    goldGrams: r.gold_grams,
    goldUnvaluedCount: r.gold_unvalued,
    certificatesCount: r.certificates_count,
  };
}

/** Accounts with any financial data (privacy threshold for platform money totals). */
export async function financialContributors(q: Queryable): Promise<number> {
  const { rows } = await q.query<{ n: number }>(
    `SELECT count(DISTINCT user_id)::int AS n FROM (
       SELECT user_id FROM income_transactions UNION SELECT user_id FROM expense_transactions
       UNION SELECT user_id FROM wallet_transfers UNION SELECT user_id FROM gold_transactions
       UNION SELECT user_id FROM bank_certificates UNION SELECT user_id FROM loans UNION SELECT user_id FROM debts
       UNION SELECT user_id FROM wallets WHERE opening_balance <> 0
     ) x`,
  );
  return rows[0]!.n;
}

export function financialPrivacy(contributors: number, min = ADMIN_MIN_CONTRIBUTORS): AdminFinancialPrivacy {
  return { minContributors: min, contributors, suppressed: contributors < min };
}

/** Record today's platform wealth (one row per day; later runs that day refresh it). */
export async function snapshotWealth(q: Queryable): Promise<void> {
  const w = await wealth(q);
  await q.query(
    `INSERT INTO platform_wealth_snapshots (day, cash, bank, wallets, gold, certificates, total, users, contributors)
     VALUES (current_date, $1, $2, $3, $4, $5, $6, (SELECT count(*) FROM users), $7)
     ON CONFLICT (day) DO UPDATE SET cash = EXCLUDED.cash, bank = EXCLUDED.bank, wallets = EXCLUDED.wallets, gold = EXCLUDED.gold,
       certificates = EXCLUDED.certificates, total = EXCLUDED.total, users = EXCLUDED.users, contributors = EXCLUDED.contributors`,
    [w.cash, w.bank, w.wallets, w.gold, w.certificates, w.total, await financialContributors(q)],
  );
}

// ---------------------------------------------------------------- overview

async function userStats(q: Queryable): Promise<AdminUserStats> {
  const { rows } = await q.query<Omit<AdminUserStats, 'activeWindowDays' | 'plans'> & { free: number; trial: number; pro: number; premium: number }>(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE status = 'active' AND last_active_at >= now() - make_interval(days => $1))::int AS active,
            count(*) FILTER (WHERE created_at >= date_trunc('day', now()))::int AS "newToday",
            count(*) FILTER (WHERE created_at >= now() - interval '7 days')::int AS "newLast7Days",
            count(*) FILTER (WHERE created_at >= date_trunc('month', now()))::int AS "newThisMonth",
            count(*) FILTER (WHERE role = 'admin')::int AS admins,
            count(*) FILTER (WHERE status = 'suspended')::int AS suspended,
            count(*) FILTER (WHERE plan = 'free')::int AS free,
            count(*) FILTER (WHERE plan = 'trial')::int AS trial,
            count(*) FILTER (WHERE plan = 'pro')::int AS pro,
            count(*) FILTER (WHERE plan = 'premium')::int AS premium
       FROM users`,
    [ACTIVE_WINDOW_DAYS],
  );
  const { free, trial, pro, premium, ...rest } = rows[0]!;
  return { ...rest, activeWindowDays: ACTIVE_WINDOW_DAYS, plans: { free, trial, pro, premium } };
}

async function transactionStats(q: Queryable, userId: number | null = null): Promise<AdminTransactionStats> {
  const { rows } = await q.query<AdminTransactionStats>(
    `WITH i AS (SELECT count(*)::int AS n, coalesce(sum(amount), 0) AS s FROM income_transactions WHERE $1::int IS NULL OR user_id = $1),
          e AS (SELECT count(*)::int AS n, coalesce(sum(amount), 0) AS s FROM expense_transactions WHERE $1::int IS NULL OR user_id = $1),
          t AS (SELECT count(*)::int AS n, coalesce(sum(amount), 0) AS s FROM wallet_transfers WHERE $1::int IS NULL OR user_id = $1)
     SELECT (i.n + e.n + t.n) AS count,
            i.n AS "incomeCount", i.s::numeric(20,2) AS "incomeTotal",
            e.n AS "expenseCount", e.s::numeric(20,2) AS "expenseTotal",
            t.n AS "transferCount", t.s::numeric(20,2) AS "transferTotal",
            (i.s + e.s + t.s)::numeric(20,2) AS "activityTotal"
       FROM i, e, t`,
    [userId],
  );
  return rows[0]!;
}

const FINANCIAL_TABLES = [
  'income_transactions',
  'expense_transactions',
  'wallet_transfers',
  'wallets',
  'expense_categories',
  'income_sources',
  'loans',
  'loan_repayments',
  'debts',
  'debt_repayments',
  'associations',
  'association_payments',
  'association_payouts',
  'budgets',
  'income_plans',
  'monthly_income_plans',
  'payday_plans',
  'payday_plan_items',
  'gold_transactions',
  'gold_pricing',
  'gold_weight_prices',
  'bank_certificates',
  'certificate_returns',
];

async function health(q: Queryable, env: { emailConfigured: boolean; aiConfigured?: boolean; production: boolean }): Promise<AdminHealth> {
  const started = performance.now();
  let latency: number | null = null;
  let ok = false;
  try {
    await q.query('SELECT 1');
    latency = Number((performance.now() - started).toFixed(1));
    ok = true;
  } catch {
    /* reported as degraded */
  }
  const { rows } = await q.query<{ records: number; version: string | null; size: string | null }>(
    `SELECT (${FINANCIAL_TABLES.map((t) => `(SELECT count(*) FROM ${t})`).join(' + ')})::int AS records,
            (SELECT max(id) FROM schema_migrations) AS version`,
  );
  let size: number | null = null;
  try {
    const s = await q.query<{ size: string }>('SELECT pg_database_size(current_database())::text AS size');
    size = Number(s.rows[0]!.size);
  } catch {
    size = null; // not available on every PostgreSQL host
  }
  return {
    status: ok ? 'ok' : 'degraded',
    databaseLatencyMs: latency,
    databaseSizeBytes: size,
    records: rows[0]!.records,
    schemaVersion: rows[0]!.version,
    serverTime: new Date().toISOString(),
    timezone: appTimeZone(),
    emailConfigured: env.emailConfigured,
    aiConfigured: env.aiConfigured ?? false,
    environment: env.production ? 'production' : 'development',
  };
}

export async function overview(q: Queryable, env: { emailConfigured: boolean; aiConfigured?: boolean; production: boolean }, minContributors = ADMIN_MIN_CONTRIBUTORS): Promise<AdminOverview> {
  const users = await userStats(q);
  // Platform money totals only when no individual's finances could be inferred from them.
  const privacy = financialPrivacy(await financialContributors(q), minContributors);
  const w = privacy.suppressed ? null : await wealth(q);
  const stats = await transactionStats(q);
  const transactions = privacy.suppressed
    ? { ...stats, incomeTotal: null, expenseTotal: null, transferTotal: null, activityTotal: null }
    : stats;
  const { rows: subs } = await q.query<{ active: number; trialing: number; mrr: string }>(
    `SELECT count(*) FILTER (WHERE status = 'active')::int AS active,
            count(*) FILTER (WHERE status = 'trialing')::int AS trialing,
            coalesce(sum(CASE WHEN status = 'active' THEN CASE billing_interval WHEN 'year' THEN amount / 12 ELSE amount END END), 0)::numeric(20,2) AS mrr
       FROM subscriptions`,
  );
  const { rows: arr } = await q.query<{ arr: string }>('SELECT ($1::numeric * 12)::numeric(20,2) AS arr', [subs[0]!.mrr]);
  return {
    generatedAt: new Date().toISOString(),
    users,
    wealth: w,
    transactions,
    financialPrivacy: privacy,
    subscriptions: { ...subs[0]!, arr: arr[0]!.arr, billingEnabled: false },
    health: await health(q, env),
  };
}

// ---------------------------------------------------------------- time series

const RANGES: Record<AdminRange, { unit: 'day' | 'week' | 'month'; buckets: number; days: number }> = {
  '7d': { unit: 'day', buckets: 7, days: 7 },
  '30d': { unit: 'day', buckets: 30, days: 30 },
  '90d': { unit: 'week', buckets: 13, days: 90 },
  '1y': { unit: 'month', buckets: 12, days: 365 },
};

export async function userGrowth(q: Queryable, range: AdminRange): Promise<UserGrowth> {
  const { unit, buckets } = RANGES[range];
  const { rows } = await q.query<{ start: string; registrations: number; total_accounts: number }>(
    `WITH b AS (
       SELECT generate_series(date_trunc($1, now()) - ($2::int - 1) * ('1 ' || $1)::interval, date_trunc($1, now()), ('1 ' || $1)::interval) AS bucket
     )
     SELECT b.bucket::date::text AS start,
            (SELECT count(*)::int FROM users u WHERE u.created_at >= b.bucket AND u.created_at < b.bucket + ('1 ' || $1)::interval) AS registrations,
            (SELECT count(*)::int FROM users u WHERE u.created_at < b.bucket + ('1 ' || $1)::interval) AS total_accounts
       FROM b ORDER BY b.bucket`,
    [unit, buckets],
  );
  return { range, bucket: unit, points: rows.map((r) => ({ start: r.start, registrations: r.registrations, totalAccounts: r.total_accounts })) };
}

/** Records per month (by transaction date) over the last 12 months. */
export async function monthlyActivity(q: Queryable): Promise<MonthlyActivityPoint[]> {
  const { rows } = await q.query<MonthlyActivityPoint>(
    `WITH m AS (
       SELECT generate_series(date_trunc('month', current_date) - interval '11 months', date_trunc('month', current_date), interval '1 month')::date AS month
     )
     SELECT m.month::text AS month,
            (SELECT count(*)::int FROM income_transactions WHERE date >= m.month AND date < (m.month + interval '1 month')::date) AS income,
            (SELECT count(*)::int FROM expense_transactions WHERE date >= m.month AND date < (m.month + interval '1 month')::date) AS expenses,
            (SELECT count(*)::int FROM wallet_transfers WHERE date >= m.month AND date < (m.month + interval '1 month')::date) AS transfers
       FROM m ORDER BY m.month`,
  );
  return rows;
}

export async function wealthHistory(q: Queryable, range: AdminRange, minContributors = ADMIN_MIN_CONTRIBUTORS): Promise<WealthHistory> {
  const { rows } = await q.query<{ day: string; cash: string; bank: string; wallets: string; gold: string; certificates: string; total: string; users: number }>(
    `SELECT day::text AS day, cash, bank, wallets, gold, certificates, total, users
       FROM platform_wealth_snapshots
      WHERE day > current_date - $1::int AND coalesce(contributors, 0) >= $2
      ORDER BY day`,
    // Days recorded before contributors were tracked have none, so they stay hidden.
    [RANGES[range].days, minContributors],
  );
  const privacy = financialPrivacy(await financialContributors(q), minContributors);
  const { rows: first } = await q.query<{ day: string | null }>('SELECT min(day)::text AS day FROM platform_wealth_snapshots');
  return { range, privacy, trackingSince: first[0]!.day, points: rows };
}

// ---------------------------------------------------------------- feature usage

/** Features backed by their own records: users with ≥ 1 record, and the record count. */
const RECORD_FEATURES: [feature: string, from: string][] = [
  ['income', 'income_transactions'],
  ['expenses', 'expense_transactions'],
  ['transfers', 'wallet_transfers'],
  ['gold', "gold_transactions WHERE type = 'buy'"],
  ['certificates', 'bank_certificates'],
  ['associations', 'associations'],
  ['loans', 'loans'],
  ['debts', 'debts'],
  ['budget', 'budgets'],
  ['income_planning', '(SELECT user_id FROM monthly_income_plans UNION ALL SELECT user_id FROM income_plans) x'],
  ['payday', '(SELECT user_id FROM salary_schedules UNION ALL SELECT user_id FROM salary_deductions) x'],
  ['recurring', 'recurring_transactions'],
  ['credit_cards', 'credit_cards'],
  ['installments', 'credit_card_installment_plans'],
  ['investments', 'investment_portfolios'],
  ['clouds', 'investment_clouds'],
  ['investment_goals', 'investment_goals'],
];
/** Features without records of their own: measured by tracked actions. */
const EVENT_FEATURES = ['dashboard', 'reports', 'wallets', 'settings', 'import_export'];

export async function featureUsage(q: Queryable): Promise<FeatureUsage[]> {
  const recordRows = RECORD_FEATURES.map(([f, from]) => `SELECT '${f}' AS feature, count(DISTINCT user_id)::int AS users, count(*)::int AS records, 'records' AS source FROM ${from}`);
  const eventRows = EVENT_FEATURES.map(
    (f) => `SELECT '${f}', count(DISTINCT user_id)::int, count(*)::int, 'events' FROM activity_events WHERE feature = '${f}'`,
  );
  const { rows } = await q.query<{ feature: string; users: number; records: number; source: 'records' | 'events'; viewers: number; percent: string }>(
    `WITH usage AS (${[...recordRows, ...eventRows].join(' UNION ALL ')}),
          viewers AS (SELECT feature, count(DISTINCT user_id)::int AS n FROM activity_events WHERE kind = 'viewed' GROUP BY feature),
          total AS (SELECT count(*) AS n FROM users)
     SELECT u.feature, u.users, u.records, u.source, coalesce(v.n, 0) AS viewers,
            coalesce(round(100.0 * u.users / nullif(total.n, 0), 2), 0)::numeric(6,2)::text AS percent
       FROM usage u CROSS JOIN total LEFT JOIN viewers v ON v.feature = u.feature
      ORDER BY u.users DESC, u.records DESC`,
  );
  return rows.map((r) => ({ feature: r.feature, users: r.users, usersPercent: r.percent, records: r.records, viewers: r.viewers, source: r.source }));
}

// ---------------------------------------------------------------- activity

const ACTIVITY_SELECT = `SELECT e.id::int AS id, e.kind, e.feature, e.created_at, e.user_id, u.email
   FROM activity_events e JOIN users u ON u.id = e.user_id`;

const toActivity = (r: { id: number; kind: string; feature: string | null; created_at: Date; user_id: number; email: string }): ActivityItem => ({
  id: r.id,
  kind: r.kind,
  feature: r.feature,
  createdAt: iso(r.created_at)!,
  userId: r.user_id,
  email: r.email,
});

/** Newest first; page views are left out unless asked for. Cursor: the last id seen. */
export async function recentActivity(q: Queryable, { before, limit, includeViews }: { before?: number; limit: number; includeViews: boolean }): Promise<ActivityItem[]> {
  const { rows } = await q.query<Parameters<typeof toActivity>[0]>(
    `${ACTIVITY_SELECT}
      WHERE ($1::bigint IS NULL OR e.id < $1) AND ($2::boolean OR e.kind <> 'viewed')
      ORDER BY e.id DESC LIMIT $3`,
    [before ?? null, includeViews, limit],
  );
  return rows.map(toActivity);
}

// ---------------------------------------------------------------- users

const USER_ROW = `u.id, u.email, u.phone, u.role, u.status, u.plan, u.created_at, u.last_login_at, u.last_active_at,
  ((SELECT count(*) FROM income_transactions x WHERE x.user_id = u.id)
 + (SELECT count(*) FROM expense_transactions x WHERE x.user_id = u.id)
 + (SELECT count(*) FROM wallet_transfers x WHERE x.user_id = u.id))::int AS transactions`;

type UserRowDb = {
  id: number;
  email: string;
  phone: string | null;
  role: AdminUserRow['role'];
  status: AdminUserRow['status'];
  plan: AdminUserRow['plan'];
  created_at: Date;
  last_login_at: Date | null;
  last_active_at: Date | null;
  transactions: number;
};

const toUserRow = (r: UserRowDb): AdminUserRow => ({
  id: r.id,
  email: r.email,
  phone: r.phone,
  role: r.role,
  status: r.status,
  plan: r.plan,
  createdAt: iso(r.created_at)!,
  lastLoginAt: iso(r.last_login_at),
  lastActiveAt: iso(r.last_active_at),
  transactions: r.transactions,
});

export interface UserListQuery {
  search?: string;
  role?: AdminUserRow['role'];
  status?: AdminUserRow['status'];
  plan?: AdminUserRow['plan'];
  activity?: 'active' | 'inactive';
  sort: 'newest' | 'oldest' | 'last_active';
  page: number;
  pageSize: number;
}

const SORTS: Record<UserListQuery['sort'], string> = {
  newest: 'u.created_at DESC, u.id DESC',
  oldest: 'u.created_at ASC, u.id ASC',
  last_active: 'u.last_active_at DESC NULLS LAST, u.id DESC',
};

/** One query for the page (per-row counts use the user_id indexes), one for the total. */
export async function listUsers(q: Queryable, f: UserListQuery): Promise<AdminUserList> {
  const where = `WHERE ($1::text IS NULL OR u.email ILIKE $1 ESCAPE '\\' OR u.phone LIKE $1 ESCAPE '\\')
      AND ($2::text IS NULL OR u.role = $2)
      AND ($3::text IS NULL OR u.status = $3)
      AND ($4::text IS NULL OR u.plan = $4)
      AND ($5::text IS NULL
           OR ($5 = 'active' AND u.last_active_at >= now() - make_interval(days => ${ACTIVE_WINDOW_DAYS}))
           OR ($5 = 'inactive' AND (u.last_active_at IS NULL OR u.last_active_at < now() - make_interval(days => ${ACTIVE_WINDOW_DAYS}))))`;
  const term = f.search?.trim() ? `%${f.search.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const params = [term, f.role ?? null, f.status ?? null, f.plan ?? null, f.activity ?? null];
  const { rows } = await q.query<UserRowDb>(
    `SELECT ${USER_ROW} FROM users u ${where} ORDER BY ${SORTS[f.sort]} LIMIT $6 OFFSET $7`,
    [...params, f.pageSize, (f.page - 1) * f.pageSize],
  );
  const { rows: total } = await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM users u ${where}`, params);
  return { items: rows.map(toUserRow), total: total[0]!.n, page: f.page, pageSize: f.pageSize };
}

export async function userDetail(q: Queryable, userId: number): Promise<AdminUserDetail> {
  const { rows } = await q.query<UserRowDb & { active_sessions: number; password_changed_at: Date | null }>(
    `SELECT ${USER_ROW}, u.password_changed_at,
            (SELECT count(*)::int FROM sessions s WHERE s.user_id = u.id AND s.expires_at > now()) AS active_sessions
       FROM users u WHERE u.id = $1`,
    [userId],
  );
  const row = rows[0];
  if (!row) throw new HttpError(404, 'NOT_FOUND', 'المستخدم غير موجود');
  // Usage only: counts of records, never amounts or balances (an administrator must not see a person's finances).
  const tx = await transactionStats(q, userId);
  const { rows: counts } = await q.query<{
    gold: number;
    associations: number;
    loans: number;
    debts: number;
    wallets: number;
    certificates: number;
    cards: number;
    plans: number;
    portfolios: number;
    clouds: number;
    recurring: number;
  }>(
    `SELECT (SELECT count(*)::int FROM gold_transactions WHERE user_id = $1 AND type = 'buy') AS gold,
            (SELECT count(*)::int FROM credit_cards WHERE user_id = $1) AS cards,
            (SELECT count(*)::int FROM credit_card_installment_plans WHERE user_id = $1) AS plans,
            (SELECT count(*)::int FROM investment_portfolios WHERE user_id = $1) AS portfolios,
            (SELECT count(*)::int FROM investment_clouds WHERE user_id = $1) AS clouds,
            (SELECT count(*)::int FROM recurring_transactions WHERE user_id = $1) AS recurring,
            (SELECT count(*)::int FROM wallets WHERE user_id = $1 AND status <> 'archived') AS wallets,
            (SELECT count(*)::int FROM bank_certificates WHERE user_id = $1) AS certificates,
            (SELECT count(*)::int FROM associations WHERE user_id = $1) AS associations,
            (SELECT count(*)::int FROM loans WHERE user_id = $1) AS loans,
            (SELECT count(*)::int FROM debts WHERE user_id = $1) AS debts`,
    [userId],
  );
  const { rows: events } = await q.query<Parameters<typeof toActivity>[0]>(
    `${ACTIVITY_SELECT} WHERE e.user_id = $1 AND e.kind <> 'viewed' ORDER BY e.id DESC LIMIT 15`,
    [userId],
  );
  const c = counts[0]!;
  return {
    user: { ...toUserRow(row), activeSessions: row.active_sessions, passwordChangedAt: iso(row.password_changed_at) },
    finances: {
      transactions: tx.count,
      incomeCount: tx.incomeCount,
      expenseCount: tx.expenseCount,
      transferCount: tx.transferCount,
      wallets: c.wallets,
      certificates: c.certificates,
      goldPurchases: c.gold,
      associations: c.associations,
      loans: c.loans,
      debts: c.debts,
      creditCards: c.cards,
      installmentPlans: c.plans,
      investmentPortfolios: c.portfolios,
      clouds: c.clouds,
      recurring: c.recurring,
    },
    recentActivity: events.map(toActivity),
  };
}

// ---------------------------------------------------------------- security log


/** Newest first, keyset-paged. Pseudonymous by design: no passwords, tokens or IP addresses exist in this table. */
export async function securityEvents(q: Queryable, f: { kind?: string; before?: number; limit: number }): Promise<SecurityEventItem[]> {
  const { rows } = await q.query<{ id: number | string; kind: string; user_id: number | null; email: string | null; subject_hash: string | null; client_hash: string | null; detail: Record<string, unknown>; created_at: Date }>(
    `SELECT e.id, e.kind, e.user_id, u.email, e.subject_hash, e.client_hash, e.detail, e.created_at
       FROM security_events e LEFT JOIN users u ON u.id = e.user_id
      WHERE ($1::text IS NULL OR e.kind = $1) AND ($2::bigint IS NULL OR e.id < $2)
      ORDER BY e.id DESC LIMIT $3`,
    [f.kind ?? null, f.before ?? null, f.limit],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    kind: r.kind,
    userId: r.user_id,
    userEmail: r.email,
    subjectHash: r.subject_hash,
    clientHash: r.client_hash,
    detail: r.detail ?? {},
    createdAt: new Date(r.created_at).toISOString(),
  }));
}
