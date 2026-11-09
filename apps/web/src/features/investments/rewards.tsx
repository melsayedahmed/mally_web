/**
 * Stock-market tasks, challenges, achievements and the points ledger.
 * Everything comes from the server, which verifies each activity from the
 * user's records (history included) or from analyses it actually served;
 * nothing here can award points. Points are not money: they never touch a
 * balance, a holding or a return.
 */
import { formatCount } from '@pfm/shared';
import {
  STOCK_CHALLENGE_CADENCE_LABELS,
  STOCK_TASK_GROUPS,
  type StockAchievementView,
  type StockChallengeView,
  type StockPointsEntry,
  type StockRewardAward,
  type StockRewardsView,
  type StockTaskGroup,
  type StockTaskView,
} from '@pfm/shared';
import {
  CalendarCheck,
  CheckCircle2,
  Circle,
  CircleDashed,
  Coins,
  Crown,
  Flag,
  Flame,
  FlaskConical,
  GraduationCap,
  History,
  Lock,
  type LucideIcon,
  Medal,
  NotebookPen,
  Scale,
  Search,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Ticket,
  Trophy,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Badge, type BadgeTone } from '../../components/ui/Card';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { useStockPointsHistory } from './hooks';
import { t as tl } from '@pfm/shared';
import { orDash } from '../../lib/display';

const ACHIEVEMENT_ICONS: Record<string, LucideIcon> = {
  flag: Flag,
  notebook: NotebookPen,
  coins: Coins,
  search: Search,
  scale: Scale,
  shield: Shield,
  flask: FlaskConical,
  sliders: SlidersHorizontal,
  medal: Medal,
  trophy: Trophy,
  crown: Crown,
  calendar: CalendarCheck,
  flame: Flame,
  graduation: GraduationCap,
  ticket: Ticket,
};

/** An achievement's badge icon. */
export function AchievementIcon({ icon, className }: { icon: string; className?: string }) {
  const Icon = ACHIEVEMENT_ICONS[icon] ?? Medal;
  return <Icon className={className} aria-hidden />;
}

const panel = 'rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800';
const count = (n: number) => formatCount(n);

export function PointsPill({ points, earned = false, className }: { points: number; earned?: boolean; className?: string }) {
  if (points <= 0) return null;
  return (
    <span className={cn('num inline-flex shrink-0 items-center gap-0.5 rounded-full px-2 py-0.5 text-xs font-bold', earned ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-200' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300', className)}>
      +{count(points)} <span className="font-medium">{tl('نقطة')}</span>
    </span>
  );
}

export function ProgressBar({ value, target, label, className }: { value: number; target: number; label: string; className?: string }) {
  const pct = target > 0 ? Math.min(100, Math.round((value / target) * 100)) : 0;
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={target} aria-valuenow={value} className={cn('h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800', className)}>
      <div className="h-full rounded-full bg-brand-600 transition-[width] duration-500 dark:bg-brand-400" style={{ width: `${pct}%` }} />
    </div>
  );
}

/** When it was earned, and whether it was recognised from records kept before the rewards existed. */
function AwardLine({ award }: { award: StockRewardAward }) {
  return (
    <span className="text-[11px] text-slate-500">
      {award.dateBasis === 'record_updated' ? tl('حوالي ') : ''}
      {formatTimestamp(award.occurredAt)}
      {award.historical && <span className="ms-1.5 rounded-full bg-sky-50 px-1.5 py-px font-semibold text-sky-800 dark:bg-sky-500/10 dark:text-sky-200">{tl('من سجلك السابق')}</span>}
    </span>
  );
}

// ---------------------------------------------------------------- summary

export function RewardsSummary({ v }: { v: StockRewardsView }) {
  const s = v.summary;
  const stats: { label: string; value: ReactNode }[] = [
    { label: tl('المهام'), value: `${count(s.tasksCompleted)} / ${count(s.tasksAvailable)}` },
    { label: tl('تحديات جارية'), value: count(s.activeChallenges) },
    { label: tl('الإنجازات'), value: `${count(s.achievementsEarned)} / ${count(s.achievementsTotal)}` },
    { label: tl('أنشطة موثقة'), value: count(s.verifiedActivities) },
  ];
  return (
    <section aria-label={tl('ملخص النقاط')} className={cn(panel, 'p-4 sm:p-6')}>
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
            <Sparkles className="size-3.5 text-amber-500" aria-hidden />{' '}{tl('نقاط من البورصة')}
          </p>
          <p className="num mt-1 text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
            {count(s.totalPoints)} <span className="text-base font-bold text-slate-500">{tl('نقطة')}</span>
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {tl('جزء من رصيد نقاطك الكلي{0}', [' '])}
            <Link to="/progress" className="num font-semibold text-brand-700 hover:underline dark:text-brand-300">
              {tl('{0} نقطة', [count(s.globalPoints)])}
            </Link>{tl('{0}· منها', [' '])}{' '}<span className="num font-semibold text-slate-700 dark:text-slate-200">{count(s.pointsThisMonth)}</span>{' '}{tl('لأنشطة هذا الشهر · النقاط للتشجيع فقط: ليست مالاً ولا تؤثر في أي رصيد أو عائد')}
          </p>
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
          {stats.map((x) => (
            <div key={x.label} className="min-w-0">
              <dt className="text-xs text-slate-500">{x.label}</dt>
              <dd className="num mt-0.5 font-bold text-slate-900 dark:text-white">{orDash(x.value)}</dd>
            </div>
          ))}
        </dl>
      </div>
      {s.next && (
        <div className="mt-4 border-t border-slate-100 pt-3 dark:border-slate-800">
          <p className="mb-1.5 flex items-center justify-between gap-2 text-xs">
            <span className="text-slate-500">
              {tl('الإنجاز التالي:')}{' '}<b className="text-slate-800 dark:text-slate-100">{s.next.title}</b>
            </span>
            <span className="num font-semibold text-slate-700 dark:text-slate-200">
              {count(s.next.current)} / {count(s.next.target)}
            </span>
          </p>
          <ProgressBar value={s.next.current} target={s.next.target} label={tl('التقدم نحو {0}', [s.next.title])} />
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- tasks

const STATUS_ICON = { completed: CheckCircle2, not_started: Circle, in_progress: CircleDashed, unavailable: Lock, expired: Circle } as const;

function TaskRow({ t }: { t: StockTaskView }) {
  const Icon = STATUS_ICON[t.status];
  const done = t.status === 'completed';
  return (
    <li className={cn('flex items-start gap-3 px-4 py-3 sm:px-5', t.status === 'unavailable' && 'opacity-60')}>
      <Icon className={cn('mt-0.5 size-5 shrink-0', done ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-300 dark:text-slate-600')} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={cn('font-semibold', done ? 'text-slate-900 dark:text-white' : 'text-slate-800 dark:text-slate-100')}>{t.title}</span>
          <span className="sr-only">{done ? tl('(مكتملة)') : t.status === 'unavailable' ? tl('(غير متاحة حالياً)') : tl('(لم تبدأ)')}</span>
        </p>
        <p className="mt-0.5 text-xs leading-5 text-slate-500">{t.description}</p>
        <p className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
          {t.evidence.kind === 'record' ? tl('يُثبت من سجلاتك (يشمل ما سجلته سابقاً)') : tl('يُسجَّل عند فتح التحليل وفيه بيانات فعلية')}
          {t.award && <AwardLine award={t.award} />}
          {done && !t.award && <span>{tl('مكتملة — القاعدة متوقفة حالياً فلا نقاط لها')}</span>}
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1.5">
        <PointsPill points={t.award?.points ?? t.points} earned={Boolean(t.award)} />
        {t.status === 'not_started' && (
          <Link to={t.href} className="text-xs font-semibold text-brand-700 hover:underline dark:text-brand-400">
            {tl('ابدأ')}
          </Link>
        )}
        {t.status === 'unavailable' && <span className="text-[11px] text-slate-500">{tl('غير متاحة حالياً')}</span>}
      </div>
    </li>
  );
}

export function TasksPanel({ tasks }: { tasks: StockTaskView[] }) {
  const groups = Object.keys(STOCK_TASK_GROUPS) as StockTaskGroup[];
  return (
    <div className="flex flex-col gap-4">
      {groups.map((g) => {
        const items = tasks.filter((t) => t.group === g);
        const done = items.filter((t) => t.status === 'completed').length;
        return (
          <section key={g} aria-labelledby={`tasks-${g}`} className={panel}>
            <h3 id={`tasks-${g}`} className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 text-sm font-bold text-slate-900 sm:px-5 dark:border-slate-800 dark:text-white">
              {STOCK_TASK_GROUPS[g]}
              <span className="num text-xs font-medium text-slate-500">
                {count(done)} / {count(items.length)}
              </span>
            </h3>
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {items.map((t) => (
                <TaskRow key={t.id} t={t} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- challenges

const CHALLENGE_STATUS: Record<StockChallengeView['status'], { label: string; tone: BadgeTone }> = {
  completed: { label: tl('مكتمل'), tone: 'success' },
  in_progress: { label: tl('قيد التقدم'), tone: 'info' },
  not_started: { label: tl('لم يبدأ'), tone: 'neutral' },
  expired: { label: tl('انتهى'), tone: 'neutral' },
  unavailable: { label: tl('غير متاح'), tone: 'neutral' },
};

function ChallengeCard({ c }: { c: StockChallengeView }) {
  const st = CHALLENGE_STATUS[c.status];
  return (
    <li className={cn(panel, 'flex flex-col gap-3 p-4')}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-1.5">
            <span className="font-bold text-slate-900 dark:text-white">{c.title}</span>
            <Badge tone={c.cadence === 'lifetime' ? 'brand' : 'info'} dot={false}>
              {STOCK_CHALLENGE_CADENCE_LABELS[c.cadence]}
            </Badge>
          </p>
          <p className="mt-1 text-xs leading-5 text-slate-500">{c.description}</p>
        </div>
        <PointsPill points={c.award?.points ?? c.points} earned={Boolean(c.award)} />
      </div>
      <div>
        <p className="mb-1.5 flex items-center justify-between gap-2 text-xs">
          <span className="text-slate-500">{c.requirement}</span>
          <span className="num font-semibold text-slate-700 dark:text-slate-200">
            {count(c.progress)} / {count(c.target)}
          </span>
        </p>
        <ProgressBar value={c.progress} target={c.target} label={tl('تقدم {0}', [c.title])} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
        <span className="flex flex-wrap items-center gap-2">
          <Badge tone={st.tone}>{st.label}</Badge>
          {c.startsOn && c.endsOn && (
            <span>
              {c.cadence === 'weekly' ? tl('هذا الأسبوع') : tl('هذا الشهر')}: <span className="num">{formatShortDate(c.startsOn)}</span> – <span className="num">{formatShortDate(c.endsOn)}</span>
            </span>
          )}
        </span>
        {c.award && <AwardLine award={c.award} />}
      </div>
      {c.past.length > 0 && (
        <div className="border-t border-slate-100 pt-2 dark:border-slate-800">
          <p className="mb-1 text-[11px] font-semibold text-slate-500">{c.cadence === 'weekly' ? tl('أسابيع سابقة') : tl('أشهر سابقة')}</p>
          <ul className="flex flex-wrap gap-1.5">
            {c.past.map((w) => (
              <li key={w.startsOn} className={cn('num rounded-full px-2 py-0.5 text-[11px]', w.status === 'completed' ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-200' : 'bg-slate-100 text-slate-500 dark:bg-slate-800')}>
                {c.cadence === 'weekly' ? formatShortDate(w.startsOn) : w.startsOn.slice(0, 7)} · {w.status === 'completed' ? `+${w.points}` : tl('انتهى')}
              </li>
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}

export function ChallengesPanel({ challenges }: { challenges: StockChallengeView[] }) {
  const recurring = challenges.filter((c) => c.cadence !== 'lifetime');
  const lifetime = challenges.filter((c) => c.cadence === 'lifetime');
  return (
    <div className="flex flex-col gap-4">
      <section aria-labelledby="ch-recurring">
        <h3 id="ch-recurring" className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">
          {tl('تحديات متكررة')}{' '}<span className="text-xs font-normal text-slate-500">{tl('— تحسب ما فعلته داخل الأسبوع (السبت – الجمعة) أو الشهر بتوقيت القاهرة')}</span>
        </h3>
        <ul className="grid gap-3 lg:grid-cols-2">
          {recurring.map((c) => (
            <ChallengeCard key={c.id} c={c} />
          ))}
        </ul>
      </section>
      <section aria-labelledby="ch-lifetime">
        <h3 id="ch-lifetime" className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">
          {tl('تحديات المسيرة')}{' '}<span className="text-xs font-normal text-slate-500">{tl('— تحتسب كل سجلاتك، بما فيها السابقة')}</span>
        </h3>
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {lifetime.map((c) => (
            <ChallengeCard key={c.id} c={c} />
          ))}
        </ul>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- achievements

function AchievementCard({ a }: { a: StockAchievementView }) {
  const Icon = ACHIEVEMENT_ICONS[a.icon] ?? Medal;
  return (
    <li className={cn(panel, 'flex gap-3 p-4', !a.earned && 'bg-slate-50/60 dark:bg-slate-900/60')}>
      <span
        className={cn('grid size-11 shrink-0 place-items-center rounded-xl', a.earned ? 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300' : 'bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500')}
        aria-hidden
      >
        {a.earned ? <Icon className="size-5" /> : <Lock className="size-5" />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex items-start justify-between gap-2">
          <span className={cn('font-bold', a.earned ? 'text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-300')}>
            {a.title}
            <span className="sr-only">{a.earned ? tl(' (محقق)') : tl(' (لم يتحقق بعد)')}</span>
          </span>
          <PointsPill points={a.award?.points ?? a.points} earned={a.earned} />
        </p>
        <p className="mt-0.5 text-xs leading-5 text-slate-500">{a.description}</p>
        <p className="mt-1 text-[11px] leading-4 text-slate-400">{tl('كيف يُحتسب: {0}', [a.how])}</p>
        {a.award ? (
          <p className="mt-1">
            <AwardLine award={a.award} />
          </p>
        ) : (
          a.progress &&
          !a.earned && (
            <div className="mt-2">
              <ProgressBar value={a.progress.current} target={a.progress.target} label={tl('التقدم نحو {0}', [a.title])} />
              <p className="num mt-1 text-[11px] text-slate-500">
                {count(a.progress.current)} / {count(a.progress.target)}
              </p>
            </div>
          )
        )}
      </div>
    </li>
  );
}

export function AchievementsPanel({ achievements }: { achievements: StockAchievementView[] }) {
  const sorted = [...achievements].sort((a, b) => Number(b.earned) - Number(a.earned));
  return (
    <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {sorted.map((a) => (
        <AchievementCard key={a.id} a={a} />
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- history

const KIND_LABELS: Record<StockPointsEntry['kind'], string> = { task: tl('مهمة'), challenge: tl('تحدٍّ'), achievement: tl('إنجاز') };

export function PointsHistoryPanel() {
  const q = useStockPointsHistory(true);
  if (q.isPending)
    return (
      <div className={cn(panel, 'flex flex-col gap-2 p-4')}>
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-12" />
        ))}
      </div>
    );
  if (q.isError) return <ErrorState message={q.error instanceof ApiError ? q.error.message : tl('تعذر تحميل سجل النقاط')} onRetry={() => q.refetch()} />;
  const items = q.data.pages.flatMap((p) => p.items);
  if (!items.length)
    return (
      <div className={panel}>
        <EmptyState icon={<History />} title={tl('لا توجد نقاط بعد')} description={tl('أكمل مهمة أو تحدياً ليظهر هنا سبب كل نقطة وتاريخها.')} />
      </div>
    );
  return (
    <section aria-label={tl('سجل النقاط')} className={panel}>
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">
        {items.map((e) => (
          <li key={e.id} className="flex items-start gap-3 px-4 py-3 text-sm sm:px-5">
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold text-slate-900 dark:text-white">{e.title}</span>
                <Badge tone={e.kind === 'achievement' ? 'warning' : e.kind === 'challenge' ? 'info' : 'neutral'} dot={false}>
                  {KIND_LABELS[e.kind]}
                </Badge>
                {e.period && <span className="num text-xs text-slate-500">{e.period.length === 7 ? e.period : tl('أسبوع {0}', [formatShortDate(e.period)])}</span>}
              </p>
              <p className="mt-0.5 flex flex-wrap gap-x-3 text-[11px] text-slate-500">
                <span>
                  {tl('النشاط:')}{' '}{e.dateBasis === 'record_updated' ? tl('حوالي ') : ''}
                  {formatTimestamp(e.occurredAt)}
                </span>
                <span>{tl('أُضيفت: {0}', [formatTimestamp(e.awardedAt)])}</span>
                {e.historical && <span className="font-semibold text-sky-700 dark:text-sky-300">{tl('من سجلك السابق')}</span>}
              </p>
            </div>
            <PointsPill points={e.points} earned />
          </li>
        ))}
      </ul>
      {q.hasNextPage && (
        <div className="border-t border-slate-100 p-3 text-center dark:border-slate-800">
          <Button size="sm" variant="secondary" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
            {tl('المزيد')}
          </Button>
        </div>
      )}
    </section>
  );
}
