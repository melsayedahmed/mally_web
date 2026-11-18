/**
 * One stock's price chart: the recorded prices of the source that values it
 * (manual entries or a licensed provider's closes), on a time-proportional
 * axis (RTL: newest on the left), with the user's average cost as a dashed
 * reference line and their recorded trades as markers. Nothing is drawn
 * between recorded prices beyond a straight line, nothing is invented, and
 * the one-day range stays unavailable without intraday data.
 */
import { PRICE_CHART_RANGES, PRICE_CHART_RANGE_LABELS, type PriceChartPoint, type PriceChartRange, QUOTE_DATA_TYPE_LABELS, priceChartWindow, today, windowStartsLate } from '@pfm/shared';
import { LineChart } from 'lucide-react';
import { type PointerEvent, type ReactNode, useMemo, useState } from 'react';
import { segment, segmented } from '../../components/ui/Filters';
import { EmptyState, ErrorState, SkeletonChart } from '../../components/ui/States';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatDate, formatMonthYear, formatShortDate } from '../../lib/format';
import { usePriceHistory } from './hooks';
import { PrivacyBlur } from '../../components/ui/PrivateChart';
import { usePrivacy } from '../../lib/privacy';
import { PercentPill, formatIndexPoints, formatPrice, formatQty, niceTicks, useWidth } from './ui';
import { t as tl } from '@pfm/shared';

const LINE = 'var(--color-chart-income)';
const COST = 'var(--color-chart-expense)';
const M = { top: 12, bottom: 24, left: 8, right: 52 };
const DAY = 86_400_000;
const t = (date: string) => Date.parse(`${date}T00:00:00Z`);

const sourceLabel = (p: PriceChartPoint) => (p.source === 'manual' ? tl('سعر يدوي أدخلته') : `${QUOTE_DATA_TYPE_LABELS[p.dataType]}${p.provider ? ` · ${p.provider.toUpperCase()}` : ''}`);

export function PriceChartPanel({ assetId }: { assetId: number }) {
  const q = usePriceHistory(assetId);
  const now = today();
  const windows = useMemo(() => {
    const pts = q.data?.points ?? [];
    return Object.fromEntries(PRICE_CHART_RANGES.map((r) => [r, priceChartWindow(pts, r, now)])) as Record<PriceChartRange, ReturnType<typeof priceChartWindow>>;
  }, [q.data, now]);
  const firstAvailable = (['3m', '6m', '1y', '1m', '1w'] as const).find((r) => windows[r].available) ?? '3m';
  const [picked, setPicked] = useState<PriceChartRange | null>(null);
  const range = picked ?? firstAvailable;

  if (q.isPending) return <SkeletonChart variant="line" title={false} card={false} height="h-64" />;
  if (q.isError) return <ErrorState message={q.error instanceof ApiError ? q.error.message : tl('تعذر تحميل الأسعار')} onRetry={() => q.refetch()} />;
  const h = q.data;
  const w = windows[range];
  const provider = h.valuedBy === 'provider';

  return (
    <section aria-label={tl('رسم سعر السهم')} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className={cn(segmented, 'w-fit flex-wrap')} role="radiogroup" aria-label={tl('الفترة')}>
          {PRICE_CHART_RANGES.map((r) => (
            <button
              key={r}
              type="button"
              role="radio"
              aria-checked={range === r}
              disabled={r === '1d'}
              title={r === '1d' ? tl('يتطلب أسعاراً لحظية من مزود مرخص — الأسعار المسجلة يومية') : undefined}
              onClick={() => setPicked(r)}
              className={cn(segment(range === r), 'whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-40')}
            >
              {PRICE_CHART_RANGE_LABELS[r]}
            </button>
          ))}
        </div>
        {w.available && (
          <p className="flex items-center gap-2 text-sm font-semibold" aria-live="polite">
            <span className={cn('num', Number(w.change) > 0 ? 'text-emerald-700 dark:text-emerald-400' : Number(w.change) < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500')} dir="ltr">
              {tl('{0}{1} ج.م', [Number(w.change) > 0 ? '+' : Number(w.change) < 0 ? '−' : '', formatPrice(String(Math.abs(Number(w.change))))])}
            </span>
            <PercentPill percent={w.changePercent} />
          </p>
        )}
      </div>

      {h.points.length === 0 ? (
        <EmptyState compact icon={<LineChart />} title={tl('لا توجد أسعار مسجلة لهذا السهم')} description={tl('سجّل سعر السهم من «تحديث السعر» في تاريخين مختلفين على الأقل ليظهر الرسم. لا يعرض التطبيق أسعاراً تاريخية لم تُسجَّل.')} />
      ) : !w.available ? (
        <EmptyState
          compact
          icon={<LineChart />}
          title={w.reason === 'intraday_required' ? tl('رسم اليوم الواحد غير متاح') : tl('لا يوجد سعران مسجلان في هذه الفترة')}
          description={
            w.reason === 'intraday_required'
              ? tl('يتطلب أسعاراً لحظية من مزود مرخص؛ الأسعار المسجلة يومية.')
              : h.points.length === 1
                ? tl('سعر واحد فقط مسجل ({0} ج.م بتاريخ {1}). يظهر الرسم بعد تسجيل سعر في تاريخ آخر.', [formatPrice(h.points[0]!.price), formatShortDate(h.points[0]!.date)])
                : tl('اختر فترة أطول، أو سجّل أسعاراً أحدث.')
          }
        />
      ) : (
        <>
          <StartsLateNote window={w} what={tl('الأسعار المسجلة')} />
          <PriceLineChart window={w} averageCost={h.averageCost} trades={h.trades} />
        </>
      )}

      <p className="text-xs leading-5 text-slate-500">
        {provider ? tl('أسعار {0} من {1} — ليست لحظية.', [QUOTE_DATA_TYPE_LABELS[h.points[0]?.dataType ?? 'end_of_day'], h.market.providerName ?? tl('المزود')]) : tl('أسعار يدوية أدخلتها بنفسك — ليست بيانات سوق آلية.')}
        {w.available && tl(' التغير من {0} إلى {1}.', [formatDate(w.baseline.date), formatDate(w.last.date)])}
        {h.reference.length > 0 && tl(' توجد أيضاً {0} {1} لا تُستخدم في تقييم السهم.', [h.reference.length, provider ? tl('أسعار يدوية') : tl('أسعار من المزود')])}
      </p>
    </section>
  );
}

export type PriceChartShownWindow = Extract<ReturnType<typeof priceChartWindow>, { available: true }>;

/**
 * When the recorded data starts after the chosen period does (a five-year
 * period with three years of prices), say so: the chart shows what exists and
 * its change is measured from the first recorded value, never an invented one.
 */
export function StartsLateNote({ window: w, what }: { window: ReturnType<typeof priceChartWindow>; what: string }) {
  if (!windowStartsLate(w) || !w.available) return null;
  return (
    <p role="note" className="rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
      {tl('{0} تبدأ من {1} فقط، فالمعروض أقصر من الفترة المختارة والتغير محسوب من أول قيمة مسجلة. لا تُكمَل الأيام السابقة بقيم غير مسجلة.', [what, formatDate(w.baseline.date)])}
    </p>
  );
}

/**
 * The price line chart (also used by the gold price history). The optional
 * props let another price series reuse it as is: its unit, legend, what the
 * tooltip and the table say about a point, and the chart's accessible name.
 */
/** A price line; in privacy mode a money chart (sensitive) is drawn blurred and inert. */
export function PriceLineChart(props: Parameters<typeof PriceLineChartPlot>[0]) {
  const hidden = usePrivacy();
  return (
    <PrivacyBlur active={hidden && props.sensitive !== false}>
      <PriceLineChartPlot {...props} />
    </PrivacyBlur>
  );
}

function PriceLineChartPlot({
  window: w,
  averageCost = null,
  trades = [],
  height = 220,
  unit = tl('ج.م'),
  legend,
  describe = sourceLabel,
  subject = tl('سعر السهم'),
  valueLabel = tl('السعر'),
  sensitive = true,
}: {
  window: PriceChartShownWindow;
  averageCost?: string | null;
  trades?: { id: number; date: string; type: 'buy' | 'sell'; quantity: string; unitPrice: string }[];
  height?: number;
  unit?: string;
  /** Legend text of the line (default: manual price / provider close). */
  legend?: string;
  /** What the tooltip and the table say about a point (default: its source). */
  describe?: (p: PriceChartPoint, index: number) => ReactNode;
  subject?: string;
  /** What the value is called in the table and the hint (default: السعر). */
  valueLabel?: string;
  /** Money (a share or gold price: hidden in privacy mode). False for index points. */
  sensitive?: boolean;
}) {
  const fmt = sensitive ? formatPrice : formatIndexPoints;
  const [ref, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const points = w.points;
  const shownTrades = trades.filter((x) => x.date >= points[0]!.date);
  const values = [...points.map((p) => Number(p.price)), ...shownTrades.map((x) => Number(x.unitPrice)), ...(averageCost ? [Number(averageCost)] : [])];
  const ticks = niceTicks(Math.min(...values), Math.max(...values));
  const yMin = ticks[0]!;
  const yMax = ticks[ticks.length - 1]!;
  const plotW = width - M.left - M.right;
  const plotH = height - M.top - M.bottom;
  const t0 = t(points[0]!.date);
  const t1 = Math.max(t(today()), t(points[points.length - 1]!.date), t0 + DAY);
  // RTL: time runs right → left (oldest on the right).
  const x = (date: string) => M.left + plotW - ((t(date) - t0) / (t1 - t0)) * plotW;
  const y = (v: number) => M.top + ((yMax - v) / (yMax - yMin || 1)) * plotH;
  const line = points.map((p) => `${x(p.date)},${y(Number(p.price))}`).join(' ');
  const labelEvery = Math.ceil(points.length / Math.max(1, Math.floor(plotW / 80)));
  const markers = points.length <= 60;
  // Over more than a year a day and month alone repeat: the axis shows month and year instead.
  const axisLabel = (t1 - t0) / DAY > 400 ? formatMonthYear : formatShortDate;

  const pick = (e: PointerEvent<SVGRectElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - box.left + M.left;
    let best = 0;
    points.forEach((p, i) => {
      if (Math.abs(x(p.date) - px) < Math.abs(x(points[best]!.date) - px)) best = i;
    });
    setActive(best);
  };
  const a = active !== null ? points[active] : null;
  const tradesThatDay = a ? shownTrades.filter((x) => x.date === a.date) : [];

  return (
    <div>
      <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300" aria-label={tl('مفتاح الرسم')}>
        <li className="flex items-center gap-1.5">
          <svg width="22" height="10" aria-hidden>
            <line x1="0" x2="22" y1="5" y2="5" stroke={LINE} strokeWidth="2" />
            <circle cx="11" cy="5" r="3.5" stroke={LINE} strokeWidth="2" fill={points.some((p) => p.source === 'manual') ? undefined : LINE} className={points.some((p) => p.source === 'manual') ? 'fill-white dark:fill-slate-900' : undefined} />
          </svg>
          {legend ?? (points.some((p) => p.source === 'provider') ? tl('سعر الإغلاق (المزود)') : tl('سعر يدوي'))}
        </li>
        {averageCost && (
          <li className="flex items-center gap-1.5">
            <svg width="22" height="6" aria-hidden>
              <line x1="0" x2="22" y1="3" y2="3" stroke={COST} strokeWidth="2" strokeDasharray="4 3" />
            </svg>
            {tl('متوسط تكلفتك')}{' '}<span className="num">{fmt(averageCost)}</span>
          </li>
        )}
        {shownTrades.length > 0 && (
          <li className="flex items-center gap-1.5">
            <svg width="12" height="12" aria-hidden className="text-slate-700 dark:text-slate-200">
              <path d="M6 1 L11 10 L1 10 Z" fill="currentColor" />
            </svg>
            {tl('صفقاتك المسجلة')}
          </li>
        )}
      </ul>
      <div ref={ref} className="relative touch-pan-y" onMouseLeave={() => setActive(null)}>
        <svg width={width} height={height} role="img" aria-label={tl('{0} من {1} إلى {2}', [subject, formatDate(points[0]!.date), formatDate(points[points.length - 1]!.date)])} className="block overflow-visible">
          {ticks.map((v) => (
            <g key={v}>
              <line x1={M.left} x2={M.left + plotW} y1={y(v)} y2={y(v)} className="stroke-slate-100 dark:stroke-slate-800" strokeDasharray="3 3" />
              <text x={M.left + plotW + 8} y={y(v)} dy="0.32em" className="fill-slate-400 text-[11px]" textAnchor="start" direction="ltr">
                {fmt(String(v))}
              </text>
            </g>
          ))}
          {averageCost && <line x1={M.left} x2={M.left + plotW} y1={y(Number(averageCost))} y2={y(Number(averageCost))} stroke={COST} strokeWidth="1.5" strokeDasharray="5 4" />}
          <polyline points={line} fill="none" stroke={LINE} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          {points.map((p, i) =>
            markers || active === i || i === points.length - 1 ? (
              <circle
                key={p.date}
                cx={x(p.date)}
                cy={y(Number(p.price))}
                r={active === i ? 5.5 : 4}
                stroke={LINE}
                strokeWidth="2"
                // Manual prices are hollow, provider quotes solid: the source is visible, not only in the legend.
                className={p.source === 'manual' ? 'fill-white dark:fill-slate-900' : undefined}
                fill={p.source === 'manual' ? undefined : LINE}
              />
            ) : null,
          )}
          {shownTrades.map((tr) => {
            const cx = x(tr.date);
            const cy = y(Number(tr.unitPrice));
            return (
              <path
                key={tr.id}
                d={tr.type === 'buy' ? `M${cx} ${cy - 6} L${cx + 5} ${cy + 3} L${cx - 5} ${cy + 3} Z` : `M${cx} ${cy + 6} L${cx + 5} ${cy - 3} L${cx - 5} ${cy - 3} Z`}
                className="fill-slate-700 stroke-white dark:fill-slate-200 dark:stroke-slate-900"
                strokeWidth="1.5"
              />
            );
          })}
          {points.map((p, i) =>
            (i % labelEvery === 0 && Math.abs(x(p.date) - x(points[points.length - 1]!.date)) > 72) || i === points.length - 1 ? (
              <text key={`l${p.date}`} x={x(p.date)} y={height - 6} textAnchor={i === points.length - 1 ? 'end' : i === 0 ? 'start' : 'middle'} className="fill-slate-400 text-[11px]">
                {axisLabel(p.date)}
              </text>
            ) : null,
          )}
          {a && <line x1={x(a.date)} x2={x(a.date)} y1={M.top} y2={M.top + plotH} className="stroke-slate-300 dark:stroke-slate-600" />}
          <rect
            x={M.left}
            y={M.top}
            width={plotW}
            height={plotH}
            fill="transparent"
            tabIndex={0}
            aria-label={tl('مرّر أو المس لعرض {0} والتاريخ؛ الأسهم لتغيير النقطة', [valueLabel])}
            className="cursor-crosshair outline-none"
            onPointerMove={pick}
            onPointerDown={pick}
            onFocus={() => setActive(points.length - 1)}
            onBlur={() => setActive(null)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') setActive((i) => Math.min(points.length - 1, (i ?? points.length - 1) + 1));
              if (e.key === 'ArrowRight') setActive((i) => Math.max(0, (i ?? 0) - 1));
            }}
          />
        </svg>
        {a && (
          <div
            role="tooltip"
            className={cn(
              'pointer-events-none absolute top-0 z-10 w-max max-w-56 rounded-lg bg-slate-900 px-3 py-2 text-xs text-white shadow-pop dark:bg-slate-700',
              // Its right edge sits on the point: near the left edge it opens rightwards, near the right edge leftwards.
              x(a.date) < 130 ? 'translate-x-full' : x(a.date) > width - 130 ? 'translate-x-0' : 'translate-x-1/2',
            )}
            style={{ right: width - x(a.date) }}
          >
            <p className="font-semibold">{formatDate(a.date)}</p>
            <p className="num mt-0.5 text-sm font-bold">
              {fmt(a.price)} {unit}
            </p>
            <div className="opacity-80">{describe(a, active!)}</div>
            {tradesThatDay.map((tr) => (
              <p key={tr.id} className="mt-0.5">
                {tr.type === 'buy' ? tl('شراء') : tl('بيع')} <span className="num">{formatQty(tr.quantity)}</span> × <span className="num">{fmt(tr.unitPrice)}</span>
              </p>
            ))}
          </div>
        )}
      </div>
      <details className="mt-2 text-xs text-slate-500">
        <summary className="cursor-pointer select-none">
          {valueLabel === 'السعر' ? tl('عرض الأسعار كجدول') : tl('عرض القيم كجدول')} ({points.length})
        </summary>
        <table className="mt-2 w-full text-start">
          <thead>
            <tr className="text-slate-400">
              <th className="py-1 text-start font-medium">{tl('التاريخ')}</th>
              <th className="py-1 text-end font-medium">
                {valueLabel} ({unit})
              </th>
              <th className="py-1 text-end font-medium">{tl('المصدر')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {points.map((p, i) => (
              <tr key={p.date}>
                <td className="py-1">{formatDate(p.date)}</td>
                <td className="num [direction:rtl] py-1 text-end font-semibold text-slate-700 dark:text-slate-200">{fmt(p.price)}</td>
                <td className="py-1 text-end">{describe(p, i)}</td>
              </tr>
            )).reverse()}
          </tbody>
        </table>
      </details>
    </div>
  );
}
