/**
 * Risk measures (EGX upgrade, phase 3) on the Risk & Exit Manager: Sharpe against treasury bills, beta of each stock
 * and of the portfolio against EGX30, the weight of the largest one and three holdings, the portfolio by EGX sector,
 * and how many days a full exit would take at the usual traded volume. Each says why when it cannot be measured.
 */
import { EGX_SECTORS, type RiskReport, formatPercent, t } from '@pfm/shared';
import { Link } from 'react-router';
import { Card, CardHeader } from '../../components/ui/Card';
import { cn } from '../../lib/cn';
import { Kpi } from './ui';

const SHARPE_REASON: Record<string, string> = {
  no_volatility: t('لا توجد تقلبات محسوبة بعد'),
  no_risk_free: t('أدخل عائد أذون الخزانة 91 يوم من «بيانات السوق»'),
  too_short: t('تحتاج 90 يوماً من القيم على الأقل'),
};

export function RiskMetricsPanel({ data }: { data: RiskReport }) {
  const m = data.metrics;
  if (!m) return null;
  const sectorName = (code: string | null, label: string | null) => (code ? t(EGX_SECTORS.find((s) => s.code === code)!.ar) : (label ?? t('غير مصنف')));
  const unclassified = m.sectors.filter((s) => !s.code).reduce((x, s) => x + Number(s.weight), 0);
  return (
    <Card>
      <CardHeader title={t('مقاييس المخاطر')} subtitle={t('من أسعارك وقيم المؤشرات والأذون المسجلة فقط — المقياس بلا بيانات كافية يقول السبب.')} />
      <div className="flex flex-col gap-5 p-4 sm:p-5">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Kpi label={t('نسبة شارب')} emphasis hint={m.sharpe.available ? t('العائد {0} − الأذون {1} ÷ التذبذب {2}', [formatPercent(m.sharpe.value.annualReturn), formatPercent(m.sharpe.value.riskFree), formatPercent(m.sharpe.value.volatility)]) : SHARPE_REASON[m.sharpe.reason]}>
            {m.sharpe.available ? <span className="num">{m.sharpe.value.sharpe}</span> : <span className="text-slate-400">—</span>}
          </Kpi>
          <Kpi label={t('بيتا المحفظة أمام {0}', [m.benchmark])} hint={m.beta.value ? t('محسوبة على {0} من قيمة الأسهم', [formatPercent(m.beta.coverage)]) : t('تحتاج 20 جلسة مشتركة على الأقل مع المؤشر')}>
            {m.beta.value ? <span className="num">{m.beta.value}</span> : <span className="text-slate-400">—</span>}
          </Kpi>
          <Kpi label={t('وزن أكبر سهم')}>{m.top1 ? <span className="num">{formatPercent(m.top1)}</span> : <span className="text-slate-400">—</span>}</Kpi>
          <Kpi label={t('وزن أكبر 3 أسهم')}>{m.top3 ? <span className="num">{formatPercent(m.top3)}</span> : <span className="text-slate-400">—</span>}</Kpi>
        </div>

        <div className="overflow-x-auto rounded-xl ring-1 ring-slate-200 dark:ring-slate-800">
          <table className="w-full min-w-[36rem] text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-900/60">
              <tr>
                {[t('السهم'), t('الوزن'), t('بيتا'), t('الارتباط'), t('أيام البيع الكامل')].map((h) => (
                  <th key={h} scope="col" className="px-3 py-2 text-start font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {data.holdings.map((h) => (
                <tr key={h.assetId}>
                  <th scope="row" className="px-3 py-2 text-start font-medium" dir="auto">
                    {h.name}
                  </th>
                  <td className="num px-3 py-2">{h.weight ? formatPercent(h.weight) : '—'}</td>
                  <td className="num px-3 py-2">
                    {h.beta?.available ? (
                      <span className={cn(Number(h.beta.value.beta) > 1.2 ? 'text-rose-600 dark:text-rose-400' : Number(h.beta.value.beta) < 0.8 ? 'text-emerald-700 dark:text-emerald-400' : '')}>{h.beta.value.beta}</span>
                    ) : (
                      <span className="text-xs text-slate-400">{h.beta?.reason === 'no_index' ? t('لا قيم للمؤشر') : t('{0} من {1} جلسة', [String(h.beta?.have ?? 0), String(h.beta?.needed ?? 20)])}</span>
                    )}
                  </td>
                  <td className="num px-3 py-2">{h.beta?.available ? h.beta.value.correlation : '—'}</td>
                  <td className="num px-3 py-2">
                    {h.liquidityDays.available ? (
                      <span className={cn(h.liquidityDays.value > 5 && 'font-semibold text-amber-700 dark:text-amber-400')}>{t('{0} يوم', [String(h.liquidityDays.value)])}</span>
                    ) : (
                      <span className="text-xs text-slate-400">{t('يحتاج حجم التداول')}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-slate-500">
          {t('بيتا أكبر من 1: السهم يتحرك أكثر من السوق. أيام البيع الكامل: قيمة مركزك ÷ 10% من متوسط قيمة التداول اليومية — أدخل الحجم مع الأسعار ليُحسب.')}{' '}
          <Link to="/investments/prices" className="font-semibold text-brand-700 hover:underline dark:text-brand-300">
            {t('إدخال الأسعار والحجم')}
          </Link>
        </p>

        <div>
          <h3 className="mb-2 text-sm font-bold text-slate-900 dark:text-white">{t('التوزيع على قطاعات البورصة')}</h3>
          <ul className="flex flex-col gap-1.5">
            {m.sectors.map((s) => (
              <li key={`${s.code ?? s.label ?? 'none'}`} className="grid grid-cols-[minmax(0,10rem)_1fr_3.5rem] items-center gap-2 text-sm">
                <span className={cn('truncate', !s.code && 'text-slate-500')}>{sectorName(s.code, s.label)}</span>
                <span className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" aria-hidden>
                  <span className={cn('block h-full rounded-full', s.code ? 'bg-brand-600' : 'bg-slate-400')} style={{ width: `${Math.min(100, Number(s.weight))}%` }} />
                </span>
                <span className="num text-end text-xs">{formatPercent(s.weight)}</span>
              </li>
            ))}
          </ul>
          {unclassified > 0 && <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">{t('{0} من القيمة بلا قطاع من قطاعات البورصة: اختر القطاع من تعديل السهم.', [formatPercent(unclassified.toFixed(1))])}</p>}
        </div>
      </div>
    </Card>
  );
}
