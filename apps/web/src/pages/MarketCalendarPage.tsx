import { CALENDAR_KINDS, CALENDAR_KIND_LABELS, type CalendarEntry, type CalendarKind, addDays, t, today } from '@pfm/shared';
import { CalendarClock, ExternalLink, Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Button } from '../components/ui/Button';
import { Badge, Card, CardHeader } from '../components/ui/Card';
import { SelectField, TextField } from '../components/ui/Field';
import { EmptyState, ErrorState, SkeletonList } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { useCalendar, useCalendarMutations } from '../features/investments/market-data-hooks';
import { InvestmentSectionNav } from '../features/investments/section-nav';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatDate, formatMonthYear } from '../lib/format';

const EMPTY = { symbol: '', kind: 'agm' as CalendarKind, eventDate: '', title: '', url: '', notes: '' };

/**
 * /investments/calendar — the stock calendar (EGX upgrade, phase 5): general assemblies, results and disclosures you
 * record, with your recorded dividends (ex-date and payment) and corporate actions. Dates only: nothing is fetched
 * from outside or filled in.
 */
export function MarketCalendarPage() {
  const [from, setFrom] = useState(addDays(today(), -30));
  const to = addDays(from, 150);
  const q = useCalendar(from, to);
  const { create, remove } = useCalendarMutations();
  const toast = useToast();
  const [form, setForm] = useState(EMPTY);
  const [adding, setAdding] = useState(false);
  const [mine, setMine] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate(
      { ...form, symbol: form.symbol || null },
      { onSuccess: () => (setForm(EMPTY), setAdding(false), toast.success(t('تمت إضافة الموعد'))), onError: (err) => toast.error(err instanceof ApiError ? err.message : t('تعذر الحفظ')) },
    );
  };
  const set = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const entries = (q.data ?? []).filter((e) => !mine || e.held);
  const byMonth = new Map<string, CalendarEntry[]>();
  for (const e of entries) byMonth.set(e.date.slice(0, 7), [...(byMonth.get(e.date.slice(0, 7)) ?? []), e]);
  const now = today();
  return (
    <div className="flex flex-col gap-5">
      <InvestmentSectionNav />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">{t('روزنامة البورصة')}</h1>
          <p className="mt-1 text-sm text-slate-500">{t('مواعيد الكوبونات والجمعيات العمومية ونتائج الأعمال والإفصاحات لأسهمك.')}</p>
        </div>
        <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setAdding((a) => !a)}>
          {t('موعد جديد')}
        </Button>
      </div>
      {adding && (
        <Card>
          <form onSubmit={submit} className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-3 sm:p-5">
            <SelectField label={t('النوع')} value={form.kind} onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value as CalendarKind }))}>
              {CALENDAR_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(CALENDAR_KIND_LABELS[k])}
                </option>
              ))}
            </SelectField>
            <TextField label={t('التاريخ')} type="date" required value={form.eventDate} onChange={set('eventDate')} />
            <TextField label={t('الرمز (اختياري)')} dir="ltr" maxLength={20} value={form.symbol} onChange={(e) => setForm((f) => ({ ...f, symbol: e.target.value.toUpperCase() }))} placeholder="COMI" />
            <TextField label={t('العنوان')} required maxLength={120} value={form.title} onChange={set('title')} className="sm:col-span-2" />
            <TextField label={t('رابط الإفصاح (اختياري)')} dir="ltr" value={form.url} onChange={set('url')} placeholder="https://" />
            <div className="flex justify-end sm:col-span-3">
              <Button type="submit" loading={create.isPending}>
                {t('حفظ')}
              </Button>
            </div>
          </form>
        </Card>
      )}
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <Button size="sm" variant="secondary" onClick={() => setFrom(addDays(from, -90))}>
          {t('أقدم')}
        </Button>
        <span className="text-slate-500">{t('من {0} إلى {1}', [formatDate(from), formatDate(to)])}</span>
        <Button size="sm" variant="secondary" onClick={() => setFrom(addDays(from, 90))}>
          {t('أحدث')}
        </Button>
        <label className="ms-auto flex items-center gap-2 text-slate-700 dark:text-slate-300">
          <input type="checkbox" className="size-4 rounded" checked={mine} onChange={(e) => setMine(e.target.checked)} />
          {t('أسهمي الحالية فقط')}
        </label>
      </div>
      {q.isPending ? (
        <SkeletonList rows={5} />
      ) : q.error ? (
        <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر التحميل')} onRetry={() => void q.refetch()} />
      ) : !entries.length ? (
        <EmptyState icon={<CalendarClock className="size-6" />} title={t('لا توجد مواعيد في هذه الفترة')} description={t('سجّل مواعيد الجمعيات العمومية ونتائج الأعمال، وتظهر هنا توزيعاتك وإجراءاتك المؤسسية المسجلة تلقائياً.')} />
      ) : (
        [...byMonth].map(([month, list]) => (
          <Card key={month}>
            <CardHeader title={formatMonthYear(`${month}-01`)} />
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {list.map((e) => (
                <li key={e.key} className={cn('flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5', e.date < now && 'opacity-70')}>
                  <span className="w-24 shrink-0 text-sm font-semibold tabular-nums text-slate-700 dark:text-slate-200">{formatDate(e.date)}</span>
                  <Badge tone={e.source === 'event' ? 'info' : e.kind === 'corporate_action' ? 'warning' : 'success'} dot={false}>
                    {t(CALENDAR_KIND_LABELS[e.kind])}
                  </Badge>
                  <span className="min-w-0 flex-1 text-sm text-slate-800 dark:text-slate-100" dir="auto">
                    {e.symbol && e.source === 'event' && (
                      <span className="me-1.5 font-mono text-xs text-slate-500" dir="ltr">
                        {e.symbol}
                      </span>
                    )}
                    {e.title}
                    {e.held && <span className="ms-2 text-xs text-emerald-700 dark:text-emerald-400">· {t('في محفظتك')}</span>}
                  </span>
                  {e.url && (
                    <a href={e.url} target="_blank" rel="noopener noreferrer" className="text-brand-700 dark:text-brand-300" aria-label={t('فتح الإفصاح')}>
                      <ExternalLink className="size-4" aria-hidden />
                    </a>
                  )}
                  {e.source === 'event' && e.id !== null && (
                    <button type="button" className="rounded p-1 text-slate-400 hover:text-red-600" aria-label={t('حذف')} onClick={() => remove.mutate(e.id!)}>
                      <Trash2 className="size-4" aria-hidden />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        ))
      )}
    </div>
  );
}
