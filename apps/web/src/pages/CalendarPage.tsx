/**
 * The financial calendar: every dated money event of the account — recurring
 * transactions, salary, loan installments, card payments, associations,
 * certificate returns, debts, loans, freelance payments and life events — in a month,
 * week or agenda view. Each event opens its own record; totals are per
 * currency (never converted). The money events come from each feature; the
 * account's tasks (calls, meetings, follow-ups…) are added, edited and closed
 * here (features/tasks): a task's event opens it (?task=<id>).
 */
import {
  CALENDAR_SOURCE_LABELS,
  CALENDAR_STATUS_LABELS,
  CALENDAR_TYPES,
  CALENDAR_TYPE_LABELS,
  type CalendarEvent,
  type CalendarResponse,
  type CalendarTask,
  type CalendarStatus,
  type CalendarStatusFilter,
  type CalendarType,
  addDays,
  addMonths,
  appLocale,
  t,
  today,
} from '@pfm/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  Briefcase,
  CalendarClock,
  CalendarRange,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  FlaskConical,
  HandCoins,
  Landmark,
  ListChecks,
  type LucideIcon,
  Repeat,
  ScrollText,
  Users,
  Wallet,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Button, buttonClass } from '../components/ui/Button';
import { Badge, type BadgeTone, Card, MoneyText } from '../components/ui/Card';
import { filterControl, segment, segmented } from '../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { useLifeEventsAccess } from '../features/life-events/hooks';
import { useMasterList } from '../features/settings/hooks';
import { TaskFormModal } from '../features/tasks/TaskFormModal';
import { TasksPanel } from '../features/tasks/TasksPanel';
import { useTask } from '../features/tasks/hooks';
import { optionLabel } from '../features/settings/options';
import { api } from '../lib/api';
import { cn } from '../lib/cn';
import { formatDate, formatShortDate, formatWeekday } from '../lib/format';

type View = 'month' | 'week' | 'agenda';

/** Weeks start on Saturday, as in Egypt. */
const WEEK_START = 6;
const AGENDA_DAYS = 30;
const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const startOfWeek = (iso: string) => addDays(iso, -((weekday(iso) - WEEK_START + 7) % 7));
const monthStart = (iso: string) => `${iso.slice(0, 8)}01`;

function rangeOf(view: View, anchor: string): { from: string; to: string } {
  if (view === 'week') {
    const from = startOfWeek(anchor);
    return { from, to: addDays(from, 6) };
  }
  if (view === 'agenda') return { from: anchor, to: addDays(anchor, AGENDA_DAYS - 1) };
  const first = monthStart(anchor);
  const last = addDays(addMonths(first, 1), -1);
  return { from: startOfWeek(first), to: addDays(startOfWeek(last), 6) };
}

const move = (view: View, anchor: string, dir: 1 | -1) => (view === 'month' ? addMonths(monthStart(anchor), dir) : addDays(anchor, (view === 'week' ? 7 : AGENDA_DAYS) * dir));

const TYPE_ICONS: Record<CalendarType, LucideIcon> = {
  recurring: Repeat,
  salary: Wallet,
  installments: Landmark,
  cards: CreditCard,
  associations: Users,
  certificates: ScrollText,
  debts: Landmark,
  loans: HandCoins,
  freelance: Briefcase,
  life_events: FlaskConical,
  tasks: ListChecks,
};

const STATUS_TONE: Record<CalendarStatus, BadgeTone> = { done: 'success', skipped: 'neutral', overdue: 'danger', today: 'warning', soon: 'brand', scheduled: 'neutral' };

/** Income green, expenses amber, own-money moves blue; overdue red; done and skipped quiet. */
const pillClass = (e: CalendarEvent) =>
  e.status === 'overdue'
    ? 'bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-200'
    : e.status === 'done' || e.status === 'skipped'
      ? 'bg-slate-100 text-slate-500 line-through decoration-slate-400/60 dark:bg-slate-800 dark:text-slate-400'
      : e.flow === 'income'
        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200'
        : e.flow === 'expense'
          ? 'bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200'
          : 'bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-200';

const dotClass = (e: CalendarEvent) =>
  e.status === 'overdue' ? 'bg-rose-500' : e.status === 'done' || e.status === 'skipped' ? 'bg-slate-300 dark:bg-slate-600' : e.flow === 'income' ? 'bg-emerald-500' : e.flow === 'expense' ? 'bg-amber-500' : 'bg-sky-500';

const eventTitle = (e: CalendarEvent) => `${CALENDAR_SOURCE_LABELS[e.source]()}${e.name ? ` — ${e.name}` : ''}`;

function EventRow({ e, showDate = false }: { e: CalendarEvent; showDate?: boolean }) {
  const Icon = TYPE_ICONS[e.type];
  return (
    <li>
      <Link to={e.url} className="flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/60" data-event={e.key}>
        <span className={cn('grid size-9 shrink-0 place-items-center rounded-xl', pillClass(e).replace('line-through', ''))}>
          <Icon className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className={cn('text-sm font-semibold text-slate-800 dark:text-slate-100', (e.status === 'done' || e.status === 'skipped') && 'text-slate-500 dark:text-slate-400')}>{eventTitle(e)}</p>
          <p className="truncate text-xs text-slate-500">
            {[showDate ? formatDate(e.date) : null, e.number !== null && e.count !== null ? t('{0} من {1}', [e.number, e.count]) : null, e.walletName].filter(Boolean).join(' · ')}
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          {e.amount !== null && (
            <MoneyText
              value={e.amount}
              currency={e.currency}
              className={cn('text-sm font-bold', e.flow === 'income' ? 'text-emerald-700 dark:text-emerald-400' : e.flow === 'expense' ? 'text-slate-900 dark:text-white' : 'text-sky-700 dark:text-sky-300')}
            />
          )}
          {e.total !== null && (
            <span className="text-[11px] text-slate-400">
              {t('من أصل')} <MoneyText value={e.total} currency={e.currency} />
            </span>
          )}
          <Badge tone={STATUS_TONE[e.status]}>{CALENDAR_STATUS_LABELS[e.status]()}</Badge>
        </div>
      </Link>
    </li>
  );
}

function DayList({ date, events, empty }: { date: string; events: CalendarEvent[]; empty?: string }) {
  return (
    <section aria-label={formatDate(date)}>
      <h3 className={cn('px-3 pb-1 pt-3 text-xs font-bold', date === today() ? 'text-brand-700 dark:text-brand-400' : 'text-slate-500')}>
        {formatWeekday(date)} · {formatDate(date)}
        {date === today() && ` · ${t('اليوم')}`}
      </h3>
      {events.length ? <ul className="flex flex-col">{events.map((e) => <EventRow key={e.key} e={e} />)}</ul> : empty ? <p className="px-3 pb-2 text-xs text-slate-400">{empty}</p> : null}
    </section>
  );
}

function MonthGrid({ from, to, month, byDay, selected, onSelect }: { from: string; to: string; month: string; byDay: Map<string, CalendarEvent[]>; selected: string; onSelect: (d: string) => void }) {
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  const now = today();
  return (
    <div role="grid" aria-label={t('أيام الشهر')}>
      <div className="grid grid-cols-7 border-b border-slate-100 dark:border-slate-800" role="row">
        {days.slice(0, 7).map((d) => (
          <div key={d} role="columnheader" className="py-2 text-center text-[11px] font-semibold text-slate-500">
            {new Intl.DateTimeFormat(appLocale(), { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`))}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {days.map((d) => {
          const list = byDay.get(d) ?? [];
          const outside = d.slice(0, 7) !== month.slice(0, 7);
          const overdue = list.some((e) => e.status === 'overdue');
          return (
            <button
              key={d}
              type="button"
              role="gridcell"
              aria-selected={d === selected}
              aria-label={`${formatDate(d)}${list.length ? ` — ${t('{0} مواعيد', [list.length])}` : ''}`}
              onClick={() => onSelect(d)}
              className={cn(
                'flex min-h-14 flex-col gap-1 border-b border-e border-slate-100 p-1 text-start transition-colors hover:bg-slate-50 sm:min-h-24 sm:p-1.5 dark:border-slate-800 dark:hover:bg-slate-800/50',
                outside && 'bg-slate-50/60 dark:bg-slate-900/40',
                d === selected && 'bg-brand-50 ring-2 ring-inset ring-brand-500 dark:bg-brand-500/10',
              )}
            >
              <span
                className={cn(
                  'num grid size-6 place-items-center rounded-full text-xs font-semibold',
                  d === now ? 'bg-brand-600 text-white dark:bg-brand-500 dark:text-slate-950' : outside ? 'text-slate-400' : 'text-slate-700 dark:text-slate-200',
                  overdue && d !== now && 'ring-2 ring-rose-400',
                )}
              >
                {Number(d.slice(8))}
              </span>
              {/* Phones: a dot per event; wider screens: the first ones named. */}
              <span className="flex flex-wrap gap-0.5 sm:hidden" aria-hidden>
                {list.slice(0, 6).map((e) => (
                  <span key={e.key} className={cn('size-1.5 rounded-full', dotClass(e))} />
                ))}
              </span>
              <span className="hidden flex-col gap-0.5 sm:flex" aria-hidden>
                {list.slice(0, 3).map((e) => (
                  <span key={e.key} className={cn('truncate rounded px-1 py-px text-[10px] font-semibold leading-4', pillClass(e))}>
                    {e.name || CALENDAR_SOURCE_LABELS[e.source]()}
                  </span>
                ))}
                {list.length > 3 && <span className="px-1 text-[10px] text-slate-500">{t('+{0} أخرى', [list.length - 3])}</span>}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Legend() {
  const items: [string, string][] = [
    ['bg-emerald-500', t('دخل متوقع')],
    ['bg-amber-500', t('مصروف أو التزام')],
    ['bg-sky-500', t('نقل بين أموالك')],
    ['bg-rose-500', t('متأخر')],
    ['bg-slate-300 dark:bg-slate-600', t('تم')],
  ];
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 px-4 py-3 text-[11px] text-slate-500" aria-label={t('دليل الألوان')}>
      {items.map(([c, l]) => (
        <li key={l} className="flex items-center gap-1.5">
          <span className={cn('size-2 rounded-full', c)} aria-hidden />
          {l}
        </li>
      ))}
    </ul>
  );
}

export function CalendarPage() {
  const [view, setView] = useState<View>('month');
  const [anchor, setAnchor] = useState(today());
  const [selected, setSelected] = useState(today());
  const [types, setTypes] = useState<CalendarType[]>([]);
  const [walletId, setWalletId] = useState('');
  const [status, setStatus] = useState<CalendarStatusFilter>('all');
  // Life events are a Pro feature: their filter is offered only to Pro accounts.
  const { pro } = useLifeEventsAccess();
  const wallets = useMasterList('wallets');
  const { from, to } = rangeOf(view, anchor);
  const filtered = types.length > 0 || walletId !== '' || status !== 'all';
  // Tasks: a new one (on the selected day), or the one named in the address (?task=<id>, from an event or a notification).
  const [params, setParams] = useSearchParams();
  const taskParam = Number(params.get('task'));
  const linkedTask = useTask(Number.isInteger(taskParam) && taskParam > 0 ? taskParam : null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<CalendarTask | null>(null);
  const closeTask = () => {
    setAdding(false);
    setEditing(null);
    if (params.has('task')) {
      params.delete('task');
      setParams(params, { replace: true });
    }
  };
  const shownTask = editing ?? (linkedTask.data && (linkedTask.data.status === 'not_started' || linkedTask.data.status === 'in_progress') ? linkedTask.data : null);

  const q = useQuery({
    queryKey: ['calendar', from, to, types.join(','), walletId, status],
    queryFn: () => {
      const params = new URLSearchParams({ from, to, status });
      if (types.length) params.set('types', types.join(','));
      if (walletId) params.set('walletId', walletId);
      return api.get<CalendarResponse>(`/calendar?${params}`);
    },
    placeholderData: keepPreviousData,
  });

  const byDay = useMemo(() => {
    const m = new Map<string, CalendarEvent[]>();
    for (const e of q.data?.events ?? []) m.set(e.date, [...(m.get(e.date) ?? []), e]);
    return m;
  }, [q.data]);

  const go = (dir: 1 | -1) => {
    const next = move(view, anchor, dir);
    setAnchor(next);
    setSelected(next);
  };
  const goToday = () => {
    setAnchor(today());
    setSelected(today());
  };
  const toggleType = (type: CalendarType) => setTypes((ts) => (ts.includes(type) ? ts.filter((x) => x !== type) : [...ts, type]));

  const title =
    view === 'month'
      ? new Intl.DateTimeFormat(appLocale(), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${monthStart(anchor)}T00:00:00Z`))
      : `${formatShortDate(from)} – ${formatShortDate(to)}`;
  // Drawn for right-to-left; index.css mirrors chevrons in left-to-right pages.
  const Prev = ChevronRight;
  const Next = ChevronLeft;
  const data = q.data;
  const nothing = data && data.events.length === 0 && data.overdueBefore.length === 0;

  return (
    <div className="flex flex-col gap-5">
      <p className="max-w-3xl text-sm leading-6 text-slate-500">
        {t('كل مواعيدك المالية في مكان واحد: الأقساط، الجمعيات، عوائد الشهادات، المعاملات المتكررة، المرتب، الديون والسلف، ومدفوعات المناسبات الكبرى المخططة. اضغط أي موعد لتفتح سجله.')}{' '}
        {t('وأضف مهامك أيضاً: مكالمات واجتماعات ومتابعات ومهام شخصية، بتذكيرات.')}
      </p>

      {/* Totals per currency for the range shown. */}
      {data && data.summary.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label={t('ملخص الفترة')}>
          {data.summary.map((s) => (
            <Card key={s.currency} className="grid grid-cols-2 gap-3 p-4">
              <div>
                <p className="text-xs font-semibold text-slate-500">{t('الدخل المتوقع')}</p>
                <MoneyText value={s.income} currency={s.currency} className="text-lg font-extrabold text-emerald-700 dark:text-emerald-400" />
                <p className="text-[11px] text-slate-500">
                  {t('لم يصل بعد')}: <MoneyText value={s.incomeLeft} currency={s.currency} />
                </p>
              </div>
              <div>
                <p className="text-xs font-semibold text-slate-500">{t('المصروفات والالتزامات المتوقعة')}</p>
                <MoneyText value={s.expense} currency={s.currency} className="text-lg font-extrabold text-slate-900 dark:text-white" />
                <p className="text-[11px] text-slate-500">
                  {t('لم يُدفع بعد')}: <MoneyText value={s.expenseLeft} currency={s.currency} />
                </p>
              </div>
              {s.overdue > 0 && (
                <p className="col-span-2 flex items-center gap-1.5 text-xs font-semibold text-rose-700 dark:text-rose-400">
                  <AlertTriangle className="size-3.5" aria-hidden />
                  {t('{0} موعد متأخر في هذه الفترة', [s.overdue])}
                </p>
              )}
            </Card>
          ))}
        </div>
      )}

      {data && data.overdueBefore.length > 0 && (
        <Card className="border-rose-200 dark:border-rose-500/30">
          <details>
            <summary className="flex cursor-pointer items-center gap-2 px-4 py-3 text-sm font-bold text-rose-700 dark:text-rose-400">
              <AlertTriangle className="size-4" aria-hidden />
              {t('{0} موعد متأخر قبل هذه الفترة', [data.overdueBefore.length])}
            </summary>
            <ul className="flex flex-col px-1 pb-2">
              {data.overdueBefore.map((e) => (
                <EventRow key={e.key} e={e} showDate />
              ))}
            </ul>
          </details>
        </Card>
      )}

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 dark:border-slate-800">
          <div className="flex items-center gap-1">
            <Button size="icon-sm" variant="ghost" onClick={() => go(-1)} aria-label={t('السابق')}>
              <Prev className="size-4" />
            </Button>
            <h2 className="min-w-36 text-center text-[15px] font-bold text-slate-900 dark:text-white" aria-live="polite">
              {title}
            </h2>
            <Button size="icon-sm" variant="ghost" onClick={() => go(1)} aria-label={t('التالي')}>
              <Next className="size-4" />
            </Button>
            <Button size="sm" variant="secondary" onClick={goToday} className="ms-1">
              {t('اليوم')}
            </Button>
          </div>
          <div className={cn(segmented, 'w-max')} role="radiogroup" aria-label={t('العرض')}>
            {(
              [
                ['month', t('شهر')],
                ['week', t('أسبوع')],
                ['agenda', t('قائمة')],
              ] as [View, string][]
            ).map(([v, label]) => (
              <button key={v} type="button" role="radio" aria-checked={view === v} className={segment(view === v)} onClick={() => setView(v)}>
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Filters: kind of event, wallet, status. */}
        <div className="flex flex-col gap-3 border-b border-slate-100 px-4 py-3 dark:border-slate-800">
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1" role="group" aria-label={t('نوع الموعد')}>
            {CALENDAR_TYPES.filter((type) => pro || type !== 'life_events').map((type) => {
              const Icon = TYPE_ICONS[type];
              const on = types.includes(type);
              return (
                <button
                  key={type}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleType(type)}
                  className={cn(
                    'flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold ring-1 ring-inset transition-colors',
                    on ? 'bg-brand-600 text-white ring-brand-600 dark:bg-brand-500 dark:text-slate-950' : 'text-slate-600 ring-slate-200 hover:bg-slate-50 dark:text-slate-300 dark:ring-slate-700 dark:hover:bg-slate-800',
                  )}
                >
                  <Icon className="size-3.5" aria-hidden />
                  {CALENDAR_TYPE_LABELS[type]()}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select className={cn(filterControl, 'max-w-56')} value={walletId} onChange={(e) => setWalletId(e.target.value)} aria-label={t('المحفظة')}>
              <option value="">{t('كل المحافظ')}</option>
              {(wallets.data ?? []).map((w) => (
                <option key={w.id} value={w.id}>
                  {optionLabel(w)}
                </option>
              ))}
            </select>
            <div className={cn(segmented, 'w-max max-w-full overflow-x-auto')} role="radiogroup" aria-label={t('الحالة')}>
              {(
                [
                  ['all', t('الكل')],
                  ['upcoming', t('القادمة')],
                  ['overdue', t('المتأخرة')],
                  ['done', t('المنتهية')],
                ] as [CalendarStatusFilter, string][]
              ).map(([v, label]) => (
                <button key={v} type="button" role="radio" aria-checked={status === v} className={segment(status === v)} onClick={() => setStatus(v)}>
                  {label}
                </button>
              ))}
            </div>
            {filtered && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setTypes([]);
                  setWalletId('');
                  setStatus('all');
                }}
              >
                {t('مسح الفلاتر')}
              </Button>
            )}
          </div>
        </div>

        {q.isLoading ? (
          <Skeleton className="m-4 h-80" />
        ) : q.isError ? (
          <ErrorState message={t('تعذر تحميل التقويم')} onRetry={() => q.refetch()} />
        ) : nothing && !filtered ? (
          <EmptyState
            icon={<CalendarRange />}
            title={t('لا مواعيد مالية في هذه الفترة')}
            description={t('تظهر هنا تلقائياً أقساط الجمعيات والقروض، وعوائد الشهادات، والمعاملات المتكررة، ومواعيد سداد البطاقات والديون، والمرتب، ومواعيد المناسبات الكبرى — من سجلاتك نفسها.')}
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <Link to="/recurring-transactions" className={buttonClass('secondary', 'sm')}>
                  <Repeat className="size-4" aria-hidden />
                  {t('أضف معاملة متكررة')}
                </Link>
                <Link to="/associations" className={buttonClass('secondary', 'sm')}>
                  <Users className="size-4" aria-hidden />
                  {t('الجمعيات')}
                </Link>
                <Link to="/life-events" className={buttonClass('secondary', 'sm')}>
                  <FlaskConical className="size-4" aria-hidden />
                  {t('المناسبات الكبرى')}
                </Link>
              </div>
            }
          />
        ) : data && data.events.length === 0 ? (
          <EmptyState compact icon={<CalendarClock />} title={t('لا مواعيد مطابقة')} description={t('غيّر نوع الموعد أو المحفظة أو الحالة، أو انتقل إلى فترة أخرى.')} />
        ) : view === 'month' ? (
          <>
            <MonthGrid from={from} to={to} month={monthStart(anchor)} byDay={byDay} selected={selected} onSelect={setSelected} />
            <Legend />
            <div className="border-t border-slate-100 pb-2 dark:border-slate-800">
              <DayList date={selected} events={byDay.get(selected) ?? []} empty={t('لا مواعيد في هذا اليوم.')} />
            </div>
          </>
        ) : view === 'week' ? (
          <div className="grid divide-y divide-slate-100 pb-2 dark:divide-slate-800">
            {Array.from({ length: 7 }, (_, i) => addDays(from, i)).map((d) => (
              <DayList key={d} date={d} events={byDay.get(d) ?? []} empty={t('لا مواعيد.')} />
            ))}
          </div>
        ) : (
          <div className="grid divide-y divide-slate-100 pb-2 dark:divide-slate-800">
            {[...byDay.keys()].map((d) => (
              <DayList key={d} date={d} events={byDay.get(d)!} />
            ))}
          </div>
        )}
      </Card>

      <TasksPanel onAdd={() => setAdding(true)} onEdit={setEditing} />
      {(adding || shownTask) && <TaskFormModal key={shownTask?.id ?? 'new'} task={shownTask ?? undefined} defaultDate={selected >= today() ? selected : today()} onClose={closeTask} />}
    </div>
  );
}
