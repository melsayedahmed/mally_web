/**
 * Charts of the EGX upgrade, drawn in SVG like the rest of the stock section (no chart library): several lines over
 * one time axis (raw vs adjusted prices, a portfolio against its benchmarks, relative strength), with event markers.
 * Time runs with the reading direction: right → left in Arabic, left → right in English. Only recorded points are
 * drawn — a gap stays a gap, nothing is interpolated.
 */
import { t } from '@pfm/shared';
import { type PointerEvent, type ReactNode, useState } from 'react';
import { usePrivacy } from '../../lib/privacy';
import { PrivacyBlur } from '../../components/ui/PrivateChart';
import { isRtl } from '../../lib/locale';
import { formatDate, formatShortDate } from '../../lib/format';
import { niceTicks, useWidth } from './ui';

export interface ChartSeries {
  key: string;
  label: string;
  color: string;
  /** One value per date of the chart (null = no value that day). */
  values: (number | null)[];
  dashed?: boolean;
  width?: number;
}
export interface ChartMarker {
  date: string;
  label: string;
  color?: string;
  shape?: 'up' | 'down' | 'dot' | 'line';
  /** Drawn at this value (a price), else at the top of the plot. */
  value?: number | null;
}

const M = { top: 12, bottom: 24, side: 8, axis: 54 };
const DAY = 86_400_000;
const time = (d: string) => Date.parse(`${d}T00:00:00Z`);

/** Usable colours that read in both themes (the stock section's palette). */
export const CHART_COLORS = ['#0f766e', '#2563eb', '#d97706', '#9333ea', '#dc2626', '#64748b'] as const;

export function MultiLineChart({
  dates,
  series,
  markers = [],
  height = 240,
  format = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: 2 }),
  label,
  sensitive = true,
  footer,
}: {
  dates: readonly string[];
  series: readonly ChartSeries[];
  markers?: readonly ChartMarker[];
  height?: number;
  format?: (v: number) => string;
  /** The chart's accessible name. */
  label: string;
  /** Money (hidden in privacy mode); false for percentages and index points. */
  sensitive?: boolean;
  footer?: ReactNode;
}) {
  const hidden = usePrivacy();
  return (
    <PrivacyBlur active={hidden && sensitive}>
      <Plot dates={dates} series={series} markers={markers} height={height} format={format} label={label} footer={footer} />
    </PrivacyBlur>
  );
}

function Plot({
  dates,
  series,
  markers,
  height,
  format,
  label,
  footer,
}: {
  dates: readonly string[];
  series: readonly ChartSeries[];
  markers: readonly ChartMarker[];
  height: number;
  format: (v: number) => string;
  label: string;
  footer?: ReactNode;
}) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const rtl = isRtl();
  const values = series.flatMap((s) => s.values.filter((v): v is number => v !== null && Number.isFinite(v)));
  if (!dates.length || !values.length) return <p className="py-8 text-center text-sm text-slate-500">{t('لا توجد بيانات كافية للرسم')}</p>;
  const ticks = niceTicks(Math.min(...values), Math.max(...values));
  const yMin = ticks[0]!;
  const yMax = ticks[ticks.length - 1]!;
  // The value axis sits on the trailing side: left in Arabic (time ends there), right in English.
  const left = rtl ? M.axis : M.side;
  const plotW = Math.max(40, width - M.side - M.axis);
  const plotH = height - M.top - M.bottom;
  const t0 = time(dates[0]!);
  const t1 = Math.max(time(dates[dates.length - 1]!), t0 + DAY);
  const frac = (d: string) => (time(d) - t0) / (t1 - t0);
  const x = (d: string) => (rtl ? left + plotW - frac(d) * plotW : left + frac(d) * plotW);
  const y = (v: number) => M.top + ((yMax - v) / (yMax - yMin || 1)) * plotH;
  const path = (s: ChartSeries) => {
    let d = '';
    let pen = false;
    s.values.forEach((v, i) => {
      if (v === null || !Number.isFinite(v)) {
        pen = false;
        return;
      }
      d += `${pen ? 'L' : 'M'}${x(dates[i]!).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  const labelEvery = Math.ceil(dates.length / Math.max(1, Math.floor(plotW / 84)));
  const pick = (e: PointerEvent<SVGRectElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - box.left + left;
    let best = 0;
    dates.forEach((d, i) => {
      if (Math.abs(x(d) - px) < Math.abs(x(dates[best]!) - px)) best = i;
    });
    setActive(best);
  };
  const a = active !== null ? dates[active]! : null;
  const markersThatDay = a ? markers.filter((m) => m.date === a) : [];
  return (
    <div>
      <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300" aria-label={t('مفتاح الرسم')}>
        {series.map((s) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <svg width="22" height="8" aria-hidden>
              <line x1="0" x2="22" y1="4" y2="4" stroke={s.color} strokeWidth="2.5" strokeDasharray={s.dashed ? '4 3' : undefined} />
            </svg>
            {s.label}
          </li>
        ))}
      </ul>
      <div ref={ref} className="relative touch-pan-y" onMouseLeave={() => setActive(null)}>
        <svg width={width} height={height} role="img" aria-label={t('{0} من {1} إلى {2}', [label, formatDate(dates[0]!), formatDate(dates[dates.length - 1]!)])} className="block overflow-visible">
          {ticks.map((v) => (
            <g key={v}>
              <line x1={left} x2={left + plotW} y1={y(v)} y2={y(v)} className="stroke-slate-100 dark:stroke-slate-800" strokeDasharray="3 3" />
              <text x={rtl ? left - 6 : left + plotW + 6} y={y(v)} dy="0.32em" className="fill-slate-400 text-[11px]" textAnchor={rtl ? 'end' : 'start'} direction="ltr">
                {format(v)}
              </text>
            </g>
          ))}
          {markers
            .filter((m) => m.shape === 'line')
            .map((m) => (
              <line key={`l-${m.date}-${m.label}`} x1={x(m.date)} x2={x(m.date)} y1={M.top} y2={M.top + plotH} stroke={m.color ?? '#94a3b8'} strokeDasharray="2 3" />
            ))}
          {series.map((s) => (
            <path key={s.key} d={path(s)} fill="none" stroke={s.color} strokeWidth={s.width ?? 2} strokeDasharray={s.dashed ? '5 4' : undefined} strokeLinejoin="round" strokeLinecap="round" />
          ))}
          {markers
            .filter((m) => m.shape !== 'line' && m.date >= dates[0]! && m.date <= dates[dates.length - 1]!)
            .map((m) => {
              const cx = x(m.date);
              const cy = m.value !== null && m.value !== undefined ? y(m.value) : M.top + 6;
              const c = m.color ?? '#334155';
              return m.shape === 'up' ? (
                <path key={`m-${m.date}-${m.label}`} d={`M${cx},${cy - 6} L${cx + 5},${cy + 3} L${cx - 5},${cy + 3} Z`} fill={c} />
              ) : m.shape === 'down' ? (
                <path key={`m-${m.date}-${m.label}`} d={`M${cx},${cy + 6} L${cx + 5},${cy - 3} L${cx - 5},${cy - 3} Z`} fill={c} />
              ) : (
                <circle key={`m-${m.date}-${m.label}`} cx={cx} cy={cy} r="4" fill={c} />
              );
            })}
          {dates.map((d, i) =>
            i % labelEvery === 0 ? (
              <text key={d} x={x(d)} y={height - 6} className="fill-slate-400 text-[11px]" textAnchor="middle">
                {formatShortDate(d)}
              </text>
            ) : null,
          )}
          {a && <line x1={x(a)} x2={x(a)} y1={M.top} y2={M.top + plotH} className="stroke-slate-300 dark:stroke-slate-600" />}
          <rect x={left} y={M.top} width={plotW} height={plotH} fill="transparent" onPointerMove={pick} onPointerDown={pick} />
        </svg>
        {a && active !== null && (
          <div
            className="pointer-events-none absolute top-0 z-10 min-w-40 rounded-lg bg-white/95 p-2 text-xs shadow-lg ring-1 ring-slate-200 dark:bg-slate-900/95 dark:ring-slate-700"
            style={{ [x(a) > width / 2 ? 'left' : 'right']: 8 }}
          >
            <p className="mb-1 font-semibold text-slate-800 dark:text-slate-100">{formatDate(a)}</p>
            {series.map((s) => (
              <p key={s.key} className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-1" style={{ color: s.color }}>
                  ● {s.label}
                </span>
                <span className="tabular-nums text-slate-700 dark:text-slate-200" dir="ltr">
                  {s.values[active] === null || s.values[active] === undefined ? '—' : format(s.values[active]!)}
                </span>
              </p>
            ))}
            {markersThatDay.map((m) => (
              <p key={m.label} className="mt-1 text-slate-600 dark:text-slate-300">
                {m.label}
              </p>
            ))}
          </div>
        )}
      </div>
      {footer}
    </div>
  );
}
