import { type MonthlyReport, type Period, addMonths, today } from '@pfm/shared';
import { CalendarCheck2, Download, Printer } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '../components/ui/Button';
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

/** One labelled figure in a report section. */
function Row({ label, hint, children, strong }: { label: string; hint?: string; children: ReactNode; strong?: boolean }) {
  return (
    <div className={cn('flex items-baseline justify-between gap-4 px-5 py-3', strong && 'bg-slate-50/70 dark:bg-slate-800/40')}>
      <div>
        <dt className={cn('text-sm', strong ? 'font-semibold text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-300')}>{label}</dt>
        {hint && <p className="mt-0.5 text-[11px] text-slate-400">{hint}</p>}
      </div>
      <dd className={cn('text-sm', strong ? 'font-bold text-slate-900 dark:text-white' : 'font-semibold text-slate-800 dark:text-slate-100')}>{children}</dd>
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
const percent = (v: string | null) => (v === null ? '—' : `${v}%`);

function ReportBody({ r }: { r: MonthlyReport }) {
  const top = r.statistics.highestSpendingCategory;
  return (
    <div className="flex flex-col gap-6">
      <section aria-label="ملخص الشهر" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="إجمالي الدخل">
          <MoneyText value={r.summary.totalIncome} />
        </StatTile>
        <StatTile label="إجمالي المصروفات">
          <MoneyText value={r.summary.totalExpenses} />
        </StatTile>
        <StatTile label="الصافي" hint="الدخل − المصروفات">
          <MoneyText value={r.summary.net} colored />
        </StatTile>
        <StatTile label="نسبة الادخار" hint={r.summary.savingsRatePercent === null ? 'لا يوجد دخل هذا الشهر' : 'الصافي ÷ الدخل'}>
          <span className="num">{percent(r.summary.savingsRatePercent)}</span>
        </StatTile>
      </section>

      <div className="grid gap-6 lg:grid-cols-2 print:grid-cols-2">
        <Section title="الأموال" subtitle="الأرصدة الحالية للمحافظ النشطة والاستثمارات">
          <Row label="إجمالي أرصدة المحافظ">
            <MoneyText value={r.money.totalWalletBalance} />
          </Row>
          <Row label="السيولة المتاحة" hint="أرصدة المحافظ − الديون المستحقة">
            <MoneyText value={r.money.availableLiquidity} colored={r.money.availableLiquidity.startsWith('-')} />
          </Row>
          <Row label="قيمة الاستثمارات" hint="الذهب + الشهادات القائمة">
            <MoneyText value={r.money.investmentValue} />
          </Row>
          <Row label="— الذهب" hint="بالقيمة الحالية حيث يوجد سعر، وإلا بسعر الشراء">
            <MoneyText value={r.money.goldValue} />
          </Row>
          <Row label="— الشهادات البنكية">
            <MoneyText value={r.money.certificatesValue} />
          </Row>
          <Row label="صافي المركز المالي" hint="المحافظ + السلف + الاستثمارات − الديون" strong>
            <MoneyText value={r.money.netFinancialPosition} colored={r.money.netFinancialPosition.startsWith('-')} />
          </Row>
        </Section>

        <Section title="الالتزامات" subtitle="المبالغ القائمة حالياً">
          <Row label="سلف لم تُرد" hint="مبالغ لك عند الآخرين">
            <MoneyText value={r.loans.outstanding} />
          </Row>
          <Row label="ديون لسه عليا" hint="مبالغ عليك للآخرين">
            <MoneyText value={r.debts.outstanding} />
          </Row>
          <Row label="المتبقي في الجمعيات" hint="أقساط متبقية في الجمعيات النشطة">
            <MoneyText value={r.associations.remaining} />
          </Row>
        </Section>

        <Card className="break-inside-avoid">
          <CardHeader title="الميزانية" subtitle="التصنيفات التي لها ميزانية شهرية" actions={<BudgetStatusBadge status={r.budget.overallStatus} />} />
          {r.budget.budgetedCount === 0 ? (
            <EmptyState title="لا توجد ميزانية لهذا الشهر" description="حدّد ميزانية للتصنيفات من صفحة الميزانية الشهرية." />
          ) : (
            <>
              <div className="flex flex-col gap-2 px-5 pt-4">
                <div className="flex justify-between text-xs text-slate-500">
                  <span>الاستخدام</span>
                  <span className="num">{percent(r.budget.overallUsagePercent)}</span>
                </div>
                <UsageBar usagePercent={r.budget.overallUsagePercent} status={r.budget.overallStatus} />
              </div>
              <dl className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
                <Row label="إجمالي الميزانية">
                  <MoneyText value={r.budget.totalBudget} />
                </Row>
                <Row label="الصرف الفعلي">
                  <MoneyText value={r.budget.totalActual} />
                </Row>
                <Row label="المتبقي">
                  <MoneyText value={r.budget.totalRemaining} colored={r.budget.totalRemaining.startsWith('-')} />
                </Row>
              </dl>
              <div className="border-t border-slate-100 px-5 py-4 dark:border-slate-800">
                <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  تصنيفات تجاوزت الميزانية (<span className="num">{r.budget.overBudgetCount}</span>)
                </h3>
                {r.budget.overBudgetCategories.length === 0 ? (
                  <p className="mt-2 text-xs text-slate-500">لم يتجاوز أي تصنيف ميزانيته هذا الشهر.</p>
                ) : (
                  <ul className="mt-2 flex flex-col gap-1.5">
                    {r.budget.overBudgetCategories.map((c) => (
                      <li key={c.categoryId} className="flex items-center justify-between gap-3 text-sm">
                        <span className="font-medium text-slate-800 dark:text-slate-100">{c.name}</span>
                        <span className="text-xs text-slate-500">
                          <MoneyText value={c.actual} className="font-semibold text-rose-600" /> من <MoneyText value={c.budget ?? '0'} /> ·{' '}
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

        <Section title="إحصائيات رئيسية">
          <Row label="أعلى تصنيف صرفاً" hint={top?.sharePercent ? `${top.sharePercent}% من المصروفات` : undefined}>
            {top ? (
              <span>
                {top.name} · <MoneyText value={top.amount} />
              </span>
            ) : (
              '—'
            )}
          </Row>
          <Row label="متوسط الصرف اليومي" hint={`إجمالي المصروفات ÷ ${r.statistics.daysInMonth} يوم`}>
            <MoneyText value={r.statistics.averageDailySpending} />
          </Row>
          <Row label="إجمالي العمليات" hint={`${r.statistics.incomeTransactions} دخل · ${r.statistics.expenseTransactions} مصروف`}>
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
        <CalendarCheck2 className="size-4" aria-hidden /> تمت مراجعة الشهر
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
          onSuccess: () => toast.success('أحسنت! تم تسجيل مراجعة الشهر'),
          onError: (e) => toast.error(e instanceof ApiError ? e.message : 'تعذر الحفظ'),
        })
      }
    >
      أنهيت مراجعة الشهر
    </Button>
  );
}

export function MonthlyReportPage() {
  const { period } = usePeriod();
  const report = useMonthlyReport(period);
  const r = report.data;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">التقرير المالي — {r?.label ?? '…'}</h2>
          {r && (
            <p className="mt-1 text-xs text-slate-500">
              من {formatDate(r.range.start)} إلى {formatDate(r.range.end)}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          <ReviewButton period={period} />
          <a
            href={monthlyReportCsvUrl(period)}
            download
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-white px-4 text-sm font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700 dark:hover:bg-slate-800"
          >
            <Download className="size-4" /> تصدير CSV / Excel
          </a>
          <Button variant="secondary" icon={<Printer className="size-4" />} onClick={() => window.print()} disabled={!r}>
            طباعة / PDF
          </Button>
        </div>
      </div>

      {report.isError ? (
        <Card>
          <ErrorState message={report.error instanceof ApiError ? report.error.message : 'تعذر تحميل التقرير'} onRetry={() => report.refetch()} />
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
  );
}
