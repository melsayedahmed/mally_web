/**
 * Income vs Expenses vs Net for the 12 months of a year.
 * Form: grouped bars for the two magnitudes (income, expenses) on one axis,
 * with net as a line + markers on the same axis (one scale, never dual-axis);
 * the zero baseline is drawn so a negative net month falls visibly below it.
 * Colours are the validated chart tokens; identity is never colour-alone
 * (legend + bar vs line shape). RTL: January is on the right.
 */
import { formatCompact } from '@pfm/shared';
import type { AnnualReportMonth } from '@pfm/shared';
import { useLayoutEffect, useRef, useState } from 'react';
import { MoneyText } from '../../components/ui/Card';
import { PrivacyBlur } from '../../components/ui/PrivateChart';
import { cn } from '../../lib/cn';
import { useFormatMoney } from '../../lib/currency';
import { MASK, amountsHidden, usePrivacy } from '../../lib/privacy';
import { t as tl } from '@pfm/shared';

const HEIGHT = 280;
const M = { top: 16, bottom: 28, left: 8, right: 64 };


/** Geometry only — exact money values are always displayed from the strings. */
const n = (v: string) => Number(v);

function niceTicks(min: number, max: number, count = 4): number[] {
  if (min === max) return [0];
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((s) => s >= raw) ?? raw;
  const ticks: number[] = [];
  for (let t = Math.floor(min / step) * step; t <= max + step * 1e-9; t += step) ticks.push(Number(t.toFixed(10)));
  if (ticks[ticks.length - 1]! < max) ticks.push(ticks[ticks.length - 1]! + step);
  return ticks;
}

/** Bar with 4px rounded data-end (top), anchored on the baseline. */
function barPath(x: number, w: number, y0: number, y1: number) {
  const h = y0 - y1;
  if (h <= 0) return '';
  const r = Math.min(4, w / 2, h);
  return `M${x},${y0} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + w - r} Q${x + w},${y1} ${x + w},${y1 + r} V${y0} Z`;
}

export function AnnualChartLegend() {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
      <li className="flex items-center gap-1.5">
        <span className="size-2.5 rounded-[3px] bg-[var(--color-chart-income)]" aria-hidden />{' '}{tl('الدخل')}
      </li>
      <li className="flex items-center gap-1.5">
        <span className="size-2.5 rounded-[3px] bg-[var(--color-chart-expense)]" aria-hidden />{' '}{tl('المصروفات')}
      </li>
      <li className="flex items-center gap-1.5">
        <svg width="18" height="10" aria-hidden>
          <line x1="0" y1="5" x2="18" y2="5" stroke="var(--color-chart-net)" strokeWidth="2" />
          <circle cx="9" cy="5" r="3.5" fill="var(--color-chart-net)" />
        </svg>
        {tl('الصافي')}
      </li>
    </ul>
  );
}

/** In privacy mode the bars and their scale (the amounts) are drawn blurred and inert. */
export function AnnualChart({ months }: { months: AnnualReportMonth[] }) {
  const hidden = usePrivacy();
  return (
    <PrivacyBlur active={hidden}>
      <AnnualChartPlot months={months} />
    </PrivacyBlur>
  );
}

function AnnualChartPlot({ months }: { months: AnnualReportMonth[] }) {
  const formatMoney = useFormatMoney();
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [active, setActive] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Never wider than its card: a 320px phone leaves ~262px here.
    const update = () => setWidth(Math.max(240, el.clientWidth));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const values = months.flatMap((m) => [n(m.totalIncome), n(m.totalExpenses), n(m.net)]);
  const ticks = niceTicks(Math.min(0, ...values), Math.max(0, ...values));
  const yMin = ticks[0]!;
  const yMax = ticks[ticks.length - 1]!;
  const plotW = width - M.left - M.right;
  const plotH = HEIGHT - M.top - M.bottom;
  const y = (v: number) => M.top + ((yMax - v) / (yMax - yMin || 1)) * plotH;
  const col = plotW / 12;
  // Narrow phones: every other month label so they never touch (bars, hover and focus stay per month).
  const sparse = col < 24;
  // RTL: month 1 on the right.
  const cx = (i: number) => M.left + plotW - (i + 0.5) * col;
  const barW = Math.max(3, Math.min(18, (col - 10) / 2));
  const zero = y(0);
  const netPoints = months.map((m, i) => `${cx(i)},${y(n(m.net))}`).join(' ');
  const activeMonth = active === null ? null : months[active];

  return (
    <div ref={ref} className="relative" onMouseLeave={() => setActive(null)}>
      <svg width={width} height={HEIGHT} role="img" aria-label={tl('رسم الدخل والمصروفات والصافي لكل شهر')} className="block overflow-visible">
        {/* Recessive grid + y labels (right side, RTL) */}
        {ticks.map((t) => (
          <g key={t}>
            <line x1={M.left} x2={M.left + plotW} y1={y(t)} y2={y(t)} className="stroke-slate-100 dark:stroke-slate-800" strokeDasharray={t === 0 ? undefined : '3 3'} />
            <text x={M.left + plotW + 8} y={y(t)} dy="0.32em" className="fill-slate-400 text-[11px]" textAnchor="start" direction="ltr">
              {amountsHidden() ? MASK : formatCompact(t)}
            </text>
          </g>
        ))}

        {months.map((m, i) => {
          const center = cx(i);
          const dim = active !== null && active !== i;
          return (
            <g key={m.month} className={cn('transition-opacity', dim && 'opacity-40')}>
              {/* Income on the right of the pair (reading order in RTL), 2px gap. */}
              <path d={barPath(center + 1, barW, zero, y(n(m.totalIncome)))} fill="var(--color-chart-income)" />
              <path d={barPath(center - 1 - barW, barW, zero, y(n(m.totalExpenses)))} fill="var(--color-chart-expense)" />
              <text x={center} y={HEIGHT - 8} textAnchor="middle" className={cn('text-[11px]', active === i ? 'fill-slate-700 dark:fill-slate-200' : 'fill-slate-400')}>
                {sparse && i % 2 ? '' : width < 560 ? m.label.slice(0, 3) : m.label}
              </text>
            </g>
          );
        })}

        {/* Zero baseline above the bars so negative net reads against it. */}
        <line x1={M.left} x2={M.left + plotW} y1={zero} y2={zero} className="stroke-slate-300 dark:stroke-slate-600" />

        <polyline points={netPoints} fill="none" stroke="var(--color-chart-net)" strokeWidth="2" strokeLinejoin="round" />
        {months.map((m, i) => (
          <circle
            key={m.month}
            cx={cx(i)}
            cy={y(n(m.net))}
            r={active === i ? 5.5 : 4}
            fill="var(--color-chart-net)"
            className="stroke-white dark:stroke-slate-900"
            strokeWidth="2"
          />
        ))}
        {/* Direct label on the last point of the line. */}
        {/* Placed above the last marker so it never sits on the zero axis line. */}
        <text x={Math.max(cx(11), M.left + 22)} y={y(n(months[11]!.net)) - 10} textAnchor="middle" className="fill-slate-500 text-[11px] dark:fill-slate-400">
          {tl('الصافي')}
        </text>

        {/* Hit targets: whole column, bigger than any mark; keyboard focusable. */}
        {months.map((m, i) => (
          <rect
            key={m.month}
            x={cx(i) - col / 2}
            y={M.top}
            width={col}
            height={plotH}
            fill="transparent"
            tabIndex={0}
            className="cursor-default outline-none focus-visible:stroke-brand-500"
            onMouseEnter={() => setActive(i)}
            onFocus={() => setActive(i)}
            onBlur={() => setActive(null)}
            aria-label={tl('{0}: دخل {1}، مصروفات {2}، صافي {3}', [m.label, formatMoney(m.totalIncome), formatMoney(m.totalExpenses), formatMoney(m.net)])}
          />
        ))}
      </svg>

      {activeMonth && active !== null && (
        <div
          role="tooltip"
          className={cn(
            'pointer-events-none absolute top-0 z-10 w-max rounded-lg bg-slate-900 px-3 py-2 text-xs text-white shadow-pop dark:bg-slate-700',
            active < 2 ? 'translate-x-0' : active > 9 ? 'translate-x-full' : 'translate-x-1/2',
          )}
          style={{ right: width - cx(active) }}
        >
          <p className="font-semibold">{activeMonth.label}</p>
          <dl className="mt-1 grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5">
            <dt className="flex items-center gap-1.5 text-slate-300">
              <span className="size-2 rounded-[2px] bg-[var(--color-chart-income)]" aria-hidden />{' '}{tl('الدخل')}
            </dt>
            <dd className="text-end">
              <MoneyText value={activeMonth.totalIncome} />
            </dd>
            <dt className="flex items-center gap-1.5 text-slate-300">
              <span className="size-2 rounded-[2px] bg-[var(--color-chart-expense)]" aria-hidden />{' '}{tl('المصروفات')}
            </dt>
            <dd className="text-end">
              <MoneyText value={activeMonth.totalExpenses} />
            </dd>
            <dt className="flex items-center gap-1.5 text-slate-300">
              <span className="size-2 rounded-full bg-[var(--color-chart-net)]" aria-hidden />{' '}{tl('الصافي')}
            </dt>
            <dd className="text-end font-semibold">
              <MoneyText value={activeMonth.net} />
            </dd>
          </dl>
        </div>
      )}
    </div>
  );
}
