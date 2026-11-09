/**
 * Portfolio Intelligence sections (Step H2): performance, risk, allocation
 * and price freshness for one investment portfolio, all from the one
 * read-only `/intelligence/portfolios/:id` response. Every figure comes from
 * the existing services; the panels below only lay them out, reusing the
 * portfolio page's and the Risk & Exit Manager's components. A metric that
 * cannot be calculated shows its reason, never zero.
 */
import { formatPercent } from '@pfm/shared';
import { type FreshnessCounts, type NotOfferedMetric, PRICE_FRESHNESS_LABELS, type PortfolioIntelligence, t } from '@pfm/shared';
import { PieChart } from 'lucide-react';
import { Link } from 'react-router';
import { Badge, MoneyText } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/States';
import { cn } from '../../lib/cn';
import { formatMoney } from '../../lib/money';
import { ConcentrationBreakdown } from './allocation';
import { DecisionCounts } from './decisions';
import { BenchmarkNote, PeriodsTable, RiskReadings } from './analysis';
import { intelligenceHeading, intelligencePanel } from './intelligence';
import { intelligenceRiskPath } from './intelligence-nav';
import { RiskFactorList, RiskScoreLine } from './risk';
import { Kpi, MarketStatusLine } from './ui';

const linkClass = 'inline-flex min-h-6 items-center text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300';
const pct = (v: string) => formatPercent(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Built at render time, in the reader's language.
const notOfferedText = (m: NotOfferedMetric): string =>
  m.metric === 'sharpe' ? t('نسبة شارب: لا يوجد معدل عائد خالٍ من المخاطر موثوق') : t('معامل بيتا: لا توجد سلسلة أسعار موثوقة للمؤشر بنفس تواريخ المحفظة');

const FRESHNESS_ORDER = ['live', 'current', 'aging', 'stale'] as const;
const FRESHNESS_TONE = { live: 'success', current: 'success', aging: 'warning', stale: 'danger' } as const;

/** One count per freshness state, plus holdings with no price (valued at cost). */
export function FreshnessStrip({ counts }: { counts: FreshnessCounts }) {
  const total = FRESHNESS_ORDER.reduce((n, k) => n + counts[k], counts.unpriced);
  if (total === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs" aria-label={t('حداثة الأسعار')}>
      <span className="font-semibold text-slate-600 dark:text-slate-300">{t('حداثة الأسعار')}</span>
      {FRESHNESS_ORDER.filter((k) => counts[k] > 0).map((k) => (
        <Badge key={k} tone={FRESHNESS_TONE[k]}>
          {PRICE_FRESHNESS_LABELS[k]} <span className="num">{counts[k]}</span>
        </Badge>
      ))}
      {counts.unpriced > 0 && (
        <Badge tone="neutral">
          {t('بدون سعر (بالتكلفة)')} <span className="num">{counts.unpriced}</span>
        </Badge>
      )}
    </div>
  );
}

export function PortfolioRiskPanel({ data }: { data: PortfolioIntelligence }) {
  const r = data.risk;
  return (
    <section aria-label={t('مخاطر المحفظة')} className={cn(intelligencePanel, 'flex min-w-0 flex-col gap-3')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={intelligenceHeading}>{t('مخاطر المحفظة')}</h2>
        <Link to={intelligenceRiskPath(data.portfolioId)} className={linkClass}>{t('فتح إدارة المخاطر والخروج')}</Link>
      </div>
      <RiskScoreLine score={r.score} />
      <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2">
        <Kpi label={t('الأسهم المملوكة')} hint={t('{0} بمخاطر مرتفعة أو حرجة', [r.elevatedHoldings])}>{r.openHoldings}</Kpi>
        <Kpi label={t('العوامل المتاحة')} hint={t('من {0} عوامل', [r.score.factors.length])}>{r.score.factors.filter((f) => f.available).length}</Kpi>
      </div>
      <DecisionCounts portfolioId={data.portfolioId} />
      <details className="text-sm">
        <summary className="cursor-pointer text-xs font-semibold text-slate-600 dark:text-slate-300">{t('كيف تُحسب الدرجة')}</summary>
        <RiskFactorList score={r.score} />
      </details>
    </section>
  );
}

export function PortfolioAllocationPanel({ data }: { data: PortfolioIntelligence }) {
  const r = data.concentration;
  return (
    <section aria-label={t('التوزيع والتركّز')} className={cn(intelligencePanel, 'flex min-w-0 flex-col gap-4')}>
      <div>
        <h2 className={intelligenceHeading}>{t('التوزيع والتركّز')}</h2>
        <p className="text-xs text-slate-500">{t('نسبة كل سهم وقطاع من القيمة السوقية للمحفظة (الأسهم المسعّرة + النقدية).')}</p>
      </div>
      {!r.items.length ? (
        <EmptyState
          compact
          icon={<PieChart />}
          title={t('لا توجد أسهم مسعّرة لحساب التوزيع')}
          description={r.unpriced.holdings ? t('{0} سهم بدون سعر (تكلفتها {1}) — سجّل أسعارها ليظهر التوزيع.', [r.unpriced.holdings, formatMoney(r.unpriced.cost)]) : t('سجّل شراء أسهم وأسعارها ليظهر توزيع المحفظة.')}
        />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-3">
            <Kpi label={t('أكبر مركز')} hint={r.largest?.name}>{r.largest ? <span className="num">{pct(r.largest.weight)}</span> : '—'}</Kpi>
            <Kpi label={t('أكبر 5 مراكز معاً')}>{r.top5Weight ? <span className="num">{pct(r.top5Weight)}</span> : '—'}</Kpi>
            <Kpi label={t('أكبر قطاع')} hint={r.largestSector ? r.largestSector.label : t('لم تحدد قطاعات')}>{r.largestSector ? <span className="num">{pct(r.largestSector.weight)}</span> : '—'}</Kpi>
          </div>
          <ConcentrationBreakdown report={r} />
        </>
      )}
      {r.unpriced.holdings > 0 && r.items.length > 0 && (
        <p className="text-xs leading-5 text-amber-700 dark:text-amber-300">
          {t('مستبعد من النسب:')}{' '}{r.unpriced.names.join(t('، '))}{' '}{t('— بدون سعر مسجل (تكلفتها')}{' '}<MoneyText value={r.unpriced.cost} />{t('). النسب أعلاه غير مكتملة.')}
        </p>
      )}
    </section>
  );
}

export function PortfolioPerformancePanel({ data }: { data: PortfolioIntelligence }) {
  const p = data.performance;
  const none = p.periods.every((r) => !r.available);
  return (
    <section aria-label={t('الأداء والمخاطر التاريخية')} className={cn(intelligencePanel, 'flex min-w-0 flex-col gap-3')}>
      <h2 className={intelligenceHeading}>
        {t('الأداء والمخاطر التاريخية')}{' '}<Badge tone="neutral" dot={false}>{t('موزون زمنياً · ج.م')}</Badge>
      </h2>
      {none && <p className="text-xs leading-5 text-slate-500">{t('لا توجد بعد قيم مسجلة كافية لحساب العائد لأي فترة؛ كل فترة أدناه تذكر سببها.')}</p>}
      <PeriodsTable rows={p.periods} benchmark={p.benchmark} />
      <BenchmarkNote b={p.benchmark} />
      <RiskReadings volatility={p.volatility} maxDrawdown={p.maxDrawdown} coverage={p.coverage} />
      <div className="text-xs leading-5 text-slate-500">
        <p className="font-semibold text-slate-600 dark:text-slate-300">{t('مقاييس لا تُحسب:')}</p>
        <ul className="list-disc ps-5">
          {p.notOffered.map((m) => (
            <li key={m.metric}>{notOfferedText(m)}</li>
          ))}
        </ul>
      </div>
      <MarketStatusLine market={data.market} />
    </section>
  );
}
