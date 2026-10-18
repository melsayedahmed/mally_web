/**
 * Gold price history: the prices recorded in «سعر الذهب اليوم», one karat at
 * a time (never mixed), drawn with the stock price chart (PriceLineChart and
 * its period logic). One point per day — the day's latest price, the one the
 * gold module uses; the day's recorded updates are listed with it. Nothing
 * is drawn between recorded days but a straight line, and nothing is invented.
 */
import { GOLD_KARATS, GOLD_PRICE_CHART_RANGES, type GoldKarat, type GoldPriceHistoryPoint, PRICE_CHART_RANGE_LABELS, type PriceChartPoint, priceChartWindow, today } from '@pfm/shared';
import { LineChart } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Card, CardHeader } from '../../components/ui/Card';
import { segment, segmented } from '../../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { PriceLineChart } from '../investments/price-chart';
import { PercentPill, formatPrice } from '../investments/ui';
import { useGoldPriceHistory } from './hooks';

type Side = 'buy' | 'sell';
type GoldRange = (typeof GOLD_PRICE_CHART_RANGES)[number];
const SIDE_LABELS: Record<Side, string> = { buy: 'سعر الشراء', sell: 'سعر البيع' };
const UNIT = 'ج.م/جم';

/** The chart's series: one karat, one side (buy or sell), one point per recorded day. */
export function goldChartPoints(points: readonly GoldPriceHistoryPoint[], side: Side): PriceChartPoint[] {
  return points.map((p) => ({ date: p.date, price: side === 'buy' ? p.buyPricePerGram : p.sellPricePerGram, source: 'manual', dataType: 'manual', provider: null }));
}

const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${formatPrice(String(Math.abs(v)))}`;

export function GoldPriceHistoryPanel() {
  const [karat, setKarat] = useState<GoldKarat>(24);
  const [side, setSide] = useState<Side>('buy');
  const [picked, setPicked] = useState<GoldRange | null>(null);
  const q = useGoldPriceHistory(karat);
  const now = today();
  const series = useMemo(() => goldChartPoints(q.data?.points ?? [], side), [q.data, side]);
  const windows = useMemo(() => Object.fromEntries(GOLD_PRICE_CHART_RANGES.map((r) => [r, priceChartWindow(series, r, now)])) as Record<GoldRange, ReturnType<typeof priceChartWindow>>, [series, now]);
  const range = picked ?? (['3m', '6m', '1y', 'all', '1m', '1w'] as const).find((r) => windows[r].available) ?? '3m';
  const w = windows[range];
  const byDate = new Map((q.data?.points ?? []).map((p) => [p.date, p]));

  const describe = (p: PriceChartPoint, i: number) => {
    const day = byDate.get(p.date);
    const prev = w.available && i > 0 ? Number(w.points[i - 1]!.price) : null;
    const change = prev === null ? null : Number(p.price) - prev;
    return (
      <>
        {change !== null && (
          <span className={cn('num block', change > 0 ? 'text-emerald-300' : change < 0 ? 'text-rose-300' : '')} dir="ltr">
            {change === 0 ? 'بدون تغيير' : `${signed(change)} ${UNIT}`}
          </span>
        )}
        {day && <span className="block">حُفظ {formatTimestamp(day.savedAt)}</span>}
        {day && day.updates.length > 1 && <span className="block">{day.updates.length} تحديثات في هذا اليوم</span>}
      </>
    );
  };

  return (
    <Card>
      <CardHeader title="تاريخ سعر الذهب" subtitle={`بالجنيه المصري للجرام (${UNIT}) · الأسعار التي سجلتها في «سعر الذهب اليوم» لكل عيار على حدة`} icon={<LineChart className="size-4" />} />
      <section aria-label="رسم سعر الذهب" className="flex flex-col gap-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <div className={cn(segmented, 'w-fit')} role="radiogroup" aria-label="العيار">
            {GOLD_KARATS.slice()
              .reverse()
              .map((k) => (
                <button key={k} type="button" role="radio" aria-checked={karat === k} onClick={() => setKarat(k)} className={cn(segment(karat === k), 'whitespace-nowrap')}>
                  عيار {k}
                  {q.data && q.data.daysByKarat[k] === 0 && <span className="ms-1 text-[10px] opacity-60">(لا يوجد)</span>}
                </button>
              ))}
          </div>
          <div className={cn(segmented, 'w-fit')} role="radiogroup" aria-label="السعر">
            {(['buy', 'sell'] as const).map((s) => (
              <button key={s} type="button" role="radio" aria-checked={side === s} onClick={() => setSide(s)} className={cn(segment(side === s), 'whitespace-nowrap')}>
                {SIDE_LABELS[s]}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className={cn(segmented, 'w-fit flex-wrap')} role="radiogroup" aria-label="الفترة">
            {GOLD_PRICE_CHART_RANGES.map((r) => (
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

        {q.isPending ? (
          <Skeleton className="h-64 rounded-xl" />
        ) : q.isError ? (
          <ErrorState message={q.error instanceof ApiError ? q.error.message : 'تعذر تحميل أسعار الذهب'} onRetry={() => q.refetch()} />
        ) : series.length === 0 ? (
          <EmptyState
            compact
            icon={<LineChart />}
            title={`لا توجد أسعار مسجلة لعيار ${karat}`}
            description="سجّل سعر هذا العيار من «سعر الذهب اليوم» في تاريخين مختلفين على الأقل ليظهر الرسم. لا يعرض التطبيق أسعاراً لم تُسجَّل."
          />
        ) : !w.available ? (
          <EmptyState
            compact
            icon={<LineChart />}
            title="لا يوجد سعران مسجلان في هذه الفترة"
            description={
              series.length === 1
                ? `سعر واحد فقط مسجل لعيار ${karat} (${formatPrice(series[0]!.price)} ${UNIT} بتاريخ ${formatShortDate(series[0]!.date)}). يظهر الرسم بعد تسجيل سعر في تاريخ آخر.`
                : 'اختر فترة أطول، أو سجّل أسعاراً أحدث.'
            }
          />
        ) : (
          <PriceLineChart key={`${karat}-${side}-${range}`} window={w} unit={UNIT} legend={`${SIDE_LABELS[side]} — عيار ${karat}`} describe={describe} subject={`${SIDE_LABELS[side]} لعيار ${karat}`} />
        )}

        <p className="text-xs leading-5 text-slate-500">
          أسعار يدوية أدخلتها بنفسك — ليست بيانات سوق آلية. نقطة واحدة لكل يوم (آخر سعر حفظته فيه، وهو المستخدم في صفحة الذهب).
          {w.available && ` التغير من ${formatShortDate(w.baseline.date)} إلى ${formatShortDate(w.last.date)}.`}
        </p>
      </section>
    </Card>
  );
}
