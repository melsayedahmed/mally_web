/**
 * One trading day played back reading by reading, to the second («يوم بالثانية»): pick a day, then play it (or drag
 * the time slider, or step from reading to reading) and see the price at that moment, its change from the previous
 * session's close and from the day's first reading, and the high and low so far. The time axis is real time
 * (Cairo, 10:00 to the 14:30 close): the line holds each reading until the next one, never inventing prices between
 * them. Used by a stock's chart and an index's chart; the readings are the ones you recorded.
 */
import { type IntradayReading, type IntradaySession, t, today } from '@pfm/shared';
import { Pause, Play, RotateCcw, SkipBack, SkipForward } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { segment, segmented } from '../../components/ui/Filters';
import { PrivacyBlur } from '../../components/ui/PrivateChart';
import { cn } from '../../lib/cn';
import { formatDate, formatShortDate } from '../../lib/format';
import { isRtl } from '../../lib/locale';
import { niceTicks, useWidth } from './ui';

/** Seconds since midnight of "HH:MM" or "HH:MM:SS". */
export const secondsOf = (time: string): number => {
  const [h = 0, m = 0, s = 0] = time.split(':').map(Number);
  return h * 3600 + m * 60 + s;
};
/** "HH:MM:SS" of seconds since midnight. */
export const clockOf = (sec: number): string => {
  const s = Math.max(0, Math.round(sec));
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
};

export interface ReplayPoint extends IntradayReading {
  sec: number;
  value: number;
}

/** The state of a day at a moment: the readings up to it and what they show. */
export function dayAt(points: readonly ReplayPoint[], cursor: number, prevClose: number | null) {
  const seen = points.filter((p) => p.sec <= cursor);
  const last = seen.at(-1) ?? null;
  const first = seen[0] ?? null;
  const values = seen.map((p) => p.value);
  return {
    seen,
    last,
    high: values.length ? Math.max(...values) : null,
    low: values.length ? Math.min(...values) : null,
    fromPrev: last && prevClose ? { points: last.value - prevClose, percent: ((last.value - prevClose) / prevClose) * 100 } : null,
    fromFirst: last && first ? { points: last.value - first.value, percent: ((last.value - first.value) / first.value) * 100 } : null,
  };
}

const SPEEDS = [1, 10, 60, 300] as const;
const H = 240;
const AXIS = 58;
const SIDE = 8;

const tone = (v: number | null | undefined) => (v === null || v === undefined || v === 0 ? 'text-slate-500' : v > 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400');
const signed = (v: number, format: (v: number) => string) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${format(Math.abs(v))}`;

export function DayReplay({
  sessions,
  openTime,
  closeTime,
  subject,
  format,
  sensitive,
  emptyHint,
}: {
  sessions: readonly IntradaySession[];
  openTime: string;
  closeTime: string;
  /** What is played, for the chart's label ("سعر COMI", "مؤشر EGX30"). */
  subject: string;
  format: (v: number) => string;
  /** Prices of your holdings: hidden with the amounts. */
  sensitive: boolean;
  emptyHint: string;
}) {
  const days = useMemo(() => sessions.filter((s) => !s.closeOnly), [sessions]);
  const [picked, setPicked] = useState<string | null>(null);
  // Any day can be picked from the calendar; by default the latest day with readings (else the latest day recorded).
  const date = picked ?? days.at(-1)?.date ?? sessions.at(-1)?.date ?? today();
  const index = sessions.findIndex((s) => s.date === date);
  const found = index >= 0 ? sessions[index]! : null;
  const session = found && !found.closeOnly ? found : null;
  const before = index > 0 ? sessions[index - 1]! : null;
  // Step between the days that have readings.
  const around = (dir: -1 | 1) => (dir < 0 ? [...days].reverse().find((d) => d.date < date) : days.find((d) => d.date > date))?.date ?? null;
  const prevClose = before ? Number(before.close ?? before.readings.at(-1)!.price) : null;
  const points = useMemo<ReplayPoint[]>(() => (session?.readings ?? []).map((r) => ({ ...r, sec: secondsOf(r.time), value: Number(r.price) })), [session]);
  const start = Math.min(secondsOf(openTime), points[0]?.sec ?? Infinity);
  const end = Math.max(secondsOf(closeTime), points.at(-1)?.sec ?? -Infinity);

  const [cursor, setCursor] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(60);
  const at = cursor ?? end;
  const [ref, width] = useWidth();
  const rtl = isRtl();

  // A new day starts at its end (the whole day shown), paused.
  useEffect(() => {
    setCursor(null);
    setPlaying(false);
  }, [date]);

  // Playback: `speed` seconds of the session per real second.
  const frame = useRef<number | null>(null);
  const position = useRef<number | null>(cursor);
  useEffect(() => {
    position.current = cursor;
  }, [cursor]);
  useEffect(() => {
    if (!playing) return;
    let prev = performance.now();
    const tick = (now: number) => {
      const next = Math.min(end, (position.current ?? start) + ((now - prev) / 1000) * speed);
      prev = now;
      position.current = next;
      setCursor(next);
      if (next >= end) setPlaying(false);
      else frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
    return () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    };
  }, [playing, speed, start, end]);

  const picker = (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="secondary" icon={<SkipBack className="size-4 rtl:rotate-180" />} aria-label={t('اليوم السابق بقراءات')} disabled={!around(-1)} onClick={() => setPicked(around(-1))} />
      <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
        {t('اليوم')}
        <input type="date" dir="ltr" className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900" value={date} max={today()} onChange={(e) => e.target.value && setPicked(e.target.value)} />
      </label>
      <Button size="sm" variant="secondary" icon={<SkipForward className="size-4 rtl:rotate-180" />} aria-label={t('اليوم التالي بقراءات')} disabled={!around(1)} onClick={() => setPicked(around(1))} />
      {days.length > 0 && (
        <select aria-label={t('أيام بقراءات')} className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900" value={session ? date : ''} onChange={(e) => e.target.value && setPicked(e.target.value)}>
          <option value="">{t('أيام بقراءات ({0})', [days.length])}</option>
          {[...days].reverse().map((s) => (
            <option key={s.date} value={s.date}>
              {formatShortDate(s.date)} · {t('{0} قراءة', [s.readings.length])}
            </option>
          ))}
        </select>
      )}
    </div>
  );

  if (!session) {
    return (
      <div className="flex flex-col gap-3">
        {picker}
        <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
          {found ? t('يوم {0} مسجل له سعر الإغلاق فقط ({1})، بدون قراءات خلال الجلسة.', [formatDate(date), format(Number(found.close))]) + ' ' : t('لا توجد قراءات يوم {0}.', [formatDate(date)]) + ' '}
          {emptyHint}
        </p>
      </div>
    );
  }

  const state = dayAt(points, at, prevClose);
  const left = rtl ? AXIS : SIDE;
  const plotW = Math.max(60, width - AXIS - SIDE);
  const x = (sec: number) => {
    const f = (sec - start) / (end - start || 1);
    return rtl ? left + plotW - f * plotW : left + f * plotW;
  };
  const values = [...points.map((p) => p.value), ...(prevClose ? [prevClose] : [])];
  const ticks = niceTicks(Math.min(...values), Math.max(...values), 4);
  const lo = Math.min(ticks[0]!, ...values);
  const hi = Math.max(ticks[ticks.length - 1]!, ...values);
  const y = (v: number) => 8 + ((hi - v) / (hi - lo || 1)) * (H - 30);
  // Each reading holds until the next one: a step line, nothing drawn between readings that was not recorded.
  const stepPath = (list: readonly ReplayPoint[], until: number) => {
    let d = '';
    list.forEach((p, i) => {
      d += i === 0 ? `M${x(p.sec).toFixed(1)},${y(p.value).toFixed(1)}` : `H${x(p.sec).toFixed(1)}V${y(p.value).toFixed(1)}`;
    });
    if (list.length) d += `H${x(until).toFixed(1)}`;
    return d;
  };
  const hours: number[] = [];
  for (let s = Math.ceil(start / 3600) * 3600; s <= end; s += 3600) hours.push(s);
  if (!hours.includes(secondsOf(closeTime))) hours.push(secondsOf(closeTime));

  const seek = (clientX: number, box: DOMRect) => {
    const f = Math.max(0, Math.min(1, (clientX - box.left - left) / plotW));
    setPlaying(false);
    setCursor(start + (rtl ? 1 - f : f) * (end - start));
  };
  const stepTo = (dir: -1 | 1) => {
    setPlaying(false);
    const next = dir > 0 ? points.find((p) => p.sec > at + 0.5) : [...points].reverse().find((p) => p.sec < at - 0.5);
    setCursor(next ? next.sec : dir > 0 ? end : start);
  };
  const recent = state.seen.slice(-6).reverse();

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {picker}
        <div role="radiogroup" aria-label={t('سرعة التشغيل')} className={segmented}>
          {SPEEDS.map((s) => (
            <button key={s} type="button" role="radio" aria-checked={speed === s} className={cn(segment(speed === s), 'px-2.5 py-1 text-sm')} onClick={() => setSpeed(s)}>
              <span dir="ltr">×{s}</span>
            </button>
          ))}
        </div>
      </div>

      <PrivacyBlur active={sensitive}>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-live="polite">
          <Stat label={t('الوقت')}>
            <span dir="ltr">{clockOf(at)}</span>
          </Stat>
          <Stat label={t('السعر')}>{state.last ? <span dir="ltr">{format(state.last.value)}</span> : '—'}</Stat>
          <Stat label={t('من إغلاق {0}', [before ? formatShortDate(before.date) : t('الجلسة السابقة')])}>
            {state.fromPrev ? (
              <span className={tone(state.fromPrev.points)} dir="ltr">
                {signed(state.fromPrev.points, format)} ({state.fromPrev.percent.toFixed(2)}%)
              </span>
            ) : (
              '—'
            )}
          </Stat>
          <Stat label={t('الأعلى / الأقل حتى الآن')}>
            {state.high !== null && state.low !== null ? (
              <span dir="ltr">
                {format(state.high)} / {format(state.low)}
              </span>
            ) : (
              '—'
            )}
          </Stat>
        </div>

        <div ref={ref} className="relative mt-3 touch-none select-none">
          <svg
            width={width}
            height={H}
            role="img"
            aria-label={t('{0} يوم {1} حتى {2}', [subject, formatDate(session.date), clockOf(at)])}
            className="block cursor-pointer overflow-visible"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              seek(e.clientX, e.currentTarget.getBoundingClientRect());
            }}
            onPointerMove={(e) => {
              if (e.buttons) seek(e.clientX, e.currentTarget.getBoundingClientRect());
            }}
          >
            {ticks.map((v) => (
              <g key={v}>
                <line x1={left} x2={left + plotW} y1={y(v)} y2={y(v)} className="stroke-slate-100 dark:stroke-slate-800" strokeDasharray="3 3" />
                <text x={rtl ? left - 6 : left + plotW + 6} y={y(v)} dy="0.32em" className="fill-slate-400 text-[10px]" textAnchor={rtl ? 'end' : 'start'} direction="ltr">
                  {format(v)}
                </text>
              </g>
            ))}
            {hours.map((s) => (
              <g key={s}>
                <line x1={x(s)} x2={x(s)} y1={4} y2={H - 20} className="stroke-slate-100 dark:stroke-slate-800" />
                <text x={x(s)} y={H - 6} className="fill-slate-400 text-[10px]" textAnchor="middle" direction="ltr">
                  {clockOf(s).slice(0, 5)}
                </text>
              </g>
            ))}
            {prevClose !== null && (
              <line x1={left} x2={left + plotW} y1={y(prevClose)} y2={y(prevClose)} className="stroke-amber-400" strokeDasharray="5 4">
                <title>{t('إغلاق الجلسة السابقة {0}', [format(prevClose)])}</title>
              </line>
            )}
            {/* The whole day, faint; the part played so far, bold. */}
            <path d={stepPath(points, points.at(-1)?.sec ?? start)} fill="none" className="stroke-slate-300 dark:stroke-slate-600" strokeWidth="1.2" />
            {state.seen.length > 0 && <path d={stepPath(state.seen, at)} fill="none" className="stroke-brand-600 dark:stroke-brand-400" strokeWidth="2" />}
            {state.seen.map((p) => (
              <circle key={p.sec} cx={x(p.sec)} cy={y(p.value)} r={p.official ? 3.2 : points.length > 150 ? 0 : 1.8} className={p.official ? 'fill-slate-900 dark:fill-white' : 'fill-brand-600 dark:fill-brand-400'} />
            ))}
            <line x1={x(at)} x2={x(at)} y1={0} y2={H - 20} className="stroke-slate-400 dark:stroke-slate-500" />
            {state.last && <circle cx={x(at)} cy={y(state.last.value)} r={4.5} className="fill-brand-600 stroke-white dark:fill-brand-400 dark:stroke-slate-900" strokeWidth="2" />}
          </svg>
        </div>
      </PrivacyBlur>

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" icon={<SkipBack className="size-4 rtl:rotate-180" />} aria-label={t('القراءة السابقة')} onClick={() => stepTo(-1)} />
        <Button
          size="sm"
          icon={playing ? <Pause className="size-4" /> : <Play className="size-4 rtl:rotate-180" />}
          onClick={() => {
            if (!playing && at >= end) setCursor(start);
            setPlaying((p) => !p);
          }}
        >
          {playing ? t('إيقاف مؤقت') : t('تشغيل اليوم')}
        </Button>
        <Button size="sm" variant="secondary" icon={<SkipForward className="size-4 rtl:rotate-180" />} aria-label={t('القراءة التالية')} onClick={() => stepTo(1)} />
        <Button size="sm" variant="secondary" icon={<RotateCcw className="size-4" />} aria-label={t('من البداية')} onClick={() => (setPlaying(false), setCursor(start))} />
        <input
          type="range"
          className="min-w-40 flex-1 accent-brand-600"
          min={start}
          max={end}
          step={1}
          value={Math.round(at)}
          aria-label={t('الوقت')}
          aria-valuetext={clockOf(at)}
          onChange={(e) => (setPlaying(false), setCursor(Number(e.target.value)))}
        />
      </div>

      <p className="text-xs text-slate-500">
        {t('{0} من {1} قراءة حتى الآن، بتوقيت القاهرة. الخط يثبت على كل قراءة حتى القراءة التالية: لا تُرسم أسعار بين القراءات لم تُسجل.', [state.seen.length, points.length])}
        {state.fromFirst && ` ${t('من أول قراءة: {0}%.', [state.fromFirst.percent.toFixed(2)])}`}
      </p>

      {recent.length > 0 && (
        <PrivacyBlur active={sensitive}>
          <ul className="divide-y divide-slate-100 rounded-xl text-sm ring-1 ring-slate-200 dark:divide-slate-800 dark:ring-slate-800" aria-label={t('آخر القراءات')}>
            {recent.map((p) => {
              const i = points.indexOf(p);
              const change = i > 0 ? p.value - points[i - 1]!.value : null;
              return (
                <li key={p.sec} className="flex items-center justify-between gap-3 px-3 py-1.5">
                  <span className="tabular-nums text-slate-500" dir="ltr">
                    {p.time.length === 5 ? `${p.time}:00` : p.time}
                    {p.official ? ` · ${t('إغلاق')}` : ''}
                  </span>
                  <span className="flex items-center gap-3 tabular-nums" dir="ltr">
                    {change !== null && <span className={cn('text-xs', tone(change))}>{change === 0 ? '0' : signed(change, format)}</span>}
                    <span className="font-semibold text-slate-900 dark:text-white">{format(p.value)}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        </PrivacyBlur>
      )}
    </div>
  );
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-xl bg-slate-50 px-3 py-2 dark:bg-slate-800/60">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="text-sm font-semibold tabular-nums text-slate-900 dark:text-white">{children}</p>
    </div>
  );
}
