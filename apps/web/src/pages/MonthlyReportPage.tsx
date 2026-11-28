import { formatPercent } from '@pfm/shared';
import { type MonthlyReport, type Period, addMonths, today } from '@pfm/shared';
import { Link } from 'react-router';
import { CalendarCheck2, Download, Printer } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button, buttonClass } from '../components/ui/Button';
import { Card, CardHeader, MoneyText } from '../components/ui/Card';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { BudgetStatusBadge, UsageBar } from '../features/budget/BudgetStatusBadge';
import { monthlyReportCsvUrl, useMonthlyReport } from '../features/reports/hooks';
import { useCompleteMonthlyReview, useGamification } from '../features/gamification/hooks';
import { StatTile } from '../features/transactions/charts';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatDate } from '../lib/format';
import { useToast } from '../components/ui/Toast';
import { usePeriod } from '../state/period';
import { ReportsTabs } from '../features/reports/ReportsTabs';
import { CurrencyViewBar, useCurrencyView } from '../features/currency/view';
import { MoneyCurrency } from '../lib/currency';
import { t } from '@pfm/shared';
import { FirstUseHint } from '../features/hints/FirstUseHint';
import { orDash } from '../lib/display';

/** One labelled figure in a report section. */
function Row({ label, hint, children, strong }: { label: string; hint?: string; children: ReactNode; strong?: boolean }) {
  return (
    <div className={cn('flex items-baseline justify-between gap-4 px-5 py-3', strong && 'bg-slate-50/70 dark:bg-slate-800/40')}>
      <div>
        <dt className={cn('text-sm', strong ? 'font-semibold text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-300')}>{label}</dt>
        {hint && <p className="mt-0.5 text-[11px] text-slate-400">{hint}</p>}
      </div>
      <dd className={cn('text-sm', strong ? 'font-bold text-slate-900 dark:text-white' : 'font-semibold text-slate-800 dark:text-slate-100')}>{orDash(children)}</dd>
    </div>
  );
}

function Section({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <Card className="break-inside-avoid">
      <CardHeader title={title} subtitle={subtitle} />
      <dl className="divide-y divide-slate-100 dark:divide-slate-800">{children}</dl>
    </Card>
  );
}

// Same 2-decimal percent format as the dashboard (engine strings shown as-is).
const percent = (v: string | null) => formatPercent(v, { keepDecimals: true });

function ReportBody({ r }: { r: MonthlyReport }) {
  const top = r.statistics.highestSpendingCategory;
  return (
    <div className="flex flex-col gap-6">
      <section aria-label={t('ملخص الشهر')} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t('إجمالي الدخل')}>
          <MoneyText value={r.summary.totalIncome} />
        </StatTile>
        <StatTile label={t('إجمالي المصروفات')}>
          <MoneyText value={r.summary.totalExpenses} />
        </StatTile>
        <StatTile label={t('الصافي')} hint={t('الدخل − المصروفات')}>
          <MoneyText value={r.summary.net} colored />
        </StatTile>
        <StatTile label={t('نسبة الادخار')} hint={r.summary.savingsRatePercent === null ? t('لا يوجد دخل هذا الشهر') : t('الصافي ÷ الدخل')}>
          <span className="num">{percent(r.summary.savingsRatePercent)}</span>
        </StatTile>
      </section>

      <div className="grid gap-6 lg:grid-cols-2 print:grid-cols-2">
        <Section title={t('الأموال')} subtitle={t('القيم الحالية اليوم وليست في نهاية الشهر المحدد — لا تتوفر أرصدة تاريخية')}>
          <Row label={t('إجمالي أرصدة المحافظ')} hint={t('المحافظ والحسابات النشطة — بدون البطاقات الائتمانية')}>
            <MoneyText value={r.money.totalWalletBalance} />
          </Row>
          {r.money.creditCardCredit !== '0.00' && (
            <Row label={t('رصيد دائن على البطاقات')} hint={t('مبالغ زائدة دفعتها للبطاقات — مستحقة لك')}>
              <MoneyText value={r.money.creditCardCredit} />
            </Row>
          )}
          <Row label={t('السيولة المتاحة')} hint={t('أرصدة المحافظ − الديون − مديونية البطاقات')}>
            <MoneyText value={r.money.availableLiquidity} colored={r.money.availableLiquidity.startsWith('-')} />
          </Row>
          <Row label={t('قيمة الاستثمارات')} hint={t('الذهب + الفضة + الشهادات القائمة + البورصة + سحابات الادخار')}>
            <MoneyText value={r.money.investmentValue} />
          </Row>
          <Row label={t('— الذهب')} hint={t('بالقيمة الحالية حيث يوجد سعر، وإلا بسعر الشراء')}>
            <MoneyText value={r.money.goldValue} />
          </Row>
          {r.money.silverValue !== '0.00' && (
            <Row label={t('— الفضة')} hint={t('بآخر سعر لعيارها حيث يوجد، وإلا بسعر الشراء')}>
              <MoneyText value={r.money.silverValue} />
            </Row>
          )}
          <Row label={t('— الشهادات البنكية')}>
            <MoneyText value={r.money.certificatesValue} />
          </Row>
          {r.money.stocksValue !== '0.00' && (
            <Row label={t('— البورصة')} hint={t('قيمة محافظ الأسهم النشطة: الأسهم بآخر سعر مسجل والنقد داخلها')}>
              <MoneyText value={r.money.stocksValue} />
            </Row>
          )}
          {r.money.cloudsValue !== '0.00' && (
            <Row label={t('— سحابات الادخار')} hint={t('الرصيد الفعلي فقط، بلا العائد المحاكى')}>
              <MoneyText value={r.money.cloudsValue} />
            </Row>
          )}
          {r.money.assetsValue !== '0.00' && (
            <Row label={t('الأصول والممتلكات')} hint={t('حصتك من آخر قيمة تقديرية للأصول المملوكة')}>
              <MoneyText value={r.money.assetsValue} />
            </Row>
          )}
          <Row label={t('إجمالي الأصول')} hint={t('المحافظ + السلف + الاستثمارات + الأصول')}>
            <MoneyText value={r.money.totalAssets} />
          </Row>
          {(r.money.assetInstallments ?? '0.00') !== '0.00' && (
            <Row label={t('أقساط الأصول المتبقية')} hint={t('ما تبقى من ثمن الأصول المشتراة بالتقسيط')}>
              <MoneyText value={r.money.assetInstallments} />
            </Row>
          )}
          <Row label={t('إجمالي الالتزامات')} hint={(r.money.assetInstallments ?? '0.00') !== '0.00' ? t('الديون + مديونية البطاقات + أقساط الأصول') : t('الديون + مديونية البطاقات')}>
            <MoneyText value={r.money.totalLiabilities} />
          </Row>
          <Row label={t('صافي المركز المالي')} hint={t('إجمالي الأصول − إجمالي الالتزامات')} strong>
            <MoneyText value={r.money.netFinancialPosition} colored={r.money.netFinancialPosition.startsWith('-')} />
          </Row>
        </Section>

        <Section title={t('الالتزامات')} subtitle={t('المبالغ القائمة حالياً')}>
          <Row label={t('سلف لم تُرد')} hint={t('مبالغ لك عند الآخرين')}>
            <MoneyText value={r.loans.outstanding} />
          </Row>
          <Row label={t('ديون لسه عليا')} hint={t('مبالغ عليك للآخرين')}>
            <MoneyText value={r.debts.outstanding} />
          </Row>
          <Row label={t('إجمالي مديونية البطاقات')} hint={t('المبلغ المستحق على البطاقات الائتمانية')}>
            <MoneyText value={r.money.creditCardDebt} />
          </Row>
          <Row label={t('المتبقي في الجمعيات')} hint={t('أقساط متبقية في الجمعيات النشطة')}>
            <MoneyText value={r.associations.remaining} />
          </Row>
        </Section>

        <Card className="break-inside-avoid">
          <CardHeader title={t('الميزانية')} subtitle={t('التصنيفات التي لها ميزانية شهرية')} actions={<BudgetStatusBadge status={r.budget.overallStatus} />} />
          {r.budget.budgetedCount === 0 ? (
            <EmptyState
              title={t('لا توجد ميزانية لهذا الشهر')}
              description={t('حدّد ميزانية للتصنيفات من صفحة الميزانية الشهرية.')}
              action={
                <Link to="/budget" className={buttonClass('secondary', 'sm')}>
                  {t('الميزانية الشهرية')}
                </Link>
              }
            />
          ) : (
            <>
              <div className="flex flex-col gap-2 px-5 pt-4">
                <div className="flex justify-between text-xs text-slate-500">
                  <span>{t('الاستخدام')}</span>
                  <span className="num">{percent(r.budget.overallUsagePercent)}</span>
                </div>
                <UsageBar usagePercent={r.budget.overallUsagePercent} status={r.budget.overallStatus} />
              </div>
              <dl className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
                <Row label={t('إجمالي الميزانية')}>
                  <MoneyText value={r.budget.totalBudget} />
                </Row>
                <Row label={t('الصرف الفعلي')}>
                  <MoneyText value={r.budget.totalActual} />
                </Row>
                <Row label={t('المتبقي')}>
                  <MoneyText value={r.budget.totalRemaining} colored={r.budget.totalRemaining.startsWith('-')} />
                </Row>
              </dl>
              <div className="border-t border-slate-100 px-5 py-4 dark:border-slate-800">
                <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  {t('تصنيفات تجاوزت الميزانية (')}<span className="num">{r.budget.overBudgetCount}</span>)
                </h3>
                {r.budget.overBudgetCategories.length === 0 ? (
                  <p className="mt-2 text-xs text-slate-500">{t('لم يتجاوز أي تصنيف ميزانيته هذا الشهر.')}</p>
                ) : (
                  <ul className="mt-2 flex flex-col gap-1.5">
                    {r.budget.overBudgetCategories.map((c) => (
                      <li key={c.categoryId} className="flex items-center justify-between gap-3 text-sm">
                        <span className="font-medium text-slate-800 dark:text-slate-100">{c.name}</span>
                        <span className="text-xs text-slate-500">
                          <MoneyText value={c.actual} className="font-semibold text-rose-600" />{' '}{t('من')}{' '}<MoneyText value={c.budget ?? '0'} /> ·{' '}
                          <span className="num">{percent(c.usagePercent)}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </Card>

        <Section title={t('إحصائيات رئيسية')}>
          <Row label={t('أعلى تصنيف صرفاً')} hint={top?.sharePercent ? t('{0}% من المصروفات', [top.sharePercent]) : undefined}>
            {top ? (
              <span>
                {top.name} · <MoneyText value={top.amount} />
              </span>
            ) : (
              '—'
            )}
          </Row>
          <Row label={t('متوسط الصرف اليومي')} hint={t('إجمالي المصروفات ÷ {0} يوم', [r.statistics.daysInMonth])}>
            <MoneyText value={r.statistics.averageDailySpending} />
          </Row>
          <Row label={t('إجمالي العمليات')} hint={t('{0} دخل · {1} مصروف', [r.statistics.incomeTransactions, r.statistics.expenseTransactions])}>
            <span className="num">{r.statistics.totalTransactions}</span>
          </Row>
        </Section>
      </div>
    </div>
  );
}

/**
 * Monthly financial report. Every figure is computed on the server from the
 * dashboard overview, so the report always matches the dashboard. Exports:
 * CSV (Excel-compatible, same values) and print / save as PDF.
 */
/** "I finished reviewing this month" — for this month or last month (the monthly review challenge counts it). */
function ReviewButton({ period }: { period: Period }) {
  const toast = useToast();
  const g = useGamification();
  const review = useCompleteMonthlyReview();
  const key = `${period.year}-${String(period.month).padStart(2, '0')}`;
  const month = today().slice(0, 7);
  if (key !== month && key !== addMonths(`${month}-01`, -1).slice(0, 7)) return null;
  if (g.data?.reviewedMonths.includes(key)) {
    return (
      <span className="inline-flex h-10 items-center gap-1.5 px-2 text-sm font-semibold text-brand-700 dark:text-brand-400">
        <CalendarCheck2 className="size-4" aria-hidden />{' '}{t('تمت مراجعة الشهر')}
      </span>
    );
  }
  return (
    <Button
      icon={<CalendarCheck2 className="size-4" />}
      loading={review.isPending}
      disabled={!g.data}
      onClick={() =>
        review.mutate(period, {
          onSuccess: () => toast.success(t('أحسنت! تم تسجيل مراجعة الشهر')),
          onError: (e) => toast.error(e instanceof ApiError ? e.message : t('تعذر الحفظ')),
        })
      }
    >
      {t('أنهيت مراجعة الشهر')}
    </Button>
  );
}

export function MonthlyReportPage() {
  const { period } = usePeriod();
  const view = useCurrencyView();
  const report = useMonthlyReport(period, view.params);
  const r = report.data;

  return (
    <MoneyCurrency currency={r?.view?.currency ?? view.currency}>
      <div className="flex flex-col gap-6">
        <div className="print:hidden"><ReportsTabs /></div>
        <FirstUseHint id="reports" ready={!!r} />
        <CurrencyViewBar view={view} />
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">{t('التقرير المالي — {0}', [r?.label ?? '…'])}</h2>
            {r && (
              <p className="mt-1 text-xs text-slate-500">
                {t('من {0} إلى {1}', [formatDate(r.range.start), formatDate(r.range.end)])}
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2 print:hidden">
            <ReviewButton period={period} />
            <a
              href={monthlyReportCsvUrl(period, view.params)}
              download
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-white px-4 text-sm font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700 dark:hover:bg-slate-800"
            >
              <Download className="size-4" />{' '}{t('تصدير CSV / Excel')}
            </a>
            <Button variant="secondary" icon={<Printer className="size-4" />} onClick={() => window.print()} disabled={!r}>
              {t('طباعة / PDF')}
            </Button>
          </div>
        </div>

        {report.isError ? (
          <Card>
            <ErrorState message={report.error instanceof ApiError ? report.error.message : t('تعذر تحميل التقرير')} onRetry={() => report.refetch()} />
          </Card>
        ) : !r ? (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton key={i} className={cn('rounded-2xl', i < 4 ? 'h-[88px]' : 'col-span-2 h-56')} />
            ))}
          </div>
        ) : (
          <div className={cn('transition-opacity', report.isPlaceholderData && 'opacity-60')}>
            <ReportBody r={r} />
          </div>
        )}
      </div>
    </MoneyCurrency>
  );
}
