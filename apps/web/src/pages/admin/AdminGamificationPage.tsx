import { type GamificationAdminStats, VISIBILITY_LABELS } from '@pfm/shared';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Flame, Sparkles, Target, Trophy, Users } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Card, CardHeader } from '../../components/ui/Card';
import { ErrorState, Skeleton } from '../../components/ui/States';
import { AdminStat, count } from '../../features/admin/ui';
import { LEAGUE_STYLE, RarityChip } from '../../features/gamification/ui';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { t } from '@pfm/shared';

/** Horizontal share bars (one hue; value labels in ink, not series colour). */
function Bars({ rows, empty }: { rows: { key: string; label: ReactNode; value: number }[]; empty: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (rows.length === 0 || rows.every((r) => r.value === 0)) return <p className="py-6 text-center text-sm text-slate-500">{empty}</p>;
  return (
    <ul className="flex flex-col gap-2.5">
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[8rem_1fr_3rem] items-center gap-3 text-[13px]">
          <span className="truncate text-slate-700 dark:text-slate-300">{r.label}</span>
          <span className="h-2.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" title={`${r.value}`}>
            <span className="block h-full rounded-full bg-brand-500" style={{ width: `${(r.value / max) * 100}%` }} />
          </span>
          <span className="text-end font-bold tabular-nums text-slate-800 dark:text-slate-100">{count(r.value)}</span>
        </li>
      ))}
    </ul>
  );
}

function FlagList({ title, rows, render }: { title: string; rows: { userId: number }[]; render: (r: never) => ReactNode }) {
  return (
    // min-w-0: a grid item may shrink, so long e-mails truncate instead of widening the page.
    <div className="min-w-0">
      <p className="mb-1.5 text-[13px] font-bold text-slate-700 dark:text-slate-200">{title}</p>
      {rows.length === 0 ? (
        <p className="text-xs text-slate-500">{t('لا شيء ملحوظ.')}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {rows.map((r, i) => (
            <li key={`${r.userId}-${i}`} className="flex items-center justify-between gap-2 rounded-lg bg-amber-50/60 px-2.5 py-1.5 text-xs dark:bg-amber-500/[0.06]">
              {render(r as never)}
              <Link to={`/admin/users/${r.userId}`} className="shrink-0 font-semibold text-brand-700 hover:underline dark:text-brand-400">
                {t('عرض')}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** /admin/gamification — XP, challenges, achievements, levels, streaks, leagues, and abuse flags (aggregates only). */
export function AdminGamificationPage() {
  const q = useQuery({ queryKey: ['admin', 'gamification'], queryFn: () => api.get<GamificationAdminStats>('/admin/analytics/gamification'), staleTime: 30_000 });
  if (q.isPending) return <Skeleton className="h-64 w-full rounded-2xl" />;
  if (q.isError) return <Card><ErrorState message={t('تعذر تحميل تحليلات التحفيز')} onRetry={() => q.refetch()} /></Card>;
  const s = q.data;
  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <AdminStat label={t('إجمالي النقاط الممنوحة')} icon={Sparkles} hint={t('{0} ملف تحفيز', [count(s.totals.profiles)])}>
          {count(s.totals.xpAwarded)}
        </AdminStat>
        <AdminStat label={t('نقاط اليوم')} icon={Sparkles} accent="sky">
          {count(s.totals.xpToday)}
        </AdminStat>
        <AdminStat label={t('متوسط نقاط 30 يوماً لكل حساب كسب نقاطاً')} icon={Users} accent="violet" hint={t('{0} حساب كسب نقاطاً خلال 30 يوماً', [count(s.totals.activeUsers30d)])}>
          {count(s.totals.avgXpPerActiveUser)}
        </AdminStat>
        <AdminStat label={t('سلاسل نشطة')} icon={Flame} accent="amber" hint={t('المتوسط {0} يوم · الأطول {1}', [s.streaks.averageActive, count(s.streaks.longestCurrent)])}>
          {count(s.streaks.active)}
        </AdminStat>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title={t('التحديات')} subtitle={t('{0} قيد التقدم · {1} مكتمل هذا الشهر', [count(s.challenges.activeNow), count(s.challenges.completedThisMonth)])} icon={<Target className="size-4" />} />
          <div className="p-5">
            <Bars rows={s.challenges.byChallenge.map((c) => ({ key: c.key, label: c.title, value: c.completions }))} empty={t('لم يُكمل أحد تحدياً هذا الشهر بعد.')} />
          </div>
        </Card>
        <Card>
          <CardHeader title={t('أكثر الإنجازات فتحاً')} icon={<Trophy className="size-4" />} />
          <div className="p-5">
            <Bars rows={s.topAchievements.map((a) => ({ key: a.key, label: <span className="flex items-center gap-1.5">{a.name} <RarityChip rarity={a.rarity} /></span>, value: a.unlocked }))} empty={t('لا توجد إنجازات بعد.')} />
          </div>
        </Card>
        <Card>
          <CardHeader title={t('توزيع المستويات')} subtitle={t('عدد المستخدمين في كل مستوى')} />
          <div className="p-5">
            <Bars rows={s.levels.map((l) => ({ key: String(l.level), label: `${l.level} · ${l.title}`, value: l.users }))} empty={t('لا توجد ملفات بعد.')} />
          </div>
        </Card>
        <Card>
          <CardHeader title={t('الدوريات والمشاركة')} subtitle={t('الدوري الحالي وخيار الظهور في لوحة المتصدرين')} />
          <div className="grid gap-5 p-5 sm:grid-cols-2">
            <ul className="flex flex-col gap-2">
              {s.leagues.map((l) => (
                <li key={l.league} className="flex items-center justify-between">
                  <span className={cn('rounded-full px-2 py-0.5 text-xs font-bold ring-1 ring-inset', LEAGUE_STYLE[l.league])}>{l.label}</span>
                  <b className="tabular-nums">{count(l.users)}</b>
                </li>
              ))}
            </ul>
            <ul className="flex flex-col gap-2 text-[13px]">
              {s.participation.map((p) => (
                <li key={p.visibility} className="flex items-center justify-between">
                  <span className="text-slate-600 dark:text-slate-400">{VISIBILITY_LABELS[p.visibility]}</span>
                  <b className="tabular-nums">{count(p.users)}</b>
                </li>
              ))}
            </ul>
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader title={t('مؤشرات للمراجعة')} subtitle={t('إشارات فقط — لا يُتخذ أي إجراء تلقائي على الحسابات')} icon={<AlertTriangle className="size-4" />} />
        <div className="grid gap-5 p-5 md:grid-cols-2 xl:grid-cols-4">
          <FlagList
            title={t('قفزات غير معتادة في النقاط (اليوم)')}
            rows={s.flags.xpSpikes}
            render={(r: GamificationAdminStats['flags']['xpSpikes'][number]) => (
              <span className="truncate" dir="ltr">
                {r.email} · {count(r.xpToday)} (avg {count(r.avgDaily)})
              </span>
            )}
          />
          <FlagList
            title={t('تجاوز حدود المكافآت (7 أيام)')}
            rows={s.flags.capHits}
            render={(r: GamificationAdminStats['flags']['capHits'][number]) => (
              <span className="truncate" dir="ltr">
                {r.email} · {r.action} ×{count(r.attempts)}
              </span>
            )}
          />
          <FlagList
            title={t('محاولات مكافأة مكررة (7 أيام)')}
            rows={s.flags.duplicateAttempts}
            render={(r: GamificationAdminStats['flags']['duplicateAttempts'][number]) => (
              <span className="truncate" dir="ltr">
                {r.email} · {r.action} ×{count(r.attempts)}
              </span>
            )}
          />
          <FlagList
            title={t('إنشاء سجلات مفرط (24 ساعة)')}
            rows={s.flags.heavyRecordCreation}
            render={(r: GamificationAdminStats['flags']['heavyRecordCreation'][number]) => (
              <span className="truncate" dir="ltr">
                {r.email} · {count(r.created)}
              </span>
            )}
          />
        </div>
      </Card>
    </div>
  );
}
