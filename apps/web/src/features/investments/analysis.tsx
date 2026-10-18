/**
 * Performance and risk: time-weighted returns by period (deposits and
 * withdrawals removed) beside the benchmark over the same dates when a
 * licensed provider supplies it, historical volatility and maximum drawdown
 * from recorded values only, per-stock risk and monthly returns. Each figure
 * states its period, data coverage, currency and the reason when it cannot
 * be calculated reliably.
 */
import {
  type BenchmarkStatus,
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
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { useAnalysis } from './hooks';
import { ChangeText, Kpi, PercentPill, PerformanceChart, niceTicks, useWidth } from './ui';

export const STATE_TEXT: Record<BenchmarkStatus['state'], string> = {
  not_configured: 'لا يوجد مزود بيانات سوق مُفعّل على هذا الخادم، لذلك لا تتوفر أسعار إغلاق المؤشر. لا تُعرض أي قيم تقديرية بدلاً منها.',
  pending_license: 'مزود البيانات مُعدّ لكن لم يُؤكَّد ترخيص عرض بياناته بعد، لذلك لا يُستخدم.',
  no_symbol: 'المزود مُفعّل لكن لم يُحدَّد رمز المؤشر لديه (MARKET_DATA_BENCHMARKS).',
  no_data: 'المزود مُفعّل ولم تصل أسعار إغلاق للمؤشر بعد؛ تُجلب مع التحديث اليومي.',
  active: '',
};

export function BenchmarkNote({ b }: { b: BenchmarkStatus }) {
  if (b.state !== 'active')
    return (
      <p className="flex items-start gap-1.5 rounded-lg bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
        <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span>
          المقارنة بمؤشر {b.name} غير متاحة: {STATE_TEXT[b.state]}
        </span>
      </p>
    );
  return (
    <p className="text-xs leading-5 text-slate-500">
      {b.name} ({b.currency}) — {b.description}. المصدر {b.providerName}، أسعار إغلاق يومية (متأخرة، ليست لحظية). آخر إغلاق {b.last ? formatShortDate(b.last.date) : '—'}
      {b.retrievedAt && ` · جُلب ${formatTimestamp(b.retrievedAt)}`}. العائدان بالجنيه المصري، فلا يوجد تحويل عملات.
    </p>
  );
}

const periodName = (r: InvestmentPeriodComparison) => (r.period === 'custom' ? 'الفترة المحددة' : RETURN_PERIOD_LABELS[r.period]);

function PeriodsTable({ rows, benchmark }: { rows: InvestmentPeriodComparison[]; benchmark: BenchmarkStatus }) {
  const withBenchmark = benchmark.state === 'active';
  return (
    <div className="relative -mx-4 overflow-x-auto sm:mx-0">
      <table className="w-full min-w-[560px] text-sm">
        <thead>
          <tr className="border-b border-slate-100 text-xs text-slate-500 dark:border-slate-800">
            <th className="px-3 py-2 text-start font-medium">الفترة</th>
            <th className="px-3 py-2 text-end font-medium">عائد المحفظة</th>
            <th className="px-3 py-2 text-end font-medium">الربح في الفترة</th>
            {withBenchmark && <th className="px-3 py-2 text-end font-medium">{benchmark.name}</th>}
            {withBenchmark && <th className="px-3 py-2 text-end font-medium">الفرق (نقطة)</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
          {rows.map((r) => (
            <tr key={r.period}>
              <td className="px-3 py-2.5">
                <p className="font-semibold text-slate-800 dark:text-slate-100">{periodName(r)}</p>
                <p className="text-[11px] text-slate-500">
                  {r.available
                    ? `${r.startsAtInception ? 'من أول تسجيل' : `من ${formatShortDate(r.baselineDate!)}`} إلى ${formatShortDate(r.endDate!)} · ${r.observations} قيمة مسجلة`
                    : r.reason === 'no_data'
                      ? 'لا توجد قيم مسجلة كافية'
                      : 'لا توجد قيمة مسجلة بعد بداية الفترة'}
                </p>
              </td>
              <td className="px-3 py-2.5 text-end">
                <PercentPill percent={r.twr} />
              </td>
              <td className="px-3 py-2.5 text-end">{r.gain === null ? <span className="text-slate-400">—</span> : <ChangeText value={r.gain} bare />}</td>
              {withBenchmark && (
                <td className="px-3 py-2.5 text-end">
                  {r.benchmark?.available ? (
                    <PercentPill percent={r.benchmark.percent} />
                  ) : (
                    <span className="text-[11px] text-slate-500">{r.benchmark?.reason === 'start_missing' ? 'لا إغلاق قرب البداية' : r.benchmark?.reason === 'end_missing' ? 'لا إغلاق قرب النهاية' : 'غير متاح'}</span>
                  )}
                </td>
              )}
              {withBenchmark && (
                <td className={cn('num [direction:rtl] px-3 py-2.5 text-end font-semibold', r.difference === null ? 'text-slate-400' : Number(r.difference) >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400')}>
                  {r.difference === null ? '—' : <span dir="ltr">{`${Number(r.difference) > 0 ? '+' : Number(r.difference) < 0 ? '−' : ''}${Math.abs(Number(r.difference)).toFixed(2)}`}</span>}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const volReason = (v: Volatility) =>
  v.reason === 'irregular'
    ? `التسجيلات متباعدة (كل ${v.medianGapDays} يوم في المتوسط)؛ التقلب اليومي يحتاج أسعاراً يومية`
    : `يحتاج ${MIN_VOLATILITY_OBSERVATIONS} تغيراً مسجلاً على الأقل (المتاح ${v.observations})`;

/** Fall from the running peak (≤ 0 %) over time; RTL time (newest on the left), one percent axis. */
function DrawdownChart({ series }: { series: InvestmentPerformanceAnalysis['risk']['series'] }) {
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
      <svg width={width} height={height} role="img" aria-label="الانخفاض من أعلى قيمة سابقة على التواريخ المسجلة" className="block overflow-visible">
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
          {formatShortDate(series[active]!.date)}: <span className="num" dir="ltr">{series[active]!.drawdown}%</span> من القمة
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
          قيمة المحفظة عبر الزمن
        </h3>
        {hasChart ? (
          <PerformanceChart points={detail.performance} height={220} />
        ) : (
          <EmptyState compact icon={<LineChart />} title="لا يوجد سجل كافٍ للرسم" description="يظهر الرسم بعد تسجيل عمليات أو أسعار أو تقييمات في تاريخين مختلفين على الأقل." />
        )}
      </section>

      {q.isPending ? (
        <Skeleton className="h-48" />
      ) : q.isError ? (
        <ErrorState message={q.error instanceof ApiError ? q.error.message : 'تعذر حساب الأداء'} onRetry={() => q.refetch()} />
      ) : (
        <AnalysisBody a={q.data} range={range} setRange={setRange} />
      )}
    </div>
  );
}

function AnalysisBody({ a, range, setRange }: { a: InvestmentPerformanceAnalysis; range: { from?: string; to?: string; preset?: (typeof PRESETS)[number] }; setRange: (r: { from?: string; to?: string; preset?: (typeof PRESETS)[number] }) => void }) {
  const v = a.risk.volatility;
  const dd = a.risk.maxDrawdown;
  const riskPeriod = range.from || range.to ? `${range.from ? formatShortDate(range.from) : 'البداية'} – ${formatShortDate(range.to ?? a.asOf)}` : 'آخر سنة';
  return (
    <>
      <section aria-labelledby="returns-title" className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id="returns-title" className="me-auto text-sm font-bold text-slate-800 dark:text-slate-100">
            العائد حسب الفترة <Badge tone="neutral" dot={false}>موزون زمنياً · ج.م</Badge>
          </h3>
        </div>
        <PeriodsTable rows={a.custom ? [...a.periods, a.custom] : a.periods} benchmark={a.benchmark} />
        <BenchmarkNote b={a.benchmark} />
        <details className="text-xs leading-5 text-slate-500">
          <summary className="cursor-pointer font-semibold text-slate-600 dark:text-slate-300">كيف يُحسب العائد؟</summary>
          <p className="mt-1">
            العائد الموزون زمنياً يربط تغيرات القيمة بين كل تاريخين مسجلين بعد استبعاد أثر الإيداعات والسحوبات (الإيداع يُحسب من بداية يومه والسحب حتى نهايته)، فلا يظهر رأس المال المضاف كربح. «الربح في الفترة» = القيمة في النهاية − القيمة في البداية − صافي رأس المال المضاف.
            القيمة في كل تاريخ تعتمد على آخر سعر مسجل في ذلك التاريخ أو قبله؛ السهم بلا سعر يُحسب بتكلفته. المؤشر يُقاس بين أقرب إغلاقين قبل نفس تاريخي بداية ونهاية المحفظة (بحد أقصى 7 أيام).
          </p>
        </details>
      </section>

      <section aria-labelledby="risk-title" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id="risk-title" className="me-auto text-sm font-bold text-slate-800 dark:text-slate-100">
            المخاطر التاريخية <Badge tone="neutral" dot={false}>{riskPeriod}</Badge>
          </h3>
          <div role="group" aria-label="فترة التحليل" className={segmented}>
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
          <input type="date" aria-label="من تاريخ" className={cn(filterControl, 'w-auto py-1')} value={range.from ?? ''} max={today()} onChange={(e) => setRange({ ...range, from: e.target.value || undefined, preset: undefined })} />
          <input type="date" aria-label="إلى تاريخ" className={cn(filterControl, 'w-auto py-1')} value={range.to ?? ''} max={today()} onChange={(e) => setRange({ ...range, to: e.target.value || undefined, preset: undefined })} />
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <Kpi label="التقلب السنوي (تاريخي)" hint={v.available ? `انحراف معياري للتغير اليومي ${v.stepStdev}% × √${TRADING_DAYS_PER_YEAR} · ${v.observations} تغيراً` : volReason(v)}>
            {v.available ? <span className="num">{v.annualized}%</span> : <span className="text-base text-slate-400">غير متاح</span>}
          </Kpi>
          <Kpi label="أقصى انخفاض من قمة" hint={dd.available ? (dd.troughDate ? `من ${formatShortDate(dd.peakDate!)} إلى ${formatShortDate(dd.troughDate)} · ${dd.recoveryDate ? `تعافى ${formatShortDate(dd.recoveryDate)}` : 'لم يتعافَ بعد'}` : 'لم تنخفض القيمة عن أي قمة سابقة في الفترة') : 'لا توجد قيمتان مسجلتان في الفترة'}>
            {dd.available ? (
              <span className={cn('num', Number(dd.percent) < 0 && 'text-rose-600 dark:text-rose-400')} dir="ltr">
                {dd.percent}%
              </span>
            ) : (
              <span className="text-base text-slate-400">غير متاح</span>
            )}
          </Kpi>
          <Kpi label="تغطية البيانات" hint={`${a.coverage.firstDate ? `من ${formatShortDate(a.coverage.firstDate)}` : ''}${a.coverage.lastUpdate ? ` · آخر تحديث للأسعار ${formatTimestamp(a.coverage.lastUpdate)}` : ''}`}>
            <span className="num">{a.coverage.points}</span> <span className="text-sm font-medium">قيمة مسجلة</span>
          </Kpi>
        </div>
        {(a.coverage.manualPrices || a.coverage.unpricedHoldings > 0 || a.coverage.staleHoldings > 0) && (
          <ul className="list-disc space-y-0.5 rounded-lg bg-amber-50 py-2 ps-7 pe-3 text-xs leading-5 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
            {a.coverage.manualPrices && <li>القيم مبنية على أسعار أدخلتها يدوياً في تواريخ متفرقة؛ الانخفاضات بين التسجيلات لا تظهر، فالمخاطر الفعلية قد تكون أكبر.</li>}
            {a.coverage.unpricedHoldings > 0 && <li>{a.coverage.unpricedHoldings} سهم بدون سعر محسوب بتكلفته (لا يظهر له أي تغير).</li>}
            {a.coverage.staleHoldings > 0 && <li>{a.coverage.staleHoldings} سهم سعره قديم.</li>}
          </ul>
        )}
        {a.risk.series.length >= 2 && (
          <div>
            <p className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
              <TrendingDown className="size-3.5" aria-hidden /> الانخفاض من أعلى قيمة سابقة (عائد موزون زمنياً، بدون أثر الإيداع والسحب)
            </p>
            <DrawdownChart series={a.risk.series} />
          </div>
        )}
        <details className="text-xs leading-5 text-slate-500">
          <summary className="cursor-pointer font-semibold text-slate-600 dark:text-slate-300">ماذا تعني هذه المقاييس؟</summary>
          <ul className="mt-1 list-disc space-y-1 ps-5">
            <li>
              التقلب: مدى تذبذب العائد اليومي حول متوسطه (انحراف معياري للعينة)، مضروباً في √{TRADING_DAYS_PER_YEAR} (عدد تقريبي لأيام التداول في السنة). يُحسب فقط من {MIN_VOLATILITY_OBSERVATIONS} تغيراً على الأقل وتسجيلات لا يتجاوز متوسط تباعدها {MAX_MEDIAN_GAP_DAYS} أيام.
            </li>
            <li>أقصى انخفاض: أكبر هبوط نسبي من أعلى قيمة سابقة إلى أدنى قيمة بعدها، على مؤشر العائد الموزون زمنياً.</li>
            <li>كلها نتائج تاريخية من بياناتك المسجلة، وليست توقعاً لما سيحدث. لا تُعرض مقاييس تحتاج معدلاً خالياً من المخاطر أو بيانات قطاعات غير متوفرة.</li>
          </ul>
        </details>
      </section>

      {a.stocks.length > 0 && (
        <section aria-labelledby="stock-risk-title">
          <h3 id="stock-risk-title" className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">
            المخاطر حسب السهم <span className="text-xs font-normal text-slate-500">(من أسعار السهم المسجلة · {riskPeriod})</span>
          </h3>
          <div className="relative -mx-4 overflow-x-auto sm:mx-0">
            <table className="w-full min-w-[560px] text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-xs text-slate-500 dark:border-slate-800">
                  <th className="px-3 py-2 text-start font-medium">السهم</th>
                  <th className="px-3 py-2 text-end font-medium">الوزن</th>
                  <th className="px-3 py-2 text-end font-medium">أسعار مسجلة</th>
                  <th className="px-3 py-2 text-end font-medium">التقلب السنوي</th>
                  <th className="px-3 py-2 text-end font-medium">أقصى انخفاض</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {a.stocks.map((s) => (
                  <tr key={s.assetId}>
                    <td className="px-3 py-2.5">
                      <p className="font-semibold">{s.name}</p>
                      <p className="text-[11px] text-slate-500">{s.priceSource === 'manual' ? 'أسعار يدوية' : 'أسعار المزود'}</p>
                    </td>
                    <td className="num [direction:rtl] px-3 py-2.5 text-end">{s.weight ? `${s.weight}%` : '—'}</td>
                    <td className="num [direction:rtl] px-3 py-2.5 text-end">{s.observations + (s.observations ? 1 : 0)}</td>
                    <td className="px-3 py-2.5 text-end">{s.volatility.available ? <span className="num">{s.volatility.annualized}%</span> : <span className="text-[11px] text-slate-500">{s.volatility.reason === 'irregular' ? 'تسجيلات متباعدة' : 'بيانات غير كافية'}</span>}</td>
                    <td className="px-3 py-2.5 text-end">
                      {s.maxDrawdown.available ? (
                        <span className="num" dir="ltr">
                          {s.maxDrawdown.percent}%
                        </span>
                      ) : (
                        <span className="text-[11px] text-slate-500">بيانات غير كافية</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-1 text-[11px] text-slate-500">لا تتوفر بيانات قطاعات للأسهم، لذلك لا يُعرض تقسيم حسب القطاع. التقلب لكل سهم منفصل ولا يجمع ارتباطات الأسهم ببعضها.</p>
        </section>
      )}

      {a.risk.monthly.length > 0 && (
        <section aria-labelledby="monthly-title">
          <h3 id="monthly-title" className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">
            العائد الشهري <span className="text-xs font-normal text-slate-500">(موزون زمنياً)</span>
          </h3>
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
            {a.risk.monthly.map((m) => (
              <li key={m.month} className="rounded-lg px-2.5 py-2 ring-1 ring-slate-200/70 dark:ring-slate-800">
                <p className="text-[11px] text-slate-500">{new Intl.DateTimeFormat('ar-EG-u-nu-latn', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${m.month}-01T00:00:00Z`))}</p>
                <PercentPill percent={m.return} className="mt-0.5" />
                {m.since.slice(0, 7) !== m.month && <p className="mt-0.5 text-[10px] text-slate-500">يشمل التغير منذ {formatShortDate(m.since)}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
