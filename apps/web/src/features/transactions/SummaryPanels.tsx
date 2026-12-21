import { type ExpenseSummary, type IncomeSummary, Money } from '@pfm/shared';
import type { ReactNode } from 'react';
import { Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { MoneyCurrency } from '../../lib/currency';
import { type CurrencyViewState, CurrencyViewBar, useCurrencyView } from '../currency/view';
import { BudgetStatusBadge } from '../budget/BudgetStatusBadge';
import { EmptyState, ErrorState, Skeleton, SkeletonChart } from '../../components/ui/States';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate } from '../../lib/format';
import { usePeriod } from '../../state/period';
import { BreakdownBars, DailyChart, StatTile } from './charts';
import { useExpenseSummary, useIncomeSummary } from './hooks';
import { t as tl } from '@pfm/shared';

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
      <SkeletonChart variant="donut" height="h-44" />
    </div>
  );
}

/** The panel in its currency view: the bar to switch it (several currencies only) and every figure in the view's currency. */
function PanelShell({
  query,
  view,
  children,
}: {
  query: { isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown; isPlaceholderData: boolean };
  view: CurrencyViewState;
  children: () => ReactNode;
}) {
  const body = (() => {
    if (query.isPending) return <PanelSkeleton />;
    if (query.isError) {
      return (
        <Card>
          <ErrorState message={query.error instanceof ApiError ? query.error.message : tl('حدث خطأ غير متوقع')} onRetry={() => query.refetch()} />
        </Card>
      );
    }
    return <div className={cn('flex flex-col gap-4 transition-opacity', query.isPlaceholderData && 'opacity-60')}>{children()}</div>;
  })();
  return (
    <MoneyCurrency currency={view.currency}>
      <div className="flex flex-col gap-4">
        <CurrencyViewBar view={view} />
        {body}
      </div>
    </MoneyCurrency>
  );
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
  const view = useCurrencyView();
  const q = useIncomeSummary(period, view.params);
  return (
    <PanelShell query={q} view={view}>
      {() => {
        const s = q.data as IncomeSummary;
        return (
          <>
            <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
              <StatTile label={tl('دخل {0}', [s.label])} hint={peakHint(s.peakDay, tl('أعلى يوم'))}>
                <MoneyText value={s.total} />
              </StatTile>
              <StatTile label={tl('عدد العمليات')}>
                <span className="num">{s.count}</span>
              </StatTile>
              <StatTile label={tl('المتوسط اليومي')} hint={tl('إجمالي الشهر ÷ عدد أيامه')}>
                <MoneyText value={s.dailyAverage} />
              </StatTile>
              <StatTile label={tl('إجمالي دخل {0}', [s.period.year])}>
                <MoneyText value={s.annualTotal} />
              </StatTile>
            </div>

            <DailyChart title={tl('الدخل اليومي')} subtitle={s.label} days={s.daily} barClass="bg-chart-income" />

            <div className="grid gap-4 lg:grid-cols-3">
              <Card className="lg:col-span-2">
                <CardHeader
                  title={tl('الدخل حسب المصدر')}
                  subtitle={tl('مع المقارنة بالدخل المخطط عند وجوده')}
                  actions={
                    s.plan && (
                      <span className="text-xs text-slate-500">
                        {tl('المحقق من المخطط:')}{' '}<span className="num font-semibold text-slate-800 dark:text-slate-100">{s.plan.achievedPercent ?? '—'}%</span>
                      </span>
                    )
                  }
                />
                <BreakdownBars
                  items={s.bySource}
                  barClass="bg-chart-income"
                  empty={tl('لا يوجد دخل في هذا الشهر')}
                  extra={(line) =>
                    line.plan && (
                      <p className="mt-1 text-[11px] text-slate-500">
                        {tl('المخطط')}{' '}<MoneyText value={line.plan.planned} />{' '}{tl('· المحقق')}{' '}<span className="num">{line.plan.achievedPercent ?? '—'}%</span>
                        {tl('{0}الفرق', [' · '])}{' '}<MoneyText value={line.plan.difference} signed />
                      </p>
                    )
                  }
                />
              </Card>
              <Card>
                <CardHeader title={tl('الدخل حسب المحفظة')} />
                <BreakdownBars items={s.byWallet} barClass="bg-chart-income" empty={tl('لا يوجد دخل في هذا الشهر')} />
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
  const view = useCurrencyView();
  const q = useExpenseSummary(period, view.params);
  return (
    <PanelShell query={q} view={view}>
      {() => {
        const s = q.data as ExpenseSummary;
        return (
          <>
            <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-3 xl:grid-cols-5">
              <StatTile label={tl('مصروفات {0}', [s.label])} hint={peakHint(s.peakDay, tl('أعلى يوم صرف'))}>
                <MoneyText value={s.total} />
              </StatTile>
              <StatTile label={tl('عدد العمليات')}>
                <span className="num">{s.count}</span>
              </StatTile>
              <StatTile label={tl('المتوسط اليومي')} hint={tl('إجمالي الشهر ÷ عدد أيامه')}>
                <MoneyText value={s.dailyAverage} />
              </StatTile>
              <StatTile label={tl('إجمالي مصروفات {0}', [s.period.year])}>
                <MoneyText value={s.annualTotal} />
              </StatTile>
              <StatTile
                label={tl('الميزانية')}
                hint={s.budget ? <>{tl('المتبقي')}{' '}<MoneyText value={s.budget.totalRemaining} />{' '}{tl('· تجاوز:')}{' '}<span className="num">{s.budget.overBudgetCount}</span></> : tl('لا توجد ميزانيات محددة')}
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
                <DailyChart title={tl('المصروف اليومي')} subtitle={s.label} days={s.daily} barClass="bg-chart-expense" />
              </div>
              <Card>
                <CardHeader title={tl('أكبر 5 مصروفات')} subtitle={s.label} />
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
                        <span className="flex flex-col items-end">
                          <MoneyText value={t.amount} className="font-semibold text-slate-900 dark:text-white" />
                          {t.currency && t.originalAmount && t.currency !== view.currency && <MoneyText value={t.originalAmount} currency={t.currency} className="text-[11px] text-slate-500" />}
                        </span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <EmptyState title={tl('لا توجد مصروفات في هذا الشهر')} />
                )}
              </Card>
            </div>

            <div className="grid gap-4 lg:grid-cols-3">
              <Card className="lg:col-span-2">
                <CardHeader title={tl('الصرف الفعلي حسب التصنيف')} subtitle={tl('مع استهلاك ميزانية كل تصنيف')} />
                <BreakdownBars
                  items={s.byCategory}
                  barClass="bg-chart-expense"
                  empty={tl('لا توجد مصروفات أو ميزانيات لهذا الشهر')}
                  extra={(line) => (
                    <>
                      {line.budget ? (
                        <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[11px] text-slate-500">
                          <BudgetStatusBadge status={line.budget.status} />
                          {tl('الميزانية')}{' '}<MoneyText value={line.budget.budget ?? '0'} />{' '}{tl('· الاستخدام{0}', [' '])}
                          <span className="num">{line.budget.usagePercent ?? '—'}%</span>{' '}{tl('· المتبقي')}{' '}<MoneyText value={line.budget.remaining ?? '0'} colored />
                        </p>
                      ) : null}
                      <SubcategorySplit line={line} />
                    </>
                  )}
                />
              </Card>
              <Card>
                <CardHeader title={tl('المصروف حسب المحفظة')} />
                <BreakdownBars items={s.byWallet} barClass="bg-chart-expense" empty={tl('لا توجد مصروفات في هذا الشهر')} />
              </Card>
            </div>
          </>
        );
      }}
    </PanelShell>
  );
}

/** A category's spending by subcategory (share of the category), and what is left without one. */
function SubcategorySplit({ line }: { line: { amount: string; subcategories?: { id: number; name: string; amount: string; sharePercent: string | null }[] } }) {
  const subs = line.subcategories ?? [];
  if (!subs.length) return null;
  const rest = Money.of(line.amount).minus(Money.sum(subs.map((x) => x.amount)));
  return (
    <ul className="mt-1.5 flex flex-col gap-0.5 ps-3 text-[11.5px] text-slate-500" data-subcategories>
      {subs.map((x) => (
        <li key={x.id} className="flex items-center gap-1.5">
          <span className="font-semibold text-slate-600 dark:text-slate-300">{x.name}</span>
          <MoneyText value={x.amount} />
          {x.sharePercent !== null && <span className="num">({x.sharePercent}%)</span>}
        </li>
      ))}
      {rest.isPositive() && (
        <li className="flex items-center gap-1.5">
          <span>{tl('بدون تصنيف فرعي')}</span>
          <MoneyText value={rest.toString()} />
        </li>
      )}
    </ul>
  );
}
