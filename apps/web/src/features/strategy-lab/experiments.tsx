/**
 * Strategy Lab — experiments: run a strategy on imported prices (one source,
 * one price basis), the saved results (metrics, equity curve, trades,
 * coverage, assumptions and limitations), re-running a saved experiment to
 * check it reproduces, and comparing experiments side by side. A metric
 * without the data for it is "not available", never zero; Sharpe and beta
 * are not offered.
 */
import { formatPercent } from '@pfm/shared';
import {
  type BacktestAssumptions,
  type ComparisonDifference,
  type Experiment,
  type ExperimentSummary,
  type InsufficientDataDetail,
  type PositionSizing,
  type PriceBasis,
  t,
} from '@pfm/shared';
import { FlaskConical, Play, ShieldCheck, Trash2 } from 'lucide-react';
import { type FormEvent, type ReactNode, useMemo, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, MoneyText } from '../../components/ui/Card';
import { SelectField, TextField } from '../../components/ui/Field';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { intelligenceHeading, intelligencePanel } from '../investments/intelligence';
import { Kpi, PerformanceChart } from '../investments/ui';
import { useComparison, useExperiment, useExperiments, useInstruments, useLabMutations, useSources, useStrategies } from './api';
import { conditionSummary } from './builder';
import { basisText, differenceText, exitReasonText, limitationText, skipReasonText } from './labels';
import { StackedTable } from '../../components/ui/StackedTable';

const muted = 'text-xs leading-5 text-slate-500';
const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : t('حدث خطأ غير متوقع'));
const tableWrap = 'relative -mx-4 overflow-x-auto sm:mx-0';
const th = 'px-3 py-2 text-start font-medium';
const td = 'px-3 py-2';
const pct = (v: string | null) => (v === null ? <span className="text-slate-400">{t('غير متاح')}</span> : <span className={cn('num', Number(v) < 0 && 'text-rose-600 dark:text-rose-400', Number(v) > 0 && 'text-emerald-700 dark:text-emerald-400')} dir="ltr">{v}%</span>);
const money = (v: string | null, signed = false) => (v === null ? <span className="text-slate-400">{t('غير متاح')}</span> : <MoneyText value={v} signed={signed} colored={signed} />);

export function ExperimentsTab() {
  const [selected, setSelected] = useState<number | null>(null);
  const [compare, setCompare] = useState<number[]>([]);
  const [comparing, setComparing] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      <RunPanel onSaved={setSelected} />
      <ExperimentList selected={selected} onOpen={setSelected} compare={compare} setCompare={setCompare} onCompare={() => setComparing(true)} />
      {comparing && compare.length >= 2 && <ComparePanel ids={compare} onClose={() => setComparing(false)} />}
      {selected !== null && <ExperimentDetail id={selected} onDeleted={() => setSelected(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------- run

function RunPanel({ onSaved }: { onSaved: (id: number) => void }) {
  const strategies = useStrategies();
  const sources = useSources();
  const instruments = useInstruments();
  const { runExperiment } = useLabMutations();
  const toast = useToast();
  const [strategyId, setStrategyId] = useState('');
  const [sourceId, setSourceId] = useState('');
  const [basis, setBasis] = useState<PriceBasis>('source_adjusted');
  const [picked, setPicked] = useState<number[]>([]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [capital, setCapital] = useState('100000');
  const [fee, setFee] = useState('');
  const [minFee, setMinFee] = useState('0');
  const [slip, setSlip] = useState('0');
  const [sizing, setSizing] = useState<PositionSizing['kind']>('equal_slots');
  const [sizeValue, setSizeValue] = useState('');
  const [maxOpen, setMaxOpen] = useState('3');
  const [jumps, setJumps] = useState<'exclude' | 'include'>('exclude');
  const [benchmark, setBenchmark] = useState('');
  const [name, setName] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [insufficient, setInsufficient] = useState<InsufficientDataDetail | null>(null);

  const active = (strategies.data ?? []).filter((s) => !s.archivedAt);
  const src = Number(sourceId);
  const inSource = useMemo(() => (instruments.data ?? []).filter((i) => i.series.some((s) => s.sourceId === src)), [instruments.data, src]);
  const seriesOf = (id: number) => inSource.find((i) => i.id === id)?.series.find((s) => s.sourceId === src);
  if (strategies.isPending || sources.isPending || instruments.isPending) return <Skeleton className="h-40 rounded-2xl" />;
  if (!active.length || !(instruments.data ?? []).some((i) => i.series.length > 0)) {
    return (
      <section className={intelligencePanel}>
        <EmptyState compact icon={<FlaskConical />} title={t('لا يمكن تشغيل تجربة بعد')} description={t('تحتاج استراتيجية محفوظة وأسعارًا تاريخية مستوردة. لا تُستخدم أسعار تجريبية أو مختلقة.')} />
      </section>
    );
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setInsufficient(null);
    const size: PositionSizing = sizing === 'equal_slots' ? { kind: 'equal_slots' } : sizing === 'fixed_amount' ? { kind: 'fixed_amount', amount: Number(sizeValue) } : { kind: 'percent_of_equity', percent: Number(sizeValue) };
    const assumptions: BacktestAssumptions = { initialCapital: Number(capital), feePercent: Number(fee), minFee: Number(minFee || 0), slippagePercent: Number(slip || 0), sizing: size, maxOpenPositions: Number(maxOpen), unexplainedJumps: jumps };
    runExperiment.mutate(
      { strategyId: Number(strategyId), sourceId: src, priceBasis: basis, instrumentIds: picked, periodFrom: from, periodTo: to, assumptions, benchmarkInstrumentId: benchmark ? Number(benchmark) : null, name: name || null, notes: null },
      {
        onSuccess: (r) => {
          setErrors({});
          if (r.status === 'insufficient_data') setInsufficient(r.detail);
          else {
            toast.success(t('حُفظت التجربة'));
            onSaved(r.experiment.id);
          }
        },
        onError: (err) => (err instanceof ApiError && err.fields ? setErrors(err.fields) : toast.error(errMsg(err))),
      },
    );
  };
  return (
    <form onSubmit={submit} className={cn(intelligencePanel, 'flex flex-col gap-4')} aria-label={t('تشغيل تجربة')}>
      <div>
        <h2 className={intelligenceHeading}>{t('تشغيل اختبار تاريخي')}</h2>
        <p className={muted}>{t('على الأسعار المستوردة فقط، من مصدر واحد وبأساس تسعير واحد. تُحفظ التجربة بكل مدخلاتها وبصمة بياناتها، ولا تتغير بعد ذلك.')}</p>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <SelectField label={t('الاستراتيجية')} required value={strategyId} onChange={(e) => setStrategyId(e.target.value)}>
          <option value="">{t('اختر…')}</option>
          {active.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </SelectField>
        <SelectField label={t('مصدر الأسعار')} required value={sourceId} onChange={(e) => (setSourceId(e.target.value), setPicked([]), setBenchmark(''))}>
          <option value="">{t('اختر…')}</option>
          {(sources.data ?? []).filter((s) => !s.archivedAt).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </SelectField>
        <SelectField label={t('أساس التسعير')} value={basis} onChange={(e) => setBasis(e.target.value as PriceBasis)}>
          <option value="source_adjusted">{basisText('source_adjusted')}</option>
          <option value="as_traded_app_adjusted">{basisText('as_traded_app_adjusted')}</option>
        </SelectField>
      </div>
      <fieldset>
        <legend className="mb-1 text-sm font-semibold text-slate-800 dark:text-slate-100">{t('الأسهم')}</legend>
        {!src ? (
          <p className={muted}>{t('اختر المصدر أولًا.')}</p>
        ) : !inSource.length ? (
          <p className={muted}>{t('لا توجد أسعار مستوردة من هذا المصدر.')}</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {inSource.map((i) => {
              const s = seriesOf(i.id)!;
              const on = picked.includes(i.id);
              return (
                <label key={i.id} className={cn('flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs ring-1 ring-inset', on ? 'bg-brand-50 ring-brand-300 dark:bg-brand-500/10' : 'ring-slate-200 dark:ring-slate-700')}>
                  <input type="checkbox" checked={on} onChange={() => setPicked(on ? picked.filter((x) => x !== i.id) : [...picked, i.id])} />
                  <span dir="ltr" className="font-semibold">{i.symbol}</span>
                  <span className="text-slate-500">{t('{0} يوم، {1} – {2}', [s.bars, formatShortDate(s.firstDate), formatShortDate(s.lastDate)])}</span>
                  {i.status === 'delisted' && <Badge tone="warning">{t('مشطوب')}</Badge>}
                </label>
              );
            })}
          </div>
        )}
        {errors['instrumentIds'] && <p className="mt-1 text-xs text-rose-600">{errors['instrumentIds']}</p>}
      </fieldset>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <TextField label={t('من تاريخ')} type="date" required value={from} onChange={(e) => setFrom(e.target.value)} error={errors['periodFrom']} />
        <TextField label={t('إلى تاريخ')} type="date" required value={to} onChange={(e) => setTo(e.target.value)} error={errors['periodTo']} />
        <TextField label={t('رأس المال المبدئي (ج.م)')} type="number" inputMode="decimal" required min={100} step="0.01" value={capital} onChange={(e) => setCapital(e.target.value)} error={errors['assumptions.initialCapital']} dir="ltr" />
        <TextField label={t('العمولة % لكل أمر')} hint={t('مطلوبة: أدخل عمولة شركتك (0 إن لم توجد)')} type="number" inputMode="decimal" required min={0} max={5} step="any" value={fee} onChange={(e) => setFee(e.target.value)} error={errors['assumptions.feePercent']} dir="ltr" />
        <TextField label={t('أدنى عمولة للأمر (ج.م)')} type="number" inputMode="decimal" min={0} step="any" value={minFee} onChange={(e) => setMinFee(e.target.value)} dir="ltr" />
        <TextField label={t('انزلاق السعر %')} type="number" inputMode="decimal" min={0} max={5} step="any" value={slip} onChange={(e) => setSlip(e.target.value)} dir="ltr" />
        <SelectField label={t('حجم المركز')} value={sizing} onChange={(e) => setSizing(e.target.value as PositionSizing['kind'])}>
          <option value="equal_slots">{t('حصص متساوية (القيمة ÷ أقصى مراكز)')}</option>
          <option value="fixed_amount">{t('مبلغ ثابت')}</option>
          <option value="percent_of_equity">{t('نسبة من القيمة')}</option>
        </SelectField>
        {sizing !== 'equal_slots' && <TextField label={sizing === 'fixed_amount' ? t('المبلغ (ج.م)') : t('النسبة %')} type="number" inputMode="decimal" required min={0.1} step="any" value={sizeValue} onChange={(e) => setSizeValue(e.target.value)} dir="ltr" />}
        <TextField label={t('أقصى مراكز مفتوحة')} type="number" inputMode="numeric" required min={1} max={50} value={maxOpen} onChange={(e) => setMaxOpen(e.target.value)} dir="ltr" />
        <SelectField label={t('تغير يومي أكبر من 30% بلا إجراء مسجل')} value={jumps} onChange={(e) => setJumps(e.target.value as 'exclude' | 'include')}>
          <option value="exclude">{t('استبعاد السهم')}</option>
          <option value="include">{t('إبقاؤه مع تحذير')}</option>
        </SelectField>
        <SelectField label={t('مقارنة بالشراء والاحتفاظ (اختياري)')} value={benchmark} onChange={(e) => setBenchmark(e.target.value)} hint={t('سلسلة مستوردة من نفس المصدر، مثل مؤشر EGX30 إن استوردته')}>
          <option value="">{t('بدون')}</option>
          {inSource.map((i) => <option key={i.id} value={i.id}>{i.symbol}</option>)}
        </SelectField>
        <TextField label={t('اسم التجربة (اختياري)')} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div>
        <Button type="submit" icon={<Play className="size-4" />} loading={runExperiment.isPending} disabled={!picked.length}>{t('تشغيل وحفظ')}</Button>
      </div>
      {insufficient && <InsufficientNotice d={insufficient} />}
    </form>
  );
}

export function InsufficientNotice({ d }: { d: InsufficientDataDetail }) {
  const reason = (r: 'too_few_bars' | 'no_bars_in_period') => (r === 'no_bars_in_period' ? t('لا أسعار داخل الفترة') : t('أسعار أقل مما تحتاجه الشروط'));
  return (
    <div role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
      <p className="font-semibold">{t('البيانات غير كافية؛ لم تُحفظ التجربة ولم تُقدّر أي نتيجة.')}</p>
      {d.minimumBars > 0 && <p>{t('الشروط تحتاج {0} يوم تداول متصل على الأقل قبل أول قراءة.', [d.minimumBars])}</p>}
      <ul className="list-disc ps-5">
        {d.excluded.map((x) => <li key={x.instrumentId}>{x.symbol}: {reason(x.reason)}</li>)}
        {d.excludedByBasis.map((x) => <li key={x.instrumentId}>{t('{0}: أسعاره بأساس تسعير آخر', [x.symbol])}</li>)}
        {d.excludedForJumps.map((x) => <li key={x.instrumentId}>{t('{0}: تغير يومي كبير بلا إجراء مسجل في {1}', [x.symbol, x.dates.join('، ')])}</li>)}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- list

function ExperimentList({ selected, onOpen, compare, setCompare, onCompare }: { selected: number | null; onOpen: (id: number) => void; compare: number[]; setCompare: (ids: number[]) => void; onCompare: () => void }) {
  const q = useExperiments();
  return (
    <section aria-label={t('التجارب المحفوظة')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={intelligenceHeading}>{t('التجارب المحفوظة')}</h2>
        <Button size="sm" variant="secondary" disabled={compare.length < 2} onClick={onCompare}>{t('قارن المحدد ({0})', [compare.length])}</Button>
      </div>
      {q.isPending ? (
        <Skeleton className="h-20 rounded-xl" />
      ) : q.isError ? (
        <ErrorState message={errMsg(q.error)} onRetry={() => void q.refetch()} />
      ) : !q.data.length ? (
        <p className={muted}>{t('لا توجد تجارب محفوظة بعد.')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-slate-100 dark:divide-slate-800">
          {q.data.map((e) => <ExperimentRow key={e.id} e={e} active={selected === e.id} onOpen={() => onOpen(e.id)} checked={compare.includes(e.id)} onCheck={(on) => setCompare(on ? [...compare, e.id].slice(-5) : compare.filter((x) => x !== e.id))} />)}
        </ul>
      )}
    </section>
  );
}

function ExperimentRow({ e, active, onOpen, checked, onCheck }: { e: ExperimentSummary; active: boolean; onOpen: () => void; checked: boolean; onCheck: (on: boolean) => void }) {
  return (
    <li className={cn('flex items-start gap-3 py-2.5', active && 'bg-slate-50 dark:bg-slate-800/40')}>
      <input type="checkbox" className="mt-1" aria-label={t('اختيار للمقارنة')} checked={checked} onChange={(x) => onCheck(x.target.checked)} />
      <button type="button" className="min-w-0 flex-1 text-start" onClick={onOpen}>
        <span className="block font-semibold text-slate-900 dark:text-white">{e.name ?? t('تجربة #{0}', [e.id])}</span>
        <span className={cn(muted, 'block')}>
          {t('{0} (مراجعة {1}) · {2} · {3} – {4} · {5} سهم', [e.strategyName, e.strategyRevision, e.sourceName, formatShortDate(e.periodFrom), formatShortDate(e.periodTo), e.instrumentCount])}
        </span>
        <span className="flex flex-wrap gap-x-3 text-xs">
          <span>{t('صافي العائد')} {pct(e.metrics.netReturnPercent)}</span>
          <span>{t('الصفقات')} <span className="num">{e.metrics.trades}</span></span>
          <span>{t('أقصى انخفاض')} {pct(e.metrics.maxDrawdownPercent)}</span>
        </span>
      </button>
    </li>
  );
}

// ---------------------------------------------------------------- detail

const equityLabels = () => ({
  value: t('قيمة المحفظة الافتراضية'),
  invested: t('رأس المال المبدئي'),
  aria: t('منحنى القيمة في الاختبار التاريخي'),
  note: t('على أيام التداول التي توجد فيها أسعار مستوردة فقط؛ لا تقدير لما بينها.'),
});

export function ExperimentDetail({ id, onDeleted }: { id: number; onDeleted: () => void }) {
  const q = useExperiment(id);
  const { verifyExperiment, deleteExperiment } = useLabMutations();
  const toast = useToast();
  if (q.isPending) return <Skeleton className="h-64 rounded-2xl" />;
  if (q.isError) return <ErrorState message={errMsg(q.error)} onRetry={() => void q.refetch()} />;
  return <ExperimentView e={q.data} verify={verifyExperiment} onDelete={() => deleteExperiment.mutate(id, { onSuccess: () => (toast.success(t('حُذفت التجربة')), onDeleted()), onError: (err) => toast.error(errMsg(err)) })} />;
}

export function ExperimentView({ e, verify, onDelete }: { e: Experiment; verify?: ReturnType<typeof useLabMutations>['verifyExperiment']; onDelete?: () => void }) {
  const m = e.results.metrics;
  const r = e.results;
  const v = verify?.data && verify.variables === e.id ? verify.data : null;
  const points = r.equity.map((p) => ({ date: p.date, value: p.equity, netInvested: m.initialCapital }));
  return (
    <section aria-label={t('نتيجة التجربة')} className={cn(intelligencePanel, 'flex min-w-0 flex-col gap-4')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className={intelligenceHeading}>{e.name ?? t('تجربة #{0}', [e.id])}</h2>
          <p className={muted}>
            {t('{0} (مراجعة {1}) · {2} · {3}', [e.strategySnapshot.name, e.strategyRevision, e.sourceName, basisText(e.priceBasis)])} · {formatShortDate(e.periodFrom)} – {formatShortDate(e.periodTo)} · {t('شُغلت {0}', [formatTimestamp(e.createdAt)])}
          </p>
        </div>
        <span className="flex gap-1">
          {verify && <Button size="sm" variant="secondary" icon={<ShieldCheck className="size-4" />} loading={verify.isPending} onClick={() => verify.mutate(e.id)}>{t('إعادة التشغيل للتحقق')}</Button>}
          {onDelete && <Button size="icon-sm" variant="ghost" aria-label={t('حذف التجربة')} icon={<Trash2 className="size-4" />} onClick={onDelete} />}
        </span>
      </div>
      {v && (
        <p role="status" className={cn('rounded-lg px-3 py-2 text-sm', v.reproduced ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-200' : 'bg-rose-50 text-rose-800 dark:bg-rose-500/10 dark:text-rose-200')}>
          {v.reproduced
            ? t('أُعيد التشغيل على نفس الأسعار والمدخلات وأعطى نفس النتيجة بالضبط.')
            : !v.engineRunnable
              ? t('إصدار المحرك لم يعد قابلًا للتشغيل؛ تُعرض النتيجة المحفوظة فقط.')
              : !v.dataMatch
                ? t('الأسعار لم تعد مطابقة لبصمة التجربة؛ لم تُعرض نتيجة مختلفة كإعادة إنتاج.')
                : !v.inputsMatch
                  ? t('المدخلات المحفوظة لا تطابق ختمها.')
                  : t('النتيجة اختلفت عن المحفوظة.')}
        </p>
      )}
      <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 lg:grid-cols-4">
        <Kpi label={t('رأس المال المبدئي')}>{money(m.initialCapital)}</Kpi>
        <Kpi label={t('رأس المال النهائي')} emphasis>{money(m.finalCapital)}</Kpi>
        <Kpi label={t('صافي الربح أو الخسارة')}>{money(m.netProfit, true)}</Kpi>
        <Kpi label={t('صافي العائد')}>{pct(m.netReturnPercent)}</Kpi>
        <Kpi label={t('الصفقات')} hint={t('{0} رابحة · {1} خاسرة', [m.winningTrades, m.losingTrades])}><span className="num">{m.trades}</span></Kpi>
        <Kpi label={t('نسبة الصفقات الرابحة')}>{pct(m.winRatePercent)}</Kpi>
        <Kpi label={t('متوسط ربح الصفقة')} hint={m.averageWin !== null || m.averageLoss !== null ? t('الرابحة {0} · الخاسرة {1}', [m.averageWin ?? '—', m.averageLoss ?? '—']) : undefined}>{money(m.averageProfit, true)}</Kpi>
        <Kpi label={t('أقصى انخفاض')} hint={m.maxDrawdownPeak && m.maxDrawdownTrough ? t('{0} إلى {1}', [formatShortDate(m.maxDrawdownPeak), formatShortDate(m.maxDrawdownTrough)]) : undefined}>{pct(m.maxDrawdownPercent)}</Kpi>
        <Kpi label={t('معامل الربح')} hint={t('إجمالي الأرباح ÷ إجمالي الخسائر')}>{m.profitFactor === null ? <span className="text-slate-400">{t('غير متاح')}</span> : <span className="num">{m.profitFactor}</span>}</Kpi>
        <Kpi label={t('إجمالي العمولات')}>{money(m.totalFees)}</Kpi>
        <Kpi label={t('أيام وجود مراكز')}>{pct(m.exposurePercent)}</Kpi>
        <Kpi label={t('مقارنة بالشراء والاحتفاظ')} hint={r.benchmark.available ? t('{0}: {1}% · الفرق {2} نقطة', [r.benchmark.symbol, r.benchmark.returnPercent, r.benchmark.differencePercent]) : r.benchmark.reason === 'not_chosen' ? t('لم تُختر سلسلة للمقارنة') : t('السلسلة لا تغطي بداية أو نهاية الفترة')}>
          {r.benchmark.available ? pct(r.benchmark.returnPercent) : <span className="text-slate-400">{t('غير متاح')}</span>}
        </Kpi>
      </div>
      <p className={muted}>{t('لا تُحسب نسبة شارب ولا معامل بيتا: لا يوجد معدل عائد خالٍ من المخاطر ولا سلسلة مؤشر موثوقة.')}</p>
      {points.length >= 2 && <PerformanceChart points={points} labels={equityLabels()} />}
      <details open>
        <summary className="cursor-pointer text-sm font-semibold text-slate-700 dark:text-slate-200">{t('الصفقات ({0})', [r.trades.length])}</summary>
        {r.trades.length === 0 ? (
          <p className={muted}>{t('لم تتحقق شروط الدخول في هذه الفترة.')}</p>
        ) : (
          <StackedTable className={tableWrap}>
            <table className="w-full min-w-[760px] text-xs">
              <thead>
                <tr className="text-slate-500">
                  {[t('السهم'), t('إشارة الدخول'), t('الدخول'), t('السعر'), t('الكمية'), t('الخروج'), t('السعر'), t('السبب'), t('الربح'), t('العائد')].map((h, k) => <th key={k} className={th}>{h}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {r.trades.map((tr, k) => (
                  <tr key={k}>
                    <td className={td} dir="ltr">{tr.symbol}</td>
                    <td className={cn(td, 'num')}>{tr.entrySignalDate}</td>
                    <td className={cn(td, 'num')}>{tr.entryDate}</td>
                    <td className={cn(td, 'num')}>{tr.entryPrice}{tr.entryFill === 'close' ? '*' : ''}</td>
                    <td className={cn(td, 'num')}>{tr.quantity}</td>
                    <td className={cn(td, 'num')}>{tr.exitDate}</td>
                    <td className={cn(td, 'num')}>{tr.exitPrice}{tr.exitFill === 'close' ? '*' : ''}</td>
                    <td className={td}>{exitReasonText(tr.reason)}</td>
                    <td className={td}><MoneyText value={tr.profit} signed colored /></td>
                    <td className={td}>{pct(tr.returnPercent)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className={muted}>{t('* نُفذ بسعر الإغلاق لعدم وجود سعر افتتاح.')}</p>
          </StackedTable>
        )}
      </details>
      <Section title={t('تغطية البيانات')}>
        <ul className="flex flex-col gap-0.5">
          {r.instruments.map((s) => (
            <li key={s.instrumentId}>
              {t('{0}: {1} يوم في الفترة + {2} قبلها للإحماء · {3} – {4} · فجوات {5} · أول قراءة {6} · صفقات {7}', [s.symbol, s.barsInPeriod, s.warmupBars, s.firstDate ? formatShortDate(s.firstDate) : '—', s.lastDate ? formatShortDate(s.lastDate) : '—', s.gaps, s.firstReadableDate ? formatShortDate(s.firstReadableDate) : '—', s.trades])}
              {s.delisted && ` · ${t('مشطوب')}`}
              {s.dataEnded && ` · ${t('انتهت بياناته')}`}
            </li>
          ))}
          {r.excluded.map((x) => <li key={x.instrumentId} className="text-amber-700 dark:text-amber-300">{t('{0}: مستبعد لقلة البيانات', [x.symbol])}</li>)}
          {e.dataCoverage.excludedByBasis.map((x) => <li key={x.instrumentId} className="text-amber-700 dark:text-amber-300">{t('{0}: مستبعد، أسعاره بأساس تسعير آخر', [x.symbol])}</li>)}
          {e.dataCoverage.excludedForJumps.map((x) => <li key={x.instrumentId} className="text-amber-700 dark:text-amber-300">{t('{0}: مستبعد لتغير يومي كبير بلا إجراء مسجل ({1})', [x.symbol, x.dates.join('، ')])}</li>)}
          {e.dataCoverage.jumpWarnings.map((x) => <li key={x.instrumentId} className="text-amber-700 dark:text-amber-300">{t('{0}: تحذير — تغير يومي كبير بلا إجراء مسجل ({1})', [x.symbol, x.dates.join('، ')])}</li>)}
          {e.adjustments.map((a) => <li key={`${a.instrumentId}-${a.eventId}`}>{t('تعديل: {0} في {1} بمعامل {2}', [a.kind === 'split' ? t('تجزئة') : t('أسهم مجانية'), formatShortDate(a.date), a.factor])}</li>)}
          {r.skipped.length > 0 && <li>{t('إشارات لم تُنفذ: {0}', [Object.entries(r.skipped.reduce<Record<string, number>>((acc, s) => ({ ...acc, [s.reason]: (acc[s.reason] ?? 0) + 1 }), {})).map(([k, n]) => `${skipReasonText(k as never)} (${n})`).join('، ')])}</li>}
        </ul>
      </Section>
      <Section title={t('الاستراتيجية والافتراضات')}>
        <ul className="flex flex-col gap-0.5">
          <li>{t('دخول: {0}', [e.strategySnapshot.definition.entry.map(conditionSummary).join(t(' و '))])}</li>
          <li>{t('خروج: {0}', [[...e.strategySnapshot.definition.exit.map(conditionSummary), ...(e.strategySnapshot.definition.stopLossPercent !== null ? [t('وقف خسارة {0}%', [e.strategySnapshot.definition.stopLossPercent])] : []), ...(e.strategySnapshot.definition.takeProfitPercent !== null ? [t('جني ربح {0}%', [e.strategySnapshot.definition.takeProfitPercent])] : []), ...(e.strategySnapshot.definition.maxHoldingDays !== null ? [t('بعد {0} يوم تداول', [e.strategySnapshot.definition.maxHoldingDays])] : [])].join(t(' أو '))])}</li>
          <li>{t('عمولة {0}% (أدنى {1} ج.م) · انزلاق {2}% · أقصى مراكز {3}', [e.assumptions.feePercent, e.assumptions.minFee, e.assumptions.slippagePercent, e.assumptions.maxOpenPositions])}</li>
          <li>{t('أيام التداول في التقويم: {0}', [e.calendar.tradingWeekdays.length])}</li>
        </ul>
      </Section>
      <Section title={t('القيود والفرضيات')}>
        <ul className="list-disc ps-5">
          {r.limitations.map((l) => <li key={l}>{limitationText(l)}</li>)}
        </ul>
      </Section>
      <Section title={t('إمكانية إعادة الإنتاج')}>
        <p>{t('المحرك {0} · قواعد البيانات {1} · قاعدة الحل {2} · قاعدة التعديل {3} · بيانات حتى {4} · استيرادات {5}', [e.engineVersion, e.dataRulesVersion, e.resolutionRuleVersion, e.adjustmentRuleVersion, formatTimestamp(e.dataAsOf), e.importBatchIds.map((x) => `#${x}`).join(', ')])}</p>
        <p dir="ltr" className="break-all font-mono text-[11px]">input {e.inputHash.slice(0, 16)}… · data {e.dataFingerprint.slice(0, 16)}… · result {e.resultHash.slice(0, 16)}…</p>
      </Section>
    </section>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="text-xs leading-5 text-slate-600 dark:text-slate-300">
      <summary className="cursor-pointer text-sm font-semibold text-slate-700 dark:text-slate-200">{title}</summary>
      <div className="mt-1">{children}</div>
    </details>
  );
}

// ---------------------------------------------------------------- compare

function ComparePanel({ ids, onClose }: { ids: number[]; onClose: () => void }) {
  const q = useComparison(ids);
  if (q.isPending) return <Skeleton className="h-40 rounded-2xl" />;
  if (q.isError) return <ErrorState message={errMsg(q.error)} onRetry={() => void q.refetch()} />;
  return <ComparisonView data={q.data} onClose={onClose} />;
}

export function ComparisonView({ data, onClose }: { data: { experiments: Experiment[]; differences: ComparisonDifference[] }; onClose?: () => void }) {
  const rows: [string, (e: Experiment) => ReactNode][] = [
    [t('الاستراتيجية'), (e) => `${e.strategySnapshot.name} (${e.strategyRevision})`],
    [t('المصدر'), (e) => e.sourceName],
    [t('الفترة'), (e) => `${e.periodFrom} – ${e.periodTo}`],
    [t('أساس التسعير'), (e) => basisText(e.priceBasis)],
    [t('العمولة'), (e) => formatPercent(e.assumptions.feePercent, { maximumFractionDigits: 4 })],
    [t('رأس المال النهائي'), (e) => money(e.results.metrics.finalCapital)],
    [t('صافي العائد'), (e) => pct(e.results.metrics.netReturnPercent)],
    [t('الصفقات'), (e) => e.results.metrics.trades],
    [t('نسبة الصفقات الرابحة'), (e) => pct(e.results.metrics.winRatePercent)],
    [t('متوسط ربح الصفقة'), (e) => money(e.results.metrics.averageProfit, true)],
    [t('أقصى انخفاض'), (e) => pct(e.results.metrics.maxDrawdownPercent)],
    [t('إجمالي العمولات'), (e) => money(e.results.metrics.totalFees)],
  ];
  return (
    <section aria-label={t('مقارنة التجارب')} className={cn(intelligencePanel, 'flex min-w-0 flex-col gap-3')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={intelligenceHeading}>{t('مقارنة التجارب')}</h2>
        {onClose && <Button size="sm" variant="ghost" onClick={onClose}>{t('إغلاق')}</Button>}
      </div>
      {data.differences.length ? (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">{t('ليست مقارنة متطابقة الشروط؛ تختلف في: {0}', [data.differences.map(differenceText).join('، ')])}</p>
      ) : (
        <p className="text-xs text-emerald-700 dark:text-emerald-300">{t('نفس المصدر والفترة وأساس التسعير والافتراضات والأسهم.')}</p>
      )}
      <StackedTable className={tableWrap}>
        <table className="w-full min-w-[480px] text-xs">
          <thead>
            <tr className="text-slate-500">
              <th className={th} />
              {data.experiments.map((e) => <th key={e.id} className={th}>{e.name ?? t('تجربة #{0}', [e.id])}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {rows.map(([label, f]) => (
              <tr key={label}>
                <th scope="row" className={cn(th, 'text-slate-500')}>{label}</th>
                {data.experiments.map((e) => <td key={e.id} className={cn(td, 'num')}>{f(e)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </StackedTable>
    </section>
  );
}
