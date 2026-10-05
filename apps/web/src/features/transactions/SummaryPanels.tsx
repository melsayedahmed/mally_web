import { type ExpenseSummary, type IncomeSummary } from '@pfm/shared';
import type { ReactNode } from 'react';
import { Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { BudgetStatusBadge } from '../budget/BudgetStatusBadge';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate } from '../../lib/format';
import { usePeriod } from '../../state/period';
import { BreakdownBars, DailyChart, StatTile } from './charts';
import { useExpenseSummary, useIncomeSummary } from './hooks';

function PanelSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy>
      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Card key={i} className="px-5 py-4">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="mt-3 h-7 w-32" />
          </Card>
        ))}
      </div>
      <Card className="h-64 p-5">
        <Skeleton className="h-full" />
      </Card>
    </div>
  );
}

function PanelShell({
  query,
  children,
}: {
  query: { isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown; isPlaceholderData: boolean };
  children: () => ReactNode;
}) {
  if (query.isPending) return <PanelSkeleton />;
  if (query.isError) {
    return (
      <Card>
        <ErrorState message={query.error instanceof ApiError ? query.error.message : 'حدث خطأ غير متوقع'} onRetry={() => query.refetch()} />
      </Card>
    );
  }
  return <div className={cn('flex flex-col gap-4 transition-opacity', query.isPlaceholderData && 'opacity-60')}>{children()}</div>;
}

const peakHint = (peak: { date: string; total: string } | null, label: string) =>
  peak ? (
    <>
      {label}: {formatShortDate(peak.date)} (<MoneyText value={peak.total} />)
    </>
  ) : undefined;

// ======================================================================= income

export function IncomeSummaryPanel() {
  const { period } = usePeriod();
  const q = useIncomeSummary(period);
  return (
    <PanelShell query={q}>
      {() => {
        const s = q.data as IncomeSummary;
        return (
          <>
            <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
              <StatTile label={`دخل ${s.label}`} hint={peakHint(s.peakDay, 'أعلى يوم')}>
                <MoneyText value={s.total} />
              </StatTile>
              <StatTile label="عدد العمليات">
                <span className="num">{s.count}</span>
              </StatTile>
              <StatTile label="المتوسط اليومي" hint="إجمالي الشهر ÷ عدد أيامه">
                <MoneyText value={s.dailyAverage} />
              </StatTile>
              <StatTile label={`إجمالي دخل ${s.period.year}`}>
                <MoneyText value={s.annualTotal} />
              </StatTile>
            </div>

            <DailyChart title="الدخل اليومي" subtitle={s.label} days={s.daily} barClass="bg-chart-income" />

            <div className="grid gap-4 lg:grid-cols-3">
              <Card className="lg:col-span-2">
                <CardHeader
                  title="الدخل حسب المصدر"
                  subtitle="مع المقارنة بالدخل المخطط عند وجوده"
                  actions={
                    s.plan && (
                      <span className="text-xs text-slate-500">
                        المحقق من المخطط: <span className="num font-semibold text-slate-800 dark:text-slate-100">{s.plan.achievedPercent ?? '—'}%</span>
                      </span>
                    )
                  }
                />
                <BreakdownBars
                  items={s.bySource}
                  barClass="bg-chart-income"
                  empty="لا يوجد دخل في هذا الشهر"
                  extra={(line) =>
                    line.plan && (
                      <p className="mt-1 text-[11px] text-slate-500">
                        المخطط <MoneyText value={line.plan.planned} /> · المحقق <span className="num">{line.plan.achievedPercent ?? '—'}%</span>
                        {' · '}
                        الفرق <MoneyText value={line.plan.difference} signed />
                      </p>
                    )
                  }
                />
              </Card>
              <Card>
                <CardHeader title="الدخل حسب المحفظة" />
                <BreakdownBars items={s.byWallet} barClass="bg-chart-income" empty="لا يوجد دخل في هذا الشهر" />
              </Card>
            </div>
          </>
        );
      }}
    </PanelShell>
  );
}

// ======================================================================= expenses

export function ExpenseSummaryPanel() {
  const { period } = usePeriod();
  const q = useExpenseSummary(period);
  return (
    <PanelShell query={q}>
      {() => {
        const s = q.data as ExpenseSummary;
        return (
          <>
            <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-3 xl:grid-cols-5">
              <StatTile label={`مصروفات ${s.label}`} hint={peakHint(s.peakDay, 'أعلى يوم صرف')}>
                <MoneyText value={s.total} />
              </StatTile>
              <StatTile label="عدد العمليات">
                <span className="num">{s.count}</span>
              </StatTile>
              <StatTile label="المتوسط اليومي" hint="إجمالي الشهر ÷ عدد أيامه">
                <MoneyText value={s.dailyAverage} />
              </StatTile>
              <StatTile label={`إجمالي مصروفات ${s.period.year}`}>
                <MoneyText value={s.annualTotal} />
              </StatTile>
              <StatTile
                label="الميزانية"
                hint={s.budget ? <>المتبقي <MoneyText value={s.budget.totalRemaining} /> · تجاوز: <span className="num">{s.budget.overBudgetCount}</span></> : 'لا توجد ميزانيات محددة'}
              >
                {s.budget ? (
                  <span className="flex items-center gap-2">
                    <span className="num">{s.budget.overallUsagePercent ?? '—'}%</span>
                    <BudgetStatusBadge status={s.budget.overallStatus} />
                  </span>
                ) : (
                  <span className="text-base text-slate-400">—</span>
                )}
              </StatTile>
            </div>

            <div className="grid gap-4 lg:grid-cols-3">
              <div className="lg:col-span-2">
                <DailyChart title="المصروف اليومي" subtitle={s.label} days={s.daily} barClass="bg-chart-expense" />
              </div>
              <Card>
                <CardHeader title="أكبر 5 مصروفات" subtitle={s.label} />
                {s.top.length ? (
                  <ol className="divide-y divide-slate-100 dark:divide-slate-800">
                    {s.top.map((t) => (
                      <li key={t.id} className="flex items-center gap-3 px-5 py-3 text-sm">
                        <span className="num grid size-7 shrink-0 place-items-center rounded-full bg-slate-100 text-xs font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          {t.rank}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5 font-medium text-slate-800 dark:text-slate-100">
                            <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: t.categoryColor }} aria-hidden />
                            <span className="truncate">{t.categoryName}</span>
                          </span>
                          <span className="num text-xs text-slate-400">{formatShortDate(t.date)}</span>
                        </span>
                        <MoneyText value={t.amount} className="font-semibold text-slate-900 dark:text-white" />
                      </li>
                    ))}
                  </ol>
                ) : (
                  <EmptyState title="لا توجد مصروفات في هذا الشهر" />
                )}
              </Card>
            </div>

            <div className="grid gap-4 lg:grid-cols-3">
              <Card className="lg:col-span-2">
                <CardHeader title="الصرف الفعلي حسب التصنيف" subtitle="مع استهلاك ميزانية كل تصنيف" />
                <BreakdownBars
                  items={s.byCategory}
                  barClass="bg-chart-expense"
                  empty="لا توجد مصروفات أو ميزانيات لهذا الشهر"
                  extra={(line) =>
                    line.budget ? (
                      <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[11px] text-slate-500">
                        <BudgetStatusBadge status={line.budget.status} />
                        الميزانية <MoneyText value={line.budget.budget ?? '0'} /> · الاستخدام{' '}
                        <span className="num">{line.budget.usagePercent ?? '—'}%</span> · المتبقي <MoneyText value={line.budget.remaining ?? '0'} colored />
                      </p>
                    ) : null
                  }
                />
              </Card>
              <Card>
                <CardHeader title="المصروف حسب المحفظة" />
                <BreakdownBars items={s.byWallet} barClass="bg-chart-expense" empty="لا توجد مصروفات في هذا الشهر" />
              </Card>
            </div>
          </>
        );
      }}
    </PanelShell>
  );
}
