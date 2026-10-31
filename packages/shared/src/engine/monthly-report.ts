/**
 * Monthly financial report — a pure function of the dashboard overview, so the
 * report and the dashboard can never disagree. The only figures added here are
 * combinations of overview values (liquidity, investment value, position).
 *
 *   Net                      = Income − Expenses                         (dashboard)
 *   Available liquidity      = Total wallet balance − Outstanding debts
 *   Investment value         = Gold (sale value where a price exists,
 *                              purchase cost otherwise) + Certificates principal still held
 *                              + Stock portfolios (as the stock page values them) + Savings clouds (actual balance)
 *   Assets value             = Assets & properties counted in net worth: owned,
 *                              not left out, the user's ownership share of the
 *                              latest estimate (never gold, silver or shares —
 *                              those are investments)
 *   Net financial position   = Wallets + Outstanding loans + Investments + Assets − Outstanding debts
 *   Average daily spending   = Monthly expenses ÷ days in month         (expense summary)
 *
 * Remaining association installments are listed but not subtracted from the
 * position: they are matched by the pot the member collects.
 */
import { Money, type MoneyString } from '../money';
import { type Period, periodRange } from '../period';
import type { BudgetTotals, MonthlyBudgetLine } from './budget';
import type { CurrencyHeadline, DashboardOverview, ReportViewInfo } from './dashboard-overview';
import { t } from '../i18n';

export interface MonthlyReport {
  period: Period;
  label: string;
  range: { start: string; end: string };
  summary: { totalIncome: MoneyString; totalExpenses: MoneyString; net: MoneyString; savingsRatePercent: string | null };
  money: {
    totalWalletBalance: MoneyString;
    availableLiquidity: MoneyString;
    investmentValue: MoneyString;
    goldValue: MoneyString;
    silverValue: MoneyString;
    /** goldValue + silverValue: the precious metals together (each counted once; already inside investmentValue). */
    preciousMetalsValue: MoneyString;
    certificatesValue: MoneyString;
    stocksValue: MoneyString;
    cloudsValue: MoneyString;
    /** Assets & properties (their own line, not inside investmentValue). */
    assetsValue: MoneyString;
    netFinancialPosition: MoneyString;
  };
  budget: BudgetTotals & { overBudgetCategories: Pick<MonthlyBudgetLine, 'categoryId' | 'name' | 'budget' | 'actual' | 'usagePercent'>[] };
  loans: { outstanding: MoneyString };
  debts: { outstanding: MoneyString };
  associations: { remaining: MoneyString };
  statistics: {
    highestSpendingCategory: { id: number; name: string; amount: MoneyString; sharePercent: string | null } | null;
    averageDailySpending: MoneyString;
    totalTransactions: number;
    incomeTransactions: number;
    expenseTransactions: number;
    daysInMonth: number;
  };
  /** The report's currency (absent: the account's own) and each currency's own figures. */
  view?: ReportViewInfo;
  byCurrency?: CurrencyHeadline[];
}

export function buildMonthlyReport(o: DashboardOverview): MonthlyReport {
  const range = periodRange(o.period);
  const wallets = Money.of(o.kpis.totalWalletBalance);
  const loans = Money.of(o.kpis.outstandingLoans);
  const debts = Money.of(o.kpis.outstandingDebts);
  // Gold's one current value (priced at sale value, unpriced at cost) — the same figure every screen shows.
  const goldValue = Money.of(o.investments.gold.estimatedCurrentValue);
  // Silver's own current value (its own prices, unpriced pieces at cost), separate from gold's.
  const silverValue = Money.of(o.investments.silver.estimatedCurrentValue);
  const certificatesValue = Money.of(o.investments.certificates.heldPrincipal);
  const stocksValue = Money.of(o.investments.stocks.value);
  const cloudsValue = Money.of(o.investments.stocks.clouds.value);
  const investments = goldValue.plus(silverValue).plus(certificatesValue).plus(stocksValue).plus(cloudsValue);
  const assetsValue = Money.of(o.assets.attributableValue);
  const top = o.expensesByCategory.reduce<DashboardOverview['expensesByCategory'][number] | null>(
    (best, c) => (best === null || Money.of(c.amount).gt(best.amount) ? c : best),
    null,
  );

  return {
    period: o.period,
    label: o.label,
    range: { start: range.start, end: range.end },
    summary: {
      totalIncome: o.kpis.monthlyIncome,
      totalExpenses: o.kpis.monthlyExpenses,
      net: o.kpis.net,
      savingsRatePercent: o.savings.ratePercent,
    },
    money: {
      totalWalletBalance: wallets.toString(),
      availableLiquidity: wallets.minus(debts).toString(),
      investmentValue: investments.toString(),
      goldValue: goldValue.toString(),
      silverValue: silverValue.toString(),
      preciousMetalsValue: goldValue.plus(silverValue).toString(),
      certificatesValue: certificatesValue.toString(),
      stocksValue: stocksValue.toString(),
      cloudsValue: cloudsValue.toString(),
      assetsValue: assetsValue.toString(),
      netFinancialPosition: wallets.plus(loans).plus(investments).plus(assetsValue).minus(debts).toString(),
    },
    budget: {
      ...o.budgetTotals,
      overBudgetCategories: o.budgetAlerts.overBudget.map((l) => ({
        categoryId: l.categoryId,
        name: l.name,
        budget: l.budget,
        actual: l.actual,
        usagePercent: l.usagePercent,
      })),
    },
    loans: { outstanding: loans.toString() },
    debts: { outstanding: debts.toString() },
    associations: { remaining: o.kpis.associationRemaining },
    statistics: {
      highestSpendingCategory: top && !Money.of(top.amount).isZero() ? { id: top.id, name: top.name, amount: top.amount, sharePercent: top.sharePercent } : null,
      averageDailySpending: o.statistics.averageDailySpending,
      totalTransactions: o.statistics.incomeCount + o.statistics.expenseCount,
      incomeTransactions: o.statistics.incomeCount,
      expenseTransactions: o.statistics.expenseCount,
      daysInMonth: o.calendar.weeks.flat().filter((d) => d !== null).length,
    },
    ...(o.view ? { view: o.view } : {}),
    ...(o.byCurrency ? { byCurrency: o.byCurrency } : {}),
  };
}

/**
 * Flatten a report into [section, item, value] rows for CSV/Excel export.
 * Presentation only — every value is taken from the report as computed.
 */
export function monthlyReportRows(r: MonthlyReport): [string, string, string][] {
  const rows: [string, string, string][] = [
    [t('التقرير'), t('الفترة'), r.label],
    [t('الملخص'), t('إجمالي الدخل'), r.summary.totalIncome],
    [t('الملخص'), t('إجمالي المصروفات'), r.summary.totalExpenses],
    [t('الملخص'), t('الصافي'), r.summary.net],
    [t('الملخص'), t('نسبة الادخار %'), r.summary.savingsRatePercent ?? '-'],
    [t('الأموال'), t('إجمالي أرصدة المحافظ'), r.money.totalWalletBalance],
    [t('الأموال'), t('السيولة المتاحة'), r.money.availableLiquidity],
    [t('الأموال'), t('قيمة الاستثمارات'), r.money.investmentValue],
    [t('الأموال'), t('الذهب'), r.money.goldValue],
    [t('الأموال'), t('الفضة'), r.money.silverValue],
    [t('الأموال'), t('الشهادات'), r.money.certificatesValue],
    [t('الأموال'), t('البورصة'), r.money.stocksValue],
    [t('الأموال'), t('سحابات الادخار'), r.money.cloudsValue],
    [t('الأموال'), t('الأصول والممتلكات'), r.money.assetsValue],
    [t('الأموال'), t('صافي المركز المالي'), r.money.netFinancialPosition],
    [t('الميزانية'), t('إجمالي الميزانية'), r.budget.totalBudget],
    [t('الميزانية'), t('الصرف الفعلي'), r.budget.totalActual],
    [t('الميزانية'), t('المتبقي'), r.budget.totalRemaining],
    [t('الميزانية'), t('الاستخدام %'), r.budget.overallUsagePercent ?? '-'],
    [t('الميزانية'), t('تصنيفات تجاوزت الميزانية'), String(r.budget.overBudgetCount)],
    ...r.budget.overBudgetCategories.map((c): [string, string, string] => [t('تجاوز الميزانية'), c.name, `${c.actual} / ${c.budget ?? '-'}`]),
    [t('الالتزامات'), t('سلف لم تُرد'), r.loans.outstanding],
    [t('الالتزامات'), t('ديون لسه عليا'), r.debts.outstanding],
    [t('الالتزامات'), t('المتبقي في الجمعيات'), r.associations.remaining],
    [t('إحصائيات'), t('أعلى تصنيف صرفاً'), r.statistics.highestSpendingCategory ? `${r.statistics.highestSpendingCategory.name} (${r.statistics.highestSpendingCategory.amount})` : '-'],
    [t('إحصائيات'), t('متوسط الصرف اليومي'), r.statistics.averageDailySpending],
    [t('إحصائيات'), t('عدد العمليات'), String(r.statistics.totalTransactions)],
  ];
  return rows;
}

/**
 * Spreadsheet formula injection guard: text that a spreadsheet would run as a
 * formula (=, +, @, tab, CR, or "-" that is not a plain number) gets a leading
 * apostrophe so it is shown as text. Plain numbers, including negative money
 * values, stay numeric.
 */
export function neutralizeCsvCell(v: string): string {
  if (/^-?\d+(\.\d+)?$/.test(v)) return v;
  return /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
}

/** UTF-8 byte order mark (U+FEFF), written as a code point so it stays visible in source. */
export const CSV_BOM = String.fromCharCode(0xfeff);

/** RFC 4180 CSV with a UTF-8 BOM so Excel shows Arabic correctly. */
export function toCsv(rows: string[][]): string {
  const cell = (raw: string) => {
    const v = neutralizeCsvCell(raw);
    return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  return CSV_BOM + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
