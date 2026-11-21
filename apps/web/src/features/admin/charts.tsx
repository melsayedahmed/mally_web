/**
 * Admin charts. Same conventions as the annual report chart: RTL time axis
 * (oldest on the right), one y-scale per chart, thin rounded bars anchored on
 * the baseline, recessive grid, hover/focus tooltip on every mark, a legend
 * whenever there is more than one series, validated colour tokens, and text
 * in text colours (never the series colour). Exact money values are shown
 * from the decimal strings; numbers are used for geometry only.
 */
import { formatCompact, formatCount, formatPercent } from '@pfm/shared';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { MoneyText } from '../../components/ui/Card';
import { cn } from '../../lib/cn';
import { t as tl } from '@pfm/shared';

const compact = { format: (v: number) => formatCompact(v) };
const integer = { format: (v: number) => formatCount(v) };

// Never wider than its card (a 320px phone leaves ~254px); labels thin themselves out.
function useWidth(min = 240) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setWidth(Math.max(min, el.clientWidth));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [min]);
  return [ref, width] as const;
}

function niceTicks(max: number, count = 4): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((s) => s >= raw) ?? raw;
  const ticks: number[] = [];
  for (let t = 0; t <= max + step * 1e-9; t += step) ticks.push(Number(t.toFixed(10)));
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

const M = { top: 14, bottom: 26, left: 6, right: 44 };

function Tooltip({ x, width, children }: { x: number; width: number; children: ReactNode }) {
  // Keep the box inside the chart near either edge.
  const side = x < 110 ? 'translate-x-0' : x > width - 110 ? 'translate-x-full' : 'translate-x-1/2';
  return (
    <div
      role="tooltip"
      className={cn('pointer-events-none absolute top-0 z-10 w-max rounded-lg bg-slate-900 px-3 py-2 text-xs text-white shadow-pop dark:bg-slate-700', side)}
      style={{ right: width - x }}
    >
      {children}
    </div>
  );
}

function Grid({ ticks, y, plotW, format = (t: number) => compact.format(t) }: { ticks: number[]; y: (v: number) => number; plotW: number; format?: (t: number) => string }) {
  return (
    <>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={M.left} x2={M.left + plotW} y1={y(t)} y2={y(t)} className="stroke-slate-100 dark:stroke-slate-800" strokeDasharray={t === 0 ? undefined : '3 3'} />
          <text x={M.left + plotW + 8} y={y(t)} dy="0.32em" className="fill-slate-400 text-[11px]" textAnchor="start" direction="ltr">
            {format(t)}
          </text>
        </g>
      ))}
    </>
  );
}

// ---------------------------------------------------------------- single-series bars (registrations)

export interface BarPoint {
  key: string;
  /** Axis label (short). */
  label: string;
  value: number;
  tooltip: ReactNode;
}

export function TimeBars({ points, height = 220, ariaLabel }: { points: BarPoint[]; height?: number; ariaLabel: string }) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const ticks = niceTicks(Math.max(...points.map((p) => p.value), 0));
  const yMax = ticks[ticks.length - 1]!;
  const plotW = width - M.left - M.right;
  const plotH = height - M.top - M.bottom;
  const y = (v: number) => M.top + ((yMax - v) / (yMax || 1)) * plotH;
  const col = plotW / Math.max(points.length, 1);
  const cx = (i: number) => M.left + plotW - (i + 0.5) * col;
  const barW = Math.max(3, Math.min(22, col - 6));
  // Thin the axis labels so they never collide.
  const every = Math.ceil(points.length / Math.max(1, Math.floor(plotW / 56)));

  return (
    <div ref={ref} className="relative" onMouseLeave={() => setActive(null)}>
      <svg width={width} height={height} role="img" aria-label={ariaLabel} className="block overflow-visible">
        <Grid ticks={ticks} y={y} plotW={plotW} format={(t) => integer.format(t)} />
        {points.map((p, i) => (
          <g key={p.key} className={cn('transition-opacity', active !== null && active !== i && 'opacity-40')}>
            <path d={barPath(cx(i) - barW / 2, barW, y(0), y(p.value))} className="fill-brand-500" />
            {i % every === 0 && (
              <text x={cx(i)} y={height - 8} textAnchor="middle" className={cn('text-[11px]', active === i ? 'fill-slate-700 dark:fill-slate-200' : 'fill-slate-400')}>
                {p.label}
              </text>
            )}
          </g>
        ))}
        <line x1={M.left} x2={M.left + plotW} y1={y(0)} y2={y(0)} className="stroke-slate-300 dark:stroke-slate-600" />
        {points.map((p, i) => (
          <rect
            key={p.key}
            x={cx(i) - col / 2}
            y={M.top}
            width={col}
            height={plotH}
            fill="transparent"
            tabIndex={0}
            className="outline-none"
            onMouseEnter={() => setActive(i)}
            onFocus={() => setActive(i)}
            onBlur={() => setActive(null)}
            aria-label={`${p.label}: ${integer.format(p.value)}`}
          />
        ))}
      </svg>
      {active !== null && points[active] && (
        <Tooltip x={cx(active)} width={width}>
          {points[active]!.tooltip}
        </Tooltip>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- grouped bars (records per month)

export interface Series {
  key: string;
  label: string;
  /** CSS colour (a validated token). */
  color: string;
}

export function SeriesLegend({ series }: { series: Series[] }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
      {series.map((s) => (
        <li key={s.key} className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-[3px]" style={{ background: s.color }} aria-hidden /> {s.label}
        </li>
      ))}
    </ul>
  );
}

export function GroupedBars({
  groups,
  series,
  height = 260,
  ariaLabel,
}: {
  groups: { key: string; label: string; values: Record<string, number> }[];
  series: Series[];
  height?: number;
  ariaLabel: string;
}) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const ticks = niceTicks(Math.max(0, ...groups.flatMap((g) => series.map((s) => g.values[s.key] ?? 0))));
  const yMax = ticks[ticks.length - 1]!;
  const plotW = width - M.left - M.right;
  const plotH = height - M.top - M.bottom;
  const y = (v: number) => M.top + ((yMax - v) / (yMax || 1)) * plotH;
  const col = plotW / Math.max(groups.length, 1);
  const cx = (i: number) => M.left + plotW - (i + 0.5) * col;
  const gap = 2;
  const barW = Math.max(2, Math.min(14, (col - 10 - gap * (series.length - 1)) / series.length));
  const groupW = barW * series.length + gap * (series.length - 1);
  // Thin the axis labels on narrow screens so they never collide.
  const every = Math.ceil(groups.length / Math.max(1, Math.floor(plotW / 48)));

  return (
    <div ref={ref} className="relative" onMouseLeave={() => setActive(null)}>
      <svg width={width} height={height} role="img" aria-label={ariaLabel} className="block overflow-visible">
        <Grid ticks={ticks} y={y} plotW={plotW} format={(t) => integer.format(t)} />
        {groups.map((g, i) => (
          <g key={g.key} className={cn('transition-opacity', active !== null && active !== i && 'opacity-40')}>
            {series.map((s, j) => {
              // First series on the right of the group (RTL reading order).
              const x = cx(i) + groupW / 2 - (j + 1) * barW - j * gap;
              return <path key={s.key} d={barPath(x, barW, y(0), y(g.values[s.key] ?? 0))} fill={s.color} />;
            })}
            {(i % every === 0 || active === i) && (
              <text x={cx(i)} y={height - 8} textAnchor="middle" className={cn('text-[11px]', active === i ? 'fill-slate-700 dark:fill-slate-200' : 'fill-slate-400')}>
                {g.label}
              </text>
            )}
          </g>
        ))}
        <line x1={M.left} x2={M.left + plotW} y1={y(0)} y2={y(0)} className="stroke-slate-300 dark:stroke-slate-600" />
        {groups.map((g, i) => (
          <rect
            key={g.key}
            x={cx(i) - col / 2}
            y={M.top}
            width={col}
            height={plotH}
            fill="transparent"
            tabIndex={0}
            className="outline-none"
            onMouseEnter={() => setActive(i)}
            onFocus={() => setActive(i)}
            onBlur={() => setActive(null)}
            aria-label={`${g.label}: ${series.map((s) => `${s.label} ${g.values[s.key] ?? 0}`).join(tl('، '))}`}
          />
        ))}
      </svg>
      {active !== null && groups[active] && (
        <Tooltip x={cx(active)} width={width}>
          <p className="font-semibold">{groups[active]!.label}</p>
          <dl className="mt-1 grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5">
            {series.map((s) => (
              <div key={s.key} className="contents">
                <dt className="flex items-center gap-1.5 text-slate-300">
                  <span className="size-2 rounded-[2px]" style={{ background: s.color }} aria-hidden /> {s.label}
                </dt>
                <dd className="num text-end">{integer.format(groups[active]!.values[s.key] ?? 0)}</dd>
              </div>
            ))}
          </dl>
        </Tooltip>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- line (tracked wealth over time)

export interface LinePoint {
  key: string;
  label: string;
  /** Exact decimal string (displayed); converted to a number for geometry only. */
  value: string;
}

export function WealthLine({ points, height = 240, ariaLabel }: { points: LinePoint[]; height?: number; ariaLabel: string }) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const values = points.map((p) => Number(p.value));
  const ticks = niceTicks(Math.max(0, ...values));
  const yMax = ticks[ticks.length - 1]!;
  const plotW = width - M.left - M.right;
  const plotH = height - M.top - M.bottom;
  const y = (v: number) => M.top + ((yMax - v) / (yMax || 1)) * plotH;
  const step = points.length > 1 ? plotW / (points.length - 1) : 0;
  // RTL: oldest on the right.
  const cx = (i: number) => (points.length > 1 ? M.left + plotW - i * step : M.left + plotW / 2);
  const line = points.map((p, i) => `${cx(i)},${y(Number(p.value))}`).join(' ');
  const area = points.length > 1 ? `M${cx(0)},${y(0)} L${line.replaceAll(' ', ' L')} L${cx(points.length - 1)},${y(0)} Z` : '';
  const every = Math.ceil(points.length / Math.max(1, Math.floor(plotW / 70)));

  return (
    <div ref={ref} className="relative" onMouseLeave={() => setActive(null)}>
      <svg width={width} height={height} role="img" aria-label={ariaLabel} className="block overflow-visible">
        <Grid ticks={ticks} y={y} plotW={plotW} />
        {area && <path d={area} className="fill-brand-500/10" />}
        {points.length > 1 && <polyline points={line} fill="none" className="stroke-brand-500" strokeWidth="2" strokeLinejoin="round" />}
        {points.map((p, i) => (
          <g key={p.key}>
            {(points.length <= 31 || active === i || i === points.length - 1) && (
              <circle cx={cx(i)} cy={y(Number(p.value))} r={active === i ? 5.5 : 4} className="fill-brand-500 stroke-white dark:stroke-slate-900" strokeWidth="2" />
            )}
            {i % every === 0 && (
              <text x={cx(i)} y={height - 8} textAnchor="middle" className="fill-slate-400 text-[11px]">
                {p.label}
              </text>
            )}
          </g>
        ))}
        {points.map((p, i) => (
          <rect
            key={p.key}
            x={cx(i) - Math.max(step, 24) / 2}
            y={M.top}
            width={Math.max(step, 24)}
            height={plotH}
            fill="transparent"
            tabIndex={0}
            className="outline-none"
            onMouseEnter={() => setActive(i)}
            onFocus={() => setActive(i)}
            onBlur={() => setActive(null)}
            aria-label={`${p.label}: ${p.value}`}
          />
        ))}
      </svg>
      {active !== null && points[active] && (
        <Tooltip x={cx(active)} width={width}>
          <p className="font-semibold">{points[active]!.label}</p>
          <p className="mt-0.5">
            <MoneyText value={points[active]!.value} />
          </p>
        </Tooltip>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- donut (asset breakdown)

export interface DonutSlice {
  key: string;
  label: string;
  value: string;
  color: string;
}

export function AssetDonut({ slices, centerLabel, centerValue }: { slices: DonutSlice[]; centerLabel: string; centerValue: ReactNode }) {
  const [active, setActive] = useState<string | null>(null);
  const values = slices.map((s) => Math.max(0, Number(s.value)));
  const total = values.reduce((a, b) => a + b, 0);
  const r = 42;
  const c = 2 * Math.PI * r;
  const gapLen = total > 0 && values.filter((v) => v > 0).length > 1 ? 1.2 : 0; // surface gap between segments
  let offset = 0;

  return (
    <div className="flex flex-col items-center gap-5 sm:flex-row sm:items-center">
      <div className="relative size-44 shrink-0">
        <svg viewBox="0 0 100 100" className="size-full -rotate-90" role="img" aria-label={tl('توزيع الأصول')}>
          <circle cx="50" cy="50" r={r} fill="none" strokeWidth="11" className="stroke-slate-100 dark:stroke-slate-800" />
          {total > 0 &&
            slices.map((s, i) => {
              const len = (values[i]! / total) * c;
              const seg = (
                <circle
                  key={s.key}
                  cx="50"
                  cy="50"
                  r={r}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={active === s.key ? 13 : 11}
                  strokeDasharray={`${Math.max(0, len - gapLen)} ${c}`}
                  strokeDashoffset={-offset}
                  className={cn('transition-[stroke-width,opacity]', active && active !== s.key && 'opacity-40')}
                  onMouseEnter={() => setActive(s.key)}
                  onMouseLeave={() => setActive(null)}
                />
              );
              offset += len;
              return values[i]! > 0 ? seg : null;
            })}
        </svg>
        <div className="absolute inset-0 grid place-items-center text-center">
          <div className="max-w-[7.5rem]">
            <p className="text-[11px] font-semibold text-slate-400">{centerLabel}</p>
            <div className="mt-0.5 text-sm font-extrabold text-slate-900 dark:text-white">{centerValue}</div>
          </div>
        </div>
      </div>
      <div className="w-full flex-1">
      <ul className="grid gap-1.5">
        {slices.map((s, i) => (
          <li
            key={s.key}
            className={cn('flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm transition-colors', active === s.key && 'bg-slate-100 dark:bg-slate-800/70')}
            onMouseEnter={() => setActive(s.key)}
            onMouseLeave={() => setActive(null)}
          >
            <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: s.color }} aria-hidden />
            <span className="flex-1 text-slate-600 dark:text-slate-300">{s.label}</span>
            <span className="num w-12 text-end text-xs font-semibold text-slate-500">{total > 0 ? formatPercent((values[i]! / total) * 100, { maximumFractionDigits: 1 }) : '—'}</span>
            <span className="text-end font-bold text-slate-900 dark:text-white">
              <MoneyText value={s.value} />
            </span>
          </li>
        ))}
      </ul>
      {slices.some((sl) => Number(sl.value) < 0) && (
        <p className="mt-2 px-2 text-xs leading-5 text-slate-500">{tl('الأرصدة السالبة لا تُرسم في الدائرة؛ النسب محسوبة من الأصول الموجبة فقط، والإجمالي يشملها.')}</p>
      )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- metric lines (status page history)

export interface MetricSeries {
  key: string;
  label: string;
  /** CSS colour (a validated token). */
  color: string;
  /** One value per time; null where nothing was read (drawn as a gap, never as zero). */
  values: (number | null)[];
}

/**
 * Lines over time for the status page (CPU, latency percentiles, requests…). The time axis follows the reading
 * direction: in Arabic the oldest point is on the right, in English on the left. A gap in the readings stays a
 * gap. Values are formatted by the caller (unit and precision).
 */
export function MetricLine({
  times,
  series,
  height = 200,
  ariaLabel,
  format,
  timeLabel,
  rtl = true,
}: {
  times: string[];
  series: MetricSeries[];
  height?: number;
  ariaLabel: string;
  format: (v: number) => string;
  timeLabel: (iso: string) => string;
  rtl?: boolean;
}) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const all = series.flatMap((s) => s.values.filter((v): v is number => v !== null && Number.isFinite(v)));
  const ticks = niceTicks(Math.max(0, ...all));
  const yMax = ticks[ticks.length - 1]!;
  const plotW = width - M.left - M.right;
  const plotH = height - M.top - M.bottom;
  const y = (v: number) => M.top + ((yMax - v) / (yMax || 1)) * plotH;
  const step = times.length > 1 ? plotW / (times.length - 1) : 0;
  // i = 0 is the oldest point: on the right in RTL, on the left in LTR.
  const cx = (i: number) => (times.length > 1 ? (rtl ? M.left + plotW - i * step : M.left + i * step) : M.left + plotW / 2);
  const every = Math.ceil(times.length / Math.max(1, Math.floor(plotW / 80)));
  // Each run of consecutive readings is its own polyline (a missing reading breaks the line).
  const runs = (values: (number | null)[]) => {
    const out: string[] = [];
    let cur: string[] = [];
    values.forEach((v, i) => {
      if (v === null || !Number.isFinite(v)) {
        if (cur.length) out.push(cur.join(' '));
        cur = [];
      } else cur.push(`${cx(i)},${y(v)}`);
    });
    if (cur.length) out.push(cur.join(' '));
    return out;
  };

  return (
    <div ref={ref} className="relative" onMouseLeave={() => setActive(null)}>
      <svg width={width} height={height} role="img" aria-label={ariaLabel} className="block overflow-visible">
        <Grid ticks={ticks} y={y} plotW={plotW} format={format} />
        {series.map((s) =>
          runs(s.values).map((pts, k) =>
            pts.includes(' ') ? (
              <polyline key={`${s.key}-${k}`} points={pts} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
            ) : (
              <circle key={`${s.key}-${k}`} cx={Number(pts.split(',')[0])} cy={Number(pts.split(',')[1])} r={2.5} fill={s.color} />
            ),
          ),
        )}
        {active !== null &&
          series.map((s) => {
            const v = s.values[active];
            return v === null || v === undefined ? null : <circle key={s.key} cx={cx(active)} cy={y(v)} r={4} fill={s.color} className="stroke-white dark:stroke-slate-900" strokeWidth="2" />;
          })}
        {times.map((tm, i) =>
          i % every === 0 ? (
            <text key={tm} x={cx(i)} y={height - 8} textAnchor="middle" className="fill-slate-400 text-[11px]">
              {timeLabel(tm)}
            </text>
          ) : null,
        )}
        <line x1={M.left} x2={M.left + plotW} y1={y(0)} y2={y(0)} className="stroke-slate-300 dark:stroke-slate-600" />
        {times.map((tm, i) => (
          <rect
            key={tm}
            x={cx(i) - Math.max(step, 12) / 2}
            y={M.top}
            width={Math.max(step, 12)}
            height={plotH}
            fill="transparent"
            tabIndex={0}
            className="outline-none"
            onMouseEnter={() => setActive(i)}
            onFocus={() => setActive(i)}
            onBlur={() => setActive(null)}
            aria-label={`${timeLabel(tm)}: ${series.map((s) => `${s.label} ${s.values[i] === null || s.values[i] === undefined ? '—' : format(s.values[i]!)}`).join(tl('، '))}`}
          />
        ))}
      </svg>
      {active !== null && times[active] && (
        <Tooltip x={cx(active)} width={width}>
          <p className="font-semibold">{timeLabel(times[active]!)}</p>
          <dl className="mt-1 grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5">
            {series.map((s) => (
              <div key={s.key} className="contents">
                <dt className="flex items-center gap-1.5 text-slate-300">
                  <span className="size-2 rounded-[2px]" style={{ background: s.color }} aria-hidden /> {s.label}
                </dt>
                <dd className="num text-end">{s.values[active] === null || s.values[active] === undefined ? '—' : format(s.values[active]!)}</dd>
              </div>
            ))}
          </dl>
        </Tooltip>
      )}
    </div>
  );
}
