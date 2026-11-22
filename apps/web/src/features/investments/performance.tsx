/**
 * Performance measurement of a portfolio (EGX upgrade, phase 2): the time-weighted return (your choices), the
 * money-weighted return / XIRR (your money), the Egyptian benchmarks, the real and dollar returns, each stock's part of
 * the gain and what the costs took. Every figure without enough data says so instead of showing a number.
 */
import { type BenchmarkComparison, type Measured, type PerformanceReport, RETURN_PERIOD_LABELS, formatPercent, t, today } from '@pfm/shared';
import { Info } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { segment, segmented } from '../../components/ui/Filters';
import { ErrorState, SkeletonPage } from '../../components/ui/States';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatDate } from '../../lib/format';
import { type ReportQuery, usePerformanceReport } from './market-data-hooks';
import { Kpi, PercentPill } from './ui';

const PERIODS = ['1m', '3m', '6m', 'ytd', '1y', '3y', 'all'] as const;
const periodLabel = (p: (typeof PERIODS)[number]) => (p === '3y' ? t('3 سنوات') : RETURN_PERIOD_LABELS[p]);

const REASON: Record<string, string> = {
  no_data: t('لا توجد بيانات — أدخلها من «بيانات السوق»'),
  starts_after: t('لا توجد قيمة في بداية الفترة'),
  too_short: t('الفترة قصيرة'),
  no_solution: t('لا يمكن حسابه من هذه التدفقات'),
  no_flows: t('لا توجد تدفقات'),
};
const reasonOf = (m: { available: false; reason: string }) => REASON[m.reason] ?? t('غير متاح');

/** The period picker: the standard periods, or two dates. */
export function PeriodPicker({ value, onChange }: { value: ReportQuery; onChange: (q: ReportQuery) => void }) {
  const custom = 'from' in value;
  const [from, setFrom] = useState(custom ? value.from : '');
  const [to, setTo] = useState(custom ? value.to : today());
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div role="tablist" aria-label={t('الفترة')} className={cn(segmented, 'max-w-full overflow-x-auto')}>
        {PERIODS.map((p) => (
          <button key={p} role="tab" aria-selected={!custom && value.period === p} className={cn(segment(!custom && value.period === p), 'whitespace-nowrap px-2.5 py-1.5 text-sm')} onClick={() => onChange({ period: p })}>
            {periodLabel(p)}
          </button>
        ))}
      </div>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (from && to && from < to) onChange({ from, to });
        }}
      >
        <label className="flex flex-col gap-1 text-xs text-slate-600 dark:text-slate-400">
          {t('من')}
          <input type="date" value={from} max={to || today()} onChange={(e) => setFrom(e.target.value)} className="rounded-lg bg-white px-2 py-1.5 text-sm ring-1 ring-slate-300 dark:bg-slate-950 dark:ring-slate-700" dir="ltr" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-600 dark:text-slate-400">
          {t('إلى')}
          <input type="date" value={to} max={today()} onChange={(e) => setTo(e.target.value)} className="rounded-lg bg-white px-2 py-1.5 text-sm ring-1 ring-slate-300 dark:bg-slate-950 dark:ring-slate-700" dir="ltr" />
        </label>
        <button type="submit" disabled={!from || !to || from >= to} className={cn(segment(custom), 'rounded-lg px-3 py-1.5 text-sm ring-1 ring-slate-200 disabled:opacity-50 dark:ring-slate-700')}>
          {t('فترة مخصصة')}
        </button>
      </form>
    </div>
  );
}

function MeasuredText({ m }: { m: Measured }) {
  if (!m.available) return <span className="text-xs font-normal text-slate-500">{reasonOf(m)}</span>;
  return <PercentPill percent={m.percent} />;
}

export function PerformanceView({ portfolioId }: { portfolioId: number }) {
  const [query, setQuery] = useState<ReportQuery>({ period: '1y' });
  const q = usePerformanceReport(portfolioId, query);
  return (
    <div className="flex flex-col gap-5">
      <PeriodPicker value={query} onChange={setQuery} />
      {q.isPending ? (
        <SkeletonPage stats={4} panels={2} table />
      ) : q.isError ? (
        <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل تقرير الأداء')} onRetry={() => void q.refetch()} />
      ) : (
        <Report r={q.data} />
      )}
    </div>
  );
}

function Report({ r }: { r: PerformanceReport }) {
  if (!r.twr.available) {
    return (
      <Card className="p-5 text-sm text-slate-600 dark:text-slate-300">
        {t('لا توجد قيم مسجلة كافية لهذه الفترة: سجّل عمليات وأسعاراً للمحفظة أولاً.')}{' '}
        <Link to="/investments/prices" className="font-semibold text-brand-700 underline-offset-2 hover:underline dark:text-brand-300">
          {t('إدخال الأسعار')}
        </Link>
      </Card>
    );
  }
  const tbill = r.benchmarks.find((b) => b.id === 'tbill_91');
  return (
    <div className="flex flex-col gap-5">
      <p className="text-xs text-slate-500">
        {t('من {0} إلى {1}', [formatDate(r.twr.baselineDate!), formatDate(r.twr.endDate!)])}
        {r.averageCapital && (
          <>
            {' · '}
            {t('متوسط رأس المال')} <MoneyText value={r.averageCapital} />
          </>
        )}
      </p>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label={t('العائد المرجّح بالزمن (TWR)')} emphasis hint={r.twr.annual ? t('سنوياً {0}', [formatPercent(r.twr.annual)]) : t('يقيس جودة اختياراتك، بعيداً عن توقيت إيداعاتك')}>
          <PercentPill percent={r.twr.percent} className="text-base" />
        </Kpi>
        <Kpi label={t('العائد المرجّح بالفلوس (XIRR)')} hint={r.mwr.available ? t('سنوياً {0} — ما حدث لفلوسك فعلاً', [formatPercent(r.mwr.annual)]) : reasonOf(r.mwr)}>
          {r.mwr.available ? <PercentPill percent={r.mwr.period} className="text-base" /> : <span className="text-slate-400">—</span>}
        </Kpi>
        <Kpi label={t('العائد الحقيقي (بعد التضخم)')} hint={r.inflation.available ? t('التضخم {0}{1}', [formatPercent(r.inflation.percent), r.inflation.method === 'annual_rate' ? ` ${t('(تقريبي من المعدل السنوي)')}` : '']) : reasonOf(r.inflation)}>
          {r.real !== null ? <PercentPill percent={r.real} className="text-base" /> : <span className="text-slate-400">—</span>}
        </Kpi>
        <Kpi
          label={t('العائد بالدولار')}
          hint={r.dollar.available ? t('الجنيه {0} أمام الدولار ({1} ← {2})', [formatPercent(r.dollar.poundChange), r.dollar.rateFrom.replace(/\.?0+$/, ''), r.dollar.rateTo.replace(/\.?0+$/, '')]) : reasonOf(r.dollar)}
        >
          {r.dollar.available ? <PercentPill percent={r.dollar.percent} className="text-base" /> : <span className="text-slate-400">—</span>}
        </Kpi>
      </div>
      {tbill && tbill.result.available && r.twr.percent && (
        <p className={cn('rounded-xl px-4 py-3 text-sm ring-1', Number(tbill.difference) >= 0 ? 'bg-emerald-50 text-emerald-900 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-100 dark:ring-emerald-900' : 'bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-100 dark:ring-amber-900')}>
          {Number(tbill.difference) >= 0
            ? t('البورصة كانت تستاهل المخاطرة في هذه الفترة: محفظتك سبقت أذون الخزانة بـ {0} نقطة مئوية.', [tbill.difference!])
            : t('أذون الخزانة كانت أفضل في هذه الفترة: محفظتك تأخرت عنها بـ {0} نقطة مئوية بمخاطرة أعلى.', [String(Math.abs(Number(tbill.difference)))])}
        </p>
      )}

      <Card>
        <CardHeader title={t('المقارنة بالمعايير المصرية')} subtitle={t('نفس تواريخ محفظتك بالضبط. المعيار بلا بيانات كافية يظهر بدون رقم.')} />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[32rem] text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-900/60">
              <tr>
                <th scope="col" className="px-4 py-2 text-start font-semibold">{t('المعيار')}</th>
                <th scope="col" className="px-4 py-2 text-start font-semibold">{t('عائده')}</th>
                <th scope="col" className="px-4 py-2 text-start font-semibold">{t('محفظتك مقارنة به')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {r.benchmarks.map((b: BenchmarkComparison) => (
                <tr key={b.id}>
                  <th scope="row" className="px-4 py-2 text-start font-medium text-slate-800 dark:text-slate-100" dir="auto">
                    {b.kind === 'index' ? b.label : t(b.label)}
                  </th>
                  <td className="px-4 py-2">
                    <MeasuredText m={b.result} />
                  </td>
                  <td className="px-4 py-2">{b.difference !== null ? <PercentPill percent={b.difference} /> : <span className="text-slate-400">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="flex items-start gap-1.5 px-4 py-3 text-xs text-slate-500">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>
            {t('مؤشر EGX30 العادي لا يشمل التوزيعات؛ قارن بـ EGX30 بالعائد الكلي إن كنت تحصل على كوبونات. أذون الخزانة: ما كنت ستكسبه لو بقيت الفلوس في الأذون بآخر عائد مسجل.')}{' '}
            <Link to="/investments/prices?tab=benchmarks" className="font-semibold text-brand-700 hover:underline dark:text-brand-300">
              {t('أدخل قيم المعايير')}
            </Link>
            {' · '}
            <Link to="/settings/preferences#exchange-rates" className="font-semibold text-brand-700 hover:underline dark:text-brand-300">
              {t('أسعار الدولار')}
            </Link>
          </span>
        </p>
      </Card>

      <Card>
        <CardHeader title={t('تفكيك الأرباح: مساهمة كل سهم')} subtitle={t('ربح السهم في الفترة = قيمته في النهاية − قيمته في البداية − ما اشتريته + ما بعته + التوزيعات. المساهمة = ربحه ÷ متوسط رأس مال المحفظة.')} />
        {r.contributions.length === 0 ? (
          <p className="p-5 text-sm text-slate-500">{t('لا توجد أسهم في هذه الفترة')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-900/60">
                <tr>
                  {[t('السهم'), t('المحقق'), t('غير المحقق'), t('التوزيعات'), t('الربح'), t('المساهمة')].map((h) => (
                    <th key={h} scope="col" className="px-4 py-2 text-start font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {r.contributions.map((c) => (
                  <tr key={c.assetId}>
                    <th scope="row" className="px-4 py-2 text-start font-medium" dir="auto">
                      {c.name}
                      {c.symbol && (
                        <span className="ms-1.5 font-mono text-[11px] text-slate-500" dir="ltr">
                          {c.symbol}
                        </span>
                      )}
                    </th>
                    <td className="px-4 py-2"><MoneyText value={c.realized} signed colored /></td>
                    <td className="px-4 py-2"><MoneyText value={c.unrealized} signed colored /></td>
                    <td className="px-4 py-2"><MoneyText value={c.dividends} /></td>
                    <td className="px-4 py-2 font-semibold"><MoneyText value={c.gain} signed colored /></td>
                    <td className="px-4 py-2">
                      <ContributionBar value={c.contribution} max={Math.max(...r.contributions.map((x) => Math.abs(Number(x.contribution ?? 0))), 0.01)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <CardHeader title={t('أثر المصاريف ومعدل الدوران')} subtitle={t('العمولات والضرائب في الفترة، وكم أكلت من رأس المال، وكم مرة دار رأس المال في البيع والشراء.')} />
        <div className="grid grid-cols-2 gap-3 p-4 sm:p-5 lg:grid-cols-4">
          <Kpi label={t('إجمالي المصاريف')} hint={t('عمولات {0} · ضرائب {1}', [r.fees.tradeFees, r.fees.tradeTaxes])}>
            <MoneyText value={r.fees.total} />
          </Kpi>
          <Kpi label={t('أكلت من العائد')} hint={t('المصاريف ÷ متوسط رأس المال')}>
            {r.fees.dragPercent !== null ? <span className="num">{formatPercent(r.fees.dragPercent)}</span> : <span className="text-slate-400">—</span>}
          </Kpi>
          <Kpi label={t('حجم التداول')} hint={t('مصاريف أخرى {0} · ضريبة التوزيعات {1}', [r.fees.otherFees, r.fees.dividendTaxes])}>
            <MoneyText value={r.fees.traded} />
          </Kpi>
          <Kpi label={t('معدل الدوران السنوي')} hint={t('الأقل من المشتريات والمبيعات ÷ متوسط رأس المال')}>
            {r.fees.turnoverPercent !== null ? <span className="num">{formatPercent(r.fees.turnoverPercent)}</span> : <span className="text-slate-400">—</span>}
          </Kpi>
        </div>
      </Card>
    </div>
  );
}

function ContributionBar({ value, max }: { value: string | null; max: number }) {
  if (value === null) return <span className="text-slate-400">—</span>;
  const v = Number(value);
  const w = Math.min(100, (Math.abs(v) / max) * 100);
  return (
    <span className="flex items-center gap-2">
      <span className="relative h-2 w-20 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" aria-hidden>
        <span className={cn('absolute inset-y-0 start-0 rounded-full', v >= 0 ? 'bg-emerald-500' : 'bg-rose-500')} style={{ width: `${w}%` }} />
      </span>
      <span className="num text-xs font-semibold" dir="ltr">
        {v > 0 ? '+' : ''}
        {value}
      </span>
    </span>
  );
}
