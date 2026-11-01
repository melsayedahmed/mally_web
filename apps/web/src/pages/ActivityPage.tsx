/**
 * سجل النشاط — the account's own history, newest first: what was added,
 * edited or deleted among its records, and its sign-ins and security changes.
 * Filtered by kind of record, action and dates; loaded a page at a time.
 * Amounts follow privacy mode; nothing of another account ever appears (the
 * server reads this account's rows only).
 */
import {
  ACTIVITY_ACCOUNT_EVENT_LABELS,
  ACTIVITY_ACTION_LABELS,
  ACTIVITY_ENTRY_TEXT,
  ACTIVITY_SUBJECTS,
  ACTIVITY_SUBJECT_LABELS,
  type ActivityAction,
  type ActivityEntry,
  type ActivityPage as Page,
  type ActivitySubject,
  appLocale,
  appTimeZone,
  t,
} from '@pfm/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { History, type LucideIcon, Pencil, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Button } from '../components/ui/Button';
import { Card, MoneyText } from '../components/ui/Card';
import { filterControl, segment, segmented } from '../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { api } from '../lib/api';
import { cn } from '../lib/cn';
import { formatDate } from '../lib/format';

const ACTION_LOOK: Record<ActivityAction, { icon: LucideIcon; tone: string }> = {
  created: { icon: Plus, tone: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' },
  updated: { icon: Pencil, tone: 'bg-sky-500/10 text-sky-600 dark:text-sky-400' },
  deleted: { icon: Trash2, tone: 'bg-rose-500/10 text-rose-600 dark:text-rose-400' },
  security: { icon: ShieldCheck, tone: 'bg-violet-500/10 text-violet-600 dark:text-violet-400' },
};

const ACTIONS: ('' | ActivityAction)[] = ['', 'created', 'updated', 'deleted', 'security'];

interface Filters {
  subject: '' | ActivitySubject;
  action: '' | ActivityAction;
  from: string;
  to: string;
}

function useActivity(f: Filters) {
  return useInfiniteQuery({
    queryKey: ['activity', f],
    queryFn: ({ pageParam }) =>
      api.get<Page>('/activity', { subject: f.subject || undefined, action: f.action || undefined, from: f.from || undefined, to: f.to || undefined, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next ?? undefined,
  });
}

/** The entry's calendar day in the app's timezone (for grouping) and its time. */
const dayOf = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: appTimeZone(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
const timeOf = (iso: string) => new Intl.DateTimeFormat(appLocale(), { timeZone: appTimeZone(), hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

function describe(e: ActivityEntry): string {
  if (e.action === 'security' && e.event) return ACTIVITY_ACCOUNT_EVENT_LABELS[e.event]();
  return ACTIVITY_ENTRY_TEXT[e.action === 'security' ? 'updated' : e.action](ACTIVITY_SUBJECT_LABELS[e.subject]());
}

export function ActivityPage() {
  const [f, setF] = useState<Filters>({ subject: '', action: '', from: '', to: '' });
  const q = useActivity(f);
  const entries = q.data?.pages.flatMap((p) => p.entries) ?? [];
  const filtered = f.subject !== '' || f.action !== '' || f.from !== '' || f.to !== '';
  const days: { day: string; items: ActivityEntry[] }[] = [];
  for (const e of entries) {
    const day = dayOf(e.at);
    if (days.at(-1)?.day === day) days.at(-1)!.items.push(e);
    else days.push({ day, items: [e] });
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm leading-6 text-slate-500 dark:text-slate-400">
        {t('كل ما أضفته أو عدّلته أو حذفته في حسابك، وتسجيلات الدخول وتغييرات الأمان — الأحدث أولاً. لا يراه غيرك.')}
      </p>
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-4 dark:border-slate-800/80">
          <div className="-mx-1 max-w-full overflow-x-auto px-1">
            <div className={cn(segmented, 'w-max')} role="radiogroup" aria-label={t('نوع العملية')}>
              {ACTIONS.map((a) => (
                <button key={a || 'all'} type="button" role="radio" aria-checked={f.action === a} className={segment(f.action === a)} onClick={() => setF({ ...f, action: a })}>
                  {a ? ACTIVITY_ACTION_LABELS[a]() : t('الكل')}
                </button>
              ))}
            </div>
          </div>
          <select aria-label={t('نوع السجل')} className={filterControl} value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value as Filters['subject'] })}>
            <option value="">{t('كل السجلات')}</option>
            {ACTIVITY_SUBJECTS.map((s) => (
              <option key={s} value={s}>
                {ACTIVITY_SUBJECT_LABELS[s]()}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-1.5 text-xs text-slate-500">
            {t('من')}
            <input type="date" className={filterControl} value={f.from} max={f.to || undefined} onChange={(e) => setF({ ...f, from: e.target.value })} />
          </label>
          <label className="flex items-center gap-1.5 text-xs text-slate-500">
            {t('إلى')}
            <input type="date" className={filterControl} value={f.to} min={f.from || undefined} onChange={(e) => setF({ ...f, to: e.target.value })} />
          </label>
          {filtered && (
            <Button variant="ghost" size="sm" onClick={() => setF({ subject: '', action: '', from: '', to: '' })}>
              {t('مسح التصفية')}
            </Button>
          )}
        </div>

        <div className="p-2 sm:p-3">
          {q.isPending ? (
            <div className="flex flex-col gap-2 p-2">
              {Array.from({ length: 6 }, (_, i) => (
                <Skeleton key={i} className="h-14 w-full" />
              ))}
            </div>
          ) : q.isError ? (
            <ErrorState message={t('تعذر تحميل سجل النشاط')} onRetry={() => q.refetch()} />
          ) : entries.length === 0 ? (
            filtered ? (
              <EmptyState icon={<History />} title={t('لا يوجد نشاط مطابق')} description={t('غيّر نوع السجل أو العملية أو الفترة.')} />
            ) : (
              <EmptyState
                icon={<History />}
                title={t('لا يوجد نشاط بعد')}
                description={t('سيظهر هنا كل ما تسجله: الدخل والمصروفات والتحويلات والمحافظ والشهادات وغيرها، مع كل تعديل أو حذف.')}
                action={
                  <Link to="/income" className="text-sm font-semibold text-brand-700 hover:underline dark:text-brand-400">
                    {t('سجّل أول دخل')}
                  </Link>
                }
              />
            )
          ) : (
            <div className="flex flex-col gap-4">
              {days.map((d) => (
                <section key={d.day} aria-label={formatDate(d.day)}>
                  <h2 className="px-2 pb-1 text-xs font-bold text-slate-400">{formatDate(d.day)}</h2>
                  <ol className="flex flex-col">
                    {d.items.map((e) => (
                      <EntryRow key={e.key} e={e} />
                    ))}
                  </ol>
                </section>
              ))}
              {q.hasNextPage && (
                <Button variant="secondary" className="m-2" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
                  {t('عرض المزيد')}
                </Button>
              )}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}

function EntryRow({ e }: { e: ActivityEntry }) {
  const look = ACTION_LOOK[e.action];
  const Icon = look.icon;
  const body = (
    <>
      <span className={cn('grid size-9 shrink-0 place-items-center rounded-lg', look.tone)}>
        <Icon className="size-4" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-slate-800 dark:text-slate-100">
          {describe(e)}
          {e.label && <span className="font-normal text-slate-600 dark:text-slate-300"> — {e.label}</span>}
        </span>
        <span className="block text-xs text-slate-500">
          <time dateTime={e.at}>{timeOf(e.at)}</time>
          {e.device && <> · {e.device}</>}
        </span>
      </span>
      {e.amount !== null && <MoneyText value={e.amount} currency={e.currency} className={cn('shrink-0 text-sm font-semibold', e.action === 'deleted' && 'text-slate-400 line-through')} />}
    </>
  );
  return (
    <li>
      {e.url ? (
        <Link to={e.url} className="flex items-center gap-3 rounded-xl px-2 py-2.5 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/40">
          {body}
        </Link>
      ) : (
        <div className="flex items-center gap-3 px-2 py-2.5">{body}</div>
      )}
    </li>
  );
}
