import { formatPercent } from '@pfm/shared';
import { BUDGET_STATUS_LABELS, type BudgetStatus, type MonthlyBudgetLine, Money } from '@pfm/shared';
import { Info, Pencil, PiggyBank } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '../components/ui/Button';
import { Badge, Card, MoneyText } from '../components/ui/Card';
import { type Column, DataTable, cardFromColumns } from '../components/ui/DataTable';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { BudgetFormModal } from '../features/budget/BudgetFormModal';
import { BudgetStatusBadge, UsageBar } from '../features/budget/BudgetStatusBadge';
import { useMonthlyBudget } from '../features/budget/hooks';
import { CurrencyAmounts } from '../features/currency/ui';
import { StatusBadge } from '../features/settings/components';
import { StatTile } from '../features/transactions/charts';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { segment, segmented } from '../components/ui/Filters';
import { usePeriod } from '../state/period';
import { t } from '@pfm/shared';
import { FirstUseHint } from '../features/hints/FirstUseHint';

type Filter = 'all' | BudgetStatus;
const FILTERS: Filter[] = ['all', 'over_budget', 'near_limit', 'normal', 'unbudgeted'];

const compareNullable = (a: string | null, b: string | null) =>
  a === null ? (b === null ? 0 : -1) : b === null ? 1 : Money.of(a).compare(b);

export function BudgetPage() {
  const { period } = usePeriod();
  const q = useMonthlyBudget(period);
  const [filter, setFilter] = useState<Filter>('all');
  const [editing, setEditing] = useState<MonthlyBudgetLine | null>(null);

  const lines = useMemo(() => (q.data?.lines ?? []).filter((l) => filter === 'all' || l.status === filter), [q.data, filter]);

  if (q.isPending) {
    return (
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {[0, 1, 2, 3, 4].map((i) => (
          <Card key={i} className="px-5 py-4">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="mt-3 h-7 w-28" />
          </Card>
        ))}
      </div>
    );
  }
  if (q.isError) {
    return (
      <Card>
        <ErrorState message={q.error instanceof ApiError ? q.error.message : t('حدث خطأ غير متوقع')} onRetry={() => q.refetch()} />
      </Card>
    );
  }

  const { totals, label } = q.data;
  const counts = Object.fromEntries(FILTERS.map((f) => [f, f === 'all' ? q.data.lines.length : q.data.lines.filter((l) => l.status === f).length]));

  const columns: Column<MonthlyBudgetLine>[] = [
    {
      key: 'name',
      header: t('التصنيف'),
      sortValue: (l) => l.name,
      render: (l) => (
        <span className="flex flex-col gap-1">
          <span className="flex items-center gap-2 font-medium text-slate-800 dark:text-slate-100">
            <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: l.color }} aria-hidden />
            {l.name}
            {l.categoryStatus !== 'active' && <StatusBadge domain="master" value={l.categoryStatus} />}
          </span>
          {/* Its subcategories with spending or their own budget: part of the category's figures, never added again. */}
          {(l.subcategories ?? []).length > 0 && (
            <span className="flex flex-col gap-0.5 ps-4" data-subcategories>
              {l.subcategories!.map((s) => (
                <span key={s.subcategoryId} className="flex flex-wrap items-center gap-x-1.5 text-xs text-slate-500">
                  <span className="font-semibold text-slate-600 dark:text-slate-300">{s.name}</span>
                  <MoneyText value={s.actual} />
                  {s.budget !== null && (
                    <>
                      <span aria-hidden>/</span>
                      <MoneyText value={s.budget} />
                      {s.status === 'over_budget' && <span className="font-semibold text-rose-600">{t('تجاوز')}</span>}
                      {s.status === 'near_limit' && <span className="font-semibold text-amber-600">{t('قريب من الحد')}</span>}
                    </>
                  )}
                </span>
              ))}
            </span>
          )}
        </span>
      ),
    },
    {
      key: 'budget',
      header: t('الميزانية'),
      align: 'end',
      compare: (a, b) => compareNullable(a.budget, b.budget),
      render: (l) =>
        l.budget === null ? (
          <span className="text-xs text-slate-400">—</span>
        ) : (
          <span className="flex flex-col items-end">
            <MoneyText value={l.budget} className="font-medium" />
            {l.budgetSource === 'month' && <span className="text-[10px] text-brand-700 dark:text-brand-300">{t('لهذا الشهر')}</span>}
          </span>
        ),
    },
    {
      key: 'actual',
      header: t('الفعلي'),
      align: 'end',
      compare: (a, b) => Money.of(a.actual).compare(b.actual),
      render: (l) => <MoneyText value={l.actual} className="font-semibold text-slate-900 dark:text-white" />,
    },
    {
      key: 'remaining',
      header: t('المتبقي'),
      align: 'end',
      hideOnMobile: true,
      compare: (a, b) => compareNullable(a.remaining, b.remaining),
      render: (l) => (l.remaining === null ? <span className="text-xs text-slate-400">—</span> : <MoneyText value={l.remaining} colored />),
    },
    {
      key: 'usage',
      header: t('الاستخدام'),
      compare: (a, b) => compareNullable(a.usagePercent, b.usagePercent),
      render: (l) =>
        l.budget === null ? (
          <span className="text-xs text-slate-400">—</span>
        ) : (
          <div className="flex min-w-28 flex-col gap-1">
            <span className="num text-xs text-slate-600 dark:text-slate-300">{l.usagePercent === null ? t('غير محسوب') : formatPercent(l.usagePercent, { keepDecimals: true })}</span>
            <UsageBar usagePercent={l.usagePercent} status={l.status} />
          </div>
        ),
    },
    { key: 'status', header: t('الحالة'), sortValue: (l) => l.status, render: (l) => <BudgetStatusBadge status={l.status} /> },
    {
      key: 'actions',
      header: '',
      align: 'end',
      render: (l) =>
        l.categoryStatus === 'archived' ? null : (
          <Button size="sm" variant="ghost" aria-label={t('تعديل ميزانية {0}', [l.name])} title={t('تعديل الميزانية')} onClick={() => setEditing(l)} icon={<Pencil className="size-4" />} />
        ),
    },
  ];

  // No limit set yet: say what a budget does, and open one for the category spent on most.
  const firstPick = totals.budgetedCount === 0 ? [...q.data.lines].filter((l) => l.categoryStatus !== 'archived').sort((a, b) => Money.of(b.actual).compare(Money.of(a.actual)))[0] : undefined;

  return (
    <div className={cn('flex flex-col gap-6 transition-opacity', q.isPlaceholderData && 'opacity-60')}>
      <FirstUseHint id="budgets" />
      {firstPick && (
        <Card>
          <EmptyState
            icon={<PiggyBank />}
            title={t('لم تضع ميزانية لـ {0} بعد', [label])}
            description={t('ضع حداً شهرياً لكل تصنيف تهتم به، وتابع ما صرفته منه هنا مع تنبيه عند 25% و50% و75% و100%. يمكنك جعل الحد ثابتاً لكل شهر أو لهذا الشهر فقط.')}
            action={<Button icon={<PiggyBank className="size-4" />} onClick={() => setEditing(firstPick)}>{t('ضع ميزانية لـ «{0}»', [firstPick.name])}</Button>}
          />
        </Card>
      )}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <StatTile label={t('إجمالي الميزانية')} hint={<><span className="num">{totals.budgetedCount}</span>{' '}{t('تصنيف بميزانية')}</>}>
          <MoneyText value={totals.totalBudget} />
        </StatTile>
        <StatTile label={t('إجمالي الفعلي')} hint={t('للتصنيفات التي لها ميزانية')}>
          <MoneyText value={totals.totalActual} />
        </StatTile>
        <StatTile label={t('إجمالي المتبقي')}>
          <MoneyText value={totals.totalRemaining} colored />
        </StatTile>
        <StatTile label={t('الاستخدام الكلي')} hint={totals.overallUsagePercent === null ? t('لا توجد ميزانية محددة') : undefined}>
          <span className="flex items-center gap-2">
            <span className="num">{totals.overallUsagePercent ?? '—'}%</span>
            {totals.budgetedCount > 0 && <BudgetStatusBadge status={totals.overallStatus} />}
          </span>
        </StatTile>
        <StatTile label={t('تجاوزت الميزانية')} hint={<><span className="num">{totals.nearLimitCount}</span>{' '}{t('قريبة من الحد')}</>}>
          <span className={cn('num', totals.overBudgetCount > 0 && 'text-rose-600')}>{totals.overBudgetCount}</span>
        </StatTile>
      </div>

      {!Money.of(totals.unbudgetedActual).isZero() && (
        <p className="flex items-center gap-2 text-sm text-slate-500">
          <Info className="size-4 shrink-0 text-amber-500" />
          {t('مصروفات في تصنيفات بدون ميزانية في {0}:', [label])}{' '}<MoneyText value={totals.unbudgetedActual} className="font-semibold text-slate-700 dark:text-slate-200" />{' '}{t('(غير محسوبة في الإجماليات أعلاه)')}
        </p>
      )}

      {/* Budgets are amounts in the account's currency: spending in other currencies is listed apart, never added. */}
      {(q.data?.otherCurrencies?.length ?? 0) > 0 && (
        <p className="flex flex-wrap items-center gap-2 text-sm text-slate-500">
          <Info className="size-4 shrink-0 text-sky-500" />
          {t('مصروفات بعملات أخرى في {0}:', [label])}{' '}
          <CurrencyAmounts amounts={q.data!.otherCurrencies!.map((x) => ({ currency: x.currency, amount: x.amount }))} className="font-semibold text-slate-700 dark:text-slate-200" />{' '}
          {t('(الميزانيات بعملة الحساب، فلا تُحسب فيها ولا تُحوَّل)')}
        </p>
      )}

      <Card>
        <DataTable
          rows={lines}
          columns={columns}
          mobile={cardFromColumns(columns, { title: 'name', value: 'remaining' })}
          rowKey={(l) => l.categoryId}
          pageSize={50}
          searchText={(l) => l.name}
          searchPlaceholder={t('بحث باسم التصنيف…')}
          onRowClick={(l) => l.categoryStatus !== 'archived' && setEditing(l)}
          toolbar={
            <div role="radiogroup" aria-label={t('تصفية حسب الحالة')} className={cn(segmented, 'flex-wrap gap-0.5')}>
              {FILTERS.map((f) => (
                <button
                  key={f}
                  type="button"
                  role="radio"
                  aria-checked={filter === f}
                  onClick={() => setFilter(f)}
                  className={segment(filter === f)}
                >
                  {f === 'all' ? t('الكل') : BUDGET_STATUS_LABELS[f]}
                  <Badge>{counts[f]}</Badge>
                </button>
              ))}
            </div>
          }
        />
      </Card>

      <p className="text-xs leading-5 text-slate-400">
        {t('الاستخدام = الفعلي ÷ الميزانية. من 80% حتى 100% «قريب من الحد»، وأكثر من 100% «تجاوز الميزانية». عند ميزانية = صفر لا تُحسب نسبة الاستخدام.')}{' '}
        {t('ميزانية التصنيف الفرعي تتحط من «تعديل التصنيف» في الإعدادات، وهي جزء من ميزانية التصنيف ولا تُضاف للإجماليات.')}
      </p>

      {editing && <BudgetFormModal key={editing.categoryId} line={editing} period={period} onClose={() => setEditing(null)} />}
    </div>
  );
}
