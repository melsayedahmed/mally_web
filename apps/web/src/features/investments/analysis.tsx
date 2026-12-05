/**
 * Performance and risk: time-weighted returns by period (deposits and
 * withdrawals removed) beside the benchmark over the same dates when a
 * licensed provider supplies it, historical volatility and maximum drawdown
 * from recorded values only, per-stock risk and monthly returns. Each figure
 * states its period, data coverage, currency and the reason when it cannot
 * be calculated reliably.
 */
import { formatNumber, formatPercent } from '@pfm/shared';
import {
  type BenchmarkStatus,
  type Drawdown,
  type InvestmentPerformanceAnalysis,
  type InvestmentPeriodComparison,
  type InvestmentPortfolioDetail,
  MAX_MEDIAN_GAP_DAYS,
  MIN_VOLATILITY_OBSERVATIONS,
  RETURN_PERIOD_LABELS,
  TRADING_DAYS_PER_YEAR,
  type Volatility,
  periodStart,
  today,
} from '@pfm/shared';
import { Info, LineChart, TrendingDown } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '../../components/ui/Card';
import { filterControl, segment, segmented } from '../../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatDate, formatShortDate, formatTimestamp } from '../../lib/format';
import { useAnalysis } from './hooks';
import { ChangeText, Kpi, PercentPill, PerformanceChart, niceTicks, useWidth } from './ui';
import { t as tl } from '@pfm/shared';
import { appLocale } from '@pfm/shared';
import { StackedTable } from '../../components/ui/StackedTable';

export const STATE_TEXT: Record<BenchmarkStatus['state'], string> = {
  not_configured: tl('لا يوجد مزود بيانات سوق مُفعّل على هذا الخادم، لذلك لا تتوفر أسعار إغلاق المؤشر. لا تُعرض أي قيم تقديرية بدلاً منها.'),
  pending_license: tl('مزود البيانات مُعدّ لكن لم يُؤكَّد ترخيص عرض بياناته بعد، لذلك لا يُستخدم.'),
  no_symbol: tl('المزود مُفعّل لكن لم يُحدَّد رمز المؤشر لديه (MARKET_DATA_BENCHMARKS).'),
  no_data: tl('المزود مُفعّل ولم تصل أسعار إغلاق للمؤشر بعد؛ تُجلب مع التحديث اليومي.'),
  active: '',
};

export function BenchmarkNote({ b }: { b: BenchmarkStatus }) {
  if (b.state !== 'active')
    return (
      <p className="flex items-start gap-1.5 rounded-lg bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
        <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span>
          {tl('المقارنة بمؤشر {0} غير متاحة: {1}', [b.name, STATE_TEXT[b.state]])}
        </span>
      </p>
    );
  return (
    <p className="text-xs leading-5 text-slate-500">
      {tl('{0} ({1}) — {2}. المصدر {3}، أسعار إغلاق يومية (متأخرة، ليست لحظية). آخر إغلاق {4}', [b.name, b.currency, b.description, b.providerName, b.last ? formatShortDate(b.last.date) : '—'])}
      {b.retrievedAt && tl(' · جُلب {0}', [formatTimestamp(b.retrievedAt)])}{tl('. العائدان بالجنيه المصري، فلا يوجد تحويل عملات.')}
    </p>
  );
}

const periodName = (r: InvestmentPeriodComparison) => (r.period === 'custom' ? tl('الفترة المحددة') : RETURN_PERIOD_LABELS[r.period]);

export function PeriodsTable({ rows, benchmark }: { rows: InvestmentPeriodComparison[]; benchmark: BenchmarkStatus }) {
  const withBenchmark = benchmark.state === 'active';
  return (
    <StackedTable className="relative -mx-4 overflow-x-auto sm:mx-0">
      <table className="w-full min-w-[560px] text-sm">
        <thead>
          <tr className="border-b border-slate-100 text-xs text-slate-500 dark:border-slate-800">
            <th className="px-3 py-2 text-start font-medium">{tl('الفترة')}</th>
            <th className="px-3 py-2 text-end font-medium" title={tl('الربح ÷ أقصى مبلغ كان في المحفظة خلال الفترة')}>{tl('على رأس المال')}</th>
            <th className="px-3 py-2 text-end font-medium" title={tl('يستبعد توقيت الإيداع والسحب؛ يُقارن بالمؤشر')}>{tl('مرجّح زمنياً')}</th>
            <th className="px-3 py-2 text-end font-medium">{tl('الربح في الفترة')}</th>
            {withBenchmark && <th className="px-3 py-2 text-end font-medium">{benchmark.name}</th>}
            {withBenchmark && <th className="px-3 py-2 text-end font-medium">{tl('الفرق (نقطة)')}</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
          {rows.map((r) => (
            <tr key={r.period}>
              <td className="px-3 py-2.5">
                <p className="font-semibold text-slate-800 dark:text-slate-100">{periodName(r)}</p>
                <p className="text-[11px] text-slate-500">
                  {r.available
                    ? tl('{0} إلى {1} · {2} قيمة مسجلة', [r.startsAtInception ? tl('من أول تسجيل') : tl('من {0}', [formatShortDate(r.baselineDate!)]), formatShortDate(r.endDate!), r.observations])
                    : r.reason === 'no_data'
                      ? tl('لا توجد قيم مسجلة كافية')
                      : tl('لا توجد قيمة مسجلة بعد بداية الفترة')}
                </p>
              </td>
              <td className="px-3 py-2.5 text-end">{r.capitalReturn ? <PercentPill percent={r.capitalReturn} /> : <span className="text-slate-400">—</span>}</td>
              <td className="px-3 py-2.5 text-end" title={r.smallStart ? (r.smallStart.adjustedTwr !== null ? tl('البداية كانت صغيرة ({0}); من {1}: {2}%', [r.smallStart.startValue, formatShortDate(r.smallStart.adjustedBaselineDate!), r.smallStart.adjustedTwr]) : tl('البداية كانت صغيرة ({0}): النسبة لا تعبّر عن فلوسك', [r.smallStart.startValue])) : undefined}>
                <PercentPill percent={r.twr} />
                {r.smallStart && <span className="block text-[10px] text-amber-700 dark:text-amber-400">{r.smallStart.adjustedTwr !== null ? tl('⚠ بداية صغيرة · من {0}: {1}%', [formatShortDate(r.smallStart.adjustedBaselineDate!), r.smallStart.adjustedTwr]) : tl('⚠ بداية صغيرة')}</span>}
              </td>
              <td className="px-3 py-2.5 text-end">{r.gain === null ? <span className="text-slate-400">—</span> : <ChangeText value={r.gain} bare />}</td>
              {withBenchmark && (
                <td className="px-3 py-2.5 text-end">
                  {r.benchmark?.available ? (
                    <PercentPill percent={r.benchmark.percent} />
                  ) : (
                    <span className="text-[11px] text-slate-500">{r.benchmark?.reason === 'start_missing' ? tl('لا إغلاق قرب البداية') : r.benchmark?.reason === 'end_missing' ? tl('لا إغلاق قرب النهاية') : tl('غير متاح')}</span>
                  )}
                </td>
              )}
              {withBenchmark && (
                <td className={cn('num [direction:rtl] px-3 py-2.5 text-end font-semibold', r.difference === null ? 'text-slate-400' : Number(r.difference) >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400')}>
                  {r.difference === null ? '—' : <span dir="ltr">{formatNumber(r.difference, { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' })}</span>}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </StackedTable>
  );
}

export const volReason = (v: Volatility) =>
  v.reason === 'irregular'
    ? tl('التسجيلات متباعدة (كل {0} يوم في المتوسط)؛ التقلب اليومي يحتاج أسعاراً يومية', [v.medianGapDays])
    : tl('يحتاج {0} تغيراً مسجلاً على الأقل (المتاح {1})', [MIN_VOLATILITY_OBSERVATIONS, v.observations]);

/** Fall from the running peak (≤ 0 %) over time; RTL time (newest on the left), one percent axis. */
export function DrawdownChart({ series }: { series: InvestmentPerformanceAnalysis['risk']['series'] }) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const height = 160;
  const M = { top: 10, bottom: 24, left: 6, right: 44 };
  const values = series.map((s) => Number(s.drawdown));
  const ticks = niceTicks(Math.min(-1, ...values), 0, 3);
  const yMin = ticks[0]!;
  const plotW = width - M.left - M.right;
  const plotH = height - M.top - M.bottom;
  const y = (v: number) => M.top + (v / (yMin || -1)) * plotH;
  const step = series.length > 1 ? plotW / (series.length - 1) : 0;
  const x = (i: number) => M.left + plotW - i * step;
  const line = series.map((s, i) => `${x(i)},${y(Number(s.drawdown))}`).join(' ');
  const area = `${x(0)},${y(0)} ${line} ${x(series.length - 1)},${y(0)}`;
  const every = Math.ceil(series.length / Math.max(1, Math.floor(plotW / 72)));
  return (
    <div ref={ref} className="relative" onMouseLeave={() => setActive(null)}>
      <svg width={width} height={height} role="img" aria-label={tl('الانخفاض من أعلى قيمة سابقة على التواريخ المسجلة')} className="block overflow-visible">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={M.left} x2={M.left + plotW} y1={y(t)} y2={y(t)} className="stroke-slate-100 dark:stroke-slate-800" strokeDasharray={t === 0 ? undefined : '3 3'} />
            <text x={M.left + plotW + 8} y={y(t)} dy="0.32em" className="fill-slate-400 text-[11px]" direction="ltr">
              {t}%
            </text>
          </g>
        ))}
        <polygon points={area} className="fill-rose-500/15" />
        <polyline points={line} fill="none" className="stroke-rose-500" strokeWidth="2" strokeLinejoin="round" />
        {series.map((s, i) =>
          i % every === 0 ? (
            <text key={s.date} x={x(i)} y={height - 6} textAnchor={i === series.length - 1 && series.length > 1 ? 'end' : 'middle'} className="fill-slate-400 text-[11px]">
              {formatShortDate(s.date)}
            </text>
          ) : null,
        )}
        {active !== null && <circle cx={x(active)} cy={y(Number(series[active]!.drawdown))} r="4" className="fill-rose-500 stroke-white dark:stroke-slate-900" strokeWidth="2" />}
        {series.map((s, i) => (
          <rect key={s.date} x={x(i) - Math.max(step, 20) / 2} y={M.top} width={Math.max(step, 20)} height={plotH} fill="transparent" tabIndex={0} className="outline-none" onMouseEnter={() => setActive(i)} onFocus={() => setActive(i)} onBlur={() => setActive(null)} aria-label={`${formatShortDate(s.date)}: ${s.drawdown}%`} />
        ))}
      </svg>
      {active !== null && series[active] && (
        <div role="tooltip" className="pointer-events-none absolute top-0 z-10 w-max -translate-x-1/2 rounded-lg bg-slate-900 px-3 py-1.5 text-xs text-white shadow-pop dark:bg-slate-700" style={{ left: Math.min(Math.max(x(active), 60), width - 60) }}>
          {formatDate(series[active]!.date)}: <span className="num" dir="ltr">{series[active]!.drawdown}%</span>{' '}{tl('من القمة')}
        </div>
      )}
    </div>
  );
}

const PRESETS = ['3m', '6m', '1y'] as const;

export function PerformanceAnalysisPanel({ detail }: { detail: InvestmentPortfolioDetail }) {
  const [range, setRange] = useState<{ from?: string; to?: string; preset?: (typeof PRESETS)[number] }>({});
  const q = useAnalysis(detail.portfolio.id, { from: range.from, to: range.to });
  const hasChart = detail.performance.filter((p) => p.value !== null).length >= 2;

  return (
    <div className="flex flex-col gap-5 p-4 sm:p-5">
      <section aria-labelledby="value-chart">
        <h3 id="value-chart" className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">
          {tl('قيمة المحفظة عبر الزمن')}
        </h3>
        {hasChart ? (
          <PerformanceChart points={detail.performance} height={220} />
        ) : (
          <EmptyState compact icon={<LineChart />} title={tl('لا يوجد سجل كافٍ للرسم')} description={tl('يظهر الرسم بعد تسجيل عمليات أو أسعار أو تقييمات في تاريخين مختلفين على الأقل.')} />
        )}
      </section>

      {q.isPending ? (
        <Skeleton className="h-48" />
      ) : q.isError ? (
        <ErrorState message={q.error instanceof ApiError ? q.error.message : tl('تعذر حساب الأداء')} onRetry={() => q.refetch()} />
      ) : (
        <AnalysisBody a={q.data} range={range} setRange={setRange} />
      )}
    </div>
  );
}

/** Volatility, maximum drawdown and data coverage, each available or with its reason. Shared with Portfolio Intelligence. */
export function RiskReadings({ volatility: v, maxDrawdown: dd, coverage }: { volatility: Volatility; maxDrawdown: Drawdown; coverage: InvestmentPerformanceAnalysis['coverage'] }) {
  return (
    <>
    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
      <Kpi label={tl('التقلب السنوي (تاريخي)')} hint={v.available ? tl('انحراف معياري للتغير اليومي {0}% × √{1} · {2} تغيراً', [v.stepStdev, TRADING_DAYS_PER_YEAR, v.observations]) : volReason(v)}>
        {v.available ? <span className="num">{v.annualized}%</span> : <span className="text-base text-slate-400">{tl('غير متاح')}</span>}
      </Kpi>
      <Kpi label={tl('أقصى انخفاض من قمة')} hint={dd.available ? (dd.troughDate ? tl('من {0} إلى {1} · {2}', [formatShortDate(dd.peakDate!), formatShortDate(dd.troughDate), dd.recoveryDate ? tl('تعافى {0}', [formatShortDate(dd.recoveryDate)]) : tl('لم يتعافَ بعد')]) : tl('لم تنخفض القيمة عن أي قمة سابقة في الفترة')) : tl('لا توجد قيمتان مسجلتان في الفترة')}>
        {dd.available ? (
          <span className={cn('num', Number(dd.percent) < 0 && 'text-rose-600 dark:text-rose-400')} dir="ltr">
            {dd.percent}%
          </span>
        ) : (
          <span className="text-base text-slate-400">{tl('غير متاح')}</span>
        )}
      </Kpi>
      <Kpi label={tl('تغطية البيانات')} hint={`${coverage.firstDate ? tl('من {0}', [formatShortDate(coverage.firstDate)]) : ''}${coverage.lastUpdate ? tl(' · آخر تحديث للأسعار {0}', [formatTimestamp(coverage.lastUpdate)]) : ''}`}>
        <span className="num">{coverage.points}</span> <span className="text-sm font-medium">{tl('قيمة مسجلة')}</span>
      </Kpi>
    </div>
    {(coverage.manualPrices || coverage.unpricedHoldings > 0 || coverage.staleHoldings > 0) && (
      <ul className="list-disc space-y-0.5 rounded-lg bg-amber-50 py-2 ps-7 pe-3 text-xs leading-5 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
        {coverage.manualPrices && <li>{tl('القيم مبنية على أسعار أدخلتها يدوياً في تواريخ متفرقة؛ الانخفاضات بين التسجيلات لا تظهر، فالمخاطر الفعلية قد تكون أكبر.')}</li>}
        {coverage.unpricedHoldings > 0 && <li>{tl('{0} سهم بدون سعر محسوب بتكلفته (لا يظهر له أي تغير).', [coverage.unpricedHoldings])}</li>}
        {coverage.staleHoldings > 0 && <li>{tl('{0} سهم سعره قديم.', [coverage.staleHoldings])}</li>}
      </ul>
    )}
    </>
  );
}

function AnalysisBody({ a, range, setRange }: { a: InvestmentPerformanceAnalysis; range: { from?: string; to?: string; preset?: (typeof PRESETS)[number] }; setRange: (r: { from?: string; to?: string; preset?: (typeof PRESETS)[number] }) => void }) {
  const v = a.risk.volatility;
  const dd = a.risk.maxDrawdown;
  const riskPeriod = range.from || range.to ? `${range.from ? formatShortDate(range.from) : tl('البداية')} – ${formatShortDate(range.to ?? a.asOf)}` : tl('آخر سنة');
  return (
    <>
      <section aria-labelledby="returns-title" className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id="returns-title" className="me-auto text-sm font-bold text-slate-800 dark:text-slate-100">
            {tl('العائد حسب الفترة')}{' '}<Badge tone="neutral" dot={false}>{tl('موزون زمنياً · ج.م')}</Badge>
          </h3>
        </div>
        <PeriodsTable rows={a.custom ? [...a.periods, a.custom] : a.periods} benchmark={a.benchmark} />
        <BenchmarkNote b={a.benchmark} />
        <details className="text-xs leading-5 text-slate-500">
          <summary className="cursor-pointer font-semibold text-slate-600 dark:text-slate-300">{tl('كيف يُحسب العائد؟')}</summary>
          <p className="mt-1">
            {tl('العائد الموزون زمنياً يربط تغيرات القيمة بين كل تاريخين مسجلين بعد استبعاد أثر الإيداعات والسحوبات (الإيداع يُحسب من بداية يومه والسحب حتى نهايته)، فلا يظهر رأس المال المضاف كربح. «الربح في الفترة» = القيمة في النهاية − القيمة في البداية − صافي رأس المال المضاف. القيمة في كل تاريخ تعتمد على آخر سعر مسجل في ذلك التاريخ أو قبله؛ السهم بلا سعر يُحسب بتكلفته. المؤشر يُقاس بين أقرب إغلاقين قبل نفس تاريخي بداية ونهاية المحفظة (بحد أقصى 7 أيام).')}
          </p>
        </details>
      </section>

      <section aria-labelledby="risk-title" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id="risk-title" className="me-auto text-sm font-bold text-slate-800 dark:text-slate-100">
            {tl('المخاطر التاريخية')}{' '}<Badge tone="neutral" dot={false}>{riskPeriod}</Badge>
          </h3>
          <div role="group" aria-label={tl('فترة التحليل')} className={segmented}>
            {PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={range.preset === p || (!range.preset && !range.from && p === '1y')}
                className={cn(segment(range.preset === p || (!range.preset && !range.from && p === '1y')), 'px-2.5 py-1')}
                onClick={() => setRange(p === '1y' ? {} : { from: periodStart(p, today())!, preset: p })}
              >
                {RETURN_PERIOD_LABELS[p]}
              </button>
            ))}
          </div>
          <input type="date" aria-label={tl('من تاريخ')} className={cn(filterControl, 'w-auto py-1')} value={range.from ?? ''} max={today()} onChange={(e) => setRange({ ...range, from: e.target.value || undefined, preset: undefined })} />
          <input type="date" aria-label={tl('إلى تاريخ')} className={cn(filterControl, 'w-auto py-1')} value={range.to ?? ''} max={today()} onChange={(e) => setRange({ ...range, to: e.target.value || undefined, preset: undefined })} />
        </div>
        <RiskReadings volatility={v} maxDrawdown={dd} coverage={a.coverage} />
        {a.risk.series.length >= 2 && (
          <div>
            <p className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
              <TrendingDown className="size-3.5" aria-hidden />{' '}{tl('الانخفاض من أعلى قيمة سابقة (عائد موزون زمنياً، بدون أثر الإيداع والسحب)')}
            </p>
            <DrawdownChart series={a.risk.series} />
          </div>
        )}
        <details className="text-xs leading-5 text-slate-500">
          <summary className="cursor-pointer font-semibold text-slate-600 dark:text-slate-300">{tl('ماذا تعني هذه المقاييس؟')}</summary>
          <ul className="mt-1 list-disc space-y-1 ps-5">
            <li>
              {tl('التقلب: مدى تذبذب العائد اليومي حول متوسطه (انحراف معياري للعينة)، مضروباً في √{0} (عدد تقريبي لأيام التداول في السنة). يُحسب فقط من {1} تغيراً على الأقل وتسجيلات لا يتجاوز متوسط تباعدها {2} أيام.', [TRADING_DAYS_PER_YEAR, MIN_VOLATILITY_OBSERVATIONS, MAX_MEDIAN_GAP_DAYS])}
            </li>
            <li>{tl('أقصى انخفاض: أكبر هبوط نسبي من أعلى قيمة سابقة إلى أدنى قيمة بعدها، على مؤشر العائد الموزون زمنياً.')}</li>
            <li>{tl('كلها نتائج تاريخية من بياناتك المسجلة، وليست توقعاً لما سيحدث. لا تُعرض مقاييس تحتاج معدلاً خالياً من المخاطر أو بيانات قطاعات غير متوفرة.')}</li>
          </ul>
        </details>
      </section>

      {a.stocks.length > 0 && (
        <section aria-labelledby="stock-risk-title">
          <h3 id="stock-risk-title" className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">
            {tl('المخاطر حسب السهم')}{' '}<span className="text-xs font-normal text-slate-500">{tl('(من أسعار السهم المسجلة · {0})', [riskPeriod])}</span>
          </h3>
          <StackedTable className="relative -mx-4 overflow-x-auto sm:mx-0">
            <table className="w-full min-w-[560px] text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-xs text-slate-500 dark:border-slate-800">
                  <th className="px-3 py-2 text-start font-medium">{tl('السهم')}</th>
                  <th className="px-3 py-2 text-end font-medium">{tl('الوزن')}</th>
                  <th className="px-3 py-2 text-end font-medium">{tl('أسعار مسجلة')}</th>
                  <th className="px-3 py-2 text-end font-medium">{tl('التقلب السنوي')}</th>
                  <th className="px-3 py-2 text-end font-medium">{tl('أقصى انخفاض')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {a.stocks.map((s) => (
                  <tr key={s.assetId}>
                    <td className="px-3 py-2.5">
                      <p className="font-semibold">{s.name}</p>
                      <p className="text-[11px] text-slate-500">{s.priceSource === 'manual' ? tl('أسعار يدوية') : tl('أسعار المزود')}</p>
                    </td>
                    <td className="num [direction:rtl] px-3 py-2.5 text-end">{s.weight ? formatPercent(s.weight, { keepDecimals: true }) : '—'}</td>
                    <td className="num [direction:rtl] px-3 py-2.5 text-end">{s.observations + (s.observations ? 1 : 0)}</td>
                    <td className="px-3 py-2.5 text-end">{s.volatility.available ? <span className="num">{s.volatility.annualized}%</span> : <span className="text-[11px] text-slate-500">{s.volatility.reason === 'irregular' ? tl('تسجيلات متباعدة') : tl('بيانات غير كافية')}</span>}</td>
                    <td className="px-3 py-2.5 text-end">
                      {s.maxDrawdown.available ? (
                        <span className="num" dir="ltr">
                          {s.maxDrawdown.percent}%
                        </span>
                      ) : (
                        <span className="text-[11px] text-slate-500">{tl('بيانات غير كافية')}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </StackedTable>
          <p className="mt-1 text-[11px] text-slate-500">{tl('لا تتوفر بيانات قطاعات للأسهم، لذلك لا يُعرض تقسيم حسب القطاع. التقلب لكل سهم منفصل ولا يجمع ارتباطات الأسهم ببعضها.')}</p>
        </section>
      )}

      {a.risk.monthly.length > 0 && (
        <section aria-labelledby="monthly-title">
          <h3 id="monthly-title" className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">
            {tl('العائد الشهري')}{' '}<span className="text-xs font-normal text-slate-500">{tl('(موزون زمنياً)')}</span>
          </h3>
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
            {a.risk.monthly.map((m) => (
              <li key={m.month} className="rounded-lg px-2.5 py-2 ring-1 ring-slate-200/70 dark:ring-slate-800">
                <p className="text-[11px] text-slate-500">{new Intl.DateTimeFormat(appLocale(), { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${m.month}-01T00:00:00Z`))}</p>
                <PercentPill percent={m.return} className="mt-0.5" />
                {m.since.slice(0, 7) !== m.month && <p className="mt-0.5 text-[10px] text-slate-500">{tl('يشمل التغير منذ {0}', [formatShortDate(m.since)])}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
