/**
 * Monthly financial report — a pure function of the dashboard overview, so the
 * report and the dashboard can never disagree. The only figures added here are
 * combinations of overview values (liquidity, investment value, position).
 *
 *   Net                      = Income − Expenses                         (dashboard)
 *   Available liquidity      = Total wallet balance − Outstanding debts
 *   Investment value         = Gold (market value where a weight price exists,
 *                              purchase cost otherwise) + Certificates principal still held
 *                              + Stock portfolios (as the stock page values them) + Savings clouds (actual balance)
 *   Net financial position   = Wallets + Outstanding loans + Investments − Outstanding debts
 *   Average daily spending   = Monthly expenses ÷ days in month         (expense summary)
 *
 * Remaining association installments are listed but not subtracted from the
 * position: they are matched by the pot the member collects.
 */
import { Money, type MoneyString } from '../money';
import { type Period, periodRange } from '../period';
import type { BudgetTotals, MonthlyBudgetLine } from './budget';
import type { DashboardOverview } from './dashboard-overview';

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
    certificatesValue: MoneyString;
    stocksValue: MoneyString;
    cloudsValue: MoneyString;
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
}

/** Gold at market value where priced, at cost otherwise: invested + profit of the valued part. */
export function goldBookValue(gold: { totalInvested: MoneyString; totalProfit: MoneyString }): MoneyString {
  return Money.of(gold.totalInvested).plus(gold.totalProfit).toString();
}

export function buildMonthlyReport(o: DashboardOverview): MonthlyReport {
  const range = periodRange(o.period);
  const wallets = Money.of(o.kpis.totalWalletBalance);
  const loans = Money.of(o.kpis.outstandingLoans);
  const debts = Money.of(o.kpis.outstandingDebts);
  const goldValue = Money.of(goldBookValue(o.investments.gold));
  const certificatesValue = Money.of(o.investments.certificates.heldPrincipal);
  const stocksValue = Money.of(o.investments.stocks.value);
  const cloudsValue = Money.of(o.investments.stocks.clouds.value);
  const investments = goldValue.plus(certificatesValue).plus(stocksValue).plus(cloudsValue);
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
      certificatesValue: certificatesValue.toString(),
      stocksValue: stocksValue.toString(),
      cloudsValue: cloudsValue.toString(),
      netFinancialPosition: wallets.plus(loans).plus(investments).minus(debts).toString(),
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
  };
}

/**
 * Flatten a report into [section, item, value] rows for CSV/Excel export.
 * Presentation only — every value is taken from the report as computed.
 */
export function monthlyReportRows(r: MonthlyReport): [string, string, string][] {
  const rows: [string, string, string][] = [
    ['التقرير', 'الفترة', r.label],
    ['الملخص', 'إجمالي الدخل', r.summary.totalIncome],
    ['الملخص', 'إجمالي المصروفات', r.summary.totalExpenses],
    ['الملخص', 'الصافي', r.summary.net],
    ['الملخص', 'نسبة الادخار %', r.summary.savingsRatePercent ?? '-'],
    ['الأموال', 'إجمالي أرصدة المحافظ', r.money.totalWalletBalance],
    ['الأموال', 'السيولة المتاحة', r.money.availableLiquidity],
    ['الأموال', 'قيمة الاستثمارات', r.money.investmentValue],
    ['الأموال', 'الذهب', r.money.goldValue],
    ['الأموال', 'الشهادات', r.money.certificatesValue],
    ['الأموال', 'البورصة', r.money.stocksValue],
    ['الأموال', 'سحابات الادخار', r.money.cloudsValue],
    ['الأموال', 'صافي المركز المالي', r.money.netFinancialPosition],
    ['الميزانية', 'إجمالي الميزانية', r.budget.totalBudget],
    ['الميزانية', 'الصرف الفعلي', r.budget.totalActual],
    ['الميزانية', 'المتبقي', r.budget.totalRemaining],
    ['الميزانية', 'الاستخدام %', r.budget.overallUsagePercent ?? '-'],
    ['الميزانية', 'تصنيفات تجاوزت الميزانية', String(r.budget.overBudgetCount)],
    ...r.budget.overBudgetCategories.map((c): [string, string, string] => ['تجاوز الميزانية', c.name, `${c.actual} / ${c.budget ?? '-'}`]),
    ['الالتزامات', 'سلف لم تُرد', r.loans.outstanding],
    ['الالتزامات', 'ديون لسه عليا', r.debts.outstanding],
    ['الالتزامات', 'المتبقي في الجمعيات', r.associations.remaining],
    ['إحصائيات', 'أعلى تصنيف صرفاً', r.statistics.highestSpendingCategory ? `${r.statistics.highestSpendingCategory.name} (${r.statistics.highestSpendingCategory.amount})` : '-'],
    ['إحصائيات', 'متوسط الصرف اليومي', r.statistics.averageDailySpending],
    ['إحصائيات', 'عدد العمليات', String(r.statistics.totalTransactions)],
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
