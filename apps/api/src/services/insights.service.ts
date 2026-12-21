/**
 * Financial intelligence (P5) — read-only analysis of the account's own records
 * (packages/shared/src/insights has the rules). Every input comes from the
 * service that owns it: the expenses and income pages' monthly figures, the
 * monthly report (net worth, liquidity), the budget, the financial calendar's
 * scheduled items, the payday plan and the asset payment plans. Nothing here
 * creates, changes or deletes a financial record: the only writes are the
 * daily net-worth snapshot, the account's alert settings and what it dismissed.
 *
 * Amounts are in the account's currency; other currencies are counted and
 * stated, never mixed in.
 */
import {
  type Anomaly,
  type AlertSettings,
  type AlertSettingsUpdate,
  type CalendarEvent,
  type CashFlowForecast,
  type DashboardOverview,
  DEFAULT_ALERT_SETTINGS,
  type ExistingRule,
  FORECAST_HISTORY_DAYS,
  type ForecastItem,
  type HealthScore,
  type InsightTransaction,
  type IsoDate,
  type MonthSpending,
  type MonthlyReport,
  type NetWorthBreakdown,
  type NetWorthSnapshot,
  type NetWorthView,
  type Period,
  type PeriodSummary,
  type Recommendation,
  type RecurringCandidate,
  type SmartAlert,
  type SmartAlerts,
  type SpendingAnalysis,
  type SummaryPeriod,
  Money,
  addDays,
  alertNotice,
  allocationOf,
  analyzeSpending,
  buildMonthlyReport,
  daysBetween,
  detectAnomalies,
  detectRecurring,
  forecastCashFlow,
  formatMoney,
  healthScore,
  isCardWallet,
  netWorthChanges,
  periodOf,
  periodSummary,
  previousPeriod,
  recommend,
  spendingPatterns,
  thinHistory,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { ValidationError } from '../lib/errors';
import { readMemo } from '../lib/read-memo';
import { runAsTenant } from '../db/tenant';
import type { MarketData } from '../market-data/provider';
import { plansFor } from './asset-plans.service';
import { getMonthlyBudget } from './budget.service';
import { getCalendar } from './calendar.service';
import { accountCurrency, currencyOnly, viewJoin } from './currency.service';
import { getExpenseSummary } from './expense.service';
import { getIncomeSummary } from './income.service';
import { type NewNotification, notify } from './notifications.service';
import { getDashboardOverview } from './dashboard.service';
import { getMonthlyReport } from './report.service';
import { paymentsBetween } from './salary.service';
import { listWalletsWithBalances } from './wallet.service';

/** How far back the transaction-level analyses look. */
const HISTORY_DAYS = 185;

// ---------------------------------------------------------------- inputs

/** Expenses and income of a date range in the account's currency, each flagged when a known schedule created it. */
export async function insightTransactions(q: Queryable, from: IsoDate, to: IsoDate): Promise<InsightTransaction[]> {
  return readMemo(`insightTransactions:${from}:${to}`, () => readInsightTransactions(q, from, to));
}

async function readInsightTransactions(q: Queryable, from: IsoDate, to: IsoDate): Promise<InsightTransaction[]> {
  const view = await currencyOnly(q);
  const { rows } = await q.query<{
    kind: 'expense' | 'income';
    id: number;
    date: string;
    amount: string;
    category_id: number | null;
    category_name: string | null;
    wallet_id: number;
    wallet_name: string;
    description: string | null;
    scheduled: boolean;
  }>(
    `SELECT 'expense' AS kind, t.id, t.date::text AS date, round(t.amount * fx.factor, 2)::text AS amount, t.category_id, c.name AS category_name,
            t.wallet_id, w.name AS wallet_name, t.description,
            (EXISTS (SELECT 1 FROM recurring_occurrences o JOIN recurring_transactions r ON r.id = o.recurring_id AND r.user_id = o.user_id
                      WHERE r.kind = 'expense' AND o.status = 'created' AND o.transaction_id = t.id)
             OR EXISTS (SELECT 1 FROM association_payments x WHERE x.expense_transaction_id = t.id)
             OR EXISTS (SELECT 1 FROM asset_payments x WHERE x.cost_expense_id = t.id)
             OR EXISTS (SELECT 1 FROM salary_deduction_payments x WHERE x.expense_transaction_id = t.id)
             OR EXISTS (SELECT 1 FROM debt_repayments x WHERE x.cost_expense_id = t.id)
             OR EXISTS (SELECT 1 FROM credit_card_installment_plans x WHERE t.id IN (x.purchase_expense_id, x.interest_expense_id, x.fees_expense_id))) AS scheduled
       FROM expense_transactions t
       JOIN expense_categories c ON c.id = t.category_id
       JOIN wallets w ON w.id = t.wallet_id ${viewJoin(view, 'w')}
      WHERE t.date BETWEEN $1 AND $2
     UNION ALL
     SELECT 'income', t.id, t.date::text, round(t.amount * fx.factor, 2)::text, t.income_source_id, s.name, t.wallet_id, w.name, t.description,
            (EXISTS (SELECT 1 FROM recurring_occurrences o JOIN recurring_transactions r ON r.id = o.recurring_id AND r.user_id = o.user_id
                      WHERE r.kind = 'income' AND o.status = 'created' AND o.transaction_id = t.id)
             OR EXISTS (SELECT 1 FROM salary_receipts x WHERE x.income_transaction_id = t.id)
             OR EXISTS (SELECT 1 FROM certificate_returns x WHERE x.income_transaction_id = t.id)
             OR EXISTS (SELECT 1 FROM bank_certificates x WHERE x.maturity_income_transaction_id = t.id))
       FROM income_transactions t
       JOIN income_sources s ON s.id = t.income_source_id
       JOIN wallets w ON w.id = t.wallet_id ${viewJoin(view, 'w')}
      WHERE t.date BETWEEN $1 AND $2
      ORDER BY 3, 2`,
    [from, to],
  );
  return rows.map((r) => ({
    kind: r.kind,
    id: r.id,
    date: r.date,
    amount: Money.of(r.amount).toString(),
    categoryId: r.category_id,
    categoryName: r.category_name,
    walletId: r.wallet_id,
    walletName: r.wallet_name,
    description: r.description,
    scheduled: r.scheduled,
  }));
}

async function existingRules(q: Queryable): Promise<ExistingRule[]> {
  const { rows } = await q.query<{ kind: ExistingRule['kind']; name: string; amount: string; category_id: number | null; income_source_id: number | null; wallet_id: number; status: string }>(
    'SELECT kind, name, amount::text AS amount, category_id, income_source_id, wallet_id, status FROM recurring_transactions',
  );
  return rows.map((r) => ({ kind: r.kind, name: r.name, amount: r.amount, categoryId: r.kind === 'income' ? r.income_source_id : r.category_id, walletId: r.wallet_id, status: r.status }));
}

export async function dismissedKeys(q: Queryable): Promise<Set<string>> {
  const { rows } = await q.query<{ key: string }>('SELECT key FROM insight_dismissals');
  return new Set(rows.map((r) => r.key));
}

export async function dismiss(q: Queryable, key: string): Promise<void> {
  await q.query('INSERT INTO insight_dismissals (key) VALUES ($1) ON CONFLICT (user_id, key) DO NOTHING', [key]);
}

export async function undismiss(q: Queryable, key: string): Promise<void> {
  await q.query('DELETE FROM insight_dismissals WHERE key = $1', [key]);
}

/** One month as the expenses page reads it. */
async function monthSpending(q: Queryable, period: Period): Promise<MonthSpending> {
  const s = await getExpenseSummary(q, period);
  return {
    period,
    total: s.total,
    count: s.count,
    categories: s.byCategory
      .filter((c) => c.count > 0 || !Money.of(c.amount).isZero())
      .map((c) => ({ id: c.id, name: c.name, color: c.color, amount: c.amount, count: c.count, subcategories: c.subcategories ?? [] })),
    daily: s.daily,
  };
}

function periodsBefore(period: Period, n: number): Period[] {
  const out: Period[] = [];
  let p = period;
  for (let i = 0; i < n; i++) {
    p = previousPeriod(p);
    out.unshift(p);
  }
  return out;
}

/** Income and expenses of the last `n` complete months (the expenses and income pages' totals), oldest first. */
async function completeMonths(q: Queryable, today: IsoDate, n: number): Promise<{ period: Period; label: string; income: string; expenses: string }[]> {
  const periods = periodsBefore(periodOf(today), n);
  return Promise.all(
    periods.map(async (p) => {
      const [e, i] = await Promise.all([getExpenseSummary(q, p), getIncomeSummary(q, p)]);
      return { period: p, label: e.label, income: i.total, expenses: e.total };
    }),
  );
}

// ---------------------------------------------------------------- spending, summary, patterns

/** A month's spending against the month before, the same month last year and the average of the five before it. */
export async function spending(q: Queryable, period: Period, today: IsoDate): Promise<SpendingAnalysis & { patterns: ReturnType<typeof spendingPatterns>; recurring: RecurringCandidate[] }> {
  const window = [...periodsBefore(period, 5), period];
  const lastYear = { year: period.year - 1, month: period.month };
  const [months, ly, txs, rules, dismissed] = await Promise.all([
    Promise.all(window.map((p) => monthSpending(q, p))),
    monthSpending(q, lastYear),
    insightTransactions(q, addDays(today, -HISTORY_DAYS), today),
    existingRules(q),
    dismissedKeys(q),
  ]);
  const analysis = analyzeSpending(months, today, Money.of(ly.total).isZero() ? null : ly);
  return { ...analysis, patterns: spendingPatterns(txs, today), recurring: detectRecurring(txs.filter((t) => t.kind === 'expense'), rules, today, dismissed) };
}

export async function summary(q: Queryable, period: SummaryPeriod, today: IsoDate): Promise<PeriodSummary> {
  const [txs, settings, dismissed, budget, calendar] = await Promise.all([
    insightTransactions(q, addDays(today, -HISTORY_DAYS), today),
    getAlertSettings(q),
    dismissedKeys(q),
    getMonthlyBudget(q, periodOf(today)),
    getCalendar(q, { from: addDays(today, 1), to: addDays(today, 7), types: [], status: 'all' }, today),
  ]);
  const anomalies = detectAnomalies(txs, today, { spikePercent: settings.spendingChangePercent, minAmount: settings.minAmount }, dismissed);
  const account = await accountCurrency(q);
  const upcoming = calendar.events.filter((e) => CASH_FLOW[e.source] === 'out' && e.status !== 'done' && e.status !== 'skipped' && e.amount !== null && e.currency === account);
  return periodSummary(period, today, txs, {
    anomalies: anomalies.length,
    upcoming: { count: upcoming.length, amount: Money.sum(upcoming.map((e) => e.amount!)).toString(), days: 7 },
    overBudget: budget.lines.filter((l) => l.status === 'over_budget').map((l) => l.name),
  });
}

export async function anomalies(q: Queryable, today: IsoDate): Promise<{ today: IsoDate; anomalies: Anomaly[]; settings: AlertSettings }> {
  const [txs, settings, dismissed] = await Promise.all([insightTransactions(q, addDays(today, -HISTORY_DAYS), today), getAlertSettings(q), dismissedKeys(q)]);
  return { today, settings, anomalies: detectAnomalies(txs, today, { spikePercent: settings.spendingChangePercent, minAmount: settings.minAmount }, dismissed) };
}

export async function recurringCandidates(q: Queryable, today: IsoDate): Promise<{ today: IsoDate; candidates: RecurringCandidate[] }> {
  const [txs, rules, dismissed] = await Promise.all([insightTransactions(q, addDays(today, -HISTORY_DAYS), today), existingRules(q), dismissedKeys(q)]);
  return { today, candidates: detectRecurring(txs, rules, today, dismissed) };
}

// ---------------------------------------------------------------- forecast

/** How each calendar source moves the money in the wallets (a certificate's principal or a loan repaid to you comes back in; a transfer stays inside). */
const CASH_FLOW: Record<CalendarEvent['source'], 'in' | 'out' | null> = {
  recurring_income: 'in',
  recurring_expense: 'out',
  recurring_transfer: null,
  salary: 'in',
  debt_installment: 'out',
  card_payment: 'out',
  association_payment: 'out',
  association_collection: 'in',
  certificate_return: 'in',
  certificate_maturity: 'in',
  debt_due: 'out',
  loan_due: 'in',
  freelance_payment: 'in',
  life_event_payment: null,
  life_event_target: null,
  task: null,
};

export async function forecast(q: Queryable, today: IsoDate): Promise<CashFlowForecast> {
  const end = addDays(today, 90);
  const [account, wallets, calendar, salary, assetRows, txs, first] = await Promise.all([
    accountCurrency(q),
    listWalletsWithBalances(q, { status: 'active' }),
    getCalendar(q, { from: today, to: end, types: [], status: 'all' }, today),
    paymentsBetween(q, today, end, today),
    q.query<{ id: number; details: Record<string, unknown> | null }>(`SELECT id, details FROM assets WHERE status = 'owned'`),
    insightTransactions(q, addDays(today, -FORECAST_HISTORY_DAYS), today),
    q.query<{ d: string | null }>(
      `SELECT least((SELECT min(date) FROM expense_transactions), (SELECT min(date) FROM income_transactions), (SELECT min(opening_date) FROM wallets))::text AS d`,
    ),
  ]);
  const items: ForecastItem[] = [];
  let unknownAmounts = 0;
  let otherCurrency = 0;
  for (const e of [...calendar.overdueBefore, ...calendar.events]) {
    const flow = CASH_FLOW[e.source];
    if (!flow || e.status === 'done' || e.status === 'skipped') continue;
    if (e.currency !== account) {
      otherCurrency++;
      continue;
    }
    if (e.amount === null) {
      unknownAmounts++;
      continue;
    }
    items.push({ date: e.date, flow, amount: e.amount, walletId: e.walletId, source: e.source, name: e.name, overdue: e.status === 'overdue' });
  }
  // Salary deductions not tied to a recurring rule (a linked one is already the rule's own calendar item).
  for (const p of salary.payments) {
    for (const d of p.deductions) {
      if (d.source !== 'deduction' || d.recurringId !== null || d.status === 'paid' || d.status === 'skipped') continue;
      if (d.amount === null) {
        unknownAmounts++;
        continue;
      }
      items.push({ date: d.dueDate, flow: 'out', amount: d.amount, walletId: salary.schedule.walletId, source: 'salary_deduction', name: d.name, overdue: d.overdue });
    }
  }
  // Asset installments, maintenance and fees still to pay (the asset plans; the calendar does not list them).
  const plans = await plansFor(q, assetRows.rows.map((r) => ({ id: r.id, details: r.details ?? {} })), today);
  const names = new Map((await q.query<{ id: number; name: string }>(`SELECT id, name FROM assets WHERE status = 'owned'`)).rows.map((r) => [r.id, r.name]));
  for (const [assetId, plan] of plans) {
    for (const l of plan.lines) {
      if (l.status === 'paid' || Money.of(l.remaining).isZero() || !l.resolvedDate || l.resolvedDate > end) continue;
      items.push({ date: l.resolvedDate, flow: 'out', amount: l.remaining, walletId: null, source: 'asset_payment', name: `${names.get(assetId) ?? ''} — ${l.label}`, overdue: l.resolvedDate < today });
    }
  }
  const firstDay = first.rows[0]?.d ?? today;
  return forecastCashFlow({
    today,
    currency: account,
    // Money owned: every wallet but a credit card's ledger, decided by the card link as in the net position
    // (never by the wallet type — a "card" wallet without a credit card holds money like any other).
    wallets: wallets
      .filter((w) => !isCardWallet(w) && w.currency === account)
      .map((w) => ({ walletId: w.id, name: w.name, balance: w.balance.balance })),
    items,
    variable: txs.filter((t) => t.kind === 'expense' && !t.scheduled).map((t) => ({ date: t.date, amount: t.amount, walletId: t.walletId })),
    historyDays: Math.max(0, Math.min(FORECAST_HISTORY_DAYS, daysBetween(firstDay, today))),
    unknownAmounts,
    otherCurrency,
    salaryScheduled: !salary.schedule.isDefault,
  });
}

// ---------------------------------------------------------------- health, recommendations

interface Context {
  report: MonthlyReport;
  months: Awaited<ReturnType<typeof completeMonths>>;
  forecast: CashFlowForecast;
}

async function context(q: Queryable, market: MarketData, today: IsoDate): Promise<Context> {
  const [report, months, fc] = await Promise.all([getMonthlyReport(q, periodOf(today), market), completeMonths(q, today, 6), forecast(q, today)]);
  return { report, months, forecast: fc };
}

function healthOf(c: Context): HealthScore {
  const thirty = c.forecast.horizons.find((h) => h.days === 30)!;
  return healthScore({
    months: c.months.map((m) => ({ label: m.label, income: m.income, expenses: m.expenses })),
    liquidity: c.report.money.availableLiquidity,
    totalAssets: c.report.money.totalAssets,
    totalLiabilities: c.report.money.totalLiabilities,
    obligations30: thirty.scheduledOut,
  });
}

export async function health(q: Queryable, market: MarketData, today: IsoDate): Promise<HealthScore & { today: IsoDate }> {
  return { today, ...healthOf(await context(q, market, today)) };
}

export async function recommendations(q: Queryable, market: MarketData, today: IsoDate): Promise<{ today: IsoDate; recommendations: Recommendation[]; health: HealthScore }> {
  const c = await context(q, market, today);
  const last = previousPeriod(periodOf(today));
  const [analysis, budget, rec, dismissed] = await Promise.all([spending(q, last, today), getMonthlyBudget(q, periodOf(today)), recurringCandidates(q, today), dismissedKeys(q)]);
  const recent = c.months.slice(-3);
  const avg = (pick: (m: (typeof recent)[number]) => string) => (recent.length ? Money.sum(recent.map(pick)).dividedBy(recent.length).toString() : '0.00');
  const h = healthOf(c);
  const list = recommend({
    spending: analysis,
    budget: budget.lines.map((l) => ({ categoryId: l.categoryId, name: l.name, budget: l.budget, actual: l.actual, status: l.status })),
    health: h,
    forecast: c.forecast,
    recurring: rec.candidates,
    monthlyExpenses: avg((m) => m.expenses),
    monthlyIncome: avg((m) => m.income),
    liquidity: c.report.money.availableLiquidity,
  });
  return { today, health: h, recommendations: list.filter((r) => !dismissed.has(r.key)) };
}

// ---------------------------------------------------------------- net worth

function breakdownOf(r: MonthlyReport): NetWorthBreakdown {
  const m = r.money;
  return {
    wallets: m.totalWalletBalance,
    cardCredit: m.creditCardCredit,
    loans: r.loans.outstanding,
    gold: m.goldValue,
    silver: m.silverValue,
    certificates: m.certificatesValue,
    stocks: m.stocksValue,
    clouds: m.cloudsValue,
    assets: m.assetsValue,
    debts: r.debts.outstanding,
    cardDebt: m.creditCardDebt,
    assetInstallments: m.assetInstallments,
  };
}

/** Today's net worth (the monthly report of the dashboard overview), saved as today's snapshot (replacing an earlier one of the same day). */
export async function recordNetWorth(q: Queryable, market: MarketData, today: IsoDate): Promise<{ report: MonthlyReport; overview: DashboardOverview }> {
  const overview = await getDashboardOverview(q, periodOf(today), today, market);
  const report = buildMonthlyReport(overview);
  const m = report.money;
  await q.query(
    `INSERT INTO net_worth_snapshots (day, currency, total_assets, total_liabilities, net_worth, liquidity, breakdown)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
     ON CONFLICT (user_id, day) DO UPDATE SET currency = EXCLUDED.currency, total_assets = EXCLUDED.total_assets, total_liabilities = EXCLUDED.total_liabilities,
       net_worth = EXCLUDED.net_worth, liquidity = EXCLUDED.liquidity, breakdown = EXCLUDED.breakdown`,
    [today, report.view?.account ?? (await accountCurrency(q)), m.totalAssets, m.totalLiabilities, m.netFinancialPosition, m.availableLiquidity, JSON.stringify(breakdownOf(report))],
  );
  return { report, overview };
}

export async function netWorth(q: Queryable, market: MarketData, today: IsoDate): Promise<NetWorthView> {
  const { report, overview: o } = await recordNetWorth(q, market, today);
  const { rows } = await q.query<{ day: string; total_assets: string; total_liabilities: string; net_worth: string; liquidity: string }>(
    `SELECT day::text AS day, total_assets::text, total_liabilities::text, net_worth::text, liquidity::text FROM net_worth_snapshots WHERE day <= $1 ORDER BY day`,
    [today],
  );
  const points: NetWorthSnapshot[] = rows.map((r) => ({ day: r.day, totalAssets: r.total_assets, totalLiabilities: r.total_liabilities, netWorth: r.net_worth, liquidity: r.liquidity }));
  const m = report.money;
  const breakdown = breakdownOf(report);
  return {
    asOf: today,
    currency: report.view?.account ?? (await accountCurrency(q)),
    totalAssets: m.totalAssets,
    totalLiabilities: m.totalLiabilities,
    netWorth: m.netFinancialPosition,
    liquidity: m.availableLiquidity,
    breakdown,
    allocation: allocationOf(breakdown, m.totalAssets),
    assetsByCategory: o.assets.byCategory.filter((c) => c.count > 0).map((c) => ({ category: c.category, count: c.count, value: c.attributableValue })),
    caveats: {
      unpricedHoldings: o.investments.stocks.unpricedHoldings,
      staleHoldings: o.investments.stocks.staleHoldings,
      unvaluedPortfolios: o.investments.stocks.unvaluedPortfolios,
      unvaluedGoldPieces: o.investments.gold.unvaluedCount + o.investments.silver.unvaluedCount,
      excludedAssets: o.assets.excludedCount,
    },
    history: thinHistory(points, today),
    since: points[0]?.day ?? null,
    changes: netWorthChanges(points, m.netFinancialPosition, today),
  };
}

// ---------------------------------------------------------------- alerts

type SettingsRow = {
  low_balance_enabled: boolean;
  low_balance_threshold: string;
  spending_change_enabled: boolean;
  spending_change_percent: number;
  anomalies_enabled: boolean;
  forecast_enabled: boolean;
  budget_enabled: boolean;
  due_enabled: boolean;
  due_days: number;
  certificates_enabled: boolean;
  min_amount: string;
  updated_at: Date | string | null;
};

const toSettings = (r: SettingsRow | undefined): AlertSettings =>
  r
    ? {
        lowBalanceEnabled: r.low_balance_enabled,
        lowBalanceThreshold: Money.of(r.low_balance_threshold).toString(),
        spendingChangeEnabled: r.spending_change_enabled,
        spendingChangePercent: r.spending_change_percent,
        anomaliesEnabled: r.anomalies_enabled,
        forecastEnabled: r.forecast_enabled,
        budgetEnabled: r.budget_enabled,
        dueEnabled: r.due_enabled,
        dueDays: r.due_days,
        certificatesEnabled: r.certificates_enabled,
        minAmount: Money.of(r.min_amount).toString(),
        updatedAt: r.updated_at === null ? null : new Date(r.updated_at).toISOString(),
      }
    : DEFAULT_ALERT_SETTINGS;

export async function getAlertSettings(q: Queryable): Promise<AlertSettings> {
  const { rows } = await q.query<SettingsRow>('SELECT * FROM alert_settings');
  return toSettings(rows[0]);
}

const COLUMNS: Record<keyof AlertSettingsUpdate, string> = {
  lowBalanceEnabled: 'low_balance_enabled',
  lowBalanceThreshold: 'low_balance_threshold',
  spendingChangeEnabled: 'spending_change_enabled',
  spendingChangePercent: 'spending_change_percent',
  anomaliesEnabled: 'anomalies_enabled',
  forecastEnabled: 'forecast_enabled',
  budgetEnabled: 'budget_enabled',
  dueEnabled: 'due_enabled',
  dueDays: 'due_days',
  certificatesEnabled: 'certificates_enabled',
  minAmount: 'min_amount',
};

export function saveAlertSettings(db: Database, input: AlertSettingsUpdate): Promise<AlertSettings> {
  return db.transaction(async (tx) => {
    const merged = { ...(await getAlertSettings(tx)), ...input };
    // The low-balance alert has no limit of ours: turned on, it needs the user's own.
    if (merged.lowBalanceEnabled && !Money.of(merged.lowBalanceThreshold).isPositive()) throw new ValidationError({ lowBalanceThreshold: 'اكتب الحد اللي تحب يوصلك تنبيه لما الرصيد يقل عنه' });
    const keys = Object.keys(COLUMNS) as (keyof AlertSettingsUpdate)[];
    const { rows } = await tx.query<SettingsRow>(
      `INSERT INTO alert_settings (${keys.map((k) => COLUMNS[k]).join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})
       ON CONFLICT (user_id) DO UPDATE SET ${keys.map((k) => `${COLUMNS[k]} = EXCLUDED.${COLUMNS[k]}`).join(', ')}
       RETURNING *`,
      keys.map((k) => merged[k]),
    );
    return toSettings(rows[0]);
  });
}

/** Everything the alerts list shows today, by the account's settings (dismissed ones left out). */
export async function smartAlerts(q: Queryable, today: IsoDate): Promise<SmartAlerts> {
  const [settings, dismissed, account, wallets, budget, txs, calendar] = await Promise.all([
    getAlertSettings(q),
    dismissedKeys(q),
    accountCurrency(q),
    listWalletsWithBalances(q, { status: 'active' }),
    getMonthlyBudget(q, periodOf(today)),
    insightTransactions(q, addDays(today, -HISTORY_DAYS), today),
    getCalendar(q, { from: today, to: addDays(today, 30), types: [], status: 'all' }, today),
  ]);
  const alerts: SmartAlert[] = [];
  if (settings.lowBalanceEnabled) {
    // A credit card's ledger is never "running low" (it owes, see the card alerts); any other wallet can be.
    for (const w of wallets.filter((x) => !isCardWallet(x) && x.currency === account)) {
      const balance = Money.of(w.balance.balance);
      if (balance.gte(settings.lowBalanceThreshold)) continue;
      // A wallet never used (no opening balance, nothing in or out) is not "running low".
      if (Money.of(w.balance.openingBalance).isZero() && Money.of(w.balance.totalInflow).isZero() && Money.of(w.balance.totalOutflow).isZero()) continue;
      alerts.push({
        key: `low_balance:${w.id}:${today}`,
        kind: 'low_balance',
        severity: balance.isNegative() ? 'critical' : 'warning',
        date: today,
        params: { walletId: w.id, wallet: w.name, balance: balance.toString(), threshold: settings.lowBalanceThreshold },
        actionUrl: `/wallets?id=${w.id}`,
        dismissible: true,
      });
    }
  }
  if (settings.forecastEnabled) {
    const fc = await forecast(q, today);
    if (fc.shortfall && fc.shortfall.date <= addDays(today, 30)) {
      alerts.push({ key: `forecast_shortfall:${fc.shortfall.date}`, kind: 'forecast_shortfall', severity: 'critical', date: fc.shortfall.date, params: { date: fc.shortfall.date, balance: fc.shortfall.balance }, actionUrl: '/insights/forecast', dismissible: true });
    }
  }
  const found = detectAnomalies(txs, today, { spikePercent: settings.spendingChangePercent, minAmount: settings.minAmount }, new Set());
  for (const a of found) {
    if (a.kind === 'category_spike' ? !settings.spendingChangeEnabled : !settings.anomaliesEnabled) continue;
    const r = a.reason;
    const params: SmartAlert['params'] = { category: a.categoryName, amount: a.amount, wallet: a.walletName, transactionIds: a.transactionIds.join(',') };
    if (r.code === 'unusual_expense') Object.assign(params, { typical: r.typical, times: r.times });
    if (r.code === 'category_spike') Object.assign(params, { baseline: r.baseline, percent: r.increasePercent });
    if (r.code === 'possible_duplicate') Object.assign(params, { days: r.days });
    alerts.push({ key: a.key, kind: a.kind, severity: a.severity === 'warning' ? 'warning' : 'info', date: a.date, params, actionUrl: a.kind === 'category_spike' ? '/budget' : `/expenses?id=${a.transactionIds.at(-1)}`, dismissible: true });
  }
  if (settings.budgetEnabled) {
    for (const l of budget.lines) {
      if (l.status !== 'over_budget' && l.status !== 'near_limit') continue;
      alerts.push({
        key: `${l.status === 'over_budget' ? 'over_budget' : 'near_budget'}:${l.categoryId}:${today.slice(0, 7)}`,
        kind: l.status === 'over_budget' ? 'over_budget' : 'near_budget',
        severity: l.status === 'over_budget' ? 'warning' : 'info',
        date: today,
        params: { category: l.name, budget: l.budget, actual: l.actual, percent: l.usagePercent },
        actionUrl: '/budget',
        dismissible: true,
      });
    }
  }
  const horizon = addDays(today, settings.dueDays);
  for (const e of [...calendar.overdueBefore, ...calendar.events]) {
    if (e.status === 'done' || e.status === 'skipped') continue;
    const certificate = e.source === 'certificate_maturity' || e.source === 'certificate_return';
    if (certificate) {
      if (!settings.certificatesEnabled) continue;
      if (e.source === 'certificate_return' && e.date > horizon) continue; // maturities: the whole 30 days
    } else {
      if (!settings.dueEnabled || CASH_FLOW[e.source] !== 'out' || e.date > horizon) continue;
    }
    const installment = e.source === 'debt_installment' || e.source === 'association_payment';
    alerts.push({
      key: `due:${e.key}`,
      kind: certificate ? 'certificate' : installment ? 'installment' : 'due',
      severity: e.status === 'overdue' ? 'warning' : 'info',
      date: e.date,
      params: { source: e.source, name: e.name, amount: e.amount, currency: e.currency, status: e.status, number: e.number, count: e.count },
      actionUrl: e.url,
      dismissible: e.status !== 'overdue',
    });
  }
  const visible = alerts.filter((a) => !dismissed.has(a.key));
  const rank = { critical: 0, warning: 1, info: 2 } as const;
  visible.sort((a, b) => rank[a.severity] - rank[b.severity] || (a.date < b.date ? -1 : a.date > b.date ? 1 : a.key.localeCompare(b.key)));
  return { today, settings, alerts: visible, dismissed: alerts.length - visible.length };
}

/**
 * The daily job's part for one account (in its own row-level security scope): today's net-worth snapshot, and the
 * notifications due for its alerts — a new low balance (once a week per wallet), a coming shortfall (once per day
 * it is expected), a spending change (once a month per category), an unusual expense and a possible duplicate
 * (once each) — only those switched on and not dismissed. The notifications are sent by the caller.
 */
export async function dailyInsights(q: Queryable, market: MarketData, today: IsoDate): Promise<NewNotification[]> {
  await recordNetWorth(q, market, today);
  const { alerts } = await smartAlerts(q, today);
  const week = addDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 1) % 7)); // Saturday of this week
  const out: NewNotification[] = [];
  for (const a of alerts) {
    if (!['low_balance', 'forecast_shortfall', 'category_spike', 'unusual_expense', 'possible_duplicate'].includes(a.kind)) continue;
    const p = { ...a.params };
    for (const k of ['balance', 'threshold', 'amount', 'typical', 'baseline'] as const) if (typeof p[k] === 'string') p[k] = formatMoney(p[k] as string);
    const { title, message } = alertNotice({ ...a, params: p });
    const dedupeKey = a.kind === 'low_balance' ? `insight:low_balance:${a.params.walletId}:${week}` : `insight:${a.key}`;
    out.push({ category: 'financial', type: a.kind, title, message, actionUrl: notificationUrl(a), metadata: { key: a.key }, dedupeKey });
  }
  return out;
}

/** Links that open on the web as well as in the app. */
function notificationUrl(a: SmartAlert): string {
  if (a.kind === 'low_balance') return '/wallets';
  if (a.kind === 'forecast_shortfall') return '/calendar';
  if (a.kind === 'category_spike') return '/budget';
  return a.actionUrl ?? '/expenses';
}

/**
 * Every account with records (the daily job): the net worth snapshot for all of them; smart-alert notifications
 * only for accounts that use the mobile app — a phone registered for notifications, or alert settings saved there.
 * The website has no alert settings yet, so a website-only account gets no new notifications (user's decision,
 * 2026-12-07).
 */
export async function dailyInsightsForAll(db: Database, market: MarketData, today: IsoDate, onError?: (userId: number, err: unknown) => void): Promise<{ users: number; notified: number }> {
  const { rows } = await db.query<{ id: number; alerts: boolean }>(
    `SELECT u.id,
            EXISTS (SELECT 1 FROM mobile_push_devices d WHERE d.user_id = u.id) OR EXISTS (SELECT 1 FROM alert_settings s WHERE s.user_id = u.id) AS alerts
       FROM users u WHERE u.status = 'active' AND EXISTS (SELECT 1 FROM wallets w WHERE w.user_id = u.id) ORDER BY u.id`,
  );
  const out = { users: 0, notified: 0 };
  for (const { id, alerts } of rows) {
    try {
      if (!alerts) {
        await runAsTenant(db, id, (t) => recordNetWorth(t, market, today));
        out.users++;
        continue;
      }
      // Computed in the account's own scope; notifications are written by the system connection (as every reminder is).
      const notices = await runAsTenant(db, id, (t) => dailyInsights(t, market, today));
      out.users++;
      for (const n of notices) if (await notify(db, id, n)) out.notified++;
    } catch (err) {
      onError?.(id, err);
    }
  }
  return out;
}
