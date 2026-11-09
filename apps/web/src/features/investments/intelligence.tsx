/**
 * Investment Intelligence panels: the command center across portfolios, one
 * portfolio's holdings and findings, one stock's readings, and the effect of a
 * hypothetical buy. Everything shown comes from the API's read-only figures,
 * every price carries its source and age, and nothing here records anything.
 */
import {
  type CommandCenter,
  type EvidenceItem,
  type IndicatorGap,
  type IntelligenceHolding,
  type PortfolioFinding,
  type PortfolioIntelligence,
  PRICE_CONFIDENCE_LABELS,
  PRICE_FRESHNESS_LABELS,
  type PriceProvenance,
  type ProposalImpact,
  QUOTE_DATA_TYPE_LABELS,
  type Reading,
  type StockAnalysis,
  formatMoney,
  t as tl,
} from '@pfm/shared';
import { AlertTriangle, Info } from 'lucide-react';
import { type FormEvent, type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Badge, MoneyText } from '../../components/ui/Card';
import { SelectField, TextField } from '../../components/ui/Field';
import { EmptyState, Skeleton } from '../../components/ui/States';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { type ProposalQuery, useInvestmentProposal } from './hooks';
import { intelligencePortfolioPath, intelligenceStockPath } from './intelligence-nav';
import { Kpi, PriceText } from './ui';

export const intelligencePanel = 'rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-200/80 sm:p-5 dark:bg-slate-900 dark:ring-slate-800';
const panel = intelligencePanel;
export const intelligenceHeading = 'text-sm font-bold text-slate-900 dark:text-white';
const heading = intelligenceHeading;

/** Shown with every analysis: what the page is and what it is not. */
export function IntelligenceDisclaimer() {
  return (
    <p className="flex items-start gap-2 rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs leading-5 text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
      <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      {tl('معلومات مستمدة من بياناتك المسجلة وليست توصية بالشراء أو البيع أو توقعًا للأسعار. لا ينفذ التطبيق أي صفقة، ولا يسجل هذا القسم أي عملية.')}
    </p>
  );
}

const freshnessTone = { live: 'success', current: 'success', aging: 'warning', stale: 'danger' } as const;

/** A price's source, age and confidence. Delayed, closing and manual prices are never presented as live. */
export function ProvenanceLine({ provenance }: { provenance: PriceProvenance | null }) {
  if (!provenance) return <Badge tone="warning">{tl('بدون سعر — مُقيَّم بالتكلفة')}</Badge>;
  const when = provenance.sourceTimestamp.length > 10 ? formatTimestamp(provenance.sourceTimestamp) : formatShortDate(provenance.sourceTimestamp);
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
      <Badge tone={freshnessTone[provenance.freshness]}>{PRICE_FRESHNESS_LABELS[provenance.freshness]}</Badge>
      <span>{QUOTE_DATA_TYPE_LABELS[provenance.dataType]}{provenance.provider ? ` · ${provenance.provider.toUpperCase()}` : ''}</span>
      <span>{when}</span>
      {provenance.fetchedAt && <span>{tl('· وصل {0}', [formatTimestamp(provenance.fetchedAt)])}</span>}
      <span>{tl('· {0}', [PRICE_CONFIDENCE_LABELS[provenance.confidence]])}</span>
    </span>
  );
}

function FindingRow({ tone, children }: { tone: EvidenceItem['tone']; children: ReactNode }) {
  const Icon = tone === 'attention' ? AlertTriangle : Info;
  return (
    <li className="flex items-start gap-2 text-sm leading-6 text-slate-700 dark:text-slate-200">
      <Icon className={cn('mt-1 size-4 shrink-0', tone === 'attention' ? 'text-amber-600' : 'text-slate-400')} aria-hidden />
      <span className="min-w-0">{children}</span>
    </li>
  );
}

const card = 'block w-full rounded-xl px-3.5 py-3 text-start ring-1 ring-inset ring-slate-200/80 hover:bg-slate-50 hover:ring-brand-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 dark:ring-slate-700 dark:hover:bg-slate-800/60 dark:hover:ring-brand-500/40';

/** Each portfolio card opens its Portfolio Intelligence page. */
export function CommandCenterPanel({ data }: { data: CommandCenter }) {
  return (
    <section aria-label={tl('مركز قيادة الاستثمار')} className={cn(panel, 'flex flex-col gap-4')}>
      <h2 className={heading}>{tl('مركز قيادة الاستثمار')}</h2>
      <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        <Kpi label={tl('قيمة المحافظ الاستثمارية')} emphasis><MoneyText value={data.totals.value} /></Kpi>
        <Kpi label={tl('نقد المحافظ الاستثمارية')} hint={tl('منفصل عن أرصدة محافظك')}><MoneyText value={data.totals.cash} /></Kpi>
        <Kpi label={tl('أرباح محققة')}><MoneyText value={data.totals.realized} signed colored /></Kpi>
        <Kpi label={tl('أرباح غير محققة')}><MoneyText value={data.totals.unrealized} signed colored /></Kpi>
        <Kpi label={tl('توزيعات مستلمة')}><MoneyText value={data.totals.dividends} /></Kpi>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Kpi label={tl('الذهب (منفصل عن الأسهم)')} hint={tl('{0} جرام · تكلفة الشراء محسوبة في صفحة الذهب', [data.metals.gold.grams])}><MoneyText value={data.metals.gold.value} /></Kpi>
        <Kpi label={tl('الفضة (منفصلة عن الأسهم)')} hint={tl('{0} جرام · تكلفة الشراء محسوبة في صفحة الفضة', [data.metals.silver.grams])}><MoneyText value={data.metals.silver.value} /></Kpi>
      </div>
      <ul className="flex flex-col gap-2">
        {data.portfolios.map((p) => (
          <li key={p.portfolioId}>
            <Link to={intelligencePortfolioPath(p.portfolioId)} className={card}>
              <span className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-900 dark:text-white">{p.name}</span>
                {p.value !== null ? <MoneyText value={p.value} className="font-bold" /> : <Badge tone="warning">{tl('بدون قيمة بعد')}</Badge>}
              </span>
              <span className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                <span>{tl('{0} سهم', [p.openHoldings])}</span>
                {p.findings.length > 0 && <Badge tone="warning">{tl('{0} يحتاج مراجعة', [p.findings.length])}</Badge>}
                {p.freshness.stale > 0 && <Badge tone="danger">{tl('{0} سعر قديم', [p.freshness.stale])}</Badge>}
                {p.freshness.unpriced > 0 && <Badge tone="warning">{tl('{0} بدون سعر', [p.freshness.unpriced])}</Badge>}
                {p.alerts.triggered > 0 && <Badge tone="info">{tl('{0} تنبيه تحقق', [p.alerts.triggered])}</Badge>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

const findingKey = (f: PortfolioFinding) => `${f.code}:${f.assetId ?? ''}:${f.text}`;

/** Each holding opens its Stock Deep Analysis page. */
/** `freshness` is the price-freshness strip, placed under the figures. */
export function PortfolioPanel({ data, freshness }: { data: PortfolioIntelligence; freshness?: ReactNode }) {
  return (
    <section aria-label={tl('ذكاء المحفظة')} className={cn(panel, 'flex flex-col gap-4')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={cn(heading, 'flex flex-wrap items-center gap-2')}>
          {tl('ذكاء المحفظة: {0}', [data.name])}
          {data.status === 'archived' && <Badge tone="neutral">{tl('مؤرشفة')}</Badge>}
        </h2>
        <Link to={`/investments/${data.portfolioId}`} className="inline-flex min-h-6 items-center text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300">{tl('فتح صفحة المحفظة الاستثمارية')}</Link>
      </div>
      <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-5">
        <Kpi label={tl('القيمة')}>{data.value !== null ? <MoneyText value={data.value} /> : '—'}</Kpi>
        <Kpi label={tl('نقد المحفظة الاستثمارية')} hint={tl('منفصل عن أرصدة محافظك')}><MoneyText value={data.cash} /></Kpi>
        <Kpi label={tl('أرباح محققة')}><MoneyText value={data.realized} signed colored /></Kpi>
        <Kpi label={tl('أرباح غير محققة')}>{data.unrealized !== null ? <MoneyText value={data.unrealized} signed colored /> : '—'}</Kpi>
        <Kpi label={tl('التوزيعات')}><MoneyText value={data.dividends} /></Kpi>
      </div>
      {freshness}
      {data.findings.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {data.findings.map((f) => (
            <FindingRow key={findingKey(f)} tone={f.tone}>{f.text}</FindingRow>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-slate-500">{tl('لا توجد ملاحظات على الأسعار أو التركّز في هذه المحفظة.')}</p>
      )}
      {data.holdings.length === 0 ? (
        <p className="text-sm text-slate-500">{tl('لا توجد أسهم مفتوحة في هذه المحفظة.')}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {data.holdings.map((h) => (
            <HoldingRow key={h.assetId} holding={h} />
          ))}
        </ul>
      )}
    </section>
  );
}

function HoldingRow({ holding: h }: { holding: IntelligenceHolding }) {
  return (
    <li>
      <Link to={intelligenceStockPath(h.assetId)} className={cn(card, 'flex flex-col gap-1.5')}>
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-slate-900 dark:text-white">{h.name}{h.symbol ? <span className="ms-1.5 text-xs font-normal text-slate-500">{h.symbol}</span> : null}</span>
          <MoneyText value={h.marketValue} className="font-bold" />
        </span>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
          <span>{tl('الكمية {0}', [h.quantity])}</span>
          {h.averageCost && <span>{tl('متوسط التكلفة {0}', [h.averageCost])}</span>}
          {h.weight && <span>{tl('الوزن {0}%', [h.weight])}</span>}
          {h.unrealized !== null && <MoneyText value={h.unrealized} signed colored />}
        </span>
        <ProvenanceLine provenance={h.provenance} />
      </Link>
    </li>
  );
}

export const GAP_TEXT = (r: { reason: IndicatorGap; needed?: number; have?: number }): string => {
  if (r.reason === 'too_few_prices') return tl('يلزم {0} سعرًا مسجلًا، والمتاح {1}', [r.needed, r.have]);
  if (r.reason === 'irregular_prices') return tl('الأسعار المسجلة متباعدة، فلا تصلح لمؤشر يومي');
  if (r.reason === 'no_volume') return tl('يحتاج حجم التداول، ولا يتوفر مع الأسعار اليدوية');
  return tl('يحتاج أعلى وأدنى سعر لكل يوم، وهما غير مخزنين حاليًا');
};

function ReadingRow<T>({ label, reading, render }: { label: string; reading: Reading<T>; render: (v: T) => ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-xl bg-slate-50 px-3 py-2.5 dark:bg-slate-800/50">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className={cn('text-sm', reading.available ? 'font-bold text-slate-900 dark:text-white' : 'text-slate-500')}>{reading.available ? render(reading.value) : GAP_TEXT(reading)}</dd>
    </div>
  );
}

const TREND = { rising: tl('صاعد'), falling: tl('هابط'), flat: tl('مستقر') };

export function StockAnalysisView({ data }: { data: StockAnalysis }) {
  const i = data.indicators;
  return (
    <section aria-label={tl('التحليل المعمق للسهم')} className={cn(panel, 'flex flex-col gap-4')}>
      <div className="flex flex-col gap-1.5">
        <h2 className={heading}>{tl('التحليل المعمق للسهم: {0}', [data.name])}</h2>
        <div className="flex flex-wrap items-center gap-2">
          {data.lastClose && <PriceText value={data.lastClose} className="text-base font-bold text-slate-900 dark:text-white" />}
          <ProvenanceLine provenance={data.provenance} />
        </div>
        <p className="text-xs text-slate-500">
          {data.firstDate && data.lastDate ? tl('مبني على {0} سعر مسجل من {1} إلى {2}', [data.observations, formatShortDate(data.firstDate), formatShortDate(data.lastDate)]) : tl('لا توجد أسعار مسجلة بعد')}
          {data.adjustedForCorporateActions ? ` · ${tl('الأسعار السابقة معدّلة حسابيًا للتجزئة وأسهم المنحة')}` : ''}
        </p>
      </div>
      <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <ReadingRow label={tl('القوة النسبية RSI (14)')} reading={i.rsi} render={(v) => v} />
        <ReadingRow label="MACD (12, 26, 9)" reading={i.macd} render={(v) => tl('{0} · الإشارة {1}', [v.macd, v.signal])} />
        <ReadingRow label={tl('المتوسط البسيط 20')} reading={i.sma20} render={(v) => v} />
        <ReadingRow label={tl('المتوسط البسيط 50')} reading={i.sma50} render={(v) => v} />
        <ReadingRow label="OBV" reading={i.obv} render={(v) => `${v.obv} · ${TREND[v.trend]}`} />
        <ReadingRow label="MFI (14)" reading={i.mfi} render={(v) => v} />
        <ReadingRow label={tl('طفرة الحجم')} reading={i.volumeSpike} render={(v) => (v.spike ? tl('نعم: {0} ضعف المتوسط', [v.ratio]) : tl('لا: {0} من المتوسط', [v.ratio]))} />
        <ReadingRow
          label={tl('الدعم والمقاومة')}
          reading={i.levels}
          render={(v) => tl('دعم {0} · مقاومة {1}', [v.support?.price ?? '—', v.resistance?.price ?? '—'])}
        />
      </dl>
      {data.evidence.length > 0 && (
        <div>
          <h3 className="mb-1.5 text-xs font-bold text-slate-500">{tl('ما تقوله البيانات وحدودها')}</h3>
          <ul className="flex flex-col gap-1.5">
            {data.evidence.map((e) => (
              <FindingRow key={e.code} tone={e.tone}>{e.text}</FindingRow>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

const NEW_STOCK = 'new';

export function ProposalPanel({ portfolio }: { portfolio: PortfolioIntelligence }) {
  const [target, setTarget] = useState<string>(portfolio.holdings[0] ? String(portfolio.holdings[0].assetId) : NEW_STOCK);
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState('');
  const [price, setPrice] = useState('');
  const [fees, setFees] = useState('');
  const [query, setQuery] = useState<ProposalQuery | null>(null);
  const result = useInvestmentProposal(portfolio.portfolioId, query);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setQuery({ ...(target === NEW_STOCK ? { name } : { assetId: Number(target) }), quantity, price, ...(fees ? { fees } : {}) });
  };

  return (
    <section aria-label={tl('أثر استثمار مقترح')} className={cn(panel, 'flex flex-col gap-4')}>
      <div>
        <h2 className={heading}>{tl('أثر استثمار مقترح')}</h2>
        <p className="mt-1 text-xs text-slate-500">{tl('حساب افتراضي على نقد هذه المحفظة الاستثمارية وتركّزها. لن يُسجَّل شيء ولن يُضاف السهم، ولا تتغير أرصدة محافظك.')}</p>
      </div>
      <form onSubmit={submit} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <SelectField label={tl('السهم')} value={target} onChange={(e) => setTarget(e.target.value)}>
          {portfolio.holdings.map((h) => (
            <option key={h.assetId} value={h.assetId}>{h.name}</option>
          ))}
          <option value={NEW_STOCK}>{tl('سهم غير موجود في المحفظة')}</option>
        </SelectField>
        {target === NEW_STOCK && <TextField label={tl('اسم السهم')} value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} />}
        <TextField grouped label={tl('الكمية')} inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} required />
        <TextField grouped label={tl('السعر المفترض')} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} required />
        <TextField grouped label={tl('الرسوم (اختياري)')} inputMode="decimal" value={fees} onChange={(e) => setFees(e.target.value)} />
        <div className="flex items-end">
          <Button type="submit" className="w-full">{tl('احسب الأثر')}</Button>
        </div>
      </form>
      {query && result.isPending && <Skeleton className="h-28 rounded-xl" />}
      {query && result.isError && <p role="alert" className="text-sm text-red-600">{result.error instanceof ApiError ? result.error.message : tl('تعذر حساب الأثر')}</p>}
      {query && result.data && <ProposalResult impact={result.data} />}
    </section>
  );
}

export function ProposalResult({ impact }: { impact: ProposalImpact }) {
  const shortfall = Number(impact.shortfall) > 0;
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 lg:grid-cols-4">
        <Kpi label={tl('التكلفة')} hint={tl('تشمل الرسوم التي أدخلتها فقط')}><MoneyText value={impact.cost} /></Kpi>
        <Kpi label={tl('نقد المحفظة الاستثمارية بعد الشراء')} hint={tl('قبل الشراء: {0}', [formatMoney(impact.cashBefore)])}><MoneyText value={impact.cashAfter} colored /></Kpi>
        <Kpi label={tl('وزن السهم')} hint={tl('قبل الشراء: {0}%', [impact.weightBefore])}>{impact.weightAfter}%</Kpi>
        <Kpi label={tl('متوسط التكلفة بعد الشراء')}><PriceText value={impact.averageCostAfter} /></Kpi>
      </div>
      {shortfall && <FindingList tone="attention" text={tl('نقد المحفظة الاستثمارية لا يغطي التكلفة: ينقصك {0}. لم نفترض أي إيداع أو اقتراض.', [formatMoney(impact.shortfall)])} />}
      {impact.newBreaches.map((b) => (
        <FindingList key={`${b.scope}:${b.key}:${b.level}`} tone="attention" text={tl('هذا الشراء يتجاوز حد التركّز: «{0}» {1}% (الحد {2}%).', [b.label, b.weight, b.threshold])} />
      ))}
      {!shortfall && impact.newBreaches.length === 0 && <FindingList tone="info" text={tl('لا يتجاوز هذا الشراء نقد المحفظة الاستثمارية ولا حدود التركّز الحالية.')} />}
      <div>
        <h3 className="mb-1.5 text-xs font-bold text-slate-500">{tl('مقارنة بأسهمك بعد الشراء')}</h3>
        <ul className="flex flex-col divide-y divide-slate-100 text-sm dark:divide-slate-800">
          {impact.after.map((i) => (
            <li key={i.assetId} className="flex items-center justify-between gap-3 py-1.5">
              <span className="min-w-0 truncate text-slate-700 dark:text-slate-200">{i.name}</span>
              <span className="num shrink-0 font-semibold text-slate-900 dark:text-white">{i.weight}%</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function FindingList({ tone, text }: { tone: EvidenceItem['tone']; text: string }) {
  return (
    <ul>
      <FindingRow tone={tone}>{text}</FindingRow>
    </ul>
  );
}

export function NoPortfolios() {
  return (
    <div className={panel}>
      <EmptyState title={tl('لا توجد محافظ استثمارية بعد')} description={tl('أنشئ محفظة استثمارية في صفحة البورصة وسجّل عملياتك، وسيظهر تحليلها هنا تلقائيًا.')} action={<Link to="/investments" className="text-sm font-semibold text-brand-700 hover:underline dark:text-brand-300">{tl('فتح المحافظ الاستثمارية')}</Link>} />
    </div>
  );
}
