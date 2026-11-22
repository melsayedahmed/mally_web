/**
 * Risk & Exit Manager. Actual figures (from your records): the portfolio's
 * risk overview, an explainable 0–100 score with each factor's data and
 * what is missing, each holding's risk, drawdown, and your existing price
 * alerts read as saved stop-loss and target levels. Hypothetical planning
 * (calculated in the page, saved nowhere): stop-loss, take-profit, risk /
 * reward, position sizing and stress scenarios. Nothing here records a
 * trade, a price, an alert or XP; saving a level is done on the portfolio's
 * existing Alerts tab.
 */
import { formatPercent } from '@pfm/shared';
import {
  HOLDING_RISK,
  type HoldingRiskFlag,
  MIN_DRAWDOWN_OBSERVATIONS,
  MIN_SCORE_COVERAGE,
  type PlanError,
  RISK_FACTOR_WEIGHTS,
  RISK_LEVEL_BANDS,
  RISK_SCALES,
  type RiskFactor,
  type RiskFactorKey,
  type RiskHolding,
  type RiskLevel,
  type RiskReport,
  type RiskScore,
  type RiskRewardGap,
  SIGNAL_LABELS,
  STRESS_PRESETS,
  type SavedLevel,
  TECHNICAL_MIN_COVERAGE,
  TECHNICAL_MIN_PRICES,
  positionSize,
  riskReward,
  stopLossPlan,
  stressScenario,
  t,
  takeProfitPlan,
  volatilityStops,
} from '@pfm/shared';
import { Calculator, ShieldAlert, TriangleAlert } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { Badge, MoneyText } from '../../components/ui/Card';
import { SelectField, TextField } from '../../components/ui/Field';
import { segment, segmented } from '../../components/ui/Filters';
import { cn } from '../../lib/cn';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { DrawdownChart, volReason } from './analysis';
import { DecisionPanel } from './decisions';
import { GAP_TEXT, ProvenanceLine, intelligenceHeading, intelligencePanel } from './intelligence';
import { intelligenceStockPath } from './intelligence-nav';
import { Kpi, MarketStatusLine, PriceText, formatQty } from './ui';
import { orDash } from '../../lib/display';
import { StackedTable } from '../../components/ui/StackedTable';
import { appLocale } from '@pfm/shared';

const MONTH_FORMAT = new Intl.DateTimeFormat(appLocale(), { month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthName = (ym: string) => MONTH_FORMAT.format(new Date(`${ym}-01T00:00:00Z`));

export const alertsTabPath = (portfolioId: number) => `/investments/${portfolioId}?tab=alerts`;

const linkClass = 'inline-flex min-h-6 items-center text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300';

// Texts are built at render time, in the reader's language.
export const riskLevelText = (level: RiskLevel): string =>
  ({
    low: t('مخاطر منخفضة'),
    moderate: t('مخاطر متوسطة'),
    high: t('مخاطر مرتفعة'),
    critical: t('مخاطر حرجة'),
    insufficient: t('بيانات غير كافية'),
  })[level];
const levelTone = { low: 'success', moderate: 'info', high: 'warning', critical: 'danger', insufficient: 'neutral' } as const;

export function RiskLevelBadge({ level }: { level: RiskLevel }) {
  return <Badge tone={levelTone[level]}>{riskLevelText(level)}</Badge>;
}

/** A percent figure, read left to right in both languages. */
function Pct({ value, className }: { value: string | number | null; className?: string }) {
  if (value === null) return <span className="text-slate-400">—</span>;
  return <span dir="ltr" className={cn('num whitespace-nowrap', className)}>{formatPercent(value, { keepDecimals: true })}</span>;
}

const title = (h: Pick<RiskHolding, 'name' | 'symbol'>) => (h.symbol ? `${h.name} · ${h.symbol}` : h.name);

function Hypothetical({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-1.5 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
      <Calculator className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

// ---------------------------------------------------------------- texts

export const factorText = (key: RiskFactorKey): { name: string; how: string } => ({
  concentration: { name: t('تركّز السهم الواحد'), how: t('وزن أكبر سهم مقابل حدّيك: حتى حد التنبيه 0–40، حتى الحد المرتفع 40–70، وما فوقه 70–100.') },
  sector: { name: t('تركّز القطاع'), how: t('وزن أكبر قطاع مقابل حد القطاع: حتى الحد 0–50، وما فوقه 50–100. يُحسب فقط إذا صنّفت كل أسهمك.') },
  volatility: { name: t('تذبذب المحفظة'), how: t('التذبذب السنوي لعائد المحفظة الموزون زمنيًا؛ {0}% أو أكثر = 100.', [RISK_SCALES.volatility]) },
  drawdown: { name: t('التراجع من القمة'), how: t('أقصى تراجع للمحفظة خلال سنة؛ {0}% أو أكثر = 100. يحتاج {1} قيم مسجلة على الأقل.', [RISK_SCALES.drawdown, MIN_DRAWDOWN_OBSERVATIONS]) },
  freshness: { name: t('حداثة الأسعار'), how: t('حصة المحفظة بدون سعر حديث موثوق، مضاعفة؛ 50% أو أكثر = 100.') },
  technical: { name: t('الحالة الفنية'), how: t('حصة قيمة الأسهم ذات إشارات هابطة اليوم من الأسهم التي فُحصت. يحتاج فحص أسهم تمثل {0}% من القيمة على الأقل.', [TECHNICAL_MIN_COVERAGE]) },
  liquidity: { name: t('السيولة'), how: t('أيام بيع أكبر مركز عند 10% من متوسط قيمة التداول اليومية؛ {0} يومًا أو أكثر = 100. يحتاج حجم تداول من مزود.', [RISK_SCALES.liquidityDays]) },
})[key];

const missingText = (m: NonNullable<RiskFactor['missing']>): string => ({
  no_holdings: t('لا توجد أسهم مملوكة'),
  no_prices: t('لا توجد أسهم مسعّرة'),
  sectors_unclassified: t('لم تُصنَّف كل الأسهم في قطاعات'),
  too_few_values: t('قيم مسجلة غير كافية'),
  irregular_values: t('القيم المسجلة متباعدة وليست يومية'),
  too_few_prices: t('أسعار مسجلة غير كافية للفحص الفني'),
  no_volume: t('لا يوجد حجم تداول موثوق (يحتاج مزود أسعار)'),
})[m];

const inputText = (key: string): string => ({
  largest_weight: t('وزن أكبر سهم'),
  stock_warning: t('حد التنبيه للسهم'),
  stock_high: t('الحد المرتفع للسهم'),
  largest_sector_weight: t('وزن أكبر قطاع'),
  sector_warning: t('حد القطاع'),
  annualized: t('التذبذب السنوي'),
  observations: t('القيم المسجلة'),
  max_drawdown: t('أقصى تراجع'),
  unreliable_weight: t('حصة بدون سعر موثوق'),
  assessed_share: t('حصة الأسهم المفحوصة'),
  bearish_share: t('حصة ذات إشارات هابطة'),
  bearish_holdings: t('أسهم ذات إشارات هابطة'),
  worst_days: t('أيام بيع أكبر مركز'),
} as Record<string, string>)[key] ?? key;
const COUNT_INPUTS = new Set(['observations', 'bearish_holdings', 'worst_days']);

const FLAG_TEXT = (f: HoldingRiskFlag): string => {
  switch (f.code) {
    case 'concentration_high':
      return t('وزنه {0}% فوق حدك المرتفع', [f.value ?? '—']);
    case 'concentration_warning':
      return t('وزنه {0}% فوق حد التنبيه', [f.value ?? '—']);
    case 'large_loss':
      return t('خسارة غير محققة {0}% (حد {1}%)', [f.value ?? '—', HOLDING_RISK.largeLossPercent]);
    case 'loss':
      return t('خسارة غير محققة {0}% (حد {1}%)', [f.value ?? '—', HOLDING_RISK.lossPercent]);
    case 'bearish_signals':
      return t('{0} إشارة هابطة اليوم', [f.value ?? '0']);
    case 'large_moves':
      return t('تحركات سعرية كبيرة في سجله ({0}%)', [f.value ?? '—']);
    case 'stale_price':
      return t('السعر قديم');
    case 'no_price':
      return t('لا يوجد سعر لتقييمه');
  }
};

const planError = (e: PlanError): string => ({
  invalid_number: t('أدخل رقمًا موجبًا صحيحًا (حتى 4 خانات عشرية للسعر، 2 للنسبة والمبالغ)'),
  not_positive: t('القيمة يجب أن تكون أكبر من صفر'),
  percent_range: t('النسبة خارج النطاق المسموح'),
  stop_not_below_price: t('وقف الخسارة يجب أن يكون أقل من السعر الحالي'),
  target_not_above_price: t('سعر الهدف يجب أن يكون أعلى من السعر الحالي'),
  entry_not_above_stop: t('لصفقة شراء: سعر الدخول يجب أن يكون أعلى من وقف الخسارة'),
  risk_percent_range: t('نسبة المخاطرة بين 0.01% و100%'),
  risk_below_one_share: t('المخاطرة لكل سهم أكبر من أقصى مخاطرة مقبولة؛ لا يمكن شراء سهم واحد ضمنها'),
})[e];

const rrGap = (g: RiskRewardGap): string => ({
  missing_stop: t('لا يوجد وقف خسارة محدد'),
  missing_target: t('لا يوجد هدف محدد'),
  stop_not_below_price: t('وقف الخسارة ليس أقل من السعر الحالي'),
  target_not_above_price: t('الهدف ليس أعلى من السعر الحالي'),
})[g];

// ---------------------------------------------------------------- overview

/** The score, its level and band, or why no level is given. Shared with Portfolio Intelligence. */
export function RiskScoreLine({ score: s }: { score: RiskScore }) {
  return (
    <div className="flex flex-col gap-3 rounded-xl bg-slate-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between dark:bg-slate-800/50">
      <span className="flex flex-col gap-1">
        <span className="flex flex-wrap items-center gap-2">
          <ShieldAlert className="size-5 text-slate-500" aria-hidden />
          <span className="text-sm font-bold text-slate-900 dark:text-white">{t('مستوى مخاطر المحفظة')}</span>
          <RiskLevelBadge level={s.level} />
        </span>
        <span className="text-xs leading-5 text-slate-600 dark:text-slate-300">
          {s.score !== null
            ? t('الدرجة {0}/100 من عوامل تمثل {1}% من الوزن. منخفضة تحت {2}، متوسطة تحت {3}، مرتفعة تحت {4}، وحرجة من {4}.', [s.score, s.coverage, RISK_LEVEL_BANDS.moderate, RISK_LEVEL_BANDS.high, RISK_LEVEL_BANDS.critical])
            : t('العوامل المتاحة تمثل {0}% فقط من الوزن (الحد الأدنى {1}%)، فلا يُعطى مستوى. البيانات الناقصة لا تُحسب مخاطر صفرية.', [s.coverage, MIN_SCORE_COVERAGE])}
          {s.score === null && s.partial !== null && ` ${t('الدرجة الجزئية من المتاح فقط: {0}/100 (ليست تصنيفًا).', [s.partial])}`}
        </span>
      </span>
      {s.score !== null && <span className="num text-3xl font-bold text-slate-900 dark:text-white" dir="ltr">{s.score}<span className="text-base text-slate-400">/100</span></span>}
    </div>
  );
}

/** Each factor's weight, score, inputs and missing data. Shared with Portfolio Intelligence. */
export function RiskFactorList({ score }: { score: RiskScore }) {
  return (
    <ul className="flex flex-col divide-y divide-slate-100 dark:divide-slate-800">
      {score.factors.map((f) => (
        <li key={f.key} className="flex flex-col gap-1.5 py-3">
          <span className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold text-slate-900 dark:text-white">{factorText(f.key).name}</span>
            <span className="flex items-center gap-2 text-xs text-slate-500">
              {t('الوزن {0}', [RISK_FACTOR_WEIGHTS[f.key]])}
              {f.available ? (
                <Badge tone="neutral" dot={false}>{t('{0}/100 · يساهم {1}', [f.score!, f.contribution!])}</Badge>
              ) : (
                <Badge tone="warning">{t('غير متاح')}</Badge>
              )}
            </span>
          </span>
          {f.available && (
            <span className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" aria-hidden>
              <span className={cn('block h-full rounded-full', f.score! >= RISK_LEVEL_BANDS.critical ? 'bg-rose-500' : f.score! >= RISK_LEVEL_BANDS.high ? 'bg-amber-500' : 'bg-brand-500')} style={{ width: `${f.score}%` }} />
            </span>
          )}
          <span className="text-xs leading-5 text-slate-600 dark:text-slate-300">{factorText(f.key).how}</span>
          {f.missing && <span className="text-xs text-amber-700 dark:text-amber-300">{t('ناقص: {0}', [missingText(f.missing)])}</span>}
          {f.inputs.length > 0 && (
            <span className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
              {f.inputs.map((i) => (
                <span key={i.key}>
                  {inputText(i.key)}: {COUNT_INPUTS.has(i.key) ? <span className="num" dir="ltr">{i.value}</span> : <Pct value={i.value} />}
                </span>
              ))}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function Overview({ data }: { data: RiskReport }) {
  const s = data.score;
  const f = data.freshness;
  return (
    <section aria-label={t('نظرة عامة على المخاطر')} className={cn(intelligencePanel, 'flex flex-col gap-4')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={intelligenceHeading}>{t('إدارة المخاطر والخروج')}</h2>
        <span className="text-xs text-slate-500">{t('حُسبت {0}', [formatTimestamp(data.calculatedAt)])}</span>
      </div>
      <RiskScoreLine score={s} />
      <div className="grid grid-cols-1 gap-3 min-[370px]:grid-cols-2 lg:grid-cols-4">
        <Kpi label={t('إجمالي القيمة')} hint={t('الأسهم المسعّرة والنقد')} emphasis>{data.value === null ? '—' : <MoneyText value={data.value} />}</Kpi>
        <Kpi label={t('تكلفة الأسهم المملوكة')}><MoneyText value={data.invested} /></Kpi>
        <Kpi label={t('ربح أو خسارة غير محققة')}>{data.unrealized === null ? '—' : <MoneyText value={data.unrealized} signed colored />}</Kpi>
        <Kpi label={t('الأسهم المملوكة')} hint={t('{0} بمخاطر مرتفعة أو حرجة', [data.elevatedHoldings])}>{data.openHoldings}</Kpi>
        <Kpi label={t('أكبر مركز')} hint={data.concentration.largest?.name}>{data.concentration.largest ? <Pct value={data.concentration.largest.weight} /> : '—'}</Kpi>
        <Kpi label={t('أكبر خمسة أسهم')}><Pct value={data.concentration.top5Weight} /></Kpi>
        <Kpi label={t('أكبر قطاع')} hint={data.concentration.sectorsComplete ? data.concentration.largestSector?.label : t('لم تُصنَّف كل الأسهم')}>{data.concentration.largestSector ? <Pct value={data.concentration.largestSector.weight} /> : '—'}</Kpi>
        <Kpi label={t('حداثة الأسعار')} hint={t('{0} قديم · {1} بدون سعر', [f.stale, f.unpriced])}>{t('{0} حديث', [f.live + f.current + f.aging])}</Kpi>
      </div>
      <p className="text-xs leading-5 text-slate-500">
        {t('النسب من قيمة الأسهم المسعّرة والنقد في المحفظة الاستثمارية (وليس محافظك النقدية). حدودك: تنبيه {0}%، مرتفع {1}%، قطاع {2}%.', [data.concentration.settings.stockWarning, data.concentration.settings.stockHigh, data.concentration.settings.sectorWarning])}
      </p>
      <MarketStatusLine market={data.market} />
    </section>
  );
}

// ---------------------------------------------------------------- score

function ScoreBreakdown({ data }: { data: RiskReport }) {
  return (
    <section aria-label={t('كيف تُحسب الدرجة')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
      <h2 className={intelligenceHeading}>{t('كيف تُحسب الدرجة')}</h2>
      <p className="text-xs leading-5 text-slate-500">
        {t('الدرجة = مجموع (وزن العامل × درجته) ÷ مجموع أوزان العوامل المتاحة. كل عامل من 0 إلى 100 على مقياس مذكور معه. هي تقدير شفاف للتعرض على بياناتك المسجلة، وليست تنبؤًا مُثبتًا علميًا.')}
      </p>
      <RiskFactorList score={data.score} />
    </section>
  );
}

// ---------------------------------------------------------------- holdings

const savedPrice = (levels: SavedLevel[], price: string | null, side: 'below' | 'above'): string | null => {
  if (price === null) return null;
  const p = Number(price);
  const usable = levels.filter((l) => l.enabled && !l.triggered && (side === 'below' ? Number(l.price) < p : Number(l.price) > p));
  if (!usable.length) return null;
  // The nearest to the price: the highest stop below it, the lowest target above it.
  return usable.reduce((best, l) => (side === 'below' ? (Number(l.price) > Number(best) ? l.price : best) : Number(l.price) < Number(best) ? l.price : best), usable[0]!.price);
};

function HoldingCard({ h, portfolioId, onPlan }: { h: RiskHolding; portfolioId: number; onPlan: (assetId: number) => void }) {
  return (
    <li className="flex flex-col gap-2 rounded-xl px-3.5 py-3 ring-1 ring-inset ring-slate-200/80 dark:ring-slate-700">
      <span className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-slate-900 dark:text-white">{title(h)}</span>
        <RiskLevelBadge level={h.risk.level} />
      </span>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-4">
        <Fact label={t('الكمية')}><span className="num" dir="ltr">{formatQty(h.quantity)}</span></Fact>
        <Fact label={t('متوسط سعر الشراء')}>{h.averageCost ? <PriceText value={h.averageCost} /> : '—'}</Fact>
        <Fact label={t('السعر الحالي')}>{h.price ? <PriceText value={h.price} /> : '—'}</Fact>
        <Fact label={t('الوزن في المحفظة')}><Pct value={h.weight} /></Fact>
        <Fact label={t('التكلفة')}><MoneyText value={h.costBasis} /></Fact>
        <Fact label={t('القيمة السوقية')}>{h.priced ? <MoneyText value={h.marketValue} /> : '—'}</Fact>
        <Fact label={t('غير محقق')}>{h.unrealized === null ? '—' : <span className="flex flex-wrap items-baseline gap-1"><MoneyText value={h.unrealized} signed colored /> <Pct value={h.unrealizedPercent} /></span>}</Fact>
        <Fact label={t('التذبذب السنوي')}>{h.volatility.available ? <Pct value={h.volatility.annualized} /> : <span className="text-slate-500">{t('غير متاح')}</span>}</Fact>
        <Fact label={t('أقصى تراجع (سنة)')}>{h.maxDrawdown.available ? <Pct value={h.maxDrawdown.percent} /> : '—'}</Fact>
        <Fact label={t('التراجع الحالي من أعلى إغلاق')}>{h.currentDrawdown.available ? <Pct value={h.currentDrawdown.percent} /> : '—'}</Fact>
        <Fact label={t('المؤشرات الفنية')}>{h.technicalAssessed ? (h.bearishSignals.length ? h.bearishSignals.map((c) => SIGNAL_LABELS[c]).join('، ') : t('لا إشارات هابطة اليوم')) : t('يحتاج {0} سعرًا مسجلًا (المتاح {1})', [TECHNICAL_MIN_PRICES, h.observations])}</Fact>
        <Fact label={t('السيولة')}>{h.liquidityDays.available ? t('{0} يوم للبيع', [h.liquidityDays.value]) : GAP_TEXT(h.liquidityDays)}</Fact>
      </dl>
      {h.risk.flags.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {h.risk.flags.map((f) => (
            <li
              key={f.code}
              className={cn(
                'inline-flex max-w-full items-start gap-1.5 rounded-xl px-2 py-0.5 text-xs font-semibold ring-1 ring-inset',
                f.points >= 2
                  ? 'bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-500/30'
                  : f.points === 1
                    ? 'bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-500/10 dark:text-amber-200 dark:ring-amber-500/30'
                    : 'bg-slate-50 text-slate-600 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700',
              )}
            >
              <span className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', f.points >= 2 ? 'bg-rose-500' : f.points === 1 ? 'bg-amber-500' : 'bg-slate-400')} aria-hidden />
              <span className="min-w-0">{FLAG_TEXT(f)}</span>
            </li>
          ))}
        </ul>
      )}
      <span className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <ProvenanceLine provenance={h.provenance} />
        <span className="flex flex-wrap items-center gap-3">
          <Link to={intelligenceStockPath(h.assetId)} className={linkClass}>{t('التحليل المعمق للسهم')}</Link>
          <Link to={alertsTabPath(portfolioId)} className={linkClass}>{t('تنبيهات الأسعار')}</Link>
          {h.priced && h.price && (
            <button type="button" onClick={() => onPlan(h.assetId)} className={cn(linkClass, 'cursor-pointer')}>{t('خطط للخروج')}</button>
          )}
        </span>
      </span>
    </li>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-slate-500">{label}</dt>
      <dd className="min-w-0 break-words font-semibold text-slate-800 dark:text-slate-100">{orDash(children)}</dd>
    </span>
  );
}

type HoldingFilter = 'all' | 'elevated' | 'loss' | 'data';

function HoldingsPanel({ data, onPlan }: { data: RiskReport; onPlan: (assetId: number) => void }) {
  const [filter, setFilter] = useState<HoldingFilter>('all');
  const order: RiskLevel[] = ['critical', 'high', 'moderate', 'low', 'insufficient'];
  const rows = [...data.holdings]
    .filter((h) =>
      filter === 'elevated'
        ? h.risk.level === 'high' || h.risk.level === 'critical'
        : filter === 'loss'
          ? h.risk.flags.some((f) => f.code === 'loss' || f.code === 'large_loss')
          : filter === 'data'
            ? h.risk.flags.some((f) => f.code === 'stale_price' || f.code === 'no_price')
            : true,
    )
    .sort((a, b) => order.indexOf(a.risk.level) - order.indexOf(b.risk.level) || b.risk.points - a.risk.points);
  const filters: [HoldingFilter, string][] = [
    ['all', t('الكل')],
    ['elevated', t('مخاطر مرتفعة')],
    ['loss', t('خسائر كبيرة')],
    ['data', t('بيانات ناقصة أو قديمة')],
  ];
  return (
    <section aria-label={t('مخاطر كل سهم')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={intelligenceHeading}>{t('مخاطر كل سهم')}</h2>
        <div className={cn(segmented, 'flex-wrap')} role="group" aria-label={t('عرض')}>
          {filters.map(([k, label]) => (
            <button key={k} type="button" className={segment(filter === k)} aria-pressed={filter === k} onClick={() => setFilter(k)}>{label}</button>
          ))}
        </div>
      </div>
      <p className="text-xs leading-5 text-slate-500">
        {t('نقاط لكل ملاحظة: تركّز فوق الحد المرتفع 2 (فوق التنبيه 1)، خسارة {0}% أو أكثر 2 ({1}% أو أكثر 1)، إشارة هابطة 1، تحركات كبيرة 1 (تذبذب {2}% أو تراجع {3}%)، سعر قديم 1. صفر منخفضة، 1 متوسطة، 2–3 مرتفعة، 4 فأكثر حرجة. بدون سعر: بيانات غير كافية.', [Math.abs(HOLDING_RISK.largeLossPercent), Math.abs(HOLDING_RISK.lossPercent), HOLDING_RISK.largeMoveVolatility, HOLDING_RISK.largeMoveDrawdown])}
      </p>
      {rows.length === 0 ? (
        <p className="text-sm text-slate-500">{data.holdings.length === 0 ? t('لا توجد أسهم مملوكة في هذه المحفظة الاستثمارية.') : t('لا توجد أسهم تطابق هذا العرض.')}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((h) => <HoldingCard key={h.assetId} h={h} portfolioId={data.portfolioId} onPlan={onPlan} />)}
        </ul>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- drawdown

function DrawdownPanel({ data }: { data: RiskReport }) {
  const d = data.drawdown;
  return (
    <section aria-label={t('التراجع من القمة')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
      <h2 className={intelligenceHeading}>{t('التراجع من القمة')}</h2>
      <p className="text-xs leading-5 text-slate-500">
        {t('تراجع فعلي من القيم المسجلة فقط، على مؤشر العائد الموزون زمنيًا (بدون أثر الإيداع والسحب)، خلال سنة. القمة هنا قيمة المؤشر وليست مبلغًا، لأن المبالغ تتغير بإيداعاتك.')}
      </p>
      {d.observations < 1 || !d.maxDrawdown.available ? (
        <p className="text-sm text-slate-500">{t('لا توجد قيم مسجلة كافية لحساب تراجع المحفظة. لا تُختلق قيم تاريخية.')}</p>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 min-[370px]:grid-cols-2 lg:grid-cols-4">
            <Kpi label={t('أقصى تراجع')} hint={d.maxDrawdown.peakDate && d.maxDrawdown.troughDate ? t('من {0} إلى {1}', [formatShortDate(d.maxDrawdown.peakDate), formatShortDate(d.maxDrawdown.troughDate)]) : undefined}><Pct value={d.maxDrawdown.percent} /></Kpi>
            <Kpi label={t('التراجع الحالي')}><Pct value={d.current} /></Kpi>
            <Kpi label={t('القمة ← الآن (مؤشر)')} hint={d.peakDate ? formatShortDate(d.peakDate) : undefined}><span className="num" dir="ltr">{`${d.peakIndex ?? '—'} → ${d.currentIndex ?? '—'}`}</span></Kpi>
            <Kpi label={t('الارتفاع اللازم للعودة للقمة')}><Pct value={d.recoveryNeeded} /></Kpi>
          </div>
          {d.worstMonth && d.bestMonth && (
            <div className="grid grid-cols-1 gap-3 min-[370px]:grid-cols-2 lg:grid-cols-4">
              <Kpi label={t('أسوأ شهر')} hint={monthName(d.worstMonth.month)}><Pct value={d.worstMonth.return} /></Kpi>
              <Kpi label={t('أفضل شهر')} hint={monthName(d.bestMonth.month)}><Pct value={d.bestMonth.return} /></Kpi>
              <p className="text-xs leading-5 text-slate-500 min-[370px]:col-span-2 lg:self-center">{t('عائد كل شهر موزون زمنيًا من قيمك المسجلة ({0} شهر في الفترة)، بدون أثر الإيداع والسحب.', [d.months])}</p>
            </div>
          )}
          <p className="text-xs text-slate-500">
            {t('الفترة {0} إلى {1} · {2} قيمة مسجلة', [d.from ? formatShortDate(d.from) : '—', formatShortDate(d.to), d.observations])}
            {d.observations < MIN_DRAWDOWN_OBSERVATIONS && ` · ${t('أقل من {0} قيم: لا يدخل في الدرجة', [MIN_DRAWDOWN_OBSERVATIONS])}`}
          </p>
          {d.series.length > 1 && (
            // The chart needs 280px; on the narrowest phones it scrolls inside its own box.
            <div className="overflow-x-auto">
              <DrawdownChart series={d.series} />
            </div>
          )}
        </>
      )}
      {data.holdings.some((h) => h.priced) && (
        <StackedTable className="relative -mx-4 overflow-x-auto sm:mx-0">
          <table className="w-full min-w-[480px] text-sm">
            <caption className="px-3 pb-2 text-start text-xs font-semibold text-slate-600 dark:text-slate-300">{t('تراجع كل سهم (من أسعاره المسجلة، معدلة للتجزئة)')}</caption>
            <thead>
              <tr className="border-b border-slate-100 text-xs text-slate-500 dark:border-slate-800">
                <th className="px-3 py-2 text-start font-medium">{t('السهم')}</th>
                <th className="px-3 py-2 text-end font-medium">{t('أقصى تراجع (سنة)')}</th>
                <th className="px-3 py-2 text-end font-medium">{t('التراجع الحالي')}</th>
                <th className="px-3 py-2 text-end font-medium">{t('التذبذب السنوي')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {data.holdings.filter((h) => h.priced).map((h) => (
                <tr key={h.assetId}>
                  <td className="px-3 py-2 font-semibold text-slate-800 dark:text-slate-100">{title(h)}</td>
                  <td className="px-3 py-2 text-end">{h.maxDrawdown.available ? <Pct value={h.maxDrawdown.percent} /> : <span className="text-xs text-slate-500">{t('غير متاح')}</span>}</td>
                  <td className="px-3 py-2 text-end">{h.currentDrawdown.available ? <Pct value={h.currentDrawdown.percent} /> : <span className="text-xs text-slate-500">{t('غير متاح')}</span>}</td>
                  <td className="px-3 py-2 text-end">{h.volatility.available ? <Pct value={h.volatility.annualized} /> : <span className="text-xs text-slate-500">{volReason(h.volatility)}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </StackedTable>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- exit planning (hypothetical)

type Mode = 'price' | 'percent';

function ModeSwitch({ mode, onChange, label }: { mode: Mode; onChange: (m: Mode) => void; label: string }) {
  return (
    <div className={segmented} role="group" aria-label={label}>
      <button type="button" className={segment(mode === 'price')} aria-pressed={mode === 'price'} onClick={() => onChange('price')}>{t('بالسعر')}</button>
      <button type="button" className={segment(mode === 'percent')} aria-pressed={mode === 'percent'} onClick={() => onChange('percent')}>{t('بالنسبة')}</button>
    </div>
  );
}

function ResultRows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-2">
      {rows.map(([label, value]) => (
        <span key={label} className="flex items-baseline justify-between gap-3 border-b border-dashed border-slate-100 py-1 dark:border-slate-800">
          <dt className="text-slate-500">{label}</dt>
          <dd className="font-semibold text-slate-800 dark:text-slate-100">{value}</dd>
        </span>
      ))}
    </dl>
  );
}

const ErrorLine = ({ error }: { error: PlanError }) => <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">{planError(error)}</p>;

function ExitPlanner({ data, assetId, onSelect }: { data: RiskReport; assetId: number | null; onSelect: (id: number) => void }) {
  const candidates = data.holdings.filter((h) => h.priced && h.price);
  const h = candidates.find((x) => x.assetId === assetId) ?? candidates[0];
  const [stopMode, setStopMode] = useState<Mode>('percent');
  const [stop, setStop] = useState('');
  const [targetMode, setTargetMode] = useState<Mode>('percent');
  const [targets, setTargets] = useState(['', '', '']);
  if (!h) {
    return (
      <section aria-label={t('تخطيط الخروج')} className={cn(intelligencePanel, 'flex flex-col gap-2')}>
        <h2 className={intelligenceHeading}>{t('تخطيط الخروج (افتراضي)')}</h2>
        <p className="text-sm text-slate-500">{t('يحتاج سهمًا مملوكًا له سعر حالي.')}</p>
      </section>
    );
  }
  const ctx = { price: h.price!, quantity: h.quantity, averageCost: h.averageCost, portfolioValue: data.value };
  const stopPlan = stop.trim() ? stopLossPlan(ctx, stopMode === 'price' ? { stop } : { percentBelow: stop }) : null;
  const targetPlans = targets.map((v) => (v.trim() ? takeProfitPlan(ctx, targetMode === 'price' ? { target: v } : { gainPercent: v }) : null));
  const volStops = h.volatility.available ? volatilityStops(h.price!, h.volatility.stepStdev) : [];
  const suggestions: { label: string; price: string; kind: 'saved' | 'calculated' }[] = [
    ...h.savedStops.filter((s) => s.enabled && !s.triggered && Number(s.price) < Number(h.price)).map((s) => ({ label: t('تنبيهك المحفوظ'), price: s.price, kind: 'saved' as const })),
    ...(h.support.available && h.support.value !== null && h.support.value > 0 ? [{ label: t('أقرب دعم'), price: h.support.value.toFixed(4), kind: 'calculated' as const }] : []),
    ...volStops.map((v) => ({ label: t('{0}× التذبذب اليومي (−{1}%)', [v.multiple, v.percentBelow]), price: v.stop, kind: 'calculated' as const })),
  ];
  const plannedStop = stopPlan?.ok ? stopPlan.stop : null;

  return (
    <section id="exit-planner" aria-label={t('تخطيط الخروج')} className={cn(intelligencePanel, 'flex flex-col gap-4')}>
      <h2 className={intelligenceHeading}>{t('تخطيط الخروج (افتراضي)')}</h2>
      <Hypothetical>{t('حسابات افتراضية للتخطيط فقط، لا تُحفظ. لا يُنشأ أو يُنفذ أي أمر بيع، ولا تتغير أسهمك أو عملياتك أو محافظك النقدية. لحفظ مستوى كتنبيه، استخدم تبويب التنبيهات في المحفظة الاستثمارية.')}</Hypothetical>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <SelectField label={t('السهم')} value={String(h.assetId)} onChange={(e) => onSelect(Number(e.target.value))}>
          {candidates.map((c) => <option key={c.assetId} value={c.assetId}>{title(c)}</option>)}
        </SelectField>
        <span className="flex flex-col justify-end gap-1 text-xs text-slate-500">
          <span>{t('السعر الحالي')}: <PriceText value={h.price!} className="font-semibold text-slate-800 dark:text-slate-100" /> · {t('الكمية')}: <span className="num" dir="ltr">{formatQty(h.quantity)}</span></span>
          <ProvenanceLine provenance={h.provenance} />
        </span>
      </div>

      <div className="flex flex-col gap-3 rounded-xl px-3.5 py-3 ring-1 ring-inset ring-slate-200/80 dark:ring-slate-700">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">{t('وقف الخسارة')}</h3>
          <ModeSwitch mode={stopMode} onChange={(m) => { setStopMode(m); setStop(''); }} label={t('طريقة إدخال وقف الخسارة')} />
        </div>
        <TextField label={stopMode === 'price' ? t('سعر وقف الخسارة (تُدخله أنت)') : t('النسبة تحت السعر الحالي % (تُدخلها أنت)')} value={stop} onChange={(e) => setStop(e.target.value)} inputMode="decimal" dir="ltr" />
        {suggestions.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-500">{t('مستويات للاستخدام:')}</span>
            {suggestions.map((s) => (
              <button key={`${s.label}-${s.price}`} type="button" onClick={() => { setStopMode('price'); setStop(s.price); }} className="inline-flex min-h-8 items-center gap-1 rounded-full px-2.5 ring-1 ring-inset ring-slate-200 hover:bg-slate-50 dark:ring-slate-700 dark:hover:bg-slate-800">
                <span>{s.label}</span>
                <PriceText value={s.price} className="font-semibold" />
                <span className="text-slate-400">· {s.kind === 'saved' ? t('محفوظ') : t('محسوب')}</span>
              </button>
            ))}
          </div>
        )}
        <p className="text-xs leading-5 text-slate-500">
          {t('ATR غير متاح: يحتاج أعلى وأدنى سعر لكل يوم، والتطبيق يسجل سعر إغلاق واحد فقط.')}{' '}
          {h.volatility.available ? t('مستويات التذبذب محسوبة من تغير الإغلاق اليومي ({0} قيمة).', [h.volatility.observations]) : volReason(h.volatility)}
        </p>
        {stopPlan && !stopPlan.ok && <ErrorLine error={stopPlan.error} />}
        {stopPlan?.ok && (
          <ResultRows
            rows={[
              [t('سعر الوقف'), <PriceText key="s" value={stopPlan.stop} />],
              [t('المسافة من السعر الحالي'), <Pct key="p" value={`-${stopPlan.percentBelow}`} />],
              [t('الخسارة المقدرة للسهم الواحد'), <PriceText key="l" value={stopPlan.lossPerShare} />],
              [t('الخسارة المقدرة للمركز'), <MoneyText key="m" value={`-${stopPlan.positionLoss}`} signed colored />],
              [t('النتيجة مقابل تكلفتك'), stopPlan.resultVsCost === null ? '—' : <MoneyText key="c" value={stopPlan.resultVsCost} signed colored />],
              [t('الأثر على المحفظة الاستثمارية'), <Pct key="i" value={stopPlan.portfolioImpact} />],
            ]}
          />
        )}
      </div>

      <div className="flex flex-col gap-3 rounded-xl px-3.5 py-3 ring-1 ring-inset ring-slate-200/80 dark:ring-slate-700">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">{t('جني الأرباح')}</h3>
          <ModeSwitch mode={targetMode} onChange={(m) => { setTargetMode(m); setTargets(['', '', '']); }} label={t('طريقة إدخال الأهداف')} />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {targets.map((v, i) => (
            <TextField key={i} label={targetMode === 'price' ? t('سعر الهدف {0}', [i + 1]) : t('الهدف {0}: ارتفاع %', [i + 1])} value={v} onChange={(e) => setTargets(targets.map((x, j) => (j === i ? e.target.value : x)))} inputMode="decimal" dir="ltr" />
          ))}
        </div>
        {h.savedTargets.some((s) => s.enabled && !s.triggered) && (
          <p className="text-xs text-slate-500">
            {t('أهداف محفوظة في تنبيهاتك:')}{' '}
            {h.savedTargets.filter((s) => s.enabled && !s.triggered).map((s, i) => <span key={s.alertId}>{i > 0 && '، '}<PriceText value={s.price} /></span>)}
          </p>
        )}
        {targetPlans.map((r, i) =>
          r === null ? null : !r.ok ? (
            <ErrorLine key={i} error={r.error} />
          ) : (
            <div key={i} className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">{t('الهدف {0}', [i + 1])}</span>
              <ResultRows
                rows={[
                  [t('سعر الهدف'), <PriceText key="t" value={r.target} />],
                  [t('الارتفاع المتوقع'), <Pct key="g" value={`+${r.gainPercent}`} />],
                  [t('الربح المقدر للسهم الواحد'), <PriceText key="p" value={r.profitPerShare} />],
                  [t('الربح المقدر للمركز من الآن'), <MoneyText key="m" value={r.positionGain} signed colored />],
                  [t('العائد على تكلفتك'), <Pct key="c" value={r.returnOnCost} />],
                  [t('الأثر على المحفظة الاستثمارية'), <Pct key="i" value={r.portfolioImpact === null ? null : `+${r.portfolioImpact}`} />],
                  [t('العائد مقابل المخاطرة'), (() => {
                    const rr = riskReward(ctx, plannedStop, r.target);
                    return rr.available ? <span className="num" dir="ltr">{`1 : ${rr.ratio}`}</span> : <span className="text-slate-500">{rrGap(rr.reason)}</span>;
                  })()],
                ]}
              />
            </div>
          ),
        )}
      </div>
      <Link to={alertsTabPath(data.portfolioId)} className={linkClass}>{t('احفظ وقفًا أو هدفًا كتنبيه سعر في المحفظة الاستثمارية')}</Link>
    </section>
  );
}

// ---------------------------------------------------------------- risk / reward from saved alerts

function SavedRiskReward({ data }: { data: RiskReport }) {
  const rows = data.holdings.filter((h) => h.priced && h.price);
  if (!rows.length) return null;
  return (
    <section aria-label={t('العائد مقابل المخاطرة')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
      <h2 className={intelligenceHeading}>{t('العائد مقابل المخاطرة من تنبيهاتك')}</h2>
      <p className="text-xs leading-5 text-slate-500">
        {t('العائد المحتمل ÷ المخاطرة المحتملة من السعر الحالي، باستخدام أقرب تنبيه سعر محفوظ تحت السعر (وقف الخسارة) وفوقه (الهدف). لا يُفترض أي مستوى غير محفوظ. الأسعار والتقديرات لا تشمل الرسوم.')}
      </p>
      <StackedTable className="relative -mx-4 overflow-x-auto sm:mx-0">
        <table className="w-full min-w-[560px] text-sm">
          <thead>
            <tr className="border-b border-slate-100 text-xs text-slate-500 dark:border-slate-800">
              <th className="px-3 py-2 text-start font-medium">{t('السهم')}</th>
              <th className="px-3 py-2 text-end font-medium">{t('السعر الحالي')}</th>
              <th className="px-3 py-2 text-end font-medium">{t('وقف الخسارة')}</th>
              <th className="px-3 py-2 text-end font-medium">{t('سعر الهدف')}</th>
              <th className="px-3 py-2 text-end font-medium">{t('خسارة / ربح محتمل')}</th>
              <th className="px-3 py-2 text-end font-medium">{t('العائد ÷ المخاطرة')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {rows.map((h) => {
              const stop = savedPrice(h.savedStops, h.price, 'below');
              const target = savedPrice(h.savedTargets, h.price, 'above');
              const rr = riskReward({ price: h.price!, quantity: h.quantity }, stop, target);
              return (
                <tr key={h.assetId}>
                  <td className="px-3 py-2 font-semibold text-slate-800 dark:text-slate-100">{title(h)}</td>
                  <td className="px-3 py-2 text-end"><PriceText value={h.price!} /></td>
                  <td className="px-3 py-2 text-end">{stop ? <PriceText value={stop} /> : '—'}</td>
                  <td className="px-3 py-2 text-end">{target ? <PriceText value={target} /> : '—'}</td>
                  <td className="px-3 py-2 text-end text-xs">{rr.available ? <span className="flex flex-col items-end"><MoneyText value={`-${rr.potentialLoss}`} signed colored /><MoneyText value={rr.potentialGain} signed colored /></span> : '—'}</td>
                  <td className="px-3 py-2 text-end">{rr.available ? <span className="num font-semibold" dir="ltr">{`1 : ${rr.ratio}`}</span> : <span className="text-xs text-slate-500">{rrGap(rr.reason)}</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </StackedTable>
    </section>
  );
}

// ---------------------------------------------------------------- position sizing (hypothetical)

function PositionSizer({ defaultEntry }: { defaultEntry: string }) {
  const [v, setV] = useState({ capital: '', riskPercent: '1', entry: defaultEntry, stop: '' });
  const ready = v.capital.trim() && v.riskPercent.trim() && v.entry.trim() && v.stop.trim();
  const r = ready ? positionSize(v) : null;
  return (
    <section aria-label={t('تحديد حجم الصفقة')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
      <h2 className={intelligenceHeading}>{t('تحديد حجم الصفقة (افتراضي)')}</h2>
      <Hypothetical>{t('حساب افتراضي: لا يُنشئ صفقة ولا يغيّر أي محفظة نقدية. أدخل رأس المال المتاح للاستثمار بنفسك؛ لا يُفترض أن أرصدة محافظك النقدية متاحة للاستثمار.')}</Hypothetical>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <TextField label={t('رأس المال المتاح للاستثمار')} value={v.capital} onChange={(e) => setV({ ...v, capital: e.target.value })} inputMode="decimal" dir="ltr" />
        <TextField label={t('نسبة المخاطرة %')} value={v.riskPercent} onChange={(e) => setV({ ...v, riskPercent: e.target.value })} inputMode="decimal" dir="ltr" />
        <TextField label={t('سعر الدخول')} value={v.entry} onChange={(e) => setV({ ...v, entry: e.target.value })} inputMode="decimal" dir="ltr" />
        <TextField label={t('سعر وقف الخسارة')} value={v.stop} onChange={(e) => setV({ ...v, stop: e.target.value })} inputMode="decimal" dir="ltr" />
      </div>
      <p className="text-xs leading-5 text-slate-500">{t('أقصى مخاطرة = رأس المال × النسبة · المخاطرة لكل سهم = الدخول − الوقف · الكمية = أقصى مخاطرة ÷ المخاطرة لكل سهم (أسهم كاملة، ولا تتجاوز ما يشتريه رأس المال). بدون رسوم.')}</p>
      {r && !r.ok && <ErrorLine error={r.error} />}
      {r?.ok && (
        <>
          <ResultRows
            rows={[
              [t('أقصى مخاطرة مقبولة'), <MoneyText key="a" value={r.maxRisk} />],
              [t('المخاطرة لكل سهم'), <PriceText key="b" value={r.riskPerShare} />],
              [t('أقصى كمية مقترحة'), <span key="c" className="num" dir="ltr">{r.quantity}</span>],
              [t('قيمة المركز المقدرة'), <MoneyText key="d" value={r.positionValue} />],
              [t('نسبة رأس المال المستخدمة'), <Pct key="e" value={r.capitalUsed} />],
              [t('الخسارة عند الوقف'), <MoneyText key="f" value={`-${r.riskAtStop}`} signed colored />],
            ]}
          />
          {r.limitedByCapital && <p className="text-xs text-amber-700 dark:text-amber-300">{t('الكمية محدودة برأس المال: الوقف القريب يسمح بكمية أكبر مما يشتريه رأس المال.')}</p>}
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- stress scenarios (hypothetical)

function StressPanel({ data }: { data: RiskReport }) {
  const [preset, setPreset] = useState<string>('10');
  const [custom, setCustom] = useState('');
  const decline = custom.trim() || preset;
  const r = stressScenario(data.holdings.map((h) => ({ assetId: h.assetId, name: h.name, symbol: h.symbol, marketValue: h.marketValue, priced: h.priced })), data.cash, decline);
  return (
    <section aria-label={t('سيناريوهات ضغط السوق')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
      <h2 className={intelligenceHeading}>{t('سيناريوهات ضغط السوق (افتراضي)')}</h2>
      <Hypothetical>{t('نموذج تناسبي بسيط: كل سهم مسعّر ينخفض بنفس النسبة والنقد لا يتغير. لا يتنبأ بسلوك السوق الفعلي، ولا يغيّر أي سعر أو سهم أو رصيد.')}</Hypothetical>
      <div className="flex flex-wrap items-end gap-3">
        <div className={segmented} role="group" aria-label={t('نسبة الانخفاض')}>
          {STRESS_PRESETS.map((p) => (
            <button key={p} type="button" className={segment(!custom.trim() && preset === String(p))} aria-pressed={!custom.trim() && preset === String(p)} onClick={() => { setPreset(String(p)); setCustom(''); }}>
              <span dir="ltr">−{p}%</span>
            </button>
          ))}
        </div>
        <div className="w-40">
          <TextField label={t('نسبة مخصصة %')} value={custom} onChange={(e) => setCustom(e.target.value)} inputMode="decimal" dir="ltr" />
        </div>
      </div>
      {!r.ok ? (
        <ErrorLine error={r.error} />
      ) : r.holdings.length === 0 ? (
        <p className="text-sm text-slate-500">{t('لا توجد أسهم مسعّرة لتطبيق السيناريو عليها.')}</p>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 min-[370px]:grid-cols-2 lg:grid-cols-4">
            <Kpi label={t('القيمة الآن')}><MoneyText value={r.before} /></Kpi>
            <Kpi label={t('القيمة المقدرة بعد الانخفاض')}><MoneyText value={r.after} /></Kpi>
            <Kpi label={t('الخسارة المقدرة')}><MoneyText value={`-${r.loss}`} signed colored /></Kpi>
            <Kpi label={t('نسبة الخسارة من المحفظة')}><Pct value={r.lossPercent === null ? null : `-${r.lossPercent}`} /></Kpi>
          </div>
          <StackedTable className="relative -mx-4 overflow-x-auto sm:mx-0">
            <table className="w-full min-w-[480px] text-sm">
              <caption className="px-3 pb-2 text-start text-xs font-semibold text-slate-600 dark:text-slate-300">{t('أكبر المساهمين في الخسارة أولًا')}</caption>
              <thead>
                <tr className="border-b border-slate-100 text-xs text-slate-500 dark:border-slate-800">
                  <th className="px-3 py-2 text-start font-medium">{t('السهم')}</th>
                  <th className="px-3 py-2 text-end font-medium">{t('القيمة الآن')}</th>
                  <th className="px-3 py-2 text-end font-medium">{t('بعد الانخفاض')}</th>
                  <th className="px-3 py-2 text-end font-medium">{t('حصته من الخسارة')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {r.holdings.map((h) => (
                  <tr key={h.assetId}>
                    <td className="px-3 py-2 font-semibold text-slate-800 dark:text-slate-100">{h.symbol ? `${h.name} · ${h.symbol}` : h.name}</td>
                    <td className="px-3 py-2 text-end"><MoneyText value={h.before} /></td>
                    <td className="px-3 py-2 text-end"><MoneyText value={h.after} /></td>
                    <td className="px-3 py-2 text-end"><Pct value={h.shareOfLoss} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </StackedTable>
          {r.excluded > 0 && <p className="text-xs text-slate-500">{t('{0} سهم بدون سعر لم يدخل في السيناريو.', [r.excluded])}</p>}
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- alerts and monitoring

function MonitoringPanel({ data }: { data: RiskReport }) {
  const levels = data.holdings.flatMap((h) => [...h.savedStops, ...h.savedTargets]);
  const pending = levels.filter((l) => l.enabled && !l.triggered).length;
  const triggered = levels.filter((l) => l.triggered).length;
  return (
    <section aria-label={t('التنبيهات ومتابعة المخاطر')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
      <h2 className={intelligenceHeading}>{t('التنبيهات ومتابعة المخاطر')}</h2>
      <ul className="flex flex-col gap-2 text-xs leading-5 text-slate-600 dark:text-slate-300">
        <li>{t('وقف الخسارة والأهداف: تنبيهات الأسعار الموجودة ({0} في الانتظار، {1} تحقق). تُفحص عند تسجيل سعر جديد وفي التحديث اليومي، وتُرسل إشعارًا واحدًا حسب تفضيلات إشعاراتك.', [pending, triggered])} <Link to={alertsTabPath(data.portfolioId)} className={linkClass}>{t('إدارة التنبيهات')}</Link></li>
        <li>{t('تجاوز حد التركّز: إشعار موجود يُفحص في التحديث اليومي حسب حدود هذه المحفظة الاستثمارية.')}</li>
        <li className="flex items-start gap-1.5 text-amber-800 dark:text-amber-200">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>{t('غير متاح بعد: إشعارات الخسارة الكبيرة، وقِدم بيانات الأسعار، وتجاوز التراجع لحد معين. تحتاج نوع إشعار جديدًا وتعديل التحديث اليومي، فلم تُضَف. هذه الصفحة لا ترسل إشعارات عند فتحها.')}</span>
        </li>
        <li>{t('مع الأسعار اليدوية لا يُفحص أي تنبيه إلا عندما تسجل سعرًا.')}</li>
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------- the page

export function RiskView({ data }: { data: RiskReport }) {
  const [planAsset, setPlanAsset] = useState<number | null>(null);
  const plan = (id: number) => {
    setPlanAsset(id);
    requestAnimationFrame(() => document.getElementById('exit-planner')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  const firstPrice = data.holdings.find((h) => h.priced && h.price)?.price ?? '';
  return (
    <div className="flex flex-col gap-5">
      <p className="flex items-start gap-1.5 text-xs leading-5 text-slate-500">
        {t('الأرقام الفعلية من سجلاتك. أقسام التخطيط افتراضية ومميزة بلون مختلف. لا توصية بالشراء أو البيع، ولا ينفذ التطبيق أي صفقة.')}
      </p>
      <DecisionPanel portfolioId={data.portfolioId} />
      <Overview data={data} />
      <ScoreBreakdown data={data} />
      <HoldingsPanel data={data} onPlan={plan} />
      <DrawdownPanel data={data} />
      <SavedRiskReward data={data} />
      <ExitPlanner key={data.portfolioId} data={data} assetId={planAsset} onSelect={setPlanAsset} />
      <PositionSizer key={`size-${data.portfolioId}`} defaultEntry={firstPrice ? Number(firstPrice).toString() : ''} />
      <StressPanel key={`stress-${data.portfolioId}`} data={data} />
      <MonitoringPanel data={data} />
    </div>
  );
}
