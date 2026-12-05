import { type AnnualInvestmentReport, EGX_SECTORS, type MonthlyReportResponse, type SectorWeight, appLocale, formatPercent, t, today } from '@pfm/shared';
import { useQuery } from '@tanstack/react-query';
import { Crown, FileText } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { Card, CardHeader, MoneyText } from '../components/ui/Card';
import { segment, segmented } from '../components/ui/Filters';
import { EmptyState, ErrorState, SkeletonPage } from '../components/ui/States';
import { INVESTMENTS_KEY, useInvestments } from '../features/investments/hooks';
import { InvestmentSectionNav } from '../features/investments/section-nav';
import { Kpi, PercentPill, formatPrice } from '../features/investments/ui';
import { api, ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatShortDate } from '../lib/format';

const MONTHS = new Intl.DateTimeFormat(appLocale(), { month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthLabel = (ym: string) => MONTHS.format(new Date(`${ym}-01T00:00:00Z`));
const sectorName = (s: SectorWeight) => (s.code ? t(EGX_SECTORS.find((x) => x.code === s.code)!.ar) : (s.label ?? t('غير مصنف')));
const select = 'rounded-lg bg-white px-2 py-1.5 text-sm ring-1 ring-slate-300 dark:bg-slate-950 dark:ring-slate-700';

/** /investments/reports — the year in one page (fees, taxes, dividends, realized) and the monthly report (Pro). */
export function InvestmentReportsPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'monthly' ? 'monthly' : 'annual';
  const set = (k: string, v: string) => setParams((p) => (p.set(k, v), p), { replace: true });
  return (
    <div className="flex flex-col gap-5">
      <InvestmentSectionNav />
      <div>
        <h1 className="text-xl font-bold text-slate-900 dark:text-white">{t('تقارير البورصة')}</h1>
        <p className="mt-1 text-sm text-slate-500">{t('من سجلاتك فقط. التطبيق لا يحسب ضريبة مستحقة؛ الأرقام لسجلاتك وإقرارك.')}</p>
      </div>
      <div role="tablist" aria-label={t('نوع التقرير')} className={cn(segmented, 'w-max')}>
        {(['annual', 'monthly'] as const).map((k) => (
          <button key={k} role="tab" aria-selected={tab === k} className={cn(segment(tab === k), 'px-3 py-1.5 text-sm')} onClick={() => set('tab', k)}>
            {k === 'annual' ? t('التقرير السنوي') : t('التقرير الشهري')}
          </button>
        ))}
      </div>
      {tab === 'annual' ? <Annual year={Number(params.get('year') ?? today().slice(0, 4))} onYear={(y) => set('year', String(y))} /> : <Monthly params={params} set={set} />}
    </div>
  );
}

function Annual({ year, onYear }: { year: number; onYear: (y: number) => void }) {
  const q = useQuery({ queryKey: [INVESTMENTS_KEY, 'annual-report', year], queryFn: () => api.get<AnnualInvestmentReport>('/investments/annual-report', { year: String(year) }) });
  const now = Number(today().slice(0, 4));
  const years = Array.from({ length: 6 }, (_, i) => now - i);
  return (
    <div className="flex flex-col gap-5">
      <label className="flex items-center gap-2 text-sm">
        {t('السنة')}
        <select className={select} value={year} onChange={(e) => onYear(Number(e.target.value))}>
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </label>
      {q.isPending ? (
        <SkeletonPage stats={4} panels={2} />
      ) : q.isError ? (
        <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر التحميل')} onRetry={() => void q.refetch()} />
      ) : (
        <AnnualBody r={q.data} />
      )}
    </div>
  );
}

function AnnualBody({ r }: { r: AnnualInvestmentReport }) {
  const rows: [string, string, string?][] = [
    [t('صافي الأرباح المحققة'), r.realized.net, t('{0} عملية بيع · مكاسب {1} · خسائر {2}', [r.realized.sales, formatPrice(r.realized.gains), formatPrice(r.realized.losses)])],
    [t('التوزيعات (صافي)'), r.dividends.net, t('إجمالي {0} · رسوم {1} · ضرائب محجوزة {2}', [formatPrice(r.dividends.gross), formatPrice(r.dividends.fees), formatPrice(r.dividends.taxes)])],
    [t('عمولات ورسوم التداول'), r.costs.tradeFees, t('داخل نتائج البيع وتكلفة الأسهم')],
    [t('ضرائب التداول'), r.costs.tradeTaxes, t('داخل نتائج البيع وتكلفة الأسهم')],
    [t('اشتراك منصة التداول'), r.costs.platformSubscriptions, t('اشتراك ثاندر وغيرها — منفصل عن العمولات')],
    [t('رسوم مستقلة'), r.costs.otherFees, t('رسوم بنكية وحفظ وتسوية مسجلة وحدها')],
    [t('ضرائب مستقلة'), r.costs.otherTaxes],
  ];
  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label={t('صافي نتيجة السنة')} emphasis hint={t('المحقق + التوزيعات − الرسوم والضرائب المستقلة')}>
          <MoneyText value={r.netResult} signed colored />
        </Kpi>
        <Kpi label={t('إجمالي الرسوم والضرائب')}>
          <MoneyText value={r.costs.total} />
        </Kpi>
        <Kpi label={t('إيداعات')}>
          <MoneyText value={r.capital.deposits} />
        </Kpi>
        <Kpi label={t('سحوبات')}>
          <MoneyText value={r.capital.withdrawals} />
        </Kpi>
      </div>
      {r.partial && <p className="-mt-2 text-xs text-slate-500">{t('السنة لم تنته: الأرقام حتى {0}.', [formatShortDate(r.to)])}</p>}
      {r.dividends.unassigned > 0 && <p className="-mt-2 text-xs text-amber-700 dark:text-amber-300">{t('{0} توزيعة غير محددة السهم: في الإجمالي، وليست في سطر أي سهم.', [r.dividends.unassigned])}</p>}
      <Card>
        <CardHeader title={t('السنة في صفحة واحدة')} subtitle={t('{0} إلى {1}', [formatShortDate(r.from), formatShortDate(r.to)])} />
        <dl className="divide-y divide-slate-100 dark:divide-slate-800">
          {rows.map(([label, value, hint]) => (
            <div key={label} className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-2.5 sm:px-5">
              <dt className="text-sm text-slate-700 dark:text-slate-200">
                {label}
                {hint && <span className="block text-xs text-slate-500">{hint}</span>}
              </dt>
              <dd className="font-semibold">
                <MoneyText value={value} />
              </dd>
            </div>
          ))}
        </dl>
      </Card>
      {r.stocks.length > 0 && (
        <Card>
          <CardHeader title={t('حسب السهم')} />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-900/60">
                <tr>
                  {[t('السهم'), t('مبيعات'), t('حصيلة البيع'), t('المحقق'), t('توزيعات')].map((h) => (
                    <th key={h} scope="col" className="px-3 py-2 text-start font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {r.stocks.map((s) => (
                  <tr key={s.assetId}>
                    <th scope="row" className="px-3 py-2 text-start font-medium" dir="auto">
                      {s.name}
                      {s.symbol ? ` (${s.symbol})` : ''}
                    </th>
                    <td className="num px-3 py-2">{s.sales}</td>
                    <td className="px-3 py-2"><MoneyText value={s.proceeds} /></td>
                    <td className="px-3 py-2"><MoneyText value={s.realized} signed colored /></td>
                    <td className="px-3 py-2"><MoneyText value={s.dividendsNet} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      {r.byMonth.length > 0 && (
        <Card>
          <CardHeader title={t('حسب الشهر')} />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[30rem] text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-900/60">
                <tr>
                  {[t('الشهر'), t('المحقق'), t('توزيعات'), t('رسوم وضرائب')].map((h) => (
                    <th key={h} scope="col" className="px-3 py-2 text-start font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {r.byMonth.map((m) => (
                  <tr key={m.month}>
                    <th scope="row" className="px-3 py-2 text-start font-medium">{monthLabel(m.month)}</th>
                    <td className="px-3 py-2"><MoneyText value={m.realized} signed colored /></td>
                    <td className="px-3 py-2"><MoneyText value={m.dividends} /></td>
                    <td className="px-3 py-2"><MoneyText value={m.costs} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}

function Monthly({ params, set }: { params: URLSearchParams; set: (k: string, v: string) => void }) {
  const overview = useInvestments();
  const portfolios = (overview.data?.portfolios ?? []).filter((p) => p.portfolio.status === 'active');
  const portfolioId = Number(params.get('portfolio')) || portfolios[0]?.portfolio.id || 0;
  const month = params.get('month') ?? '';
  const q = useQuery({
    queryKey: [INVESTMENTS_KEY, 'monthly-report', portfolioId, month],
    queryFn: () => api.get<MonthlyReportResponse>(`/investments/portfolios/${portfolioId}/monthly-report`, month ? { month } : {}),
    enabled: portfolioId > 0,
  });
  const now = today();
  const months = Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(Number(now.slice(0, 4)), Number(now.slice(5, 7)) - 1 - i, 1));
    return d.toISOString().slice(0, 7);
  });
  if (overview.isPending) return <SkeletonPage stats={4} panels={2} />;
  if (!portfolios.length) return <EmptyState icon={<FileText />} title={t('لا توجد محفظة استثمارية بعد')} />;
  const shown = q.data?.month ?? month;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap gap-3 text-sm">
        <label className="flex items-center gap-2">
          {t('المحفظة')}
          <select className={select} value={portfolioId} onChange={(e) => set('portfolio', e.target.value)}>
            {portfolios.map((p) => (
              <option key={p.portfolio.id} value={p.portfolio.id}>
                {p.portfolio.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          {t('الشهر')}
          <select className={select} value={shown} onChange={(e) => set('month', e.target.value)}>
            {months.map((m) => (
              <option key={m} value={m}>
                {monthLabel(m)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {q.isPending ? (
        <SkeletonPage stats={4} panels={2} />
      ) : q.isError ? (
        <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر التحميل')} onRetry={() => void q.refetch()} />
      ) : q.data.locked ? (
        <Card className="flex flex-col items-start gap-3 p-5">
          <p className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
            <Crown className="size-5 text-amber-500" aria-hidden />
            {t('التقرير الشهري الكامل لمشتركي Pro')}
          </p>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {t('عائد {0} في {1}:', [q.data.portfolioName, monthLabel(q.data.month)])} <PercentPill percent={q.data.twr} />
          </p>
          <p className="text-sm text-slate-500">{t('مع Pro: العائد قدام EGX30 والأذون، أحسن وأسوأ سهم، الرسوم، تغير التوزيع على القطاعات وكل صفقات الشهر — وإشعار أول كل شهر.')}</p>
          <Link to="/subscription" className="rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-brand-700">
            {t('اشترك في Pro')}
          </Link>
        </Card>
      ) : (
        <MonthlyBody r={q.data} />
      )}
    </div>
  );
}

function MonthlyBody({ r }: { r: Extract<MonthlyReportResponse, { locked: false }> }) {
  const sectors = new Map<string, { label: string; start: number; end: number }>();
  for (const [k, list] of [['start', r.sectors.start], ['end', r.sectors.end]] as const) {
    for (const s of list) {
      const key = s.code ?? s.label ?? 'none';
      const e = sectors.get(key) ?? { label: sectorName(s), start: 0, end: 0 };
      e[k] = Number(s.weight);
      sectors.set(key, e);
    }
  }
  const sectorRows = [...sectors.values()].sort((a, b) => b.end - a.end);
  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label={t('عائد الشهر')} emphasis hint={r.gain ? t('الربح {0}', [formatPrice(r.gain)]) : t('لا توجد قيم مسجلة كافية')}>
          <PercentPill percent={r.twr} />
        </Kpi>
        {r.benchmarks.map((b) => (
          <Kpi key={b.id} label={b.label} hint={b.difference !== null ? t('الفرق {0} نقطة', [b.difference]) : undefined}>
            {b.result.available ? <PercentPill percent={b.result.percent} /> : <span className="text-sm font-normal text-slate-400">{t('لا قيم')}</span>}
          </Kpi>
        ))}
      </div>
      {r.partial && <p className="-mt-2 text-xs text-slate-500">{t('الشهر لم ينته: الأرقام حتى {0}.', [formatShortDate(r.to)])}</p>}
      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title={t('أحسن وأسوأ سهم')} />
          <dl className="divide-y divide-slate-100 px-4 dark:divide-slate-800 sm:px-5">
            {[
              [t('الأحسن'), r.best],
              [t('الأسوأ'), r.worst],
            ].map(([label, m]) => (
              <div key={label as string} className="flex items-baseline justify-between gap-2 py-2.5">
                <dt className="text-sm text-slate-500">{label as string}</dt>
                <dd className="text-sm font-semibold">
                  {m && typeof m === 'object' ? (
                    <>
                      {m.name} <MoneyText value={m.gain} signed colored /> {m.percent && <PercentPill percent={m.percent} className="ms-1" />}
                    </>
                  ) : (
                    '—'
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </Card>
        <Card>
          <CardHeader title={t('الرسوم المدفوعة')} subtitle={r.fees.dragPercent ? t('{0} من متوسط رأس المال', [formatPercent(r.fees.dragPercent)]) : undefined} />
          <dl className="divide-y divide-slate-100 px-4 dark:divide-slate-800 sm:px-5">
            {[
              [t('عمولات التداول'), r.fees.tradeFees],
              [t('ضرائب التداول'), r.fees.tradeTaxes],
              [t('اشتراك منصة التداول'), r.fees.platformSubscriptions],
              [t('رسوم أخرى'), r.fees.otherFees],
              [t('ضرائب التوزيعات'), r.fees.dividendTaxes],
              [t('الإجمالي'), r.fees.total],
            ].map(([label, v]) => (
              <div key={label} className="flex items-baseline justify-between gap-2 py-2">
                <dt className="text-sm text-slate-500">{label}</dt>
                <dd className="text-sm font-semibold"><MoneyText value={v!} /></dd>
              </div>
            ))}
          </dl>
        </Card>
      </div>
      {sectorRows.length > 0 && (
        <Card>
          <CardHeader title={t('التغير في التوزيع على القطاعات')} subtitle={t('وزن كل قطاع من الأسهم أول الشهر وآخره')} />
          <table className="w-full text-sm">
            <thead className="text-xs text-slate-500">
              <tr>
                {[t('القطاع'), t('أول الشهر'), t('آخر الشهر'), t('التغير')].map((h) => (
                  <th key={h} scope="col" className="px-4 py-2 text-start font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {sectorRows.map((s) => (
                <tr key={s.label}>
                  <th scope="row" className="px-4 py-2 text-start font-medium">{s.label}</th>
                  <td className="num px-4 py-2">{formatPercent(s.start.toFixed(1))}</td>
                  <td className="num px-4 py-2">{formatPercent(s.end.toFixed(1))}</td>
                  <td className={cn('num px-4 py-2', s.end - s.start > 0 ? 'text-emerald-700 dark:text-emerald-400' : s.end - s.start < 0 ? 'text-rose-600 dark:text-rose-400' : '')}>{(s.end - s.start > 0 ? '+' : '') + (s.end - s.start).toFixed(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      <Card>
        <CardHeader title={t('صفقات الشهر ({0})', [r.trades.length])} subtitle={Number(r.dividendsNet) > 0 ? t('وتوزيعات صافية {0}', [formatPrice(r.dividendsNet)]) : undefined} />
        {r.trades.length === 0 ? (
          <p className="px-4 pb-4 text-sm text-slate-500 sm:px-5">{t('لا صفقات في هذا الشهر.')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[34rem] text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-900/60">
                <tr>
                  {[t('التاريخ'), t('العملية'), t('السهم'), t('الكمية × السعر'), t('الصافي'), t('المحقق')].map((h) => (
                    <th key={h} scope="col" className="px-3 py-2 text-start font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {r.trades.map((x) => (
                  <tr key={x.transactionId}>
                    <td className="px-3 py-2 whitespace-nowrap">{formatShortDate(x.date)}</td>
                    <td className={cn('px-3 py-2', x.type === 'buy' ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400')}>{x.type === 'buy' ? t('شراء') : t('بيع')}</td>
                    <td className="px-3 py-2" dir="auto">{x.name}</td>
                    <td className="num px-3 py-2" dir="ltr">
                      {`${x.quantity.replace(/\.?0+$/, '')} × ${formatPrice(x.price)}`}
                    </td>
                    <td className="px-3 py-2"><MoneyText value={x.net} /></td>
                    <td className="px-3 py-2">{x.realized ? <MoneyText value={x.realized} signed colored /> : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
