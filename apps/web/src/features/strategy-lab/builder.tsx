/**
 * Strategy Lab — strategy builder: entry conditions (all must hold), exit
 * conditions (any one), stop-loss, take-profit and a maximum holding time.
 * Only close-price indicators are offered; the ones that need high/low or
 * volume are listed as unavailable. Editing a rule makes a new revision;
 * saved experiments keep their own copy.
 */
import {
  CONDITION_KINDS,
  INDICATOR_SETTINGS,
  type Strategy,
  type StrategyCondition,
  type StrategyConditionKind,
  type StrategyDefinition,
  UNAVAILABLE_INDICATORS,
  conditionLabel,
  t,
} from '@pfm/shared';
import { Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useRef, useState } from 'react';
import { useFormGuard } from '../../components/ui/UnsavedChanges';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Card';
import { SelectField, TextField } from '../../components/ui/Field';
import { ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { intelligenceHeading, intelligencePanel } from '../investments/intelligence';
import { useLabMutations, useStrategies } from './api';
import { unavailableText } from './labels';

const muted = 'text-xs leading-5 text-slate-500';
const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : t('حدث خطأ غير متوقع'));

/** A new condition of a kind with the app's usual settings. */
export function defaultCondition(kind: StrategyConditionKind): StrategyCondition {
  const { rsi, macd, sma } = INDICATOR_SETTINGS;
  switch (kind) {
    case 'rsi_below':
      return { kind, period: rsi.period, value: rsi.low };
    case 'rsi_above':
      return { kind, period: rsi.period, value: rsi.high };
    case 'macd_cross_above':
    case 'macd_cross_below':
    case 'macd_above_signal':
    case 'macd_below_signal':
      return { kind, fast: macd.fast, slow: macd.slow, signal: macd.signal };
    case 'sma_cross_above':
    case 'sma_cross_below':
      return { kind, fast: sma.short, slow: sma.long };
    case 'close_breakout_high':
    case 'close_breakdown_low':
      return { kind, lookback: 20 };
    default:
      return { kind, period: sma.short };
  }
}

/** Plain-language summary of a condition (also used in results). */
export function conditionSummary(c: StrategyCondition): string {
  const label = conditionLabel(c.kind);
  if ('value' in c) return `${label} ${c.value} (${t('فترة {0}', [c.period])})`;
  if ('signal' in c) return `${label} (${c.fast}/${c.slow}/${c.signal})`;
  if ('fast' in c) return `${label} (${c.fast}/${c.slow})`;
  if ('lookback' in c) return `${label} (${t('{0} يوم', [c.lookback])})`;
  return `${label} (${t('فترة {0}', [c.period])})`;
}

const PARAM_LABELS: Record<string, () => string> = {
  period: () => t('الفترة (أيام)'),
  value: () => t('القيمة'),
  fast: () => t('القصير'),
  slow: () => t('الطويل'),
  signal: () => t('الإشارة'),
  lookback: () => t('عدد الأيام السابقة'),
};

function ConditionRow({ c, onChange, onRemove }: { c: StrategyCondition; onChange: (c: StrategyCondition) => void; onRemove: () => void }) {
  const params = Object.keys(c).filter((k) => k !== 'kind') as (keyof StrategyCondition)[];
  return (
    <li className="grid grid-cols-1 items-end gap-2 rounded-xl p-2.5 ring-1 ring-inset ring-slate-200/80 sm:grid-cols-[minmax(0,1fr)_auto] dark:ring-slate-700">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="col-span-2">
          <SelectField label={t('الشرط')} value={c.kind} onChange={(e) => onChange(defaultCondition(e.target.value as StrategyConditionKind))}>
            {CONDITION_KINDS.map((k) => (
              <option key={k} value={k}>{conditionLabel(k)}</option>
            ))}
          </SelectField>
        </div>
        {params.map((p) => (
          <TextField key={String(p)} label={PARAM_LABELS[String(p)]!()} type="number" inputMode="decimal" value={String(c[p])} onChange={(e) => onChange({ ...c, [p]: e.target.value === '' ? '' : Number(e.target.value) } as unknown as StrategyCondition)} dir="ltr" />
        ))}
      </div>
      <Button type="button" size="icon-sm" variant="ghost" aria-label={t('حذف الشرط')} icon={<Trash2 className="size-4" />} onClick={onRemove} />
    </li>
  );
}

const EMPTY: StrategyDefinition = { version: 1, entry: [defaultCondition('price_cross_above_sma')], exit: [defaultCondition('price_cross_below_sma')], stopLossPercent: null, takeProfitPercent: null, maxHoldingDays: null };

export function StrategyEditor({ strategy, onDone }: { strategy: Strategy | null; onDone: () => void }) {
  const { createStrategy, updateStrategy } = useLabMutations();
  const toast = useToast();
  const [name, setName] = useState(strategy?.name ?? '');
  const [description, setDescription] = useState(strategy?.description ?? '');
  const [def, setDef] = useState<StrategyDefinition>(strategy?.definition ?? EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Leaving with unsaved edits (another tab, a link, Back, Cancel) asks first; conditions added or removed count.
  const formRef = useRef<HTMLFormElement>(null);
  const guard = useFormGuard(formRef, { onDiscard: onDone });
  const numOrNull = (v: string) => (v.trim() === '' ? null : Number(v));
  const list = (side: 'entry' | 'exit') => (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-2">
        {def[side].map((c, k) => (
          <ConditionRow key={k} c={c} onChange={(n) => setDef({ ...def, [side]: def[side].map((x, j) => (j === k ? n : x)) })} onRemove={() => setDef({ ...def, [side]: def[side].filter((_, j) => j !== k) })} />
        ))}
      </ul>
      {def[side].length < 5 && (
        <Button type="button" size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setDef({ ...def, [side]: [...def[side], defaultCondition('rsi_below')] })}>
          {t('إضافة شرط')}
        </Button>
      )}
      {errors[`definition.${side}`] && <p className="text-xs text-rose-600">{errors[`definition.${side}`]}</p>}
    </div>
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body = { name, description: description || null, definition: def };
    const opts = { onSuccess: () => (guard.markSaved(), toast.success(t('حُفظت الاستراتيجية')), onDone()), onError: (err: unknown) => (err instanceof ApiError && err.fields ? setErrors(err.fields) : toast.error(errMsg(err))) };
    if (strategy) updateStrategy.mutate({ id: strategy.id, ...body }, opts);
    else createStrategy.mutate(body, opts);
  };
  return (
    <form ref={formRef} onSubmit={submit} className={cn(intelligencePanel, 'flex flex-col gap-4')}>
      <h2 className={intelligenceHeading}>{strategy ? t('تعديل الاستراتيجية (مراجعة {0})', [strategy.revision]) : t('استراتيجية جديدة')}</h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <TextField label={t('الاسم')} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} error={errors['name']} />
        <TextField label={t('وصف (اختياري)')} maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-bold text-slate-800 dark:text-slate-100">{t('شروط الدخول (كلها معًا على إغلاق اليوم)')}</legend>
        {list('entry')}
      </fieldset>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-bold text-slate-800 dark:text-slate-100">{t('شروط الخروج (أي واحد منها)')}</legend>
        {list('exit')}
      </fieldset>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <TextField label={t('وقف الخسارة % (اختياري)')} type="number" inputMode="decimal" min={0.1} max={90} step="any" value={def.stopLossPercent ?? ''} onChange={(e) => setDef({ ...def, stopLossPercent: numOrNull(e.target.value) })} dir="ltr" />
        <TextField label={t('جني الربح % (اختياري)')} type="number" inputMode="decimal" min={0.1} max={1000} step="any" value={def.takeProfitPercent ?? ''} onChange={(e) => setDef({ ...def, takeProfitPercent: numOrNull(e.target.value) })} dir="ltr" />
        <TextField label={t('أقصى مدة احتفاظ (أيام تداول)')} type="number" inputMode="numeric" min={1} max={2000} value={def.maxHoldingDays ?? ''} onChange={(e) => setDef({ ...def, maxHoldingDays: numOrNull(e.target.value) })} dir="ltr" />
      </div>
      <p className={muted}>{t('الإشارة تُقرأ على إغلاق اليوم، والتنفيذ في يوم التداول التالي. وقف الخسارة وجني الربح يُفحصان على الإغلاق.')}</p>
      <UnavailableIndicators />
      <div className="flex gap-2">
        <Button type="submit" loading={createStrategy.isPending || updateStrategy.isPending}>{t('حفظ')}</Button>
        <Button data-cancel type="button" variant="ghost" onClick={() => guard.cancel(onDone)}>{t('إلغاء')}</Button>
      </div>
    </form>
  );
}

export function UnavailableIndicators() {
  return (
    <details className="text-xs text-slate-500">
      <summary className="cursor-pointer font-semibold text-slate-600 dark:text-slate-300">{t('مؤشرات غير متاحة ولماذا')}</summary>
      <ul className="mt-1 flex flex-col gap-0.5">
        {UNAVAILABLE_INDICATORS.map((u) => {
          const x = unavailableText(u);
          return (
            <li key={u.key}>
              <Badge tone="neutral" dot={false}>{t('غير متاح')}</Badge> {x.name}: {x.needs}
            </li>
          );
        })}
      </ul>
      <p className="mt-1">{t('لا يُقرّب أي مؤشر من بيانات ناقصة.')}</p>
    </details>
  );
}

export function StrategiesTab() {
  const q = useStrategies();
  const { archiveStrategy, deleteStrategy } = useLabMutations();
  const toast = useToast();
  const [editing, setEditing] = useState<Strategy | 'new' | null>(null);
  if (editing) return <StrategyEditor strategy={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />;
  return (
    <section aria-label={t('الاستراتيجيات')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={intelligenceHeading}>{t('الاستراتيجيات')}</h2>
        <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>{t('استراتيجية جديدة')}</Button>
      </div>
      {q.isPending ? (
        <Skeleton className="h-24 rounded-xl" />
      ) : q.isError ? (
        <ErrorState message={errMsg(q.error)} onRetry={() => void q.refetch()} />
      ) : !q.data.length ? (
        <p className={muted}>{t('لا توجد استراتيجيات بعد.')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-slate-100 dark:divide-slate-800">
          {q.data.map((s) => (
            <li key={s.id} className="flex flex-col gap-1 py-2.5 text-sm">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-slate-900 dark:text-white">{s.name}</span>
                <Badge tone="neutral" dot={false}>{t('مراجعة {0}', [s.revision])}</Badge>
                {s.archivedAt && <Badge tone="neutral">{t('مؤرشفة')}</Badge>}
                <span className={muted}>{t('{0} تجربة', [s.experiments])}</span>
              </span>
              <span className={muted}>{t('دخول: {0}', [s.definition.entry.map(conditionSummary).join(t(' و '))])}</span>
              <span className={muted}>
                {t('خروج: {0}', [
                  [
                    ...s.definition.exit.map(conditionSummary),
                    ...(s.definition.stopLossPercent !== null ? [t('وقف خسارة {0}%', [s.definition.stopLossPercent])] : []),
                    ...(s.definition.takeProfitPercent !== null ? [t('جني ربح {0}%', [s.definition.takeProfitPercent])] : []),
                    ...(s.definition.maxHoldingDays !== null ? [t('بعد {0} يوم تداول', [s.definition.maxHoldingDays])] : []),
                  ].join(t(' أو ')),
                ])}
              </span>
              <span className="flex flex-wrap gap-1">
                {!s.archivedAt && <Button size="sm" variant="ghost" onClick={() => setEditing(s)}>{t('تعديل')}</Button>}
                <Button size="sm" variant="ghost" onClick={() => archiveStrategy.mutate({ id: s.id, archived: !s.archivedAt }, { onError: (e) => toast.error(errMsg(e)) })}>{s.archivedAt ? t('إلغاء الأرشفة') : t('أرشفة')}</Button>
                {s.experiments === 0 && <Button size="sm" variant="ghost" onClick={() => deleteStrategy.mutate(s.id, { onError: (e) => toast.error(errMsg(e)) })}>{t('حذف')}</Button>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
