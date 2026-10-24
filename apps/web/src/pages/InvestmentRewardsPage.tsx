import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router';
import { segment, segmented } from '../components/ui/Filters';
import { ErrorState, Skeleton } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { useStockRewards } from '../features/investments/hooks';
import { AchievementsPanel, ChallengesPanel, PointsHistoryPanel, RewardsSummary, TasksPanel } from '../features/investments/rewards';
import { InvestmentSectionNav } from '../features/investments/section-nav';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { t } from '@pfm/shared';

const VIEWS = [
  { key: 'tasks', label: t('المهام') },
  { key: 'challenges', label: t('التحديات') },
  { key: 'achievements', label: t('الإنجازات') },
  { key: 'history', label: t('سجل النقاط') },
] as const;
type View = (typeof VIEWS)[number]['key'];

/**
 * /investments/rewards — stock-market tasks, challenges, achievements and
 * points. Opening it lets the server recognise anything already done
 * (history included); new awards are announced once.
 */
export function InvestmentRewardsPage() {
  const q = useStockRewards();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const view: View = (VIEWS.some((v) => v.key === params.get('view')) ? params.get('view') : 'tasks') as View;
  const setView = (v: View) => setParams((p) => (v === 'tasks' ? p.delete('view') : p.set('view', v), p), { replace: true });
  const announced = useRef(new Set<number>());

  const fresh = q.data?.newlyAwarded;
  useEffect(() => {
    const unseen = (fresh ?? []).filter((e) => !announced.current.has(e.id));
    if (!unseen.length) return;
    unseen.forEach((e) => announced.current.add(e.id));
    const total = unseen.reduce((s, e) => s + e.points, 0);
    toast.success(unseen.length === 1 ? t('+{0} نقطة: {1}', [total, unseen[0]!.title]) : t('+{0} نقطة من {1} إنجازات ومهام جديدة', [total, unseen.length]));
  }, [fresh, toast]);

  return (
    <div className="flex flex-col gap-5">
      <InvestmentSectionNav />
      {q.isPending ? (
        <div className="flex flex-col gap-4" aria-busy="true" aria-label={t('جارٍ تحميل المهام والنقاط')}>
          <Skeleton className="h-36 rounded-2xl" />
          <Skeleton className="h-10 w-80" />
          <Skeleton className="h-64 rounded-2xl" />
        </div>
      ) : q.isError ? (
        <div className="rounded-2xl bg-white ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
          <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل المهام والنقاط')} onRetry={() => q.refetch()} />
        </div>
      ) : (
        <>
          <RewardsSummary v={q.data} />
          <div className="max-w-full overflow-x-auto">
            <div role="tablist" aria-label={t('أقسام المهام والنقاط')} className={cn(segmented, 'w-max')}>
              {VIEWS.map((v) => (
                <button key={v.key} type="button" role="tab" id={`rw-${v.key}`} aria-selected={view === v.key} aria-controls={`rw-panel-${v.key}`} onClick={() => setView(v.key)} className={cn(segment(view === v.key), 'whitespace-nowrap px-3 py-1.5')}>
                  {v.label}
                </button>
              ))}
            </div>
          </div>
          <div role="tabpanel" id={`rw-panel-${view}`} aria-labelledby={`rw-${view}`}>
            {view === 'tasks' && <TasksPanel tasks={q.data.tasks} />}
            {view === 'challenges' && <ChallengesPanel challenges={q.data.challenges} />}
            {view === 'achievements' && <AchievementsPanel achievements={q.data.achievements} />}
            {view === 'history' && <PointsHistoryPanel />}
          </div>
          <p className="text-[11px] leading-5 text-slate-500">
            {t('تُمنح النقاط مرة واحدة لكل مهمة وإنجاز ونافذة تحدٍّ، ولا تُمنح على مبالغ الاستثمار أو عدد الصفقات أو الأرباح. السجلات المحذوفة أو المعكوسة أو المكررة لا تُحتسب. ما سجلته قبل إطلاق النقاط يُحتسب بتاريخه الأصلي؛ أما مراجعات التحليل فتُحتسب من تاريخ الإطلاق فقط لأنها لم تكن تُسجَّل من قبل.')}
          </p>
        </>
      )}
    </div>
  );
}
