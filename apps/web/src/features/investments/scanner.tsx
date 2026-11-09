/**
 * Quant Signals & Market Scanner: the signals your recorded prices give today,
 * ranked by evidence then strength, with filters; one stock's signals in
 * detail with their indicator values, reasons, sources, limits and past
 * outcomes; a stock to watch (added to an investment portfolio with no shares);
 * a note saved to the existing decision journal. Reading records nothing.
 */
import { formatCount, formatNumber, formatPercent } from '@pfm/shared';
import {
  type CommandCenter,
  type IndicatorGap,
  type PastSignal,
  SCAN_CHECK_LABELS,
  SIGNAL_DIRECTION_LABELS,
  SIGNAL_LABELS,
  SIGNAL_QUALITY_LABELS,
  type ScannedStock,
  type ScannerResult,
  type ScannerSignal,
  type SignalDetail,
  type SignalDirection,
  type SignalQuality,
  formatMoney,
  t,
  today,
} from '@pfm/shared';
import { type FormEvent, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Card';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { EmptyState } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { useInvestmentMutations } from './hooks';
import { GAP_TEXT, ProvenanceLine, intelligenceHeading, intelligencePanel } from './intelligence';
import { INTELLIGENCE_BASE, intelligenceStockPath } from './intelligence-nav';
import { Kpi, PriceText } from './ui';
import { orDash } from '../../lib/display';

export const scannerStockPath = (assetId: number) => `${INTELLIGENCE_BASE}/scanner/stocks/${assetId}`;

const directionTone = { bullish: 'success', bearish: 'danger', neutral: 'neutral' } as const;
const qualityTone = { high: 'success', medium: 'warning', low: 'danger' } as const;
const linkClass = 'inline-flex min-h-6 items-center text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300';

function SignalBadges({ s }: { s: Pick<ScannerSignal, 'direction' | 'quality' | 'strength'> }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <Badge tone={directionTone[s.direction]}>{t('إشارة {0}', [SIGNAL_DIRECTION_LABELS[s.direction]])}</Badge>
      <Badge tone={qualityTone[s.quality]}>{SIGNAL_QUALITY_LABELS[s.quality]}</Badge>
      <span className="text-xs text-slate-500">{t('القوة {0}/100', [s.strength])}</span>
    </span>
  );
}

const stockTitle = (s: Pick<ScannedStock, 'name' | 'symbol'>) => (s.symbol ? `${s.name} · ${s.symbol}` : s.name);

/** Why a check could not run, in one line. */
const missingText = (check: keyof typeof SCAN_CHECK_LABELS, r: { reason: IndicatorGap; needed?: number; have?: number }) => `${SCAN_CHECK_LABELS[check]}: ${GAP_TEXT(r)}`;

// ---------------------------------------------------------------- the scanner page

type Filter = { q: string; direction: SignalDirection | ''; quality: SignalQuality | ''; portfolio: string; onlySignals: boolean };

export function ScannerView({ data, onRescan, rescanning }: { data: ScannerResult; onRescan: () => void; rescanning: boolean }) {
  const [f, setF] = useState<Filter>({ q: '', direction: '', quality: '', portfolio: '', onlySignals: false });
  const portfolios = useMemo(() => [...new Map(data.stocks.map((s) => [s.portfolioId, s.portfolioName])).entries()], [data.stocks]);
  const q = f.q.trim().toLowerCase();
  const stocks = data.stocks.filter((s) => (!q || s.name.toLowerCase().includes(q) || (s.symbol ?? '').toLowerCase().includes(q)) && (!f.portfolio || String(s.portfolioId) === f.portfolio));
  const signals = stocks.flatMap((s) => s.signals.filter((x) => (!f.direction || x.direction === f.direction) && (!f.quality || x.quality === f.quality)).map((x) => ({ stock: s, signal: x })));
  const quiet = f.onlySignals ? [] : stocks.filter((s) => s.signals.length === 0);

  return (
    <div className="flex flex-col gap-5">
      <section aria-label={t('الإشارات الكمية وماسح السوق')} className={cn(intelligencePanel, 'flex flex-col gap-4')}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className={intelligenceHeading}>{t('الإشارات الكمية وماسح السوق')}</h2>
          <span className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            {t('حُسبت {0}', [formatTimestamp(data.calculatedAt)])}
            <Button type="button" variant="secondary" size="sm" onClick={onRescan} disabled={rescanning}>{rescanning ? t('جارٍ الفحص…') : t('أعد الفحص')}</Button>
          </span>
        </div>
        <p className="text-xs leading-5 text-slate-500">
          {data.market.state === 'active'
            ? t('يفحص الأسهم التي تملكها أو تراقبها في محافظك الاستثمارية، من الأسعار المسجلة. لا يفحص السوق كله.')
            : t('لا يوجد مزود أسعار مفعّل، فيفحص فقط الأسهم التي تملكها أو تراقبها في محافظك الاستثمارية، من الأسعار التي تسجلها. فحص السوق كله يحتاج مزودًا مرخصًا.')}
        </p>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Kpi label={t('أسهم فُحصت')}>{data.totals.stocks}</Kpi>
          <Kpi label={t('أسهم لها إشارات')}>{data.totals.withSignals}</Kpi>
          <Kpi label={t('الإشارات')}>{data.totals.signals}</Kpi>
          <Kpi label={t('بدون أسعار مسجلة')}>{data.totals.withoutPrices}</Kpi>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <TextField label={t('بحث بالاسم أو الرمز')} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} type="search" />
          <SelectField label={t('الاتجاه')} value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value as Filter['direction'] })}>
            <option value="">{t('الكل')}</option>
            {(['bullish', 'bearish', 'neutral'] as const).map((d) => <option key={d} value={d}>{SIGNAL_DIRECTION_LABELS[d]}</option>)}
          </SelectField>
          <SelectField label={t('جودة الأدلة')} value={f.quality} onChange={(e) => setF({ ...f, quality: e.target.value as Filter['quality'] })}>
            <option value="">{t('الكل')}</option>
            {(['high', 'medium', 'low'] as const).map((d) => <option key={d} value={d}>{SIGNAL_QUALITY_LABELS[d]}</option>)}
          </SelectField>
          {portfolios.length > 1 ? (
            <SelectField label={t('المحفظة الاستثمارية')} value={f.portfolio} onChange={(e) => setF({ ...f, portfolio: e.target.value })}>
              <option value="">{t('الكل')}</option>
              {portfolios.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </SelectField>
          ) : <span className="hidden lg:block" />}
          <label className="flex min-h-10 items-end gap-2 pb-2 text-sm text-slate-700 dark:text-slate-200">
            <input type="checkbox" className="size-4" checked={f.onlySignals} onChange={(e) => setF({ ...f, onlySignals: e.target.checked })} />
            {t('الأسهم التي لها إشارات فقط')}
          </label>
        </div>
      </section>

      <section aria-label={t('الإشارات مرتبة')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
        <h2 className={intelligenceHeading}>{t('الإشارات مرتبة حسب الأدلة ثم القوة')}</h2>
        {signals.length === 0 ? (
          <p className="text-sm text-slate-500">{data.totals.signals === 0 ? t('لا توجد إشارات اليوم في أسعارك المسجلة.') : t('لا توجد إشارات تطابق هذا البحث.')}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {signals.map(({ stock, signal }) => (
              <li key={signal.key}>
                <Link to={scannerStockPath(stock.assetId)} className="flex flex-col gap-1.5 rounded-xl px-3.5 py-3 ring-1 ring-inset ring-slate-200/80 hover:bg-slate-50 hover:ring-brand-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 dark:ring-slate-700 dark:hover:bg-slate-800/60">
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 dark:text-white">{stockTitle(stock)}</span>
                    <SignalBadges s={signal} />
                  </span>
                  <span className="text-sm font-semibold text-slate-800 dark:text-slate-100">{SIGNAL_LABELS[signal.code]}</span>
                  <span className="text-xs leading-5 text-slate-600 dark:text-slate-300">{signal.reason}</span>
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                    <span>{t('بتاريخ سعر {0}', [formatShortDate(signal.asOf)])}</span>
                    <ProvenanceLine provenance={stock.provenance} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {quiet.length > 0 && (
        <section aria-label={t('أسهم بدون إشارات')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
          <h2 className={intelligenceHeading}>{t('أسهم بدون إشارات اليوم')}</h2>
          <ul className="flex flex-col divide-y divide-slate-100 dark:divide-slate-800">
            {quiet.map((s) => (
              <li key={s.assetId} className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <span className="flex flex-col gap-0.5">
                  <span className="font-semibold text-slate-900 dark:text-white">{stockTitle(s)} <Badge tone="neutral">{s.held ? t('مملوك') : t('مراقَب')}</Badge></span>
                  <span className="text-xs text-slate-500">
                    {s.observations === 0 ? t('لا توجد أسعار مسجلة لهذا السهم بعد.') : t('{0} سعرًا مسجلًا · {1} فحصًا لم يكتمل لنقص البيانات', [s.observations, s.unavailable.length])}
                  </span>
                </span>
                <Link to={scannerStockPath(s.assetId)} className={linkClass}>{t('التفاصيل')}</Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** A stock to watch: added to an investment portfolio with no shares (the same record price alerts use). */
export function WatchForm({ center }: { center: CommandCenter }) {
  const toast = useToast();
  const { addAsset } = useInvestmentMutations();
  const [portfolio, setPortfolio] = useState(String(center.portfolios[0]?.portfolioId ?? ''));
  const [name, setName] = useState('');
  const [symbol, setSymbol] = useState('');
  if (center.portfolios.length === 0) return null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    addAsset.mutate(
      { portfolioId: Number(portfolio), body: { name, ...(symbol.trim() ? { symbol: symbol.trim().toUpperCase() } : {}) } },
      {
        onSuccess: () => {
          toast.success(t('أُضيف السهم للمراقبة. سجّل أسعاره ليظهر في الفحص.'));
          setName('');
          setSymbol('');
        },
        onError: (err) => toast.error(err instanceof ApiError ? err.message : t('تعذر إضافة السهم')),
      },
    );
  };
  return (
    <section aria-label={t('مراقبة سهم')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
      <div>
        <h2 className={intelligenceHeading}>{t('مراقبة سهم')}</h2>
        <p className="mt-1 text-xs text-slate-500">{t('يُضاف السهم إلى المحفظة الاستثمارية بدون أسهم مملوكة ولا صفقة ولا حركة نقدية، ويظهر في الفحص بعد تسجيل أسعاره.')}</p>
      </div>
      <form onSubmit={submit} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <SelectField label={t('المحفظة الاستثمارية')} value={portfolio} onChange={(e) => setPortfolio(e.target.value)}>
          {center.portfolios.map((p) => <option key={p.portfolioId} value={p.portfolioId}>{p.name}</option>)}
        </SelectField>
        <TextField label={t('اسم السهم')} value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} />
        <TextField label={t('الرمز (اختياري)')} value={symbol} onChange={(e) => setSymbol(e.target.value)} maxLength={12} />
        <div className="flex items-end">
          <Button type="submit" className="w-full" disabled={addAsset.isPending}>{t('أضف للمراقبة')}</Button>
        </div>
      </form>
    </section>
  );
}

// ---------------------------------------------------------------- one stock's signals

function SignalFull({ s }: { s: ScannerSignal }) {
  return (
    <article className="flex flex-col gap-2 rounded-xl p-3.5 ring-1 ring-inset ring-slate-200/80 dark:ring-slate-700">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-slate-900 dark:text-white">{SIGNAL_LABELS[s.code]}</h3>
        <SignalBadges s={s} />
      </div>
      <p className="text-sm leading-6 text-slate-700 dark:text-slate-200">{s.reason}</p>
      <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {s.indicators.map((i) => (
          <div key={i.name} className="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-800/50">
            <dt className="text-xs text-slate-500">{i.name}</dt>
            <dd className="num text-sm font-bold text-slate-900 dark:text-white">{orDash(i.value)}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-slate-500">{t('بتاريخ سعر {0}', [formatShortDate(s.asOf)])}</p>
      <ul className="flex list-disc flex-col gap-0.5 ps-5 text-xs leading-5 text-slate-600 dark:text-slate-300">
        {s.limitations.map((l) => <li key={l}>{l}</li>)}
      </ul>
    </article>
  );
}

function PastRow({ p }: { p: PastSignal }) {
  const verdict = p.movedWithSignal === null ? t('إشارة محايدة') : p.movedWithSignal ? t('تحرك السعر في اتجاهها') : t('تحرك السعر عكسها');
  return (
    <li className="flex flex-col gap-0.5 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <span className="flex flex-col gap-0.5">
        <span className="text-sm font-semibold text-slate-900 dark:text-white">{SIGNAL_LABELS[p.code]} <Badge tone={directionTone[p.direction]}>{SIGNAL_DIRECTION_LABELS[p.direction]}</Badge></span>
        <span className="text-xs text-slate-500">{t('في {0} عند {1} · بعدها {2} سعرًا مسجلًا', [formatShortDate(p.date), formatNumber(p.closeThen, { minimumFractionDigits: 2, maximumFractionDigits: 2 }), formatCount(p.pricesSince)])}</span>
      </span>
      <span className="flex flex-col gap-0.5 sm:items-end">
        <span className={cn('num text-sm font-bold', p.changePercent > 0 ? 'text-emerald-600' : p.changePercent < 0 ? 'text-rose-600' : 'text-slate-700 dark:text-slate-200')}>
          {formatPercent(p.changePercent, { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' })}
        </span>
        <span className="text-xs text-slate-500">{verdict}</span>
      </span>
    </li>
  );
}

/** A note on a signal, saved to the decision journal (the existing record for your reasons). */
function NoteForm({ stock, signals }: { stock: ScannedStock; signals: ScannerSignal[] }) {
  const toast = useToast();
  const { createJournal } = useInvestmentMutations();
  const [about, setAbout] = useState(signals[0]?.key ?? '');
  const [text, setText] = useState('');
  const chosen = signals.find((s) => s.key === about);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const title = (chosen ? `${SIGNAL_LABELS[chosen.code]} — ${stock.name}` : t('ملاحظة على {0}', [stock.name])).slice(0, 120);
    createJournal.mutate(
      { portfolioId: stock.portfolioId, body: { entryDate: today(), kind: 'watch', title, assetId: stock.assetId, thesis: text.trim() } },
      {
        onSuccess: () => {
          toast.success(t('حُفظت الملاحظة في سجل القرارات.'));
          setText('');
        },
        onError: (err) => toast.error(err instanceof ApiError ? err.message : t('تعذر حفظ الملاحظة')),
      },
    );
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      {signals.length > 0 && (
        <SelectField label={t('عن أي إشارة؟')} value={about} onChange={(e) => setAbout(e.target.value)}>
          {signals.map((s) => <option key={s.key} value={s.key}>{SIGNAL_LABELS[s.code]}</option>)}
          <option value="">{t('عن السهم عمومًا')}</option>
        </SelectField>
      )}
      <TextAreaField label={t('ملاحظتك')} value={text} onChange={(e) => setText(e.target.value)} required minLength={10} maxLength={4000} rows={3} hint={t('10 أحرف على الأقل. تُحفظ في سجل قرارات المحفظة الاستثمارية وتظهر هناك.')} />
      <div>
        <Button type="submit" disabled={createJournal.isPending || text.trim().length < 10}>{t('احفظ الملاحظة')}</Button>
      </div>
    </form>
  );
}

export function SignalDetailView({ data }: { data: SignalDetail }) {
  const s = data.stock;
  return (
    <div className="flex flex-col gap-5">
      <section aria-label={t('إشارات السهم')} className={cn(intelligencePanel, 'flex flex-col gap-4')}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-col gap-1">
            <h2 className={intelligenceHeading}>{t('إشارات السهم: {0}', [stockTitle(s)])}</h2>
            <span className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <Badge tone="neutral">{s.held ? t('مملوك') : t('مراقَب')}</Badge>
              <span>{s.portfolioName}</span>
              {s.lastClose && <PriceText value={s.lastClose} className="font-semibold text-slate-900 dark:text-white" />}
              <ProvenanceLine provenance={s.provenance} />
            </span>
            <span className="text-xs text-slate-500">
              {t('حُسبت {0} · من {1} سعرًا مسجلًا', [formatTimestamp(data.calculatedAt), s.observations])}
              {s.adjustedForCorporateActions ? ` · ${t('الأسعار السابقة معدّلة حسابيًا للتجزئة وأسهم المنحة')}` : ''}
            </span>
          </div>
          <span className="flex flex-col gap-1 sm:items-end">
            <Link to={`${INTELLIGENCE_BASE}/scanner`} className={linkClass}>{t('العودة إلى الماسح')}</Link>
            <Link to={intelligenceStockPath(s.assetId)} className={linkClass}>{t('التحليل المعمق للسهم')}</Link>
          </span>
        </div>
        {s.signals.length === 0 ? <p className="text-sm text-slate-500">{s.observations === 0 ? t('لا توجد أسعار مسجلة لهذا السهم بعد، فلا توجد إشارات.') : t('لا توجد إشارات اليوم في أسعار هذا السهم.')}</p> : s.signals.map((x) => <SignalFull key={x.key} s={x} />)}
      </section>

      <section aria-label={t('البيانات الناقصة والحدود')} className={cn(intelligencePanel, 'flex flex-col gap-2')}>
        <h2 className={intelligenceHeading}>{t('البيانات الناقصة والحدود')}</h2>
        {s.unavailable.length === 0 && s.liquidity.available ? (
          <p className="text-sm text-slate-500">{t('كل الفحوص وجدت ما تحتاجه من بيانات.')}</p>
        ) : (
          <ul className="flex list-disc flex-col gap-1 ps-5 text-sm leading-6 text-slate-700 dark:text-slate-200">
            {s.unavailable.map((u) => <li key={u.check}>{missingText(u.check, u)}</li>)}
            {!s.liquidity.available && <li>{missingText('liquidity', s.liquidity)}</li>}
          </ul>
        )}
        {s.liquidity.available && <p className="text-sm text-slate-700 dark:text-slate-200">{t('متوسط قيمة التداول اليومية في آخر {0} يومًا: {1}', [s.liquidity.value.days, formatMoney(s.liquidity.value.averageDailyValue.toFixed(2))])}</p>}
      </section>

      <section aria-label={t('إشارات سابقة وما تلاها')} className={cn(intelligencePanel, 'flex flex-col gap-2')}>
        <h2 className={intelligenceHeading}>{t('إشارات سابقة وما تلاها')}</h2>
        <p className="text-xs leading-5 text-slate-500">{t('محسوبة الآن بالقواعد نفسها من الأسعار المسجلة حتى كل تاريخ، مع تغير السعر حتى آخر سعر. ما حدث سابقًا لا يتنبأ بما سيحدث.')}</p>
        {data.history.length === 0 ? <p className="text-sm text-slate-500">{t('لا توجد إشارات سابقة في الأسعار المسجلة.')}</p> : <ul className="flex flex-col divide-y divide-slate-100 dark:divide-slate-800">{data.history.map((p) => <PastRow key={`${p.code}:${p.date}`} p={p} />)}</ul>}
      </section>

      <section aria-label={t('ملاحظة')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
        <h2 className={intelligenceHeading}>{t('أضف ملاحظة')}</h2>
        <NoteForm stock={s} signals={s.signals} />
      </section>
    </div>
  );
}

export function NoScannedStocks() {
  return <div className={intelligencePanel}><EmptyState title={t('لا توجد أسهم لفحصها بعد')} description={t('أضف سهمًا للمراقبة أدناه، أو سجّل صفقة في محفظة استثمارية، ثم سجّل أسعاره ليظهر في الفحص.')} /></div>;
}
