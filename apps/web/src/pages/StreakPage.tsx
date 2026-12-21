/**
 * /progress/streak — «السلسلة»: how many days in a row you recorded something, the goals on the way (each
 * milestone's points), your best run and active days, and a month calendar of the days you were active.
 * Everything is the server's (GET /api/gamification/streak); reading the page records nothing.
 */
import { type StreakDetail, appLocale, t, today } from '@pfm/shared';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays, ChevronLeft, ChevronRight, Flame, Share2, Star, Trophy } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { ErrorState, Skeleton } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { COPY_FAILED, copyText } from '../features/billing/checkout';
import { gamificationKeys } from '../features/gamification/hooks';
import { n } from '../features/gamification/ui';
import { api } from '../lib/api';
import { cn } from '../lib/cn';


const thisMonth = () => today().slice(0, 7);

function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return d.toISOString().slice(0, 7);
}

const monthTitle = (month: string) => new Intl.DateTimeFormat(appLocale(), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));

/** «يوماً متتالياً» / «أيام متتالية», after a count. */
const inARow = (d: number) => (d >= 3 && d <= 10 ? t('أيام متتالية') : t('يوماً متتالياً'));

function message(s: StreakDetail): string {
  if (s.activeToday) return t('سجّلت النهارده — السلسلة مكمّلة. ارجع بكرة عشان توصل {0}.', [n(s.current + 1)]);
  if (s.current > 0) return t('سجّل أي عملية مالية النهارده عشان توصل {0}.', [n(s.current + 1)]);
  return t('سجّل أي عملية مالية النهارده عشان تبدأ سلسلة جديدة.');
}

export function StreakPage() {
  const [month, setMonth] = useState(thisMonth);
  const toast = useToast();
  const q = useQuery({
    queryKey: [...gamificationKeys.all, 'streak', month],
    queryFn: () => api.get<StreakDetail>('/gamification/streak', { month }),
    placeholderData: (prev) => prev,
  });

  if (q.isPending) {
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
        <Skeleton className="h-64 w-full rounded-3xl" />
        <Skeleton className="h-28 w-full rounded-2xl" />
        <Skeleton className="h-72 w-full rounded-2xl" />
      </div>
    );
  }
  if (q.isError) return <Card><ErrorState message={t('تعذر تحميل السلسلة')} onRetry={() => q.refetch()} /></Card>;
  const s = q.data;

  const share = async () => {
    const text = s.current > 0 ? t('سلسلتي في مالي: {0} {1} بسجّل فيها فلوسي 🔥', [n(s.current), inARow(s.current)]) : t('بدأت أنظّم فلوسي في مالي 🔥');
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        await navigator.share({ title: t('مالي'), text });
        return;
      }
    } catch {
      return; // the person closed the share sheet
    }
    if (await copyText(text)) toast.success(t('نُسخ النص — الصقه في أي مكان'));
    else toast.error(COPY_FAILED());
  };

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 pb-6">
      <Hero s={s} />
      <Goals s={s} />
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <Stat icon={<Trophy className="size-4" />} value={n(s.best)} label={t('أطول سلسلة')} />
        <Stat icon={<Star className="size-4" />} value={n(s.totalActiveDays)} label={t('أيام نشطة')} />
        <Stat icon={<CalendarDays className="size-4" />} value={n(s.activeDays.length)} label={s.month === thisMonth() ? t('أيام هذا الشهر') : t('أيام {0}', [monthTitle(s.month)])} />
      </div>
      <MonthCalendar s={s} month={month} onMonth={setMonth} loading={q.isFetching} />
      <Button className="h-12 w-full text-base" icon={<Share2 className="size-4" />} onClick={share}>
        {t('مشاركة السلسلة')}
      </Button>
    </div>
  );
}

export function Hero({ s }: { s: StreakDetail }) {
  const on = s.current > 0;
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-col items-center gap-2 bg-gradient-to-b from-orange-50 to-transparent px-5 pb-6 pt-8 text-center dark:from-orange-500/10">
        <div className="relative grid size-36 place-items-center" aria-hidden>
          <span className={cn('absolute inset-0 rounded-full', on ? 'bg-orange-500/10' : 'bg-slate-500/10')} />
          <span className={cn('absolute inset-4 rounded-full', on ? 'bg-orange-500/20' : 'bg-slate-500/15')} />
          <span className={cn('relative grid size-20 place-items-center rounded-full shadow-lg', on ? 'bg-orange-600 text-white shadow-orange-600/30' : 'bg-slate-300 text-white dark:bg-slate-700')}>
            <Flame className="size-10" />
          </span>
        </div>
        <p className={cn('num text-6xl font-black leading-none', on ? 'text-orange-600 dark:text-orange-400' : 'text-slate-400')}>{n(s.current)}</p>
        <p className="text-lg font-extrabold text-slate-900 dark:text-white">{inARow(s.current)}</p>
        <p className="max-w-sm text-sm leading-6 text-slate-500">{message(s)}</p>
      </div>
    </Card>
  );
}

export function Goals({ s }: { s: StreakDetail }) {
  const next = s.goals.find((g) => !g.reached);
  return (
    <Card className="p-4 sm:p-5">
      <p className="mb-4 text-base font-extrabold text-slate-900 dark:text-white">{t('أهدافك')}</p>
      <ol className="flex items-start" aria-label={t('أهدافك')}>
        {s.goals.map((g, i) => (
          <li key={g.days} className="flex min-w-0 flex-1 flex-col items-center gap-1.5">
            <div className="flex w-full items-center">
              <span className={cn('h-0.5 flex-1', i === 0 ? 'invisible' : g.reached ? 'bg-orange-500' : 'bg-slate-200 dark:bg-slate-700')} />
              <span
                className={cn(
                  'grid size-9 shrink-0 place-items-center rounded-full border-2 sm:size-11',
                  g.reached ? 'border-orange-500 bg-orange-500 text-white' : g === next ? 'border-orange-500 bg-orange-50 dark:bg-orange-500/10' : 'border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900',
                )}
                aria-label={g.reached ? t('هدف {0} يوم — تحقق', [g.days]) : t('هدف {0} يوم', [g.days])}
              >
                {g.reached && <Flame className="size-4" aria-hidden />}
              </span>
              <span className={cn('h-0.5 flex-1', i === s.goals.length - 1 ? 'invisible' : s.goals[i + 1]!.reached ? 'bg-orange-500' : 'bg-slate-200 dark:bg-slate-700')} />
            </div>
            <span className={cn('num text-sm', g === next ? 'font-extrabold text-slate-900 dark:text-white' : 'text-slate-400')}>{g.days}</span>
            {g.xp !== null && <span className="num text-[10.5px] font-semibold text-orange-600/80 dark:text-orange-400/80">+{n(g.xp)}</span>}
          </li>
        ))}
      </ol>
    </Card>
  );
}

function Stat({ icon, value, label }: { icon: React.ReactNode; value: string; label: string }) {
  return (
    <Card className="flex flex-col gap-2 p-3 sm:p-4">
      <span className="grid size-8 place-items-center rounded-full bg-orange-50 text-orange-600 dark:bg-orange-500/10 dark:text-orange-400" aria-hidden>
        {icon}
      </span>
      <span className="num text-2xl font-black text-slate-900 dark:text-white">{value}</span>
      <span className="text-xs leading-4 text-slate-500">{label}</span>
    </Card>
  );
}

/** The month, Saturday first: active days filled, today ringed; back no further than the first active day. */
export function MonthCalendar({ s, month, onMonth, loading }: { s: StreakDetail; month: string; onMonth: (m: string) => void; loading: boolean }) {
  const now = today();
  const active = new Set(s.activeDays);
  const first = `${month}-01`;
  const [y, m] = month.split('-').map(Number) as [number, number];
  const length = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (new Date(`${first}T00:00:00Z`).getUTCDay() + 1) % 7; // Saturday = 0
  const cells: (string | null)[] = [...Array<null>(lead).fill(null), ...Array.from({ length }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
  const weekdays = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(appLocale(), { weekday: 'narrow', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 0, 3 + i))));
  const canBack = s.firstActiveDay !== null && s.firstActiveDay.slice(0, 7) < month;
  const canForward = month < thisMonth();
  return (
    <Card className={cn('p-4 sm:p-5', loading && 'opacity-70')}>
      <div className="mb-3 flex items-center justify-between">
        <p className="text-base font-extrabold text-slate-900 dark:text-white">{monthTitle(month)}</p>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon-sm" aria-label={t('الشهر السابق')} disabled={!canBack} onClick={() => onMonth(shiftMonth(month, -1))} icon={<ChevronRight className="size-4 ltr:rotate-180" />} />
          <Button variant="ghost" size="icon-sm" aria-label={t('الشهر التالي')} disabled={!canForward} onClick={() => onMonth(shiftMonth(month, 1))} icon={<ChevronLeft className="size-4 ltr:rotate-180" />} />
        </div>
      </div>
      <div className="grid grid-cols-7 gap-y-1.5 text-center" role="grid" aria-label={t('أيامك النشطة في {0}', [monthTitle(month)])}>
        {weekdays.map((w, i) => (
          <span key={i} role="columnheader" className="pb-1 text-xs font-semibold text-slate-400">
            {w}
          </span>
        ))}
        {cells.map((d, i) =>
          d === null ? (
            <span key={`e${i}`} />
          ) : (
            <span key={d} role="gridcell" className="grid place-items-center" aria-label={`${d}${active.has(d) ? ` — ${t('نشط')}` : ''}`}>
              <span
                className={cn(
                  'num grid size-9 place-items-center rounded-full text-sm',
                  active.has(d) ? 'bg-orange-500 font-bold text-white' : d > now ? 'text-slate-300 dark:text-slate-600' : 'text-slate-700 dark:text-slate-300',
                  d === now && !active.has(d) && 'ring-2 ring-orange-300',
                )}
              >
                {Number(d.slice(8))}
              </span>
            </span>
          ),
        )}
      </div>
    </Card>
  );
}
