/**
 * Gold or silver price history: the prices recorded in «سعر الذهب اليوم» /
 * «سعر الفضة اليوم», one metal and one karat (or fineness) at a time (never mixed), drawn with the stock price chart (PriceLineChart and
 * its period logic). One point per day — the day's latest price, the one the
 * gold module uses; the day's recorded updates are listed with it. Nothing
 * is drawn between recorded days but a straight line, and nothing is invented.
 */
import { DEFAULT_PURITY, GOLD_PRICE_CHART_RANGES, METAL_PURITIES, type GoldPriceHistoryPoint, type Metal, type MetalPurity, purityLabel, PRICE_CHART_RANGE_LABELS, type PriceChartPoint, priceChartWindow, today } from '@pfm/shared';
import { LineChart } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Card, CardHeader } from '../../components/ui/Card';
import { segment, segmented } from '../../components/ui/Filters';
import { EmptyState, ErrorState, SkeletonChart } from '../../components/ui/States';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { PriceLineChart } from '../investments/price-chart';
import { PercentPill, formatPrice } from '../investments/ui';
import { useGoldPriceHistory } from './hooks';
import { t } from '@pfm/shared';

type Side = 'buy' | 'sell';
type GoldRange = (typeof GOLD_PRICE_CHART_RANGES)[number];
const SIDE_LABELS: Record<Side, string> = { buy: t('سعر الشراء'), sell: t('سعر البيع') };
const UNIT = t('ج.م/جم');

/** The chart's series: one karat, one side (buy or sell), one point per recorded day. */
export function goldChartPoints(points: readonly GoldPriceHistoryPoint[], side: Side): PriceChartPoint[] {
  return points.map((p) => ({ date: p.date, price: side === 'buy' ? p.buyPricePerGram : p.sellPricePerGram, source: 'manual', dataType: 'manual', provider: null }));
}

const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${formatPrice(String(Math.abs(v)))}`;

export function GoldPriceHistoryPanel({ metal = 'gold' }: { metal?: Metal }) {
  const [karat, setKarat] = useState<MetalPurity>(DEFAULT_PURITY[metal]);
  const [side, setSide] = useState<Side>('buy');
  const [picked, setPicked] = useState<GoldRange | null>(null);
  const q = useGoldPriceHistory(metal, karat);
  const silver = metal === 'silver';
  // Gold from 24K down; silver from 999 down.
  const purities = silver ? METAL_PURITIES.silver : METAL_PURITIES.gold.slice().reverse();
  const label = (k: number) => purityLabel(metal, k);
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
            {change === 0 ? t('بدون تغيير') : `${signed(change)} ${UNIT}`}
          </span>
        )}
        {day && <span className="block">{t('حُفظ {0}', [formatTimestamp(day.savedAt)])}</span>}
        {day && day.updates.length > 1 && <span className="block">{t('{0} تحديثات في هذا اليوم', [day.updates.length])}</span>}
      </>
    );
  };

  return (
    <Card>
      <CardHeader
        title={silver ? t('تاريخ سعر الفضة') : t('تاريخ سعر الذهب')}
        subtitle={silver ? t('بالجنيه المصري للجرام ({0}) · الأسعار التي سجلتها في «سعر الفضة اليوم» لكل عيار على حدة', [UNIT]) : t('بالجنيه المصري للجرام ({0}) · الأسعار التي سجلتها في «سعر الذهب اليوم» لكل عيار على حدة', [UNIT])}
        icon={<LineChart className="size-4" />}
      />
      <section aria-label={silver ? t('رسم سعر الفضة') : t('رسم سعر الذهب')} className="flex flex-col gap-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <div className={cn(segmented, 'w-fit max-w-full flex-wrap')} role="radiogroup" aria-label={t('العيار')}>
            {purities.map((k) => (
              <button key={k} type="button" role="radio" aria-checked={karat === k} onClick={() => setKarat(k)} className={cn(segment(karat === k), 'whitespace-nowrap')}>
                {label(k)}
                {q.data && !q.data.daysByKarat[k] && <span className="ms-1 text-[10px] opacity-60">{t('(لا يوجد)')}</span>}
              </button>
            ))}
          </div>
          <div className={cn(segmented, 'w-fit')} role="radiogroup" aria-label={t('السعر')}>
            {(['buy', 'sell'] as const).map((s) => (
              <button key={s} type="button" role="radio" aria-checked={side === s} onClick={() => setSide(s)} className={cn(segment(side === s), 'whitespace-nowrap')}>
                {SIDE_LABELS[s]}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className={cn(segmented, 'w-fit flex-wrap')} role="radiogroup" aria-label={t('الفترة')}>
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
          <SkeletonChart variant="line" title={false} card={false} height="h-64" />
        ) : q.isError ? (
          <ErrorState message={q.error instanceof ApiError ? q.error.message : silver ? t('تعذر تحميل أسعار الفضة') : t('تعذر تحميل أسعار الذهب')} onRetry={() => q.refetch()} />
        ) : series.length === 0 ? (
          <EmptyState
            compact
            icon={<LineChart />}
            title={t('لا توجد أسعار مسجلة لـ {0}', [label(karat)])}
            description={
              silver
                ? t('سجّل سعر هذا العيار من «سعر الفضة اليوم» في تاريخين مختلفين على الأقل ليظهر الرسم. لا يعرض التطبيق أسعاراً لم تُسجَّل.')
                : t('سجّل سعر هذا العيار من «سعر الذهب اليوم» في تاريخين مختلفين على الأقل ليظهر الرسم. لا يعرض التطبيق أسعاراً لم تُسجَّل.')
            }
          />
        ) : !w.available ? (
          <EmptyState
            compact
            icon={<LineChart />}
            title={t('لا يوجد سعران مسجلان في هذه الفترة')}
            description={
              series.length === 1
                ? t('سعر واحد فقط مسجل لـ {0} ({1} {2} بتاريخ {3}). يظهر الرسم بعد تسجيل سعر في تاريخ آخر.', [label(karat), formatPrice(series[0]!.price), UNIT, formatShortDate(series[0]!.date)])
                : t('اختر فترة أطول، أو سجّل أسعاراً أحدث.')
            }
          />
        ) : (
          <PriceLineChart key={`${metal}-${karat}-${side}-${range}`} window={w} unit={UNIT} legend={t('{0} — {1}', [SIDE_LABELS[side], label(karat)])} describe={describe} subject={t('{0} لـ {1}', [SIDE_LABELS[side], label(karat)])} />
        )}

        <p className="text-xs leading-5 text-slate-500">
          {t('أسعار يدوية أدخلتها بنفسك — ليست بيانات سوق آلية. نقطة واحدة لكل يوم (آخر سعر حفظته فيه، وهو المستخدم في صفحة الذهب والفضة).')}
          {w.available && t(' التغير من {0} إلى {1}.', [formatShortDate(w.baseline.date), formatShortDate(w.last.date)])}
        </p>
      </section>
    </Card>
  );
}
