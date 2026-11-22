/**
 * The technical chart of a stock (EGX upgrade, phase 4): candles where you entered the day's open / high / low (a
 * dot for the close otherwise — no candle is invented), the 20 / 50 / 200-session averages, your purchases and sales
 * on the chart, and below it the volume, RSI, MACD and the relative strength against EGX30. Sessions are spaced
 * evenly; time runs with the reading direction.
 */
import { formatPercent, t } from '@pfm/shared';
import { useState } from 'react';
import { Link } from 'react-router';
import { Card, CardHeader } from '../../components/ui/Card';
import { segment, segmented } from '../../components/ui/Filters';
import { ErrorState, SkeletonChart } from '../../components/ui/States';
import { PrivacyBlur } from '../../components/ui/PrivateChart';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatDate, formatShortDate } from '../../lib/format';
import { isRtl } from '../../lib/locale';
import { usePrivacy } from '../../lib/privacy';
import { useTechnicalChart } from './market-data-hooks';
import { formatPrice, niceTicks, useWidth } from './ui';

const RANGES = [
  { key: '3m', label: t('3 أشهر'), n: 63 },
  { key: '6m', label: t('6 أشهر'), n: 126 },
  { key: '1y', label: t('سنة'), n: 252 },
  { key: 'all', label: t('الكل'), n: Infinity },
] as const;
const UP = '#059669';
const DOWN = '#e11d48';
const MA = { sma20: '#2563eb', sma50: '#d97706', sma200: '#9333ea' } as const;
const AXIS = 54;
const SIDE = 8;
const fmt = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: v < 10 ? 3 : 2 });

export function TechnicalChartPanel({ assetId }: { assetId: number }) {
  const q = useTechnicalChart(assetId);
  const [range, setRange] = useState<(typeof RANGES)[number]['key']>('6m');
  const [active, setActive] = useState<number | null>(null);
  const [ref, width] = useWidth();
  const hidden = usePrivacy();
  if (q.isPending) return <SkeletonChart variant="line" />;
  if (q.error) return <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل الرسم الفني')} onRetry={() => void q.refetch()} />;
  const d = q.data;
  if (d.fund) return null;
  if (d.bars.length < 2) {
    return (
      <Card className="p-5 text-sm text-slate-600 dark:text-slate-300">
        {t('الرسم الفني يحتاج سجل أسعار يومي: استورد الأسعار السابقة (والحجم) من «بيانات السوق».')}{' '}
        <Link to="/investments/prices?tab=history" className="font-semibold text-brand-700 hover:underline dark:text-brand-300">
          {t('استيراد سجل الأسعار')}
        </Link>
      </Card>
    );
  }
  const n = RANGES.find((r) => r.key === range)!.n;
  const start = Math.max(0, d.bars.length - n);
  const sl = <T,>(xs: readonly T[]) => xs.slice(start);
  const bars = sl(d.bars);
  const s20 = sl(d.sma20);
  const s50 = sl(d.sma50);
  const s200 = sl(d.sma200);
  const rsi = sl(d.rsi);
  const macd = sl(d.macd);
  const rs = sl(d.relativeStrength);
  const rtl = isRtl();
  const left = rtl ? AXIS : SIDE;
  const plotW = Math.max(60, width - AXIS - SIDE);
  const step = plotW / bars.length;
  const x = (i: number) => (rtl ? left + plotW - (i + 0.5) * step : left + (i + 0.5) * step);
  const candle = Math.max(1, Math.min(10, step * 0.65));
  const hasVolume = bars.some((b) => b.volume !== null);
  const hasRs = rs.some((v) => v !== null);
  const hasOhlc = bars.some((b) => b.high !== null && b.low !== null);
  const trades = d.trades.filter((tr) => tr.date >= bars[0]!.date);
  const indexOf = new Map(bars.map((b, i) => [b.date, i]));
  const a = active !== null ? bars[active] : null;

  /** One pane: its own value scale, the shared session axis. */
  const pane = (h: number, values: number[], draw: (y: (v: number) => number) => React.ReactNode, opts: { ticks?: number[]; format?: (v: number) => string; label: string } = { label: '' }) => {
    const ticks = opts.ticks ?? niceTicks(Math.min(...values), Math.max(...values), 3);
    const lo = Math.min(ticks[0]!, ...values);
    const hi = Math.max(ticks[ticks.length - 1]!, ...values);
    const y = (v: number) => 6 + ((hi - v) / (hi - lo || 1)) * (h - 12);
    return (
      <svg width={width} height={h} role="img" aria-label={opts.label} className="block overflow-visible">
        {ticks.map((v) => (
          <g key={v}>
            <line x1={left} x2={left + plotW} y1={y(v)} y2={y(v)} className="stroke-slate-100 dark:stroke-slate-800" strokeDasharray="3 3" />
            <text x={rtl ? left - 6 : left + plotW + 6} y={y(v)} dy="0.32em" className="fill-slate-400 text-[10px]" textAnchor={rtl ? 'end' : 'start'} direction="ltr">
              {(opts.format ?? fmt)(v)}
            </text>
          </g>
        ))}
        {draw(y)}
        {active !== null && <line x1={x(active)} x2={x(active)} y1={0} y2={h} className="stroke-slate-300 dark:stroke-slate-600" />}
        <rect
          x={left}
          y={0}
          width={plotW}
          height={h}
          fill="transparent"
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            const px = e.clientX - box.left;
            const i = Math.floor(px / step);
            setActive(Math.max(0, Math.min(bars.length - 1, rtl ? bars.length - 1 - i : i)));
          }}
          onPointerLeave={() => setActive(null)}
        />
      </svg>
    );
  };
  const line = (vals: readonly (number | null)[], y: (v: number) => number) => {
    let p = '';
    let pen = false;
    vals.forEach((v, i) => {
      if (v === null) {
        pen = false;
        return;
      }
      p += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return p;
  };
  const priceVals = [...bars.flatMap((b) => [b.close, b.high ?? b.close, b.low ?? b.close]), ...[s20, s50, s200].flatMap((s) => s.filter((v): v is number => v !== null)), ...trades.map((tr) => tr.price), ...(d.averageCost !== null ? [d.averageCost] : [])];
  const s = d.summary;

  return (
    <Card>
      <CardHeader
        title={t('الرسم الفني')}
        subtitle={d.adjusted ? t('أسعار معدّلة للمنح والتجزئة المسجلة. الشمعة تظهر فقط حيث أدخلت الفتح والأعلى والأقل.') : t('الشمعة تظهر فقط حيث أدخلت الفتح والأعلى والأقل؛ غير ذلك نقطة الإغلاق.')}
      />
      <div className="flex flex-col gap-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="tablist" aria-label={t('الفترة')} className={segmented}>
            {RANGES.map((r) => (
              <button key={r.key} role="tab" aria-selected={range === r.key} className={cn(segment(range === r.key), 'px-2.5 py-1 text-sm')} onClick={() => setRange(r.key)}>
                {r.label}
              </button>
            ))}
          </div>
          <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
            {(['sma20', 'sma50', 'sma200'] as const).map((k) => (
              <li key={k} className="flex items-center gap-1">
                <span className="inline-block h-0.5 w-4" style={{ background: MA[k] }} aria-hidden />
                {t('متوسط {0}', [k.slice(3)])}
              </li>
            ))}
            {trades.length > 0 && <li>▲ {t('شراء')} · ▼ {t('بيع')}</li>}
            {d.averageCost !== null && (
              <li className="flex items-center gap-1">
                <span className="inline-block w-4 border-t-2 border-dashed border-sky-600 dark:border-sky-400" aria-hidden />
                {t('متوسط تكلفتك {0}', [formatPrice(String(d.averageCost))])}
              </li>
            )}
          </ul>
        </div>
        <div className="flex flex-wrap gap-2 text-xs">
          {s.aboveSma200 !== null && <Chip tone={s.aboveSma200 ? 'up' : 'down'}>{s.aboveSma200 ? t('فوق متوسط 200') : t('تحت متوسط 200')}</Chip>}
          {s.volumeRatio !== null && <Chip tone={s.highVolume ? 'up' : 'neutral'}>{t('الحجم ×{0} من المعتاد', [String(s.volumeRatio)])}</Chip>}
          {s.relativeStrength && (
            <Chip tone={Number(s.relativeStrength.difference) >= 0 ? 'up' : 'down'}>
              {Number(s.relativeStrength.difference) >= 0 ? t('أقوى من السوق بـ {0} نقطة (3 أشهر)', [s.relativeStrength.difference]) : t('أضعف من السوق بـ {0} نقطة (3 أشهر)', [String(Math.abs(Number(s.relativeStrength.difference)))])}
            </Chip>
          )}
        </div>
        <PrivacyBlur active={hidden}>
          <div ref={ref} className="relative touch-pan-y">
            {pane(
              260,
              priceVals,
              (y) => (
                <>
                  {bars.map((b, i) => {
                    const up = b.open === null ? (i === 0 || b.close >= bars[i - 1]!.close) : b.close >= b.open;
                    const c = up ? UP : DOWN;
                    if (b.high === null || b.low === null) return <circle key={b.date} cx={x(i)} cy={y(b.close)} r={Math.min(2.5, candle / 2 + 0.5)} fill={c} />;
                    const top = y(Math.max(b.open ?? b.close, b.close));
                    const bottom = y(Math.min(b.open ?? b.close, b.close));
                    return (
                      <g key={b.date}>
                        <line x1={x(i)} x2={x(i)} y1={y(b.high)} y2={y(b.low)} stroke={c} />
                        <rect x={x(i) - candle / 2} y={top} width={candle} height={Math.max(1, bottom - top)} fill={b.open === null ? 'none' : c} stroke={c} />
                      </g>
                    );
                  })}
                  {(['sma20', 'sma50', 'sma200'] as const).map((k) => (
                    <path key={k} d={line(k === 'sma20' ? s20 : k === 'sma50' ? s50 : s200, y)} fill="none" stroke={MA[k]} strokeWidth="1.5" />
                  ))}
                  {d.averageCost !== null && (
                    <line x1={left} x2={left + plotW} y1={y(d.averageCost)} y2={y(d.averageCost)} strokeDasharray="5 4" strokeWidth="1.5" className="stroke-sky-600 dark:stroke-sky-400">
                      <title>{t('متوسط تكلفتك {0}', [formatPrice(String(d.averageCost))])}</title>
                    </line>
                  )}
                  {trades.map((tr, i) => {
                    const at = indexOf.get(tr.date);
                    if (at === undefined) return null;
                    const cx = x(at);
                    const cy = y(tr.price);
                    return tr.type === 'buy' ? (
                      <path key={`t${i}`} d={`M${cx},${cy + 2} L${cx + 6},${cy + 11} L${cx - 6},${cy + 11} Z`} fill={UP} stroke="white" strokeWidth="0.8" />
                    ) : (
                      <path key={`t${i}`} d={`M${cx},${cy - 2} L${cx + 6},${cy - 11} L${cx - 6},${cy - 11} Z`} fill={DOWN} stroke="white" strokeWidth="0.8" />
                    );
                  })}
                </>
              ),
              { label: t('السعر والمتوسطات') },
            )}
            {hasVolume &&
              pane(
                70,
                bars.map((b) => b.volume ?? 0),
                (y) =>
                  bars.map((b, i) => (b.volume === null ? null : <rect key={b.date} x={x(i) - candle / 2} y={y(b.volume)} width={candle} height={Math.max(0, y(0) - y(b.volume))} className={b.close >= (bars[i - 1]?.close ?? b.close) ? 'fill-emerald-500/50' : 'fill-rose-500/50'} />)),
                { label: t('حجم التداول'), format: (v) => v.toLocaleString(undefined, { notation: 'compact' }) },
              )}
            {rsi.some((v) => v !== null) &&
              pane(
                80,
                [0, 100],
                (y) => (
                  <>
                    <rect x={left} width={plotW} y={y(70)} height={y(30) - y(70)} className="fill-slate-100/60 dark:fill-slate-800/40" />
                    <path d={line(rsi, y)} fill="none" stroke="#0f766e" strokeWidth="1.5" />
                  </>
                ),
                { ticks: [30, 70], label: 'RSI', format: (v) => String(v) },
              )}
            {macd.some((v) => v !== null) &&
              pane(
                80,
                macd.flatMap((v) => (v ? [v.macd, v.signal, v.histogram] : [])),
                (y) => (
                  <>
                    {macd.map((v, i) => (v ? <rect key={i} x={x(i) - candle / 2} width={candle} y={Math.min(y(0), y(v.histogram))} height={Math.abs(y(0) - y(v.histogram))} className={v.histogram >= 0 ? 'fill-emerald-500/40' : 'fill-rose-500/40'} /> : null))}
                    <path d={line(macd.map((v) => v?.macd ?? null), y)} fill="none" stroke="#2563eb" strokeWidth="1.3" />
                    <path d={line(macd.map((v) => v?.signal ?? null), y)} fill="none" stroke="#d97706" strokeWidth="1.3" />
                  </>
                ),
                { label: 'MACD', format: (v) => v.toFixed(2) },
              )}
            {hasRs &&
              pane(
                80,
                rs.filter((v): v is number => v !== null),
                (y) => (
                  <>
                    <line x1={left} x2={left + plotW} y1={y(100)} y2={y(100)} className="stroke-slate-300 dark:stroke-slate-600" />
                    <path d={line(rs, y)} fill="none" stroke="#9333ea" strokeWidth="1.5" />
                  </>
                ),
                { label: t('القوة النسبية أمام {0}', [d.benchmark]), format: (v) => v.toFixed(0) },
              )}
            <div className="flex justify-between px-1 text-[10px] text-slate-400" dir={rtl ? 'rtl' : 'ltr'}>
              <span>{formatShortDate(bars[0]!.date)}</span>
              <span>{formatShortDate(bars[bars.length - 1]!.date)}</span>
            </div>
            {a && active !== null && (
              <div className="pointer-events-none absolute top-0 z-10 rounded-lg bg-white/95 p-2 text-xs shadow-lg ring-1 ring-slate-200 dark:bg-slate-900/95 dark:ring-slate-700" style={{ [x(active) > width / 2 ? 'left' : 'right']: 8 }}>
                <p className="mb-1 font-semibold">{formatDate(a.date)}</p>
                <Row k={t('الإغلاق')} v={fmt(a.close)} />
                {a.open !== null && <Row k={t('الفتح')} v={fmt(a.open)} />}
                {a.high !== null && <Row k={t('الأعلى')} v={fmt(a.high)} />}
                {a.low !== null && <Row k={t('الأقل')} v={fmt(a.low)} />}
                {a.volume !== null && <Row k={t('الحجم')} v={a.volume.toLocaleString()} />}
                {s20[active] !== null && <Row k={t('متوسط {0}', ['20'])} v={fmt(s20[active]!)} />}
                {s50[active] !== null && <Row k={t('متوسط {0}', ['50'])} v={fmt(s50[active]!)} />}
                {s200[active] !== null && <Row k={t('متوسط {0}', ['200'])} v={fmt(s200[active]!)} />}
                {rsi[active] !== null && <Row k="RSI" v={String(rsi[active])} />}
                {trades.filter((tr) => tr.date === a.date).map((tr, i) => (
                  <p key={i} className={tr.type === 'buy' ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                    {tr.type === 'buy' ? t('شراء {0} بـ {1}', [tr.quantity, fmt(tr.price)]) : t('بيع {0} بـ {1}', [tr.quantity, fmt(tr.price)])}
                  </p>
                ))}
              </div>
            )}
          </div>
        </PrivacyBlur>
        {!hasOhlc && <p className="text-xs text-slate-500">{t('لا توجد بيانات فتح وأعلى وأقل: أدخلها مع الأسعار لتظهر الشموع.')}</p>}
        {!hasRs && <p className="text-xs text-slate-500">{t('القوة النسبية تحتاج قيم EGX30 في نفس الأيام — أدخلها من «بيانات السوق».')}</p>}
        {s.relativeStrength && <p className="text-xs text-slate-500">{t('في آخر 3 أشهر: السهم {0}، المؤشر {1}.', [formatPercent(s.relativeStrength.stock), formatPercent(s.relativeStrength.index)])}</p>}
      </div>
    </Card>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <p className="flex justify-between gap-3">
      <span className="text-slate-500">{k}</span>
      <span className="tabular-nums" dir="ltr">
        {v}
      </span>
    </p>
  );
}

function Chip({ tone, children }: { tone: 'up' | 'down' | 'neutral'; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        'rounded-full px-2 py-0.5 font-semibold',
        tone === 'up' ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400' : tone === 'down' ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-400' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
      )}
    >
      {children}
    </span>
  );
}
