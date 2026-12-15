/**
 * A price chart the way investment apps draw one: the price now (or under your finger) in large type with its change
 * in points and percent, a green or red line with a soft area under it, and the ranges يوم / 5 أيام / شهر / 3 أشهر /
 * سنة / الكل. «يوم» draws every reading of the day you pick at its own time (Cairo, 10:00 to the 14:30 close) against
 * the previous close; «5 أيام» puts the last five days side by side, each with its readings; the longer ranges draw
 * one close a day. Used by a stock's chart and an index's chart; the readings are the ones you recorded, nothing in
 * between is invented.
 */
import { type IntradaySession, t, today } from '@pfm/shared';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { segment, segmented } from '../../components/ui/Filters';
import { PrivacyBlur } from '../../components/ui/PrivateChart';
import { cn } from '../../lib/cn';
import { formatDate, formatShortDate } from '../../lib/format';
import { isRtl } from '../../lib/locale';
import { secondsOf } from './day-replay';
import { niceTicks, useWidth } from './ui';

export const MARKET_RANGES = [
  { key: '1d', label: t('يوم'), days: 0 },
  { key: '5d', label: t('5 أيام'), days: 0 },
  { key: '1m', label: t('شهر'), days: 31 },
  { key: '3m', label: t('3 أشهر'), days: 92 },
  { key: '1y', label: t('سنة'), days: 366 },
  { key: 'all', label: t('الكل'), days: Infinity },
] as const;
export type MarketRange = (typeof MARKET_RANGES)[number]['key'];

/** One close a day, oldest first. */
export interface DailyValue {
  date: string;
  value: number;
}
export interface ChartPoint {
  /** Position on the time axis: seconds of the day (يوم), day index plus the time within it (5 أيام), or day index. */
  pos: number;
  value: number;
  date: string;
  /** The reading's time, or null for a day's close in the longer ranges. */
  time: string | null;
}
export interface ChartView {
  points: ChartPoint[];
  /** What the change is measured from: the close before the range (or its first value). */
  baseline: number | null;
  domain: [number, number];
  ticks: { pos: number; label: string }[];
}

const minus = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

/** Every day with something recorded (a reading or a close), oldest first. */
export function marketDays(sessions: readonly IntradaySession[], daily: readonly DailyValue[]): string[] {
  return [...new Set([...sessions.map((s) => s.date), ...daily.map((d) => d.date)])].sort();
}

/** The points of one range, its baseline and its axis. */
export function marketChartView(
  range: MarketRange,
  sessions: readonly IntradaySession[],
  daily: readonly DailyValue[],
  opts: { openTime: string; closeTime: string; day: string | null; now: string },
): ChartView {
  const days = marketDays(sessions, daily);
  const byDate = new Map(sessions.map((s) => [s.date, s]));
  const closes = new Map(daily.map((d) => [d.date, d.value]));
  const closeOf = (date: string): number | null => {
    const s = byDate.get(date);
    if (s?.close) return Number(s.close);
    if (s?.readings.length) return Number(s.readings.at(-1)!.price);
    return closes.get(date) ?? null;
  };
  const closeBefore = (date: string): number | null => {
    for (let i = days.length - 1; i >= 0; i--) if (days[i]! < date) return closeOf(days[i]!);
    return null;
  };
  const open = secondsOf(opts.openTime);
  const close = secondsOf(opts.closeTime);
  // A day's points: its readings, or its close alone at the closing time.
  const dayPoints = (date: string) => {
    const s = byDate.get(date);
    if (s?.readings.length) return s.readings.map((r) => ({ sec: secondsOf(r.time), value: Number(r.price), time: r.time }));
    const c = closes.get(date);
    return c === undefined ? [] : [{ sec: close, value: c, time: opts.closeTime }];
  };

  if (range === '1d') {
    const day = opts.day ?? days.at(-1) ?? null;
    if (!day) return { points: [], baseline: null, domain: [open, close], ticks: [] };
    const pts = dayPoints(day);
    const lo = Math.min(open, pts[0]?.sec ?? open);
    const hi = Math.max(close, pts.at(-1)?.sec ?? close);
    const ticks: ChartView['ticks'] = [];
    for (let h = Math.ceil(lo / 3600); h * 3600 <= hi; h++) ticks.push({ pos: h * 3600, label: `${String(h).padStart(2, '0')}:00` });
    return { points: pts.map((p) => ({ pos: p.sec, value: p.value, date: day, time: p.time })), baseline: closeBefore(day), domain: [lo, hi], ticks };
  }

  if (range === '5d') {
    const five = days.filter((d) => d <= opts.now).slice(-5);
    const span = Math.max(1, close - open);
    const points = five.flatMap((date, i) => dayPoints(date).map((p) => ({ pos: i + 0.04 + Math.min(1, Math.max(0, (p.sec - open) / span)) * 0.92, value: p.value, date, time: p.time })));
    return { points, baseline: five[0] ? closeBefore(five[0]) : null, domain: [0, Math.max(1, five.length)], ticks: five.map((d, i) => ({ pos: i + 0.5, label: formatShortDate(d) })) };
  }

  const reach = MARKET_RANGES.find((r) => r.key === range)!.days;
  const from = reach === Infinity ? '' : minus(opts.now, reach);
  const all = days.map((date) => ({ date, value: closeOf(date) })).filter((d): d is { date: string; value: number } => d.value !== null && d.date <= opts.now);
  const start = all.findIndex((d) => d.date >= from);
  const inRange = start < 0 ? [] : all.slice(start);
  const points = inRange.map((d, i) => ({ pos: i, value: d.value, date: d.date, time: null }));
  const labels = Math.min(4, points.length);
  const ticks = Array.from({ length: labels }, (_, k) => {
    const i = labels === 1 ? 0 : Math.round((k * (points.length - 1)) / (labels - 1));
    return { pos: i, label: formatShortDate(points[i]!.date) };
  });
  return { points, baseline: start > 0 ? all[start - 1]!.value : (points[0]?.value ?? null), domain: [0, Math.max(1, points.length - 1)], ticks };
}

const H = 260;
const TOP = 10;
const BOTTOM = 24;
const AXIS = 58;
const SIDE = 10;
const UP = 'text-emerald-600 dark:text-emerald-400';
const DOWN = 'text-rose-600 dark:text-rose-400';
const FLAT = 'text-slate-500';
const signed = (v: number, format: (v: number) => string) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${format(Math.abs(v))}`;
const RANGE_TEXT: Record<MarketRange, string> = { '1d': '', '5d': t('آخر 5 أيام'), '1m': t('آخر شهر'), '3m': t('آخر 3 أشهر'), '1y': t('آخر سنة'), all: t('كل السجل') };

export function MarketChart({
  sessions,
  daily,
  openTime,
  closeTime,
  subject,
  format,
  sensitive,
  emptyHint,
  only,
}: {
  sessions: readonly IntradaySession[];
  daily: readonly DailyValue[];
  /** One range only, without the range choice (a chart that has its own). */
  only?: MarketRange;
  openTime: string;
  closeTime: string;
  /** What is drawn, for the chart's label ("سعر COMI", "مؤشر EGX30"). */
  subject: string;
  format: (v: number) => string;
  /** Prices of your holdings: hidden with the amounts. */
  sensitive: boolean;
  emptyHint: string;
}) {
  const [chosen, setRange] = useState<MarketRange>('1d');
  const range = only ?? chosen;
  const [picked, setPicked] = useState<string | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const [ref, width] = useWidth();
  const gradient = useId();
  const rtl = isRtl();
  const now = today();
  const days = useMemo(() => marketDays(sessions, daily), [sessions, daily]);
  const day = picked ?? days.at(-1) ?? now;
  const view = useMemo(() => marketChartView(range, sessions, daily, { openTime, closeTime, day, now }), [range, sessions, daily, openTime, closeTime, day, now]);

  if (!days.length) return <p className="text-sm text-slate-600 dark:text-slate-300">{emptyHint}</p>;

  const { points, baseline } = view;
  const last = points.at(-1) ?? null;
  const shown = active !== null ? (points[active] ?? last) : last;
  const change = shown && baseline ? shown.value - baseline : null;
  const trend = last && baseline ? last.value - baseline : 0;
  const color = trend > 0 ? UP : trend < 0 ? DOWN : FLAT;
  const step = (dir: -1 | 1) => (dir < 0 ? [...days].reverse().find((d) => d < day) : days.find((d) => d > day)) ?? null;

  const left = rtl ? AXIS : SIDE;
  const plotW = Math.max(60, width - AXIS - SIDE);
  const [d0, d1] = view.domain;
  const x = (pos: number) => {
    const f = (pos - d0) / (d1 - d0 || 1);
    return rtl ? left + plotW - f * plotW : left + f * plotW;
  };
  const values = [...points.map((p) => p.value), ...(baseline && range === '1d' ? [baseline] : [])];
  const yTicks = values.length ? niceTicks(Math.min(...values), Math.max(...values), 4) : [0, 1];
  const lo = Math.min(yTicks[0]!, ...values);
  const hi = Math.max(yTicks.at(-1)!, ...values);
  const y = (v: number) => TOP + ((hi - v) / (hi - lo || 1)) * (H - TOP - BOTTOM);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.pos).toFixed(1)},${y(p.value).toFixed(1)}`).join('');
  const area = points.length > 1 ? `${line}L${x(points.at(-1)!.pos).toFixed(1)},${H - BOTTOM}L${x(points[0]!.pos).toFixed(1)},${H - BOTTOM}Z` : '';

  const nearest = (clientX: number, box: DOMRect) => {
    let best = 0;
    let gap = Infinity;
    points.forEach((p, i) => {
      const g = Math.abs(x(p.pos) - (clientX - box.left + left));
      if (g < gap) {
        gap = g;
        best = i;
      }
    });
    return best;
  };
  const when = shown ? (shown.time && range !== '1d' ? `${formatShortDate(shown.date)} · ${shown.time}` : shown.time ? shown.time : formatDate(shown.date)) : '';

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div aria-live="polite">
          <p className={cn('text-3xl font-bold tabular-nums', sensitive && 'blur-sm')} dir="ltr">
            {shown ? format(shown.value) : '—'}
          </p>
          <p className="flex flex-wrap items-center gap-x-2 text-sm">
            {change !== null && baseline ? (
              <span className={cn('font-semibold tabular-nums', change > 0 ? UP : change < 0 ? DOWN : FLAT, sensitive && 'blur-sm')} dir="ltr">
                {signed(change, format)} ({signed((change / baseline) * 100, (v) => v.toFixed(2))}%)
              </span>
            ) : null}
            <span className="text-slate-500">
              {active !== null ? <span dir="ltr">{when}</span> : range === '1d' ? (day === now ? t('اليوم') : formatDate(day)) : RANGE_TEXT[range]}
            </span>
          </p>
        </div>
        {range === '1d' && (
          <div className="flex items-center gap-1">
            <Button size="sm" variant="ghost" icon={rtl ? <ChevronRight className="size-4" /> : <ChevronLeft className="size-4" />} aria-label={t('اليوم السابق')} disabled={!step(-1)} onClick={() => (setPicked(step(-1)), setActive(null))} />
            <input
              type="date"
              dir="ltr"
              aria-label={t('اليوم')}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900"
              value={day}
              max={now}
              onChange={(e) => e.target.value && (setPicked(e.target.value), setActive(null))}
            />
            <Button size="sm" variant="ghost" icon={rtl ? <ChevronLeft className="size-4" /> : <ChevronRight className="size-4" />} aria-label={t('اليوم التالي')} disabled={!step(1)} onClick={() => (setPicked(step(1)), setActive(null))} />
          </div>
        )}
      </div>

      <PrivacyBlur active={sensitive}>
        <div ref={ref} className={cn('relative touch-pan-y', color)}>
          {points.length === 0 ? (
            <p className="flex h-40 items-center justify-center text-sm text-slate-500">{range === '1d' ? t('لا توجد أسعار يوم {0}.', [formatDate(day)]) : t('لا توجد أسعار في هذه الفترة.')}</p>
          ) : (
            <svg width={width} height={H} role="img" aria-label={t('{0} — {1}', [subject, MARKET_RANGES.find((r) => r.key === range)!.label])} className="block overflow-visible">
              <defs>
                <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor="currentColor" stopOpacity="0.22" />
                  <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
                </linearGradient>
              </defs>
              {yTicks.map((v) => (
                <g key={v}>
                  <line x1={left} x2={left + plotW} y1={y(v)} y2={y(v)} className="stroke-slate-100 dark:stroke-slate-800" />
                  <text x={rtl ? left - 6 : left + plotW + 6} y={y(v)} dy="0.32em" className="fill-slate-400 text-[10px]" textAnchor={rtl ? 'end' : 'start'} direction="ltr">
                    {format(v)}
                  </text>
                </g>
              ))}
              {view.ticks.map((tk) => (
                <text key={`${tk.pos}`} x={x(tk.pos)} y={H - 6} className="fill-slate-400 text-[10px]" textAnchor="middle" direction="ltr">
                  {tk.label}
                </text>
              ))}
              {range === '5d' && view.ticks.slice(1).map((tk) => <line key={`d${tk.pos}`} x1={x(tk.pos - 0.5)} x2={x(tk.pos - 0.5)} y1={TOP} y2={H - BOTTOM} className="stroke-slate-100 dark:stroke-slate-800" />)}
              {baseline !== null && (range === '1d' || range === '5d') && (
                <g>
                  <line x1={left} x2={left + plotW} y1={y(baseline)} y2={y(baseline)} className="stroke-slate-400" strokeDasharray="4 4" />
                  <text x={rtl ? left + plotW : left} y={y(baseline) - 4} className="fill-slate-400 text-[10px]" textAnchor={rtl ? 'end' : 'start'}>
                    {t('الإغلاق السابق {0}', [format(baseline)])}
                  </text>
                </g>
              )}
              {area && <path d={area} fill={`url(#${gradient})`} />}
              <path d={line} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
              {points.length <= 60 && points.map((p, i) => <circle key={i} cx={x(p.pos)} cy={y(p.value)} r={points.length === 1 ? 4 : 2.2} fill="currentColor" />)}
              {active !== null && points[active] && (
                <g>
                  <line x1={x(points[active].pos)} x2={x(points[active].pos)} y1={TOP} y2={H - BOTTOM} className="stroke-slate-400" />
                  <circle cx={x(points[active].pos)} cy={y(points[active].value)} r={5} fill="currentColor" className="stroke-white dark:stroke-slate-900" strokeWidth="2" />
                </g>
              )}
              <rect
                x={left}
                y={0}
                width={plotW}
                height={H}
                fill="transparent"
                onPointerMove={(e) => setActive(nearest(e.clientX, e.currentTarget.getBoundingClientRect()))}
                onPointerDown={(e) => setActive(nearest(e.clientX, e.currentTarget.getBoundingClientRect()))}
                onPointerLeave={() => setActive(null)}
              />
            </svg>
          )}
        </div>
      </PrivacyBlur>

      {!only && <div role="tablist" aria-label={t('الفترة')} className={cn(segmented, 'w-fit flex-wrap self-center')}>
        {MARKET_RANGES.map((r) => (
          <button key={r.key} type="button" role="tab" aria-selected={range === r.key} className={cn(segment(range === r.key), 'px-3 py-1 text-sm')} onClick={() => (setRange(r.key), setActive(null))}>
            {r.label}
          </button>
        ))}
      </div>}
      {range === '1d' && points.length === 1 && <p className="text-center text-xs text-slate-500">{t('سعر واحد فقط مسجل في هذا اليوم. سجّل أسعارًا بوقتها خلال الجلسة ليظهر خط اليوم.')}</p>}
    </div>
  );
}
