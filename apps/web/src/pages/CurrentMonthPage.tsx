import { periodLabel } from '@pfm/shared';
import { MoneyText } from '../components/ui/Card';
import { Skeleton } from '../components/ui/States';
import { useMonthlyReport } from '../features/reports/hooks';
import { StatTile } from '../features/transactions/charts';
import { TransactionsTable } from '../features/transactions/TransactionsTable';
import { usePeriod } from '../state/period';
import { CurrencyViewBar, useCurrencyView } from '../features/currency/view';
import { MoneyCurrency } from '../lib/currency';
import { DESKTOP_QUERY, useMediaQuery } from '../lib/media';
import { MobileTransactions } from '../features/transactions/MobileTransactions';
import { t } from '@pfm/shared';

/**
 * Live transactions of the selected month/year. Both tables are server-paginated
 * and filtered in the database (year+month, search, wallet, source/category,
 * sort); the totals come from the same engine as the dashboard and reports.
 */
export function CurrentMonthPage() {
  // Phones and tablets: «العمليات» — one list grouped by day (same data, same dialogs).
  const desktop = useMediaQuery(DESKTOP_QUERY);
  return desktop ? <DesktopCurrentMonth /> : <MobileTransactions />;
}

function DesktopCurrentMonth() {
  const { period } = usePeriod();
  const view = useCurrencyView();
  const report = useMonthlyReport(period, view.params);
  const s = report.data?.summary;
  const stats = report.data?.statistics;

  return (
    <div className="flex flex-col gap-8">
      <CurrencyViewBar view={view} />
      <MoneyCurrency currency={report.data?.view?.currency ?? view.currency}>
        <section aria-label={t('ملخص {0}', [periodLabel(period)])} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {!s || !stats ? (
            Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[88px] rounded-2xl" />)
          ) : (
            <>
              <StatTile label={t('إجمالي الدخل')} hint={t('{0} عملية', [stats.incomeTransactions])}>
                <MoneyText value={s.totalIncome} />
              </StatTile>
              <StatTile label={t('إجمالي المصروفات')} hint={t('{0} عملية', [stats.expenseTransactions])}>
                <MoneyText value={s.totalExpenses} />
              </StatTile>
              <StatTile label={t('الصافي')} hint={t('الدخل − المصروفات')}>
                <MoneyText value={s.net} colored />
              </StatTile>
              <StatTile label={t('عدد العمليات')} hint={periodLabel(period)}>
                <span className="num">{stats.totalTransactions}</span>
              </StatTile>
            </>
          )}
        </section>
      </MoneyCurrency>
      <TransactionsTable kind="income" lockPeriod />
      <TransactionsTable kind="expense" lockPeriod />
    </div>
  );
}
