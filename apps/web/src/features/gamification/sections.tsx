import {
  ACHIEVEMENT_CATEGORIES,
  ACHIEVEMENT_CATEGORY_LABELS,
  type AchievementState,
  type GamificationSummary,
  JOURNEY_STAGES,
  LEAGUE_LABELS,
  LEAGUE_RULES,
  LEAGUES,
  RARITIES,
  XP_CATEGORIES,
  XP_CATEGORY_LABELS,
  type XpCategory,
} from '@pfm/shared';
import { Lock, ShieldCheck, Sparkles, UserRound, Users } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Card, CardHeader } from '../../components/ui/Card';
import { TextField } from '../../components/ui/Field';
import { filterControl, segment, segmented } from '../../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { cn } from '../../lib/cn';
import { formatShortDate } from '../../lib/format';
import { MemberPhoto } from '../settings/avatar';
import { type XpFilters, useLeaderboard, useXpHistory } from './hooks';
import { LeagueBadge, LevelRing, Progress, RARITY_STYLE, RarityChip, StreakPill, iconOf, n } from './ui';
import { t } from '@pfm/shared';

// ---------------------------------------------------------------- profile header

export function ProfileHeader({ s }: { s: GamificationSummary }) {
  const unlocked = s.achievements.filter((a) => a.unlockedAt).length;
  return (
    <Card className="overflow-hidden">
      <div className="relative flex flex-wrap items-center gap-5 bg-gradient-to-l from-brand-50/80 to-transparent p-5 sm:p-6 dark:from-brand-500/[0.07]">
        <LevelRing info={s.level} size={88} />
        <div className="min-w-[14rem] flex-1">
          <p className="text-xs font-semibold text-slate-500">{t('المستوى {0}', [s.level.level])}</p>
          <h2 className="text-2xl font-extrabold text-slate-900 dark:text-white">{s.level.title}</h2>
          <Progress value={s.level.progressPercent} className="mt-3 h-2.5 max-w-md" label={t('التقدم نحو المستوى التالي')} />
          <p className="mt-1.5 text-[13px] tabular-nums text-slate-600 dark:text-slate-400">
            {s.level.nextLevelXp === null ? (
              <>{t('وصلت إلى أعلى مستوى · {0} نقطة', [n(s.level.totalXp)])}</>
            ) : (
              <>
                <b className="text-slate-900 dark:text-white">{n(s.level.totalXp)}</b>{' '}{t('/ {0} نقطة · {1} نقطة للمستوى {2} ({3}%)', [n(s.level.nextLevelXp), n(s.level.xpToNext), s.level.level + 1, s.level.progressPercent])}
              </>
            )}
          </p>
          {s.milestone && (
            <div className="mt-1 text-[13px] tabular-nums text-slate-600 dark:text-slate-400" data-xp-milestone>
              {t('المرحلة التالية {0} نقطة · مكافأة {1} نقطة · باقي {2}', [n(s.milestone.next), n(s.milestone.bonus), n(Math.max(0, s.milestone.next - s.level.totalXp))])}
              <Progress value={s.milestone.progressPercent} className="mt-1.5 h-1.5 max-w-md" label={t('التقدم نحو مكافأة المرحلة التالية')} />
            </div>
          )}
        </div>
        <dl className="grid w-full grid-cols-2 gap-2 sm:w-auto sm:grid-cols-3">
          {[
            [t('السلسلة'), <Link key="s" to="/progress/streak" className="inline-flex rounded-full" aria-label={t('السلسلة')}><StreakPill days={s.streak.current} active={s.streak.activeToday} /></Link>, t('الأطول {0}', [n(s.streak.best)])],
            [t('الدوري'), <LeagueBadge key="l" league={s.league.league} label={s.league.label} />, s.league.rank ? t('المركز #{0} من {1}', [s.league.rank, n(s.league.members)]) : t('اكسب نقاطاً لتظهر')],
            [t('الإنجازات'), <span key="a" className="text-lg font-extrabold tabular-nums text-slate-900 dark:text-white">{unlocked}/{s.achievements.length}</span>, t('مفتوحة')],
          ].map(([label, value, hint]) => (
            <div key={String(label)} className="rounded-xl bg-white/80 px-3 py-2 ring-1 ring-slate-200/80 dark:bg-slate-900/60 dark:ring-slate-800">
              <dt className="text-[11px] font-semibold text-slate-500">{label}</dt>
              <dd className="mt-1">{value}</dd>
              <dd className="mt-0.5 text-[11px] text-slate-500">{hint}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- journey

export function Journey({ level }: { level: number }) {
  const currentIdx = JOURNEY_STAGES.reduce((idx, s, i) => (level >= s.fromLevel ? i : idx), 0);
  return (
    <Card>
      <CardHeader title={t('رحلتك المالية')} subtitle={t('كل مرحلة تعكس عاداتك المالية، لا حجم أموالك')} icon={<Sparkles className="size-4" />} />
      <ol className="flex gap-0 overflow-x-auto px-3 py-5 sm:px-5">
        {JOURNEY_STAGES.map((s, i) => {
          const Icon = iconOf(s.icon);
          const state = i < currentIdx ? 'done' : i === currentIdx ? 'current' : 'next';
          return (
            <li key={s.key} className="flex min-w-[6.5rem] flex-1 flex-col items-center gap-2 text-center" aria-current={state === 'current' ? 'step' : undefined}>
              <div className="flex w-full items-center">
                <span className={cn('h-0.5 flex-1', i === 0 ? 'bg-transparent' : i <= currentIdx ? 'bg-brand-500' : 'bg-slate-200 dark:bg-slate-700')} />
                <span
                  className={cn(
                    'grid size-11 shrink-0 place-items-center rounded-full transition',
                    state === 'done' && 'bg-brand-600 text-white dark:bg-brand-500 dark:text-slate-950',
                    state === 'current' && 'bg-white text-brand-700 shadow-raised ring-2 ring-brand-500 dark:bg-slate-900 dark:text-brand-300',
                    state === 'next' && 'bg-slate-100 text-slate-400 dark:bg-slate-800',
                  )}
                >
                  {state === 'next' ? <Lock className="size-4" aria-hidden /> : <Icon className="size-5" aria-hidden />}
                </span>
                <span className={cn('h-0.5 flex-1', i === JOURNEY_STAGES.length - 1 ? 'bg-transparent' : i < currentIdx ? 'bg-brand-500' : 'bg-slate-200 dark:bg-slate-700')} />
              </div>
              <div>
                <p className={cn('text-[13px] font-bold', state === 'current' ? 'text-brand-700 dark:text-brand-300' : state === 'done' ? 'text-slate-700 dark:text-slate-200' : 'text-slate-400')}>{s.title}</p>
                <p className="text-[11px] text-slate-500">{t('من المستوى {0}', [s.fromLevel])}</p>
                {state === 'current' && <p className="mt-0.5 text-[11px] font-bold text-brand-600 dark:text-brand-400">{t('أنت هنا')}</p>}
              </div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

// ---------------------------------------------------------------- achievements

export function AchievementCard({ a }: { a: AchievementState }) {
  const Icon = iconOf(a.icon);
  const open = a.unlockedAt !== null;
  const style = RARITY_STYLE[a.rarity];
  // Unlocked moments ago: a short celebration (skipped with reduced motion).
  const justUnlocked = open && Date.now() - Date.parse(a.unlockedAt!) < 120_000;
  return (
    <div
      aria-label={`${a.name}${open ? '' : t(' (مقفل)')}`}
      className={cn(
        'flex gap-3 rounded-2xl border bg-white p-4 dark:bg-slate-900',
        open ? `border-transparent ring-1 ${style.ring}` : 'border-slate-200/80 dark:border-slate-800',
        justUnlocked && 'motion-safe:animate-pop-in',
      )}
    >
      <span className={cn('grid size-12 shrink-0 place-items-center rounded-xl', open ? style.icon : 'bg-slate-100 text-slate-300 dark:bg-slate-800 dark:text-slate-600')}>
        {open ? <Icon className="size-6" aria-hidden /> : <Lock className="size-5" aria-hidden />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <p className={cn('text-[15px] font-bold', open ? 'text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-400')}>{a.name}</p>
          <RarityChip rarity={a.rarity} />
        </div>
        <p className="mt-0.5 text-[13px] leading-5 text-slate-500">{a.description}</p>
        {open ? (
          <p className="mt-1.5 text-xs font-semibold text-brand-700 dark:text-brand-400">
            {t('فُتح {0} · +{1} نقطة', [formatShortDate(a.unlockedAt!.slice(0, 10)), n(a.xp)])}
          </p>
        ) : (
          <div className="mt-2">
            <Progress value={(a.progress / a.target) * 100} tone="muted" className="h-1.5" label={a.name} />
            <p className="mt-1 text-[11px] tabular-nums text-slate-500">
              {t('مقفل · {0} / {1} · +{2} نقطة عند الفتح', [n(a.progress), n(a.target), n(a.xp)])}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

export function Achievements({ items }: { items: AchievementState[] }) {
  const [filter, setFilter] = useState<'all' | 'unlocked' | 'locked'>('all');
  const sorted = [...items].sort((x, y) => Number(!!y.unlockedAt) - Number(!!x.unlockedAt) || RARITIES.indexOf(x.rarity) - RARITIES.indexOf(y.rarity));
  const list = sorted.filter((a) => filter === 'all' || (filter === 'unlocked' ? a.unlockedAt : !a.unlockedAt));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className={segmented} role="tablist" aria-label={t('تصفية الإنجازات')}>
          {(
            [
              ['all', t('الكل')],
              ['unlocked', t('المفتوحة')],
              ['locked', t('المتبقية')],
            ] as const
          ).map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-selected={filter === k} className={segment(filter === k)} onClick={() => setFilter(k)}>
              {l}
            </button>
          ))}
        </div>
        <p className="flex flex-wrap gap-1.5 text-[11px] text-slate-500">
          {t('الندرة تعكس صعوبة السلوك:')}
          {RARITIES.map((r) => (
            <RarityChip key={r} rarity={r} />
          ))}
        </p>
      </div>
      {ACHIEVEMENT_CATEGORIES.map((cat) => {
        const group = list.filter((a) => a.category === cat);
        if (!group.length) return null;
        const open = items.filter((a) => a.category === cat && a.unlockedAt).length;
        const total = items.filter((a) => a.category === cat).length;
        return (
          <section key={cat} aria-label={ACHIEVEMENT_CATEGORY_LABELS[cat]} className="flex flex-col gap-2">
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-800 dark:text-slate-200">
              {ACHIEVEMENT_CATEGORY_LABELS[cat]}
              <span className="text-xs font-semibold tabular-nums text-slate-400">
                {open}/{total}
              </span>
            </h3>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {group.map((a) => (
                <AchievementCard key={a.key} a={a} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- leaderboard + privacy

const MEDALS = ['🥇', '🥈', '🥉'];

export function Leaderboard() {
  const [scope, setScope] = useState<'league' | 'all'>('league');
  const q = useLeaderboard(scope);
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
      <Card>
        <CardHeader
          title={q.data ? t('لوحة متصدري {0}', [q.data.periodLabel]) : t('لوحة المتصدرين')}
          subtitle={t('الترتيب بنقاط الخبرة المكتسبة هذا الشهر — لا تُعرض أي أرقام مالية')}
          actions={
            <div className={segmented} role="tablist" aria-label={t('النطاق')}>
              <button type="button" role="tab" aria-selected={scope === 'league'} className={segment(scope === 'league')} onClick={() => setScope('league')}>
                {t('دوريّي')}
              </button>
              <button type="button" role="tab" aria-selected={scope === 'all'} className={segment(scope === 'all')} onClick={() => setScope('all')}>
                {t('الجميع')}
              </button>
            </div>
          }
        />
        {q.isPending ? (
          <div className="flex flex-col gap-2 p-4">
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} className="h-11 w-full" />
            ))}
          </div>
        ) : q.isError ? (
          <ErrorState message={t('تعذر تحميل لوحة المتصدرين')} onRetry={() => q.refetch()} />
        ) : q.data.entries.length === 0 ? (
          <EmptyState icon={<Users />} title={t('لا أحد في اللوحة بعد هذا الشهر')} description={t('اكسب نقاط خبرة هذا الشهر لتظهر هنا.')} />
        ) : (
          <ol className="divide-y divide-slate-100 dark:divide-slate-800">
            {q.data.entries.map((e) => (
              <li key={`${e.rank}-${e.name}`} className={cn('flex items-center gap-3 px-5 py-2.5', e.isMe && 'bg-brand-50/70 dark:bg-brand-500/[0.07]')}>
                <span className="w-8 text-center text-sm font-extrabold tabular-nums text-slate-500">{MEDALS[e.rank - 1] ?? `#${e.rank}`}</span>
                <span className={cn('relative grid size-8 shrink-0 place-items-center overflow-hidden rounded-full text-xs font-bold', e.anonymous ? 'bg-slate-100 text-slate-400 dark:bg-slate-800' : 'bg-brand-100 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300')}>
                  {e.anonymous ? <UserRound className="size-3.5" aria-hidden /> : e.name.slice(0, 1)}
                  <MemberPhoto avatarKey={e.avatarKey} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">
                    {e.name}
                    {e.isMe && <span className="ms-1.5 text-xs font-bold text-brand-700 dark:text-brand-400">{t('(أنت)')}</span>}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {t('المستوى {0} · {1}', [e.level, e.title])}
                  </p>
                </div>
                {scope === 'all' && <LeagueBadge league={e.league} label={LEAGUE_LABELS[e.league].replace('الدوري ', '')} />}
                <span className="w-20 text-end text-sm font-bold tabular-nums text-slate-900 dark:text-white">{n(e.xp)}</span>
              </li>
            ))}
            {q.data.me && q.data.me.rank > 20 && (
              <li className="flex items-center gap-3 bg-brand-50/70 px-5 py-2.5 dark:bg-brand-500/[0.07]">
                <span className="w-8 text-center text-sm font-extrabold tabular-nums text-slate-500">#{q.data.me.rank}</span>
                <span className="flex-1 text-sm font-semibold">{t('أنت')}</span>
                <span className="w-20 text-end text-sm font-bold tabular-nums">{n(q.data.me.xp)}</span>
              </li>
            )}
          </ol>
        )}
      </Card>
      <div className="flex flex-col gap-4">
        <PrivacyCard />
        <LeagueRulesCard />
      </div>
    </div>
  );
}

/** How the user appears on the leaderboard: by name, never with any financial figure. */
export function PrivacyCard() {
  return (
    <Card>
      <CardHeader title={t('اسمك في اللوحة')} icon={<ShieldCheck className="size-4" />} />
      <div className="flex flex-col gap-2 p-4 text-xs leading-5 text-slate-600 dark:text-slate-400">
        <p className="flex items-start gap-2 text-[13px] font-semibold text-slate-800 dark:text-slate-100">
          <UserRound className="mt-0.5 size-4 shrink-0 text-brand-600" aria-hidden />
          {t('يظهر الجميع في لوحة المتصدرين بأسمائهم.')}
        </p>
        <p>
          {t('يُعرض اسم العرض من{0}', [' '])}
          <Link to="/settings" className="font-semibold text-brand-700 hover:underline dark:text-brand-300">
            {t('الإعدادات ← الحساب')}
          </Link>
          {t('، أو الاسم الأول إن لم يكن لديك اسم عرض.')}
        </p>
        <p>{t('لا يرى أحد بريدك أو محافظك أو أي رقم مالي — فقط الاسم ونقاط الخبرة والمستوى والدوري.')}</p>
      </div>
    </Card>
  );
}

function LeagueRulesCard() {
  return (
    <Card>
      <CardHeader title={t('كيف تعمل الدوريات')} icon={<Users className="size-4" />} />
      <div className="flex flex-col gap-2 p-4 text-xs leading-5 text-slate-600 dark:text-slate-400">
        <div className="flex flex-wrap gap-1.5">
          {LEAGUES.map((l) => (
            <LeagueBadge key={l} league={l} label={LEAGUE_LABELS[l].replace('الدوري ', '')} />
          ))}
        </div>
        <p>{t('منافسة شهرية بنقاط الخبرة المكتسبة خلال الشهر فقط، لا بإجمالي نقاطك ولا بأموالك.')}</p>
        <p>
          {t('في نهاية الشهر يصعد أفضل {0}% في كل دوري (بحد أدنى {1} نقطة في البرونزي، {2} في الفضي، {3} في الذهبي)، ويهبط آخر {4}%، ومن لم يكسب نقاطاً طوال الشهر.', [LEAGUE_RULES.promoteTopPercent, n(LEAGUE_RULES.promoteMinXp.bronze), n(LEAGUE_RULES.promoteMinXp.silver), n(LEAGUE_RULES.promoteMinXp.gold), LEAGUE_RULES.demoteBottomPercent])}
        </p>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- XP history

export function XpHistory() {
  const [f, setF] = useState<XpFilters>({ category: '', from: '', to: '' });
  const q = useXpHistory(f);
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const total = q.data?.pages[0]?.totalXp ?? 0;
  return (
    <Card>
      <div className="flex flex-wrap items-end gap-3 border-b border-slate-100 p-4 dark:border-slate-800/80">
        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] font-semibold text-slate-700 dark:text-slate-300">{t('الفئة')}</span>
          <select className={filterControl} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as XpCategory | '' })}>
            <option value="">{t('كل الفئات')}</option>
            {XP_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {XP_CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
        </label>
        <div className="w-40">
          <TextField label={t('من')} type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
        </div>
        <div className="w-40">
          <TextField label={t('إلى')} type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
        </div>
        <p className="ms-auto text-[13px] text-slate-600 dark:text-slate-400">
          {t('الإجمالي:')}{' '}<b className="tabular-nums text-slate-900 dark:text-white">{n(total)}</b>{' '}{t('نقطة')}
        </p>
      </div>
      {q.isPending ? (
        <div className="flex flex-col gap-2 p-4">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : q.isError ? (
        <ErrorState message={t('تعذر تحميل السجل')} onRetry={() => q.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState icon={<Sparkles />} title={t('لا توجد نقاط مطابقة')} description={t('سجّل دخلاً أو مصروفاً أو أكمل تحدياً لتبدأ رحلتك.')} />
      ) : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {items.map((e) => (
            <li key={e.id} className="flex items-center gap-3 px-5 py-3">
              <span className="w-16 shrink-0 text-sm font-extrabold tabular-nums text-brand-700 dark:text-brand-400">+{n(e.xp)}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{e.label}</p>
                <p className="text-[11px] text-slate-500">{XP_CATEGORY_LABELS[e.category]}</p>
              </div>
              <span className="shrink-0 text-xs text-slate-500">{formatShortDate(e.day)}</span>
            </li>
          ))}
        </ul>
      )}
      {q.hasNextPage && (
        <div className="p-3 text-center">
          <Button variant="secondary" size="sm" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
            {t('عرض المزيد')}
          </Button>
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- how to earn

export function HowToEarn({ rules }: { rules: GamificationSummary['rules'] }) {
  const scopeText = (r: GamificationSummary['rules'][number]) =>
    r.monthlyCap ? t('حتى {0} مرة شهرياً', [r.monthlyCap]) : r.dailyCap ? t('مرة يومياً') : { once: t('مرة واحدة'), daily: t('مرة يومياً'), weekly: t('مرة أسبوعياً'), monthly: t('مرة شهرياً'), period: t('لكل مرة'), per_ref: '' }[r.scope] ?? '';
  return (
    <Card>
      <CardHeader title={t('كيف تكسب النقاط')} subtitle={t('نكافئ السلوك المالي الجيد — التسجيل والتخطيط والاستمرارية — لا حجم أموالك')} />
      <ul className="grid gap-x-6 px-5 py-3 sm:grid-cols-2">
        {rules.map((r) => (
          <li key={r.action} className="flex items-center justify-between gap-3 border-b border-slate-100 py-2 text-[13px] last:border-0 dark:border-slate-800">
            <span className="text-slate-700 dark:text-slate-300">{r.label}</span>
            <span className="shrink-0 text-end">
              <b className="tabular-nums text-brand-700 dark:text-brand-400">+{n(r.xp)}</b>
              <span className="ms-1.5 text-[11px] text-slate-500">{scopeText(r)}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="px-5 pb-4 text-[11px] text-slate-500">
        {t('المعاملات (دخل ومصروفات وتحويلات) تكسب نقاطاً لأول 20 عملية في الشهر. الحذف لا يعيد الرصيد، وإعادة الإنشاء لا تتجاوز الحد. ندرة الإنجازات تعكس صعوبة السلوك لا الثروة.')}
      </p>
    </Card>
  );
}
