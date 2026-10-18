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
import { segment, segmented } from '../../components/ui/Filters';
import { Modal } from '../../components/ui/Modal';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { useEntityForm } from '../settings/useEntityForm';
import { STATE_TEXT } from './analysis';
import { useIndexCloseMutations, useIndexHistory } from './hooks';
import { PriceLineChart } from './price-chart';
import { PercentPill, formatIndexPoints } from './ui';

type IndexRange = (typeof INDEX_CHART_RANGES)[number];
const UNIT = 'نقطة';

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

/** Both indices, side by side on wide screens. */
export function MarketIndexCharts() {
  return (
    <section aria-labelledby="indices-heading" className="flex flex-col gap-3">
      <div>
        <h2 id="indices-heading" className="text-base font-bold text-slate-900 dark:text-white">
          مؤشرات البورصة المصرية
        </h2>
        <p className="text-xs text-slate-500">قيم الإغلاق اليومية بالنقاط — للمتابعة فقط، لا تدخل في قيمة محافظك أو عوائدها.</p>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {MARKET_BENCHMARKS.map((b) => (
          <IndexChartCard key={b.id} id={b.id} />
        ))}
      </div>
    </section>
  );
}

function IndexChartCard({ id }: { id: MarketBenchmarkId }) {
  const meta = MARKET_BENCHMARKS.find((b) => b.id === id)!;
  const q = useIndexHistory(id);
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
            {change === 0 ? 'بدون تغيير' : `${signed(change)} ${UNIT} (${((change / prev!) * 100).toFixed(2)}%)`}
          </span>
        )}
        {o?.open && (
          <span className="num block" dir="ltr">
            O {formatIndexPoints(o.open)} · H {formatIndexPoints(o.high!)} · L {formatIndexPoints(o.low!)}
          </span>
        )}
        {o && <span className="block">{INDEX_VERIFICATION_LABELS[o.verification]}</span>}
        {o?.conflictClose && <span className="block text-amber-300">القيمة الأخرى: {formatIndexPoints(o.conflictClose)}</span>}
        {o && <span className="block">جُلب {formatTimestamp(o.retrievedAt)}</span>}
        {m && <span className="block">قيمة يدوية · حُفظت {formatTimestamp(m.updatedAt)}</span>}
        {m && m.updates.filter((u) => u.action === 'set').length > 1 && <span className="block">عُدّلت {m.updates.filter((u) => u.action === 'set').length - 1} مرة</span>}
      </>
    );
  };

  return (
    <Card>
      <CardHeader
        title={meta.name}
        subtitle={`${meta.description} · الوحدة: نقاط المؤشر`}
        icon={<Activity className="size-4" />}
        actions={
          q.data && (
            <Button size="sm" variant="secondary" icon={<Pencil className="size-4" />} aria-label={`تسجيل قيمة ${meta.name}`} onClick={() => setEditing(true)}>
              تسجيل قيمة
            </Button>
          )
        }
      />
      <section aria-label={`رسم مؤشر ${meta.name}`} className="flex flex-col gap-3 p-4 sm:p-5">
        {q.isPending ? (
          <Skeleton className="h-64 rounded-xl" />
        ) : q.isError ? (
          <ErrorState message={q.error instanceof ApiError ? q.error.message : `تعذر تحميل بيانات ${meta.name}`} onRetry={() => q.refetch()} />
        ) : source === null ? (
          <EmptyState
            compact
            icon={<LineChart />}
            title={`لا توجد قيم لـ ${meta.name} بعد`}
            description={`${status!.state === 'no_data' ? STATE_TEXT.no_data : STATE_TEXT[status!.state]} يمكنك تسجيل قيمة الإغلاق بنفسك من «تسجيل قيمة».`}
            action={
              <Button size="sm" icon={<Pencil className="size-4" />} aria-label={`تسجيل قيمة ${meta.name}`} onClick={() => setEditing(true)}>
                تسجيل قيمة
              </Button>
            }
          />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className={cn(segmented, 'w-fit flex-wrap')} role="radiogroup" aria-label="الفترة">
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
                title="لا توجد قيمتا إغلاق في هذه الفترة"
                description={
                  series.length === 1
                    ? `قيمة واحدة فقط مسجلة (${formatIndexPoints(series[0]!.price)} ${UNIT} بتاريخ ${formatShortDate(series[0]!.date)}). يظهر الرسم بعد تسجيل قيمة في يوم آخر.`
                    : 'اختر فترة أطول.'
                }
              />
            ) : (
              <PriceLineChart
                sensitive={false}
                key={`${id}-${source}-${range}`}
                window={w}
                unit={UNIT}
                legend={source === 'manual' ? `قيمة ${meta.name} اليدوية` : `إغلاق ${meta.name}`}
                describe={describe}
                subject={`مؤشر ${meta.name}`}
                valueLabel="الإغلاق"
              />
            )}
          </>
        )}

        {status && source === 'provider' && (
          <p className="text-xs leading-5 text-slate-500">
            المصدر {status.providerName ?? status.provider} — {status.dataType === 'real_time' ? 'بيانات لحظية حسب المزود' : `${QUOTE_DATA_TYPE_LABELS[status.dataType ?? 'end_of_day']} يومي، ليس لحظياً`}. آخر إغلاق {formatShortDate(series[series.length - 1]!.date)}
            {status.retrievedAt && ` · جُلب ${formatTimestamp(status.retrievedAt)}`}. أيام التداول فقط؛ العطلات والأيام بلا تداول لا تُملأ بقيم.
            {w.available && ` التغير من ${formatShortDate(w.baseline.date)} إلى ${formatShortDate(w.last.date)}.`}
            {manual.length > 0 && ` قيمك اليدوية (${manual.length}) محفوظة ولا تُرسم ما دامت بيانات المزود متاحة.`}
          </p>
        )}
        {source === 'manual' && (
          <p className="text-xs leading-5 text-slate-500">
            قيم يدوية أدخلتها بنفسك — ليست بيانات سوق آلية ولا لحظية. آخر قيمة {formatShortDate(series[series.length - 1]!.date)} · حُفظت {formatTimestamp(manual[manual.length - 1]!.updatedAt)}. الأيام التي لم تسجل لها قيمة لا تُملأ.
            {w.available && ` التغير من ${formatShortDate(w.baseline.date)} إلى ${formatShortDate(w.last.date)}.`}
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
  const onSubmit = submit(marketIndexManualCloseSchema, (data) => setClose.mutateAsync(data), existing ? `تم تعديل قيمة ${name}` : `تم حفظ قيمة ${name}`, onClose);
  const remove = async () => {
    if (!confirming) return setConfirming(true);
    try {
      await removeClose.mutateAsync(form.date);
      toast.success(`تم حذف قيمة ${name} ليوم ${formatShortDate(form.date)}`);
      onClose();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'تعذر الحذف');
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="sm"
      title={`قيمة مؤشر ${name}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            إلغاء
          </Button>
          <Button type="submit" form="index-close-form" loading={setClose.isPending} disabled={removeClose.isPending}>
            {existing ? 'حفظ التعديل' : 'حفظ'}
          </Button>
        </>
      }
    >
      <form id="index-close-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label="التاريخ" type="date" required max={now} value={form.date} onChange={(e) => chooseDate(e.target.value)} error={errors.date} />
          <TextField
            label="قيمة الإغلاق (نقطة)"
            required
            inputMode="decimal"
            dir="ltr"
            autoComplete="off"
            placeholder="0.00"
            className="num text-left font-bold"
            value={form.close}
            onChange={(e) => set('close', e.target.value)}
            error={errors.close}
          />
        </div>
        <p className="text-xs leading-5 text-slate-500" role="status">
          {existing
            ? `مسجل لهذا اليوم: ${formatIndexPoints(existing.close)} نقطة — الحفظ يعدّله، والقيمة السابقة تبقى في سجل التعديلات.`
            : latest
              ? `لا توجد قيمة لهذا اليوم. آخر قيمة مسجلة: ${formatIndexPoints(latest.close)} نقطة (${formatShortDate(latest.date)}).`
              : 'لم تسجل أي قيمة لهذا المؤشر بعد.'}{' '}
          قيمة يدوية للمتابعة فقط؛ لا تؤثر على محافظك.
        </p>
        {manual.length > 0 && (
          <div>
            <p className="mb-1.5 text-xs font-medium text-slate-600 dark:text-slate-300">آخر القيم المسجلة — اختر يوماً لتعديله</p>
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
            {confirming ? 'تأكيد حذف قيمة هذا اليوم' : 'حذف قيمة هذا اليوم'}
          </Button>
        )}
      </form>
    </Modal>
  );
}
