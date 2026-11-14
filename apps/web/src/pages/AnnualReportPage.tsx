import { formatPercent } from '@pfm/shared';
import { Card, CardHeader, MoneyText } from '../components/ui/Card';
import { buttonClass } from '../components/ui/Button';
import { Link } from 'react-router';
import { EmptyState, ErrorState, Skeleton, SkeletonChart, SkeletonTable } from '../components/ui/States';
import { AnnualChart, AnnualChartLegend } from '../features/reports/AnnualChart';
import { useAnnualReport } from '../features/reports/hooks';
import { StatTile } from '../features/transactions/charts';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { DESKTOP_QUERY, useMediaQuery } from '../lib/media';
import { usePeriod } from '../state/period';
import { ReportsTabs } from '../features/reports/ReportsTabs';
import { CurrencyViewBar, useCurrencyView } from '../features/currency/view';
import { MoneyCurrency } from '../lib/currency';
import { t } from '@pfm/shared';
import { FirstUseHint } from '../features/hints/FirstUseHint';

// Same 2-decimal percent format as the dashboard (engine strings shown as-is).
const percent = (v: string | null) => formatPercent(v, { keepDecimals: true });

/**
 * Annual financial summary for the selected year. Every month row and the
 * annual totals come from the central engine (buildAnnualReport over the same
 * monthly totals the dashboard uses); the page only displays them.
 */
export function AnnualReportPage() {
  const { period } = usePeriod();
  const view = useCurrencyView();
  const report = useAnnualReport(period.year, view.params);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const r = report.data;

  if (report.isError) {
    return (
      <Card>
        <ErrorState message={report.error instanceof ApiError ? report.error.message : t('تعذر تحميل التقرير')} onRetry={() => report.refetch()} />
      </Card>
    );
  }
  if (!r) {
    return (
      <div className="flex flex-col gap-6">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-[88px] rounded-2xl" />
          ))}
        </div>
        <SkeletonChart height="h-64" />
        <SkeletonTable rows={8} columns={5} />
      </div>
    );
  }

  const empty = r.activeMonths === 0;

  return (
    <MoneyCurrency currency={r.view?.currency ?? view.currency}>
      <div className={cn('flex flex-col gap-6 transition-opacity', report.isPlaceholderData && 'opacity-60')}>
        <ReportsTabs />
        <FirstUseHint id="reports" />
        <CurrencyViewBar view={view} />
        <h2 className="text-xl font-bold text-slate-900 dark:text-white">{t('الملخص المالي لسنة {0}', [r.year])}</h2>

        <section aria-label={t('إجماليات السنة')} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatTile label={t('إجمالي الدخل')} hint={r.averageMonthlyIncome ? <>{t('متوسط شهري')}{' '}<MoneyText value={r.averageMonthlyIncome} /></> : undefined}>
            <MoneyText value={r.totals.totalIncome} />
          </StatTile>
          <StatTile label={t('إجمالي المصروفات')} hint={r.averageMonthlyExpenses ? <>{t('متوسط شهري')}{' '}<MoneyText value={r.averageMonthlyExpenses} /></> : undefined}>
            <MoneyText value={r.totals.totalExpenses} />
          </StatTile>
          <StatTile label={t('الصافي')} hint={t('الدخل − المصروفات')}>
            <MoneyText value={r.totals.net} colored />
          </StatTile>
          <StatTile label={t('نسبة الادخار')} hint={t('{0} شهر به عمليات', [r.activeMonths])}>
            <span className="num">{percent(r.totals.savingsRatePercent)}</span>
          </StatTile>
        </section>

        <Card>
          <CardHeader
            title={t('الدخل مقابل المصروفات والصافي')}
            subtitle={t('كل شهور {0}', [r.year])}
            actions={!empty && <AnnualChartLegend />}
          />
          {empty ? (
            <EmptyState
              title={t('لا توجد عمليات في {0}', [r.year])}
              description={t('سجّل دخلاً أو مصروفاً أو اختر سنة أخرى.')}
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Link to="/income" className={buttonClass('secondary', 'sm')}>
                    {t('سجّل دخلاً')}
                  </Link>
                  <Link to="/expenses" className={buttonClass('secondary', 'sm')}>
                    {t('سجّل مصروفاً')}
                  </Link>
                </div>
              }
            />
          ) : (
            <div className="px-3 pb-3 pt-5 sm:px-5">
              <AnnualChart months={r.months} />
            </div>
          )}
        </Card>

        <Card>
          <CardHeader title={t('الشهور')} subtitle={t('الصافي = الدخل − المصروفات')} />
          {!desktop ? (
            // Phones and tablets: a card per month with the same four figures, then the year's total.
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {[...r.months.map((m) => ({ key: String(m.month), label: m.label, v: m, total: false })), { key: 'total', label: t('إجمالي {0}', [r.year]), v: r.totals, total: true }].map(({ key, label, v, total }) => {
                const quiet = !total && v.totalIncome === '0.00' && v.totalExpenses === '0.00';
                return (
                  <li key={key} className={cn('px-4 py-2.5', total && 'bg-slate-50/70 dark:bg-slate-800/40', quiet && 'text-slate-400')}>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className={cn('text-sm', total ? 'font-bold text-slate-900 dark:text-white' : 'font-semibold text-slate-800 dark:text-slate-100', quiet && 'text-slate-400 dark:text-slate-500')}>{label}</span>
                      <MoneyText value={v.net} colored={!quiet} className="text-sm font-bold" />
                    </div>
                    <div className="mt-0.5 flex flex-wrap gap-x-4 text-xs text-slate-500">
                      <span>
                        {t('الدخل')} <MoneyText value={v.totalIncome} className="font-semibold" />
                      </span>
                      <span>
                        {t('المصروفات')} <MoneyText value={v.totalExpenses} className="font-semibold" />
                      </span>
                      <span>
                        {t('نسبة الادخار')} <span className="num font-semibold">{percent(v.savingsRatePercent)}</span>
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-800/60">
                <tr>
                  <th className="px-5 py-2.5 text-start font-medium">{t('الشهر')}</th>
                  <th className="px-5 py-2.5 text-end font-medium">{t('الدخل')}</th>
                  <th className="px-5 py-2.5 text-end font-medium">{t('المصروفات')}</th>
                  <th className="px-5 py-2.5 text-end font-medium">{t('الصافي')}</th>
                  <th className="px-5 py-2.5 text-end font-medium">{t('نسبة الادخار')}</th>
                </tr>
              </thead>
              <tbody>
                {r.months.map((m) => {
                  const quiet = m.totalIncome === '0.00' && m.totalExpenses === '0.00';
                  return (
                    <tr key={m.month} className={cn('border-t border-slate-100 dark:border-slate-800', quiet && 'text-slate-400')}>
                      <td className="px-5 py-2.5 font-medium text-slate-800 dark:text-slate-100">{m.label}</td>
                      <td className="px-5 py-2.5 text-end">
                        <MoneyText value={m.totalIncome} />
                      </td>
                      <td className="px-5 py-2.5 text-end">
                        <MoneyText value={m.totalExpenses} />
                      </td>
                      <td className="px-5 py-2.5 text-end font-semibold">
                        <MoneyText value={m.net} colored={!quiet} />
                      </td>
                      <td className="num px-5 py-2.5 text-end">{percent(m.savingsRatePercent)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="border-t-2 border-slate-200 bg-slate-50/70 font-bold text-slate-900 dark:border-slate-700 dark:bg-slate-800/40 dark:text-white">
                <tr>
                  <td className="px-5 py-3">{t('إجمالي {0}', [r.year])}</td>
                  <td className="px-5 py-3 text-end">
                    <MoneyText value={r.totals.totalIncome} />
                  </td>
                  <td className="px-5 py-3 text-end">
                    <MoneyText value={r.totals.totalExpenses} />
                  </td>
                  <td className="px-5 py-3 text-end">
                    <MoneyText value={r.totals.net} colored />
                  </td>
                  <td className="num px-5 py-3 text-end">{percent(r.totals.savingsRatePercent)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          )}
        </Card>
      </div>
    </MoneyCurrency>
  );
}
