import { periodLabel } from '@pfm/shared';
import { MoneyText } from '../components/ui/Card';
import { Skeleton } from '../components/ui/States';
import { useMonthlyReport } from '../features/reports/hooks';
import { StatTile } from '../features/transactions/charts';
import { TransactionsTable } from '../features/transactions/TransactionsTable';
import { usePeriod } from '../state/period';

/**
 * Live transactions of the selected month/year. Both tables are server-paginated
 * and filtered in the database (year+month, search, wallet, source/category,
 * sort); the totals come from the same engine as the dashboard and reports.
 */
export function CurrentMonthPage() {
  const { period } = usePeriod();
  const report = useMonthlyReport(period);
  const s = report.data?.summary;
  const stats = report.data?.statistics;

  return (
    <div className="flex flex-col gap-8">
      <section aria-label={`ملخص ${periodLabel(period)}`} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {!s || !stats ? (
          Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[88px] rounded-2xl" />)
        ) : (
          <>
            <StatTile label="إجمالي الدخل" hint={`${stats.incomeTransactions} عملية`}>
              <MoneyText value={s.totalIncome} />
            </StatTile>
            <StatTile label="إجمالي المصروفات" hint={`${stats.expenseTransactions} عملية`}>
              <MoneyText value={s.totalExpenses} />
            </StatTile>
            <StatTile label="الصافي" hint="الدخل − المصروفات">
              <MoneyText value={s.net} colored />
            </StatTile>
            <StatTile label="عدد العمليات" hint={periodLabel(period)}>
              <span className="num">{stats.totalTransactions}</span>
            </StatTile>
          </>
        )}
      </section>
      <TransactionsTable kind="income" lockPeriod />
      <TransactionsTable kind="expense" lockPeriod />
    </div>
  );
}
