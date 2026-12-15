/**
 * EGX30 and EGX70 EWI: each index's daily closes (index points) on its own
 * chart, drawn with the stock price chart (PriceLineChart and its period
 * logic). The closes are the licensed provider's when it supplies them;
 * otherwise the values you enter (and correct) yourself are drawn, clearly
 * labelled as manual. Only days with a value are plotted — weekends,
 * holidays and missing sessions are not filled in — and the change of a
 * period is measured between two actual values. The indices are market
 * reference data: they never enter a portfolio, a holding or a wallet.
 */
import { formatPercent } from '@pfm/shared';
import {
  INDEX_CHART_RANGES,
  INDEX_VERIFICATION_LABELS,
  MARKET_BENCHMARKS,
  type MarketBenchmarkId,
  type MarketIndexManualClose,
  type MarketIndexObservation,
  PRICE_CHART_RANGE_LABELS,
  type PriceChartPoint,
  QUOTE_DATA_TYPE_LABELS,
  marketIndexManualCloseSchema,
  priceChartWindow,
  today,
} from '@pfm/shared';
import { Activity, LineChart, Pencil, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Card, CardHeader } from '../../components/ui/Card';
import { TextField } from '../../components/ui/Field';
import { filterControl, segment, segmented } from '../../components/ui/Filters';
import { Link } from 'react-router';
import { useBenchmarkStatuses } from './market-data-hooks';
import { Modal } from '../../components/ui/Modal';
import { EmptyState, ErrorState, SkeletonChart } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatDate, formatShortDate, formatTimestamp } from '../../lib/format';
import { useEntityForm } from '../settings/useEntityForm';
import { STATE_TEXT } from './analysis';
import { DayReplay } from './day-replay';
import { type DailyValue, MarketChart } from './market-chart';
import { useIndexCloseMutations, useIndexHistory, useIndexIntraday } from './hooks';
import { PriceLineChart, StartsLateNote } from './price-chart';
import { PercentPill, formatIndexPoints } from './ui';
import { t } from '@pfm/shared';

type IndexRange = (typeof INDEX_CHART_RANGES)[number];
const UNIT = t('نقطة');

/** The chart's series from the provider's closes: one point per stored close, oldest first. */
export function indexChartPoints(points: readonly MarketIndexObservation[], provider: string | null): PriceChartPoint[] {
  return points.map((p) => ({ date: p.date, price: p.close, source: 'provider', dataType: p.dataType, provider }));
}

/** The chart's series from the values you entered: one point per day, marked manual. */
export function manualIndexPoints(points: readonly MarketIndexManualClose[]): PriceChartPoint[] {
  return points.map((p) => ({ date: p.date, price: p.close, source: 'manual', dataType: 'manual', provider: null }));
}

/** Which values the chart draws: the provider's while it supplies any, otherwise yours. */
export function indexChartSource(providerActive: boolean, providerPoints: number, manualPoints: number): 'provider' | 'manual' | null {
  if (providerActive && providerPoints > 0) return 'provider';
  return manualPoints > 0 ? 'manual' : null;
}

const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${formatIndexPoints(String(Math.abs(v)))}`;

/** Shown by default; any other index appears once it has values (yours or a provider's), or when you open it. */
const DEFAULT_INDICES: readonly MarketBenchmarkId[] = ['EGX30', 'EGX70EWI'];

/** The indices worth a chart: EGX30 and EGX70 EWI, every index with values, and any you open from the list. */
export function MarketIndexCharts() {
  const statuses = useBenchmarkStatuses();
  const [opened, setOpened] = useState<MarketBenchmarkId[]>([]);
  const withData = (statuses.data ?? []).filter((s) => s.last || s.manualLast).map((s) => s.id);
  const shown = MARKET_BENCHMARKS.map((b) => b.id).filter((id) => DEFAULT_INDICES.includes(id) || withData.includes(id) || opened.includes(id));
  const others = MARKET_BENCHMARKS.filter((b) => !shown.includes(b.id));
  return (
    <section aria-labelledby="indices-heading" className="flex flex-col gap-3">
      <div>
        <h2 id="indices-heading" className="text-base font-bold text-slate-900 dark:text-white">
          {t('مؤشرات البورصة المصرية')}
        </h2>
        <p className="text-xs text-slate-500">{t('قيم الإغلاق اليومية بالنقاط — للمتابعة فقط، لا تدخل في قيمة محافظك أو عوائدها.')}</p>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {shown.map((id) => (
          <IndexChartCard key={id} id={id} />
        ))}
      </div>
      {others.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label htmlFor="open-index" className="text-slate-600 dark:text-slate-400">
            {t('مؤشر آخر')}
          </label>
          <select
            id="open-index"
            className={filterControl}
            value=""
            onChange={(e) => e.target.value && setOpened((o) => [...o, e.target.value as MarketBenchmarkId])}
          >
            <option value="">{t('اختر مؤشراً…')}</option>
            {others.map((b) => (
              <option key={b.id} value={b.id}>
                {b.group === 'sector' ? `${b.name} — ${t(b.description)}` : b.name}
              </option>
            ))}
          </select>
          <Link to="/investments/prices?tab=indices" className="text-emerald-700 underline-offset-2 hover:underline dark:text-emerald-400">
            {t('إدخال قيم المؤشرات دفعة واحدة')}
          </Link>
        </div>
      )}
    </section>
  );
}

/** One index's session readings played back reading by reading (to the second). */
function IndexDayReplay({ id, name }: { id: MarketBenchmarkId; name: string }) {
  const q = useIndexIntraday(id);
  if (q.isPending) return <SkeletonChart variant="line" title={false} card={false} height="h-64" />;
  if (q.isError) return <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل قراءات {0}', [name])} onRetry={() => q.refetch()} />;
  return (
    <DayReplay
      sessions={q.data.sessions}
      openTime={q.data.openTime}
      closeTime={q.data.closeTime}
      subject={t('مؤشر {0}', [name])}
      format={(v) => formatIndexPoints(String(Math.round(v * 100) / 100))}
      sensitive={false}
      emptyHint={t('لا توجد قراءات خلال الجلسات لـ {0} في آخر 3 أشهر. الصق قراءات بوقتها (مثل EGX30، 2026-12-14، 11:02:37، 41250.5) من «بيانات السوق ← المؤشرات ← قراءات خلال الجلسة».', [name])}
    />
  );
}

/** An index the way investment apps draw it: its session readings by the minute and its daily closes. */
function IndexPriceChart({ id, name, daily }: { id: MarketBenchmarkId; name: string; daily: readonly DailyValue[] }) {
  const q = useIndexIntraday(id);
  if (q.isPending) return <SkeletonChart variant="line" title={false} card={false} height="h-64" />;
  if (q.isError) return <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل قراءات {0}', [name])} onRetry={() => q.refetch()} />;
  return (
    <MarketChart
      sessions={q.data.sessions}
      daily={daily}
      openTime={q.data.openTime}
      closeTime={q.data.closeTime}
      subject={t('مؤشر {0}', [name])}
      format={(v) => formatIndexPoints(String(Math.round(v * 100) / 100))}
      sensitive={false}
      emptyHint={t('لا توجد قيم لـ {0} بعد. سجّل قيمة من «تسجيل قيمة»، أو الصق قراءات بوقتها من «بيانات السوق ← المؤشرات».', [name])}
    />
  );
}

const INDEX_VIEWS = [
  { key: 'price', label: t('السعر') },
  { key: 'replay', label: t('يوم بالثانية') },
  { key: 'daily', label: t('الإغلاقات') },
] as const;

function IndexChartCard({ id }: { id: MarketBenchmarkId }) {
  const meta = MARKET_BENCHMARKS.find((b) => b.id === id)!;
  const q = useIndexHistory(id);
  const [view, setView] = useState<(typeof INDEX_VIEWS)[number]['key']>('price');
  const [picked, setPicked] = useState<IndexRange | null>(null);
  const [editing, setEditing] = useState(false);
  const now = today();
  const status = q.data?.status;
  const manual = useMemo(() => q.data?.manual ?? [], [q.data]);
  const source = indexChartSource(status?.state === 'active', q.data?.points.length ?? 0, manual.length);
  const series = useMemo(
    () => (source === 'provider' ? indexChartPoints(q.data?.points ?? [], q.data?.status.provider ?? null) : source === 'manual' ? manualIndexPoints(manual) : []),
    [q.data, manual, source],
  );
  const daily = useMemo(() => series.map((p) => ({ date: p.date, value: Number(p.price) })), [series]);
  const windows = useMemo(() => Object.fromEntries(INDEX_CHART_RANGES.map((r) => [r, priceChartWindow(series, r, now)])) as Record<IndexRange, ReturnType<typeof priceChartWindow>>, [series, now]);
  const range = picked ?? (['3m', '6m', '1y', 'all', '1m', '1w'] as const).find((r) => windows[r].available) ?? '3m';
  const w = windows[range];
  const observations = new Map((q.data?.points ?? []).map((p) => [p.date, p]));
  const entered = new Map(manual.map((p) => [p.date, p]));

  const describe = (p: PriceChartPoint, i: number) => {
    const prev = w.available && i > 0 ? Number(w.points[i - 1]!.price) : null;
    const change = prev === null ? null : Number(p.price) - prev;
    const o = source === 'provider' ? observations.get(p.date) : undefined;
    const m = source === 'manual' ? entered.get(p.date) : undefined;
    return (
      <>
        {change !== null && (
          <span className={cn('num block', change > 0 ? 'text-emerald-300' : change < 0 ? 'text-rose-300' : '')} dir="ltr">
            {change === 0 ? t('بدون تغيير') : `${signed(change)} ${UNIT} (${formatPercent((change / prev!) * 100, { minimumFractionDigits: 2, maximumFractionDigits: 2 })})`}
          </span>
        )}
        {o?.open && (
          <span className="num block" dir="ltr">
            O {formatIndexPoints(o.open)} · H {formatIndexPoints(o.high!)} · L {formatIndexPoints(o.low!)}
          </span>
        )}
        {o && <span className="block">{INDEX_VERIFICATION_LABELS[o.verification]}</span>}
        {o?.conflictClose && <span className="block text-amber-300">{t('القيمة الأخرى: {0}', [formatIndexPoints(o.conflictClose)])}</span>}
        {o && <span className="block">{t('جُلب {0}', [formatTimestamp(o.retrievedAt)])}</span>}
        {m && <span className="block">{t('قيمة يدوية · حُفظت {0}', [formatTimestamp(m.updatedAt)])}</span>}
        {m && m.updates.filter((u) => u.action === 'set').length > 1 && <span className="block">{t('عُدّلت {0} مرة', [m.updates.filter((u) => u.action === 'set').length - 1])}</span>}
      </>
    );
  };

  return (
    <Card>
      <CardHeader
        title={meta.name}
        subtitle={t('{0} · الوحدة: نقاط المؤشر', [meta.description])}
        icon={<Activity className="size-4" />}
        actions={
          q.data && (
            <Button size="sm" variant="secondary" icon={<Pencil className="size-4" />} aria-label={t('تسجيل قيمة {0}', [meta.name])} onClick={() => setEditing(true)}>
              {t('تسجيل قيمة')}
            </Button>
          )
        }
      />
      <section aria-label={t('رسم مؤشر {0}', [meta.name])} className="flex flex-col gap-3 p-4 sm:p-5">
        <div role="tablist" aria-label={t('فاصل الرسم')} className={cn(segmented, 'self-start')}>
          {INDEX_VIEWS.map((v) => (
            <button key={v.key} type="button" role="tab" aria-selected={view === v.key} className={cn(segment(view === v.key), 'px-3 py-1 text-sm')} onClick={() => setView(v.key)}>
              {v.label}
            </button>
          ))}
        </div>
        {view === 'replay' ? (
          <IndexDayReplay id={id} name={meta.name} />
        ) : view === 'price' ? (
          q.isPending ? (
            <SkeletonChart variant="line" title={false} card={false} height="h-64" />
          ) : (
            <IndexPriceChart id={id} name={meta.name} daily={daily} />
          )
        ) : q.isPending ? (
          <SkeletonChart variant="line" title={false} card={false} height="h-64" />
        ) : q.isError ? (
          <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل بيانات {0}', [meta.name])} onRetry={() => q.refetch()} />
        ) : source === null ? (
          <EmptyState
            compact
            icon={<LineChart />}
            title={t('لا توجد قيم لـ {0} بعد', [meta.name])}
            description={t('{0} يمكنك تسجيل قيمة الإغلاق بنفسك من «تسجيل قيمة».', [status!.state === 'no_data' ? STATE_TEXT.no_data : STATE_TEXT[status!.state]])}
            action={
              <Button size="sm" icon={<Pencil className="size-4" />} aria-label={t('تسجيل قيمة {0}', [meta.name])} onClick={() => setEditing(true)}>
                {t('تسجيل قيمة')}
              </Button>
            }
          />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className={cn(segmented, 'w-fit flex-wrap')} role="radiogroup" aria-label={t('الفترة')}>
                {INDEX_CHART_RANGES.map((r) => (
                  <button key={r} type="button" role="radio" aria-checked={range === r} onClick={() => setPicked(r)} className={cn(segment(range === r), 'whitespace-nowrap')}>
                    {PRICE_CHART_RANGE_LABELS[r]}
                  </button>
                ))}
              </div>
              {w.available && (
                <p className="flex items-center gap-2 text-sm font-semibold" aria-live="polite">
                  <span className={cn('num', Number(w.change) > 0 ? 'text-emerald-700 dark:text-emerald-400' : Number(w.change) < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500')} dir="ltr">
                    {signed(Number(w.change))} {UNIT}
                  </span>
                  <PercentPill percent={w.changePercent} />
                </p>
              )}
            </div>
            {!w.available ? (
              <EmptyState
                compact
                icon={<LineChart />}
                title={t('لا توجد قيمتا إغلاق في هذه الفترة')}
                description={
                  series.length === 1
                    ? t('قيمة واحدة فقط مسجلة ({0} {1} بتاريخ {2}). يظهر الرسم بعد تسجيل قيمة في يوم آخر.', [formatIndexPoints(series[0]!.price), UNIT, formatShortDate(series[0]!.date)])
                    : t('اختر فترة أطول.')
                }
              />
            ) : (
              <>
              <StartsLateNote window={w} what={t('القيم المسجلة لـ {0}', [meta.name])} />
              <PriceLineChart
                sensitive={false}
                key={`${id}-${source}-${range}`}
                window={w}
                unit={UNIT}
                legend={source === 'manual' ? t('قيمة {0} اليدوية', [meta.name]) : t('إغلاق {0}', [meta.name])}
                describe={describe}
                subject={t('مؤشر {0}', [meta.name])}
                valueLabel={t('الإغلاق')}
              />
              </>
            )}
          </>
        )}

        {view === 'daily' && status && source === 'provider' && (
          <p className="text-xs leading-5 text-slate-500">
            {t('المصدر {0} —', [status.providerName ?? status.provider])}{' '}{status.dataType === 'real_time' ? t('بيانات لحظية حسب المزود') : t('{0} يومي، ليس لحظياً', [QUOTE_DATA_TYPE_LABELS[status.dataType ?? 'end_of_day']])}{t('. آخر إغلاق {0}', [formatShortDate(series[series.length - 1]!.date)])}
            {status.retrievedAt && t(' · جُلب {0}', [formatTimestamp(status.retrievedAt)])}{t('. أيام التداول فقط؛ العطلات والأيام بلا تداول لا تُملأ بقيم.')}
            {w.available && t(' التغير من {0} إلى {1}.', [formatDate(w.baseline.date), formatDate(w.last.date)])}
            {manual.length > 0 && t(' قيمك اليدوية ({0}) محفوظة ولا تُرسم ما دامت بيانات المزود متاحة.', [manual.length])}
          </p>
        )}
        {view === 'daily' && source === 'manual' && (
          <p className="text-xs leading-5 text-slate-500">
            {t('قيم يدوية أدخلتها بنفسك — ليست بيانات سوق آلية ولا لحظية. آخر قيمة {0} · حُفظت {1}. الأيام التي لم تسجل لها قيمة لا تُملأ.', [formatShortDate(series[series.length - 1]!.date), formatTimestamp(manual[manual.length - 1]!.updatedAt)])}
            {w.available && t(' التغير من {0} إلى {1}.', [formatDate(w.baseline.date), formatDate(w.last.date)])}
          </p>
        )}
      </section>
      {editing && <IndexCloseModal id={id} name={meta.name} manual={manual} onClose={() => setEditing(false)} />}
    </Card>
  );
}

/** Enter a day's value, or correct / remove one already entered (choosing its date loads it). */
function IndexCloseModal({ id, name, manual, onClose }: { id: MarketBenchmarkId; name: string; manual: readonly MarketIndexManualClose[]; onClose: () => void }) {
  const { setClose, removeClose } = useIndexCloseMutations(id);
  const toast = useToast();
  const now = today();
  const latest = manual[manual.length - 1];
  // The stored value without trailing zeros (41000.5000 → 41000.5), ready to edit.
  const valueOn = (date: string) => {
    const v = manual.find((m) => m.date === date)?.close;
    return v ? String(Number(v)) : '';
  };
  const { form, set, errors, submit } = useEntityForm({ date: now, close: valueOn(now) });
  const [confirming, setConfirming] = useState(false);
  const existing = manual.find((m) => m.date === form.date);
  const busy = setClose.isPending || removeClose.isPending;
  const chooseDate = (date: string) => {
    set('date', date);
    set('close', valueOn(date));
    setConfirming(false);
  };
  const onSubmit = submit(marketIndexManualCloseSchema, (data) => setClose.mutateAsync(data), existing ? t('تم تعديل قيمة {0}', [name]) : t('تم حفظ قيمة {0}', [name]), onClose);
  const remove = async () => {
    if (!confirming) return setConfirming(true);
    try {
      await removeClose.mutateAsync(form.date);
      toast.success(t('تم حذف قيمة {0} ليوم {1}', [name, formatShortDate(form.date)]));
      onClose();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('تعذر الحذف'));
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="sm"
      title={t('قيمة مؤشر {0}', [name])}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="index-close-form" loading={setClose.isPending} disabled={removeClose.isPending}>
            {existing ? t('حفظ التعديل') : t('حفظ')}
          </Button>
        </>
      }
    >
      <form id="index-close-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label={t('التاريخ')} type="date" required max={now} value={form.date} onChange={(e) => chooseDate(e.target.value)} error={errors.date} />
          <TextField
            label={t('قيمة الإغلاق (نقطة)')}
            required
            inputMode="decimal"
            dir="ltr"
            autoComplete="off"
            placeholder="0.00"
            className="num text-end font-bold"
            value={form.close}
            onChange={(e) => set('close', e.target.value)}
            error={errors.close}
          />
        </div>
        <p className="text-xs leading-5 text-slate-500" role="status">
          {existing
            ? t('مسجل لهذا اليوم: {0} نقطة — الحفظ يعدّله، والقيمة السابقة تبقى في سجل التعديلات.', [formatIndexPoints(existing.close)])
            : latest
              ? t('لا توجد قيمة لهذا اليوم. آخر قيمة مسجلة: {0} نقطة ({1}).', [formatIndexPoints(latest.close), formatShortDate(latest.date)])
              : t('لم تسجل أي قيمة لهذا المؤشر بعد.')}{t('{0}قيمة يدوية للمتابعة فقط؛ لا تؤثر على محافظك.', [' '])}
        </p>
        {manual.length > 0 && (
          <div>
            <p className="mb-1.5 text-xs font-medium text-slate-600 dark:text-slate-300">{t('آخر القيم المسجلة — اختر يوماً لتعديله')}</p>
            <ul className="flex flex-wrap gap-1.5">
              {manual
                .slice(-6)
                .reverse()
                .map((m) => (
                  <li key={m.date}>
                    <button
                      type="button"
                      onClick={() => chooseDate(m.date)}
                      aria-pressed={form.date === m.date}
                      className={cn(
                        'rounded-lg px-2 py-1 text-xs ring-1 ring-inset',
                        form.date === m.date ? 'bg-brand-50 text-brand-800 ring-brand-300 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/40' : 'text-slate-600 ring-slate-200 hover:bg-slate-50 dark:text-slate-300 dark:ring-slate-700 dark:hover:bg-slate-800',
                      )}
                    >
                      {formatShortDate(m.date)} · <span className="num">{formatIndexPoints(m.close)}</span>
                    </button>
                  </li>
                ))}
            </ul>
          </div>
        )}
        {existing && (
          <Button variant={confirming ? 'danger' : 'ghost'} size="sm" className="self-start" icon={<Trash2 className="size-4" />} onClick={remove} loading={removeClose.isPending} disabled={setClose.isPending}>
            {confirming ? t('تأكيد حذف قيمة هذا اليوم') : t('حذف قيمة هذا اليوم')}
          </Button>
        )}
      </form>
    </Modal>
  );
}
