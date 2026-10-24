import { type InvestmentGoal, type InvestmentGoalState } from '@pfm/shared';
import { CandlestickChart, Goal, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Button, buttonClass } from '../components/ui/Button';
import { segment, segmented } from '../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { GoalCard, GoalModal, goalPercent } from '../features/investments/goals';
import { useGoals, useInvestments } from '../features/investments/hooks';
import { InvestmentSectionNav } from '../features/investments/section-nav';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { t } from '@pfm/shared';

const FILTERS: { key: InvestmentGoalState; label: string }[] = [
  { key: 'active', label: t('نشطة') },
  { key: 'completed', label: t('مكتملة') },
  { key: 'archived', label: t('مؤرشفة') },
];

const panel = 'rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800';

/**
 * /investments/goals — investment goals with their progress: a compact
 * overview, filters by state, and one card per goal. Goals are tracking
 * only; they never record a transaction or move money.
 */
export function InvestmentGoalsPage() {
  const goals = useGoals();
  const overview = useInvestments();
  const [filter, setFilter] = useState<InvestmentGoalState>('active');
  const [editing, setEditing] = useState<InvestmentGoal | 'new' | null>(null);

  const header = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <InvestmentSectionNav />
      {overview.data && overview.data.portfolios.length > 0 && (
        <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
          {t('هدف جديد')}
        </Button>
      )}
    </div>
  );

  if (goals.isPending || overview.isPending) {
    return (
      <div className="flex flex-col gap-5" aria-busy="true" aria-label={t('جارٍ تحميل الأهداف')}>
        {header}
        <Skeleton className="h-20 rounded-2xl" />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-52 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }
  const failed = goals.error ?? overview.error;
  if (failed) {
    return (
      <div className="flex flex-col gap-5">
        {header}
        <div className={panel}>
          <ErrorState message={failed instanceof ApiError ? failed.message : t('تعذر تحميل الأهداف')} onRetry={() => (goals.refetch(), overview.refetch())} />
        </div>
      </div>
    );
  }

  const all = goals.data!;
  const portfolios = overview.data!.portfolios;
  const counts = { active: 0, completed: 0, archived: 0 } as Record<InvestmentGoalState, number>;
  for (const g of all) counts[g.state]++;
  const shown = all.filter((g) => g.state === filter);
  const live = all.filter((g) => g.state !== 'archived');
  const average = live.length ? live.reduce((s, g) => s + Math.min(100, Math.max(0, Number(g.progress.percent ?? 0))), 0) / live.length : null;
  const nearest = all
    .filter((g) => g.state === 'active' && g.targetDate && g.progress.daysLeft !== null && g.progress.daysLeft >= 0)
    .sort((a, b) => a.progress.daysLeft! - b.progress.daysLeft!)[0];

  return (
    <div className="flex flex-col gap-5">
      {header}

      {portfolios.length === 0 ? (
        <div className={panel}>
          <EmptyState
            icon={<CandlestickChart />}
            title={t('أنشئ محفظة أسهم أولاً')}
            description={t('تُقاس الأهداف من محافظك: قيمتها، أو أرباحك المحققة من البيع، أو التوزيعات المستلمة.')}
            action={
              <Link to="/investments" className={buttonClass('primary')}>
                {t('الذهاب للمحافظ')}
              </Link>
            }
          />
        </div>
      ) : all.length === 0 ? (
        <div className={panel}>
          <EmptyState
            icon={<Goal />}
            title={t('لا توجد أهداف بعد')}
            description={t('مثلاً: محفظة بقيمة 100,000 ج.م، أو 2,000 ج.م توزيعات شهرياً، أو صافي ربح محقق تحدده. يُحسب التقدم تلقائياً من أرقام محافظك.')}
            action={
              <Button icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
                {t('إنشاء أول هدف')}
              </Button>
            }
          />
        </div>
      ) : (
        <>
          <section aria-label={t('ملخص الأهداف')} className={cn(panel, 'grid grid-cols-2 gap-x-4 gap-y-3 p-4 sm:grid-cols-4 sm:p-5')}>
            <div>
              <p className="text-xs text-slate-500">{t('نشطة')}</p>
              <p className="num text-xl font-bold text-slate-900 dark:text-white">{counts.active}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">{t('مكتملة')}</p>
              <p className="num text-xl font-bold text-emerald-700 dark:text-emerald-400">{counts.completed}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">{t('متوسط الإنجاز')}</p>
              <p className="num text-xl font-bold text-slate-900 dark:text-white">{average === null ? '—' : goalPercent(average.toFixed(2))}</p>
            </div>
            <div className="min-w-0">
              <p className="text-xs text-slate-500">{t('أقرب موعد')}</p>
              <p className="truncate text-sm font-bold text-slate-900 dark:text-white">{nearest ? nearest.name : '—'}</p>
            </div>
          </section>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div role="tablist" aria-label={t('تصفية الأهداف')} className={segmented}>
              {FILTERS.map((f) => (
                <button key={f.key} type="button" role="tab" aria-selected={filter === f.key} onClick={() => setFilter(f.key)} className={cn(segment(filter === f.key), 'px-3 py-1.5 text-sm')}>
                  {f.label} <span className="num text-xs font-normal opacity-70">({counts[f.key]})</span>
                </button>
              ))}
            </div>
            <p className="text-xs text-slate-500">{t('يُحدَّث التقدم من الأسعار والعمليات المسجلة؛ لا يحرّك أي رصيد.')}</p>
          </div>

          {shown.length === 0 ? (
            <div className={panel}>
              <EmptyState compact icon={<Goal />} title={filter === 'active' ? t('لا توجد أهداف نشطة') : filter === 'completed' ? t('لا توجد أهداف مكتملة بعد') : t('لا توجد أهداف مؤرشفة')} />
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {shown.map((g) => (
                <GoalCard key={g.id} goal={g} onEdit={() => setEditing(g)} />
              ))}
            </div>
          )}
        </>
      )}

      {editing && <GoalModal goal={editing === 'new' ? undefined : editing} portfolios={portfolios} onClose={() => setEditing(null)} />}
    </div>
  );
}
