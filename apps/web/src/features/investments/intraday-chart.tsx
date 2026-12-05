/**
 * A stock's chart with a choice of interval: the existing daily technical chart, or the hourly chart of the readings
 * you recorded during the sessions (Cairo time; a day's untimed price is its 14:30 close). The hourly chart spaces
 * sessions evenly and breaks the line between them: weekends, holidays and days without readings are not drawn as
 * if prices had moved through them. Pick one session to see its movement alone.
 */
import { type IntradaySession, t } from '@pfm/shared';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Card, CardHeader } from '../../components/ui/Card';
import { segment, segmented } from '../../components/ui/Filters';
import { PrivacyBlur } from '../../components/ui/PrivateChart';
import { ErrorState, SkeletonChart } from '../../components/ui/States';
import { ApiError, api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatDate, formatShortDate } from '../../lib/format';
import { isRtl } from '../../lib/locale';
import { usePrivacy } from '../../lib/privacy';
import { INVESTMENTS_KEY } from './hooks';
import { TechnicalChartPanel } from './technical-chart';
import { niceTicks, useWidth } from './ui';

interface AssetIntraday {
  assetId: number;
  name: string;
  symbol: string | null;
  from: string;
  to: string;
  timezone: 'Africa/Cairo';
  closeTime: string;
  sessions: IntradaySession[];
  intradayDays: number;
  closeOnlyDays: number;
  actions: { date: string; kind: 'split' | 'bonus' | 'spinoff' }[];
}

const useIntraday = (assetId: number) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'intraday', assetId], queryFn: () => api.get<AssetIntraday>(`/investments/assets/${assetId}/intraday`), staleTime: 60_000 });

const INTERVALS = [
  { key: 'daily', label: t('يومي') },
  { key: 'hourly', label: t('بالساعة') },
] as const;

/** The stock page's chart: daily (technical) or hourly. */
export function StockChartPanel({ assetId }: { assetId: number }) {
  const [interval, setChartInterval] = useState<(typeof INTERVALS)[number]['key']>('daily');
  return (
    <div className="flex flex-col gap-2">
      <div role="tablist" aria-label={t('فاصل الرسم')} className={cn(segmented, 'self-start')}>
        {INTERVALS.map((i) => (
          <button key={i.key} type="button" role="tab" aria-selected={interval === i.key} className={cn(segment(interval === i.key), 'px-3 py-1 text-sm')} onClick={() => setChartInterval(i.key)}>
            {i.label}
          </button>
        ))}
      </div>
      {interval === 'daily' ? <TechnicalChartPanel assetId={assetId} /> : <IntradayChartPanel assetId={assetId} />}
    </div>
  );
}

const RANGES = [
  { key: '5', label: t('5 جلسات'), n: 5 },
  { key: '20', label: t('شهر'), n: 22 },
  { key: 'all', label: t('3 أشهر'), n: Infinity },
] as const;
const MODES = [
  { key: 'hourly', label: t('كل ساعة') },
  { key: 'readings', label: t('كل القراءات') },
] as const;
const AXIS = 54;
const SIDE = 8;
const fmt = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: v < 10 ? 3 : 2 });

interface Pt {
  s: number;
  date: string;
  time: string;
  price: number;
  official: boolean;
  hi?: number;
  lo?: number;
}

export function IntradayChartPanel({ assetId }: { assetId: number }) {
  const q = useIntraday(assetId);
  const [range, setRange] = useState<(typeof RANGES)[number]['key']>('20');
  const [mode, setMode] = useState<(typeof MODES)[number]['key']>('hourly');
  const [session, setSession] = useState<string | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const [ref, width] = useWidth();
  const hidden = usePrivacy();
  const rtl = isRtl();

  const sessions = useMemo(() => {
    const all = q.data?.sessions ?? [];
    if (session) return all.filter((s) => s.date === session);
    const n = RANGES.find((r) => r.key === range)!.n;
    return all.slice(Math.max(0, all.length - n));
  }, [q.data, range, session]);
  const points = useMemo<Pt[]>(
    () =>
      sessions.flatMap((s, i) =>
        mode === 'hourly'
          ? s.hourly.map((h) => ({ s: i, date: s.date, time: h.hour, price: Number(h.close), official: h.hour === `${(q.data?.closeTime ?? '14:30').slice(0, 2)}:00` && s.close !== null && h.close === s.close, hi: Number(h.high), lo: Number(h.low) }))
          : s.readings.map((r) => ({ s: i, date: s.date, time: r.time, price: Number(r.price), official: r.official })),
      ),
    [sessions, mode, q.data?.closeTime],
  );

  if (q.isPending) return <SkeletonChart variant="line" />;
  if (q.error) return <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل الرسم بالساعة')} onRetry={() => void q.refetch()} />;
  const d = q.data;

  const header = (
    <CardHeader
      title={t('الرسم بالساعة')}
      subtitle={t('من القراءات اللي سجلتها خلال الجلسات، بتوقيت القاهرة. السعر بدون وقت هو إغلاق الساعة {0}. الأيام بدون قراءات (إجازات أو أيام لم تسجلها) لا تظهر.', [d.closeTime])}
    />
  );
  if (!d.intradayDays) {
    return (
      <Card>
        {header}
        <p className="p-5 text-sm text-slate-600 dark:text-slate-300">
          {t('لا توجد قراءات بالساعة لهذا السهم في آخر 3 أشهر{0}. استورد أسعارًا بعمود «الوقت» من «بيانات السوق ← استيراد سجل الأسعار».', [d.closeOnlyDays ? t(' (يوجد {0} سعر إغلاق فقط)', [d.closeOnlyDays]) : ''])}
        </p>
      </Card>
    );
  }

  const left = rtl ? AXIS : SIDE;
  const plotW = Math.max(60, width - AXIS - SIDE);
  const step = plotW / Math.max(1, points.length);
  const x = (i: number) => (rtl ? left + plotW - (i + 0.5) * step : left + (i + 0.5) * step);
  const values = points.flatMap((p) => [p.price, p.hi ?? p.price, p.lo ?? p.price]);
  const ticks = values.length ? niceTicks(Math.min(...values), Math.max(...values), 4) : [0, 1];
  const lo = Math.min(ticks[0]!, ...values);
  const hi = Math.max(ticks[ticks.length - 1]!, ...values);
  const H = 260;
  const y = (v: number) => 8 + ((hi - v) / (hi - lo || 1)) * (H - 28);
  // One path per session: the line never crosses a night, a weekend or a holiday.
  const paths = sessions.map((_, si) => {
    let p = '';
    points.forEach((pt, i) => {
      if (pt.s !== si) return;
      p += `${p ? 'L' : 'M'}${x(i).toFixed(1)},${y(pt.price).toFixed(1)}`;
    });
    return p;
  });
  const starts = sessions.map((_, si) => points.findIndex((p) => p.s === si));
  const a = active !== null ? points[active] : null;
  const first = points[0];
  const last = points.at(-1);
  const change = first && last ? ((last.price - first.price) / first.price) * 100 : null;
  const actionDates = new Set(d.actions.map((x) => x.date));
  const labelEvery = Math.max(1, Math.ceil(sessions.length / Math.max(1, Math.floor(plotW / 70))));

  return (
    <Card>
      {header}
      <div className="flex flex-col gap-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            <div role="tablist" aria-label={t('الفترة')} className={segmented}>
              {RANGES.map((r) => (
                <button key={r.key} role="tab" aria-selected={!session && range === r.key} className={cn(segment(!session && range === r.key), 'px-2.5 py-1 text-sm')} onClick={() => (setSession(null), setRange(r.key))}>
                  {r.label}
                </button>
              ))}
            </div>
            <div role="tablist" aria-label={t('التجميع')} className={segmented}>
              {MODES.map((m) => (
                <button key={m.key} role="tab" aria-selected={mode === m.key} className={cn(segment(mode === m.key), 'px-2.5 py-1 text-sm')} onClick={() => setMode(m.key)}>
                  {m.label}
                </button>
              ))}
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
            {t('جلسة واحدة')}
            <select className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900" value={session ?? ''} onChange={(e) => setSession(e.target.value || null)}>
              <option value="">{t('الكل')}</option>
              {[...d.sessions].reverse().map((s) => (
                <option key={s.date} value={s.date}>
                  {formatShortDate(s.date)}
                  {s.closeOnly ? ` · ${t('إغلاق فقط')}` : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
        {change !== null && (
          <p className="text-xs text-slate-600 dark:text-slate-300">
            {t('{0} جلسة · {1} نقطة · التغير {2}%', [sessions.length, points.length, change.toFixed(2)])}
            {d.closeOnlyDays > 0 && !session ? ` · ${t('{0} يوم بسعر إغلاق فقط (نقطة واحدة)', [d.closeOnlyDays])}` : ''}
          </p>
        )}
        <PrivacyBlur active={hidden}>
          <div ref={ref} className="relative touch-pan-y">
            <svg width={width} height={H} role="img" aria-label={t('سعر {0} بالساعة', [d.name])} className="block overflow-visible">
              {ticks.map((v) => (
                <g key={v}>
                  <line x1={left} x2={left + plotW} y1={y(v)} y2={y(v)} className="stroke-slate-100 dark:stroke-slate-800" strokeDasharray="3 3" />
                  <text x={rtl ? left - 6 : left + plotW + 6} y={y(v)} dy="0.32em" className="fill-slate-400 text-[10px]" textAnchor={rtl ? 'end' : 'start'} direction="ltr">
                    {fmt(v)}
                  </text>
                </g>
              ))}
              {starts.map((i, si) =>
                i < 0 ? null : (
                  <g key={sessions[si]!.date}>
                    {si > 0 && <line x1={x(i) + (rtl ? step / 2 : -step / 2)} x2={x(i) + (rtl ? step / 2 : -step / 2)} y1={4} y2={H - 18} className={actionDates.has(sessions[si]!.date) ? 'stroke-amber-400' : 'stroke-slate-200 dark:stroke-slate-700'} />}
                    {si % labelEvery === 0 && (
                      <text x={x(i)} y={H - 4} className="fill-slate-400 text-[10px]" textAnchor="middle">
                        {formatShortDate(sessions[si]!.date)}
                      </text>
                    )}
                  </g>
                ),
              )}
              {mode === 'hourly' && points.map((p, i) => (p.hi !== undefined && p.lo !== undefined && p.hi !== p.lo ? <line key={`r${i}`} x1={x(i)} x2={x(i)} y1={y(p.hi)} y2={y(p.lo)} className="stroke-brand-300 dark:stroke-brand-700" /> : null))}
              {paths.map((p, si) => (p ? <path key={si} d={p} fill="none" className="stroke-brand-600 dark:stroke-brand-400" strokeWidth="1.6" /> : null))}
              {points.map((p, i) => (
                <circle key={i} cx={x(i)} cy={y(p.price)} r={p.official ? 3 : points.length > 120 ? 0 : 1.8} className={p.official ? 'fill-slate-900 dark:fill-white' : 'fill-brand-600 dark:fill-brand-400'} />
              ))}
              {active !== null && <line x1={x(active)} x2={x(active)} y1={0} y2={H - 18} className="stroke-slate-300 dark:stroke-slate-600" />}
              <rect
                x={left}
                y={0}
                width={plotW}
                height={H}
                fill="transparent"
                onPointerMove={(e) => {
                  const box = e.currentTarget.getBoundingClientRect();
                  const i = Math.floor((e.clientX - box.left) / step);
                  setActive(Math.max(0, Math.min(points.length - 1, rtl ? points.length - 1 - i : i)));
                }}
                onPointerLeave={() => setActive(null)}
              />
            </svg>
            {a && active !== null && (
              <div className="pointer-events-none absolute top-0 z-10 rounded-lg bg-white/95 p-2 text-xs shadow-lg ring-1 ring-slate-200 dark:bg-slate-900/95 dark:ring-slate-700" style={{ [x(active) > width / 2 ? 'left' : 'right']: 8 }}>
                <p className="mb-1 font-semibold">
                  {formatDate(a.date)} · <span dir="ltr">{a.time}</span> {t('القاهرة')}
                </p>
                <p className="tabular-nums" dir="ltr">
                  {fmt(a.price)}
                </p>
                {a.hi !== undefined && a.lo !== undefined && a.hi !== a.lo && (
                  <p className="text-slate-500" dir="ltr">
                    {fmt(a.lo)} – {fmt(a.hi)}
                  </p>
                )}
                {a.official && <p className="text-slate-500">{t('سعر الإغلاق المسجل')}</p>}
              </div>
            )}
          </div>
        </PrivacyBlur>
        <p className="text-xs text-slate-500">
          {t('● نقطة سوداء: سعر الإغلاق المسجل. الخط ينقطع بين الجلسات. «كل ساعة»: آخر قراءة في كل ساعة مع مدى الساعة.')}
          {d.actions.length > 0 ? ` ${t('خط برتقالي: إجراء مؤسسي (تجزئة أو منحة) — الأسعار هنا كما سُجلت، غير معدّلة.')}` : ''}
        </p>
      </div>
    </Card>
  );
}
