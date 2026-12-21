import { ChevronLeft } from 'lucide-react';
import { Link } from 'react-router';
import { Card } from '../../components/ui/Card';
import { Skeleton } from '../../components/ui/States';
import { useGamification } from './hooks';
import { LeagueBadge, LevelRing, Progress, StreakPill, n } from './ui';
import { t } from '@pfm/shared';

/** Compact "your financial journey" card on the dashboard. */
export function GamificationWidget() {
  const q = useGamification();
  if (q.isPending) return <Skeleton className="h-[132px] w-full rounded-2xl" />;
  if (q.isError) return null;
  const { level, streak, league, challenges } = q.data;
  const weekly = challenges.find((c) => c.kind === 'weekly' && !c.completed) ?? challenges.find((c) => c.kind === 'weekly');
  return (
    <Card className="overflow-hidden">
      <div className="grid gap-4 p-4 sm:grid-cols-[1fr_auto_1fr] sm:items-center sm:p-5">
        <div className="flex min-w-0 items-center gap-4">
          <LevelRing info={level} />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-slate-500">{t('رحلتك المالية')}</p>
            <p className="truncate text-base font-extrabold text-slate-900 dark:text-white">{level.title}</p>
            <Progress value={level.progressPercent} className="mt-2" label={t('التقدم نحو المستوى التالي')} />
            <p className="mt-1.5 text-xs tabular-nums text-slate-500">
              {level.nextLevelXp === null ? t('{0} نقطة — أعلى مستوى', [n(level.totalXp)]) : t('{0} / {1} نقطة · {2} للمستوى {3}', [n(level.totalXp), n(level.nextLevelXp), n(level.xpToNext), level.level + 1])}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:flex-col sm:items-start">
          <Link to="/progress/streak" className="rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500" aria-label={t('السلسلة')}>
            <StreakPill days={streak.current} active={streak.activeToday} />
          </Link>
          <span className="flex items-center gap-1.5">
            <LeagueBadge league={league.league} label={league.label} />
            {league.rank !== null && <span className="text-xs font-bold tabular-nums text-slate-600 dark:text-slate-300">#{league.rank}</span>}
          </span>
        </div>
        {weekly && (
          <Link to="/progress?tab=challenges" className="group rounded-xl border border-slate-200/80 p-3 transition hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-500">{t('تحدي الأسبوع')}</p>
              <span className="text-xs font-bold text-brand-700 dark:text-brand-400">+{n(weekly.xp)}</span>
            </div>
            <p className="mt-0.5 truncate text-sm font-bold text-slate-800 dark:text-slate-100">{weekly.title}</p>
            <Progress value={(weekly.progress / weekly.target) * 100} className="mt-2 h-1.5" tone={weekly.completed ? 'brand' : 'amber'} label={weekly.title} />
            <p className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
              <span className="tabular-nums">
                {weekly.completed ? t('مكتمل ✓') : `${n(weekly.progress)} / ${n(weekly.target)} ${weekly.unit}${weekly.daysLeft !== null ? ` · ${weekly.daysLeft === 0 ? t('آخر يوم') : t('متبقٍ {0} {1}', [weekly.daysLeft, weekly.daysLeft === 1 ? t('يوم') : t('أيام')])}` : ''}`}
              </span>
              <ChevronLeft className="size-3.5 transition group-hover:-translate-x-0.5" aria-hidden />
            </p>
          </Link>
        )}
      </div>
    </Card>
  );
}
