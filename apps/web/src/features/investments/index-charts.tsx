/**
 * EGX30 and EGX70 EWI: each index's stored daily closes (index points) on
 * its own chart, drawn with the stock price chart (PriceLineChart and its
 * period logic). Only trading days the provider reported are plotted —
 * weekends, holidays and missing sessions are not filled in — and the
 * change of a period is measured between two actual closes. The indices are
 * market reference data: they never enter a portfolio, a holding or a
 * wallet.
 */
import { INDEX_CHART_RANGES, INDEX_VERIFICATION_LABELS, MARKET_BENCHMARKS, type MarketBenchmarkId, type MarketIndexObservation, PRICE_CHART_RANGE_LABELS, type PriceChartPoint, QUOTE_DATA_TYPE_LABELS, priceChartWindow, today } from '@pfm/shared';
import { Activity, LineChart } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Card, CardHeader } from '../../components/ui/Card';
import { segment, segmented } from '../../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { STATE_TEXT } from './analysis';
import { useIndexHistory } from './hooks';
import { PriceLineChart } from './price-chart';
import { PercentPill, formatPrice } from './ui';

type IndexRange = (typeof INDEX_CHART_RANGES)[number];
const UNIT = 'نقطة';

/** The chart's series: one index, one point per stored close, oldest first. */
export function indexChartPoints(points: readonly MarketIndexObservation[], provider: string | null): PriceChartPoint[] {
  return points.map((p) => ({ date: p.date, price: p.close, source: 'provider', dataType: p.dataType, provider }));
}

const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${formatPrice(String(Math.abs(v)))}`;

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
  const now = today();
  const status = q.data?.status;
  const series = useMemo(() => indexChartPoints(q.data?.points ?? [], q.data?.status.provider ?? null), [q.data]);
  const windows = useMemo(() => Object.fromEntries(INDEX_CHART_RANGES.map((r) => [r, priceChartWindow(series, r, now)])) as Record<IndexRange, ReturnType<typeof priceChartWindow>>, [series, now]);
  const range = picked ?? (['3m', '6m', '1y', 'all', '1m', '1w'] as const).find((r) => windows[r].available) ?? '3m';
  const w = windows[range];
  const byDate = new Map((q.data?.points ?? []).map((p) => [p.date, p]));

  const describe = (p: PriceChartPoint, i: number) => {
    const o = byDate.get(p.date);
    const prev = w.available && i > 0 ? Number(w.points[i - 1]!.price) : null;
    const change = prev === null ? null : Number(p.price) - prev;
    return (
      <>
        {change !== null && (
          <span className={cn('num block', change > 0 ? 'text-emerald-300' : change < 0 ? 'text-rose-300' : '')} dir="ltr">
            {change === 0 ? 'بدون تغيير' : `${signed(change)} ${UNIT} (${((change / prev!) * 100).toFixed(2)}%)`}
          </span>
        )}
        {o?.open && (
          <span className="num block" dir="ltr">
            O {formatPrice(o.open)} · H {formatPrice(o.high!)} · L {formatPrice(o.low!)}
          </span>
        )}
        {o && <span className="block">{INDEX_VERIFICATION_LABELS[o.verification]}</span>}
        {o?.conflictClose && <span className="block text-amber-300">القيمة الأخرى: {formatPrice(o.conflictClose)}</span>}
        {o && <span className="block">جُلب {formatTimestamp(o.retrievedAt)}</span>}
      </>
    );
  };

  return (
    <Card>
      <CardHeader
        title={meta.name}
        subtitle={`${meta.description} · الوحدة: نقاط المؤشر`}
        icon={<Activity className="size-4" />}
      />
      <section aria-label={`رسم مؤشر ${meta.name}`} className="flex flex-col gap-3 p-4 sm:p-5">
        {q.isPending ? (
          <Skeleton className="h-64 rounded-xl" />
        ) : q.isError ? (
          <ErrorState message={q.error instanceof ApiError ? q.error.message : `تعذر تحميل بيانات ${meta.name}`} onRetry={() => q.refetch()} />
        ) : status!.state !== 'active' && status!.state !== 'no_data' ? (
          <EmptyState compact icon={<LineChart />} title={`بيانات ${meta.name} غير متاحة`} description={STATE_TEXT[status!.state]} />
        ) : series.length === 0 ? (
          <EmptyState compact icon={<LineChart />} title={`لا توجد قيم إغلاق مخزنة لـ ${meta.name} بعد`} description={STATE_TEXT.no_data} />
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
                description={series.length === 1 ? `إغلاق واحد فقط مخزن (${formatPrice(series[0]!.price)} ${UNIT} بتاريخ ${formatShortDate(series[0]!.date)}).` : 'اختر فترة أطول.'}
              />
            ) : (
              <PriceLineChart key={`${id}-${range}`} window={w} unit={UNIT} legend={`إغلاق ${meta.name}`} describe={describe} subject={`مؤشر ${meta.name}`} valueLabel="الإغلاق" />
            )}
          </>
        )}

        {status && status.state === 'active' && series.length > 0 && (
          <p className="text-xs leading-5 text-slate-500">
            المصدر {status.providerName ?? status.provider} — {status.dataType === 'real_time' ? 'بيانات لحظية حسب المزود' : `${QUOTE_DATA_TYPE_LABELS[status.dataType ?? 'end_of_day']} يومي، ليس لحظياً`}. آخر إغلاق {formatShortDate(series[series.length - 1]!.date)}
            {status.retrievedAt && ` · جُلب ${formatTimestamp(status.retrievedAt)}`}. أيام التداول فقط؛ العطلات والأيام بلا تداول لا تُملأ بقيم.
            {w.available && ` التغير من ${formatShortDate(w.baseline.date)} إلى ${formatShortDate(w.last.date)}.`}
          </p>
        )}
      </section>
    </Card>
  );
}
