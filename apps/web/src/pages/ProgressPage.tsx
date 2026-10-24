import { Award, History, LayoutDashboard, Target, Trophy } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { Card } from '../components/ui/Card';
import { segment, segmented } from '../components/ui/Filters';
import { ErrorState, Skeleton } from '../components/ui/States';
import { useGamification } from '../features/gamification/hooks';
import { ChallengeCard, ChallengesCenter } from '../features/gamification/challenges';
import { AchievementCard, Achievements, HowToEarn, Journey, Leaderboard, ProfileHeader, XpHistory } from '../features/gamification/sections';
import { n } from '../features/gamification/ui';
import { t as tl } from '@pfm/shared';

const TABS = [
  { key: 'overview', label: tl('نظرة عامة'), icon: LayoutDashboard },
  { key: 'challenges', label: tl('التحديات'), icon: Target },
  { key: 'achievements', label: tl('الإنجازات'), icon: Award },
  { key: 'leaderboard', label: tl('المتصدرون'), icon: Trophy },
  { key: 'history', label: tl('سجل النقاط'), icon: History },
] as const;
type Tab = (typeof TABS)[number]['key'];

/** /progress — the user's financial journey: level, streak, league, challenges, achievements, leaderboard, XP history. */
export function ProgressPage() {
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.some((t) => t.key === params.get('tab')) ? (params.get('tab') as Tab) : 'overview';
  const q = useGamification();

  if (q.isPending) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-40 w-full rounded-2xl" />
        <Skeleton className="h-32 w-full rounded-2xl" />
      </div>
    );
  }
  if (q.isError) return <Card><ErrorState message={tl('تعذر تحميل رحلتك المالية')} onRetry={() => q.refetch()} /></Card>;
  const s = q.data;
  const active = s.challenges.filter((c) => !c.completed && c.kind !== 'once').slice(0, 3);
  const locked = s.lockedChallenges.length;
  const nextAchievements = s.achievements.filter((a) => !a.unlockedAt).sort((x, y) => y.progress / y.target - x.progress / x.target).slice(0, 3);

  return (
    <div className="flex flex-col gap-5">
      <ProfileHeader s={s} />
      <div className={`${segmented} max-w-full self-start overflow-x-auto`} role="tablist" aria-label={tl('أقسام رحلتي المالية')}>
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className={`${segment(tab === t.key)} whitespace-nowrap px-3 py-1.5 text-[13px]`}
            onClick={() => setParams(t.key === 'overview' ? {} : { tab: t.key }, { replace: true })}
          >
            <t.icon className="size-4" aria-hidden />
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <>
          <Journey level={s.level.level} />
          {active.length > 0 && (
            <section className="flex flex-col gap-2" aria-label={tl('تحديات جارية')}>
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200">{tl('تحديات جارية')}</h3>
                <button type="button" className="text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300" onClick={() => setParams({ tab: 'challenges' }, { replace: true })}>
                  {tl('كل التحديات')}{locked > 0 ? tl(' · {0} مقفل', [locked]) : ''}
                </button>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {active.map((c) => (
                  <ChallengeCard key={c.key} c={c} />
                ))}
              </div>
            </section>
          )}
          {nextAchievements.length > 0 && (
            <section className="flex flex-col gap-2" aria-label={tl('الإنجازات القريبة')}>
              <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200">{tl('الأقرب للفتح')}</h3>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {nextAchievements.map((a) => (
                  <AchievementCard key={a.key} a={a} />
                ))}
              </div>
            </section>
          )}
          <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
            <HowToEarn rules={s.rules} />
            <Card>
              <div className="border-b border-slate-100 px-5 py-3.5 dark:border-slate-800/80">
                <h2 className="text-[15px] font-bold text-slate-900 dark:text-white">{tl('آخر النقاط')}</h2>
              </div>
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {s.recentXp.length === 0 && <li className="px-5 py-6 text-center text-sm text-slate-500">{tl('لا توجد نقاط بعد.')}</li>}
                {s.recentXp.map((e) => (
                  <li key={e.id} className="flex items-center gap-3 px-5 py-2.5 text-[13px]">
                    <b className="w-12 tabular-nums text-brand-700 dark:text-brand-400">+{n(e.xp)}</b>
                    <span className="min-w-0 flex-1 truncate text-slate-700 dark:text-slate-300">{e.label}</span>
                  </li>
                ))}
              </ul>
            </Card>
          </div>
        </>
      )}
      {tab === 'challenges' && <ChallengesCenter s={s} />}
      {tab === 'achievements' && <Achievements items={s.achievements} />}
      {tab === 'leaderboard' && <Leaderboard />}
      {tab === 'history' && <XpHistory />}
    </div>
  );
}
