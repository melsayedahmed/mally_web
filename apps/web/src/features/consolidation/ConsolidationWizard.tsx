/**
 * Merge a wallet into an account, step by step (P1·S9): the old wallet → the main account → the preview → what its
 * balance is → confirm. Nothing is written before the last step; the server works out the preview, and the
 * confirmation carries the preview's hash, so anything changed in between is refused and previewed again.
 */
import {
  CONSOLIDATION_NOT_MOVING_LABELS,
  CONSOLIDATION_TREATMENT_MESSAGES,
  CONSOLIDATION_UNCHANGED,
  type ConsolidationPreview,
  INSTRUMENT_KINDS,
  INSTRUMENT_KIND_LABELS,
  type InstrumentKind,
  type WalletConsolidation,
  formatCount,
  t,
  today,
} from '@pfm/shared';
import { AlertTriangle, Check, Info } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { MoneyField, SelectField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { newRequestId } from '../../lib/request-id';
import { useMasterList } from '../settings/hooks';
import { useConsolidationMutations } from './hooks';
import { MERGE_STEPS, MERGE_STEP_LABELS, type MergeStep, type MergeWallet, TREATMENT_LABELS, type TreatmentMode, canMergeFrom, mergeTargets, settingLine, treatmentAmounts } from './logic';

export function ConsolidationWizard({ sourceId, onClose, onDone }: { sourceId?: number; onClose: () => void; onDone?: (c: WalletConsolidation) => void }) {
  const wallets = useMasterList('wallets');
  const { preview, confirm } = useConsolidationMutations();
  const toast = useToast();
  const list = (wallets.data ?? []) as unknown as MergeWallet[];
  const [step, setStep] = useState<MergeStep>(sourceId ? 'target' : 'source');
  const [source, setSource] = useState(sourceId ? String(sourceId) : '');
  const [target, setTarget] = useState('');
  const [mode, setMode] = useState<TreatmentMode>('transfer');
  const [split, setSplit] = useState('');
  const [bank, setBank] = useState('');
  const [kind, setKind] = useState<InstrumentKind>('debit_card');
  const [name, setName] = useState('');
  const [lastFour, setLastFour] = useState('');
  const [rename, setRename] = useState(false);
  const [requestId] = useState(() => newRequestId());
  const [result, setResult] = useState<ConsolidationPreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sourceWallet = list.find((w) => String(w.id) === source);
  const targets = mergeTargets(list, sourceWallet);
  const amounts = sourceWallet ? treatmentAmounts(mode, sourceWallet.balance.balance, split) : null;
  const transferAmount = amounts?.transferAmount;
  const adjustmentAmount = amounts?.adjustmentAmount;
  const request = useMemo(
    () =>
      sourceWallet && target && transferAmount !== undefined && adjustmentAmount !== undefined
        ? {
            sourceWalletId: sourceWallet.id,
            targetWalletId: Number(target),
            date: today(),
            transferAmount,
            adjustmentAmount,
            instrument: { kind, name: name.trim(), lastFour },
            renameSource: rename,
            bankBalance: bank.trim() || null,
          }
        : null,
    [sourceWallet, target, transferAmount, adjustmentAmount, kind, name, lastFour, rename, bank],
  );
  // The preview follows every choice from the preview step on (it only reads).
  const runPreview = preview.mutate;
  useEffect(() => {
    if (!request || (step !== 'preview' && step !== 'balance' && step !== 'confirm')) return;
    setError(null);
    runPreview(request, { onSuccess: setResult, onError: (e) => setError(e instanceof ApiError ? e.message : t('تعذرت المعاينة')) });
  }, [request, step, runPreview]);

  const fresh = result && request && result.source.id === request.sourceWalletId && result.target.id === request.targetWalletId ? result : null;
  const blocked = !!fresh && fresh.blockers.length > 0;
  const at = MERGE_STEPS.indexOf(step);
  const canNext =
    (step === 'source' && canMergeFrom(sourceWallet)) ||
    (step === 'target' && targets.some((w) => String(w.id) === target)) ||
    (step === 'preview' && !!fresh && !blocked) ||
    (step === 'balance' && !!fresh && !blocked && !fresh.treatment.problem && !!amounts);
  const submit = () => {
    if (!request || !fresh) return;
    confirm.mutate(
      { ...request, previewHash: fresh.previewHash, requestId },
      {
        onSuccess: (c) => {
          toast.success(t('تم دمج «{0}» في «{1}»', [c.sourceWalletName, c.targetWalletName]));
          onDone?.(c);
          onClose();
        },
        onError: (e) => {
          setError(e instanceof ApiError ? e.message : t('تعذر الدمج'));
          // The data changed since the preview: show the new one.
          preview.mutate(request, { onSuccess: setResult });
        },
      },
    );
  };

  return (
    <Modal
      open
      onClose={onClose}
      busy={confirm.isPending}
      size="lg"
      title={t('دمج محفظة في حساب')}
      description={t('المحفظة القديمة تتحول لوسيلة دفع على الحساب الأساسي، وتاريخها كله يفضل عليها. مفيش أي تغيير قبل التأكيد.')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={at === 0 || (sourceId && step === 'target') ? onClose : () => setStep(MERGE_STEPS[at - 1]!)} disabled={confirm.isPending}>
            {at === 0 || (sourceId && step === 'target') ? t('إلغاء') : t('السابق')}
          </Button>
          {step === 'confirm' ? (
            <Button onClick={submit} loading={confirm.isPending} disabled={!fresh || blocked || !!fresh.treatment.problem || preview.isPending}>
              {t('تأكيد الدمج')}
            </Button>
          ) : (
            <Button onClick={() => setStep(MERGE_STEPS[at + 1]!)} disabled={!canNext || preview.isPending}>
              {t('التالي')}
            </Button>
          )}
        </>
      }
    >
      <ol className="mb-4 flex flex-wrap gap-1.5 text-xs" aria-label={t('خطوات الدمج')}>
        {MERGE_STEPS.map((s, i) => (
          <li key={s} aria-current={s === step ? 'step' : undefined} className={cn('rounded-full px-2.5 py-1', s === step ? 'bg-brand-700 text-white' : i < at ? 'bg-brand-50 text-brand-800 dark:bg-brand-900/40 dark:text-brand-200' : 'bg-slate-100 text-slate-500 dark:bg-slate-800')}>
            {i + 1}. {t(MERGE_STEP_LABELS[s])}
          </li>
        ))}
      </ol>
      {error && <p className="mb-3 rounded-xl bg-rose-50 p-3 text-sm text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">{error}</p>}

      {step === 'source' && (
        <SelectField label={t('المحفظة القديمة')} hint={t('المحفظة اللي كانت فعليًا طريقة للوصول لفلوس حساب تاني (زي كارت البنك)')} value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="">{t('اختر')}</option>
          {list.filter(canMergeFrom).map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </SelectField>
      )}
      {step === 'target' && (
        <div className="flex flex-col gap-2">
          <SelectField label={t('الحساب الأساسي')} hint={t('الحساب اللي الفلوس فعلًا فيه؛ بنفس العملة')} value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">{t('اختر')}</option>
            {targets.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </SelectField>
          {sourceWallet && targets.length === 0 && <p className="text-xs text-slate-500">{t('لا يوجد حساب نشط آخر بنفس العملة')}</p>}
        </div>
      )}
      {step !== 'source' && step !== 'target' && !fresh && <p className="text-sm text-slate-500">{t('جاري تجهيز المعاينة…')}</p>}
      {step === 'preview' && fresh && <PreviewDetails preview={fresh} />}
      {step === 'balance' && fresh && sourceWallet && (
        <div className="flex flex-col gap-4">
          <BalanceSource preview={fresh} />
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-semibold">{t('الرصيد ده إيه؟')}</legend>
            {(['transfer', 'adjustment', 'split'] as const).map((m) => (
              <label key={m} className={cn('flex cursor-pointer gap-3 rounded-xl border p-3', mode === m ? 'border-brand-600 bg-brand-50/60 dark:bg-brand-900/30' : 'border-slate-200 dark:border-slate-700')}>
                <input type="radio" name="treatment" value={m} checked={mode === m} onChange={() => setMode(m)} className="mt-1 accent-brand-700" />
                <span>
                  <span className="block text-sm font-medium">{t(TREATMENT_LABELS[m].title)}</span>
                  <span className="block text-xs text-slate-500">{t(TREATMENT_LABELS[m].hint)}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {mode === 'split' && (
            <MoneyField label={t('مبلغ التحويل (الجزء الحقيقي)')} value={split} onChange={(e) => setSplit(e.target.value)} error={amounts ? undefined : t('من صفر لحد رصيد المحفظة القديمة')} currency={sourceWallet.currency} />
          )}
          <MoneyField label={t('رصيد الحساب الفعلي حسب البنك (اختياري)')} hint={t('للمقارنة فقط — يساعدك تختار؛ المعاينة لا تختار بدلك')} value={bank} onChange={(e) => setBank(e.target.value)} currency={sourceWallet.currency} />
          {fresh.bankCheck && (
            <p className="text-xs text-slate-600 dark:text-slate-300">
              {t('الفرق بين رصيد البنك ورصيد الحساب بعد الدمج:')} <MoneyText value={fresh.bankCheck.difference} signed colored />
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            <SelectField label={t('نوع وسيلة الدفع الجديدة')} value={kind} onChange={(e) => setKind(e.target.value as InstrumentKind)}>
              {INSTRUMENT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(INSTRUMENT_KIND_LABELS[k])}
                </option>
              ))}
            </SelectField>
            <TextField label={t('اسمها')} value={name} onChange={(e) => setName(e.target.value)} placeholder={sourceWallet.name} maxLength={60} error={fresh.blockers.find((b) => b.field === 'instrument.name')?.message} />
            <TextField label={t('آخر 4 أرقام')} value={lastFour} onChange={(e) => setLastFour(e.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric" dir="ltr" maxLength={4} hint={t('اختياري')} />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={rename} onChange={(e) => setRename(e.target.checked)} className="size-4 accent-brand-700" />
            {t('غيّر اسم المحفظة القديمة إلى «{0}»', [`${sourceWallet.name} (${t('سجل قديم')})`])}
          </label>
          <Outcome preview={fresh} />
          {fresh.blockers.length > 0 && <Blockers preview={fresh} />}
        </div>
      )}
      {step === 'confirm' && fresh && (
        <div className="flex flex-col gap-3 text-sm">
          <Outcome preview={fresh} />
          <p>
            {t('وسيلة دفع جديدة «{0}» ({1}) على «{2}»', [fresh.instrument.name, t(INSTRUMENT_KIND_LABELS[fresh.instrument.kind]), fresh.target.name])}
            {fresh.instrument.lastFour && <span className="num"> •••• {fresh.instrument.lastFour}</span>}
          </p>
          {fresh.settings.length > 0 && <p>{t('{0} من الإعدادات تنتقل إلى «{1}»', [formatCount(fresh.settings.length), fresh.target.name])}</p>}
          <p>{fresh.renameTo ? t('«{0}» تتأرشف باسم «{1}»', [fresh.source.name, fresh.renameTo]) : t('«{0}» تتأرشف', [fresh.source.name])}</p>
          <Unchanged />
          <p className="text-xs text-slate-500">{t('تقدر تتراجع عن الدمج بالكامل بعد كده من صفحة الحساب.')}</p>
          {fresh.blockers.length > 0 && <Blockers preview={fresh} />}
        </div>
      )}
    </Modal>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">{title}</h3>
      {children}
    </section>
  );
}

function BalanceSource({ preview: p }: { preview: ConsolidationPreview }) {
  return (
    <Section title={t('رصيد «{0}» جاي منين؟', [p.source.name])}>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
        <dt>{t('الرصيد الافتتاحي')}</dt>
        <dd><MoneyText value={p.breakdown.opening} /></dd>
        <dt>{t('صافي التحويلات مع «{0}»', [p.target.name])}</dt>
        <dd><MoneyText value={p.breakdown.transfersWithTarget} signed /></dd>
        <dt>{t('باقي الحركات')}</dt>
        <dd><MoneyText value={p.breakdown.other} signed /></dd>
        <dt className="font-semibold">{t('الرصيد الحالي')}</dt>
        <dd className="font-semibold"><MoneyText value={p.source.balance} /></dd>
      </dl>
    </Section>
  );
}

function Blockers({ preview: p }: { preview: ConsolidationPreview }) {
  return (
    <ul role="alert" className="flex flex-col gap-1.5 rounded-xl bg-rose-50 p-3 text-sm text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
      {p.blockers.map((b) => (
        <li key={b.code} className="flex gap-2">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          {b.message}
        </li>
      ))}
    </ul>
  );
}

function Unchanged() {
  return (
    <Section title={t('اللي مش هيتغير')}>
      <ul className="flex flex-col gap-1 text-xs text-slate-600 dark:text-slate-300">
        {CONSOLIDATION_UNCHANGED.map((line) => (
          <li key={line} className="flex gap-1.5">
            <Check className="mt-0.5 size-3.5 shrink-0 text-emerald-600" aria-hidden />
            {t(line)}
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** Both balances after the merge and the net worth change, from the server's preview. */
export function Outcome({ preview: p }: { preview: ConsolidationPreview }) {
  return (
    <Section title={t('النتيجة بعد الدمج')}>
      {p.treatment.problem ? (
        <p className="text-sm text-rose-700 dark:text-rose-300">{t(CONSOLIDATION_TREATMENT_MESSAGES[p.treatment.problem])}</p>
      ) : (
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
          <dt>{t('تحويل إلى «{0}»', [p.target.name])}</dt>
          <dd><MoneyText value={p.treatment.transferAmount} /></dd>
          <dt>{t('تسوية دمج (تصحيح ازدواج)')}</dt>
          <dd><MoneyText value={p.treatment.adjustmentAmount} /></dd>
          <dt>{t('رصيد «{0}»', [p.source.name])}</dt>
          <dd><MoneyText value={p.after.sourceBalance} /></dd>
          <dt>{t('رصيد «{0}»', [p.target.name])}</dt>
          <dd><MoneyText value={p.after.targetBalance} /></dd>
          <dt className="font-semibold">{t('التغير في صافي الأصول')}</dt>
          <dd className="font-semibold"><MoneyText value={p.after.netWorthChange} signed colored /></dd>
        </dl>
      )}
      <p className="text-xs text-slate-500">{t('الدخل والمصروف وكل الشهور السابقة لن تتغير.')}</p>
    </Section>
  );
}

/** The preview step: both sides, where the balance came from, possible duplicates, what moves and what doesn't. */
export function PreviewDetails({ preview: p }: { preview: ConsolidationPreview }) {
  return (
    <div className="flex flex-col gap-4 text-sm">
      {p.blockers.length > 0 && <Blockers preview={p} />}
      <Section title={t('الطرفان')}>
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
          <dt>{t('المحفظة القديمة: «{0}»', [p.source.name])}</dt>
          <dd><MoneyText value={p.source.balance} /></dd>
          <dt>{t('الحساب الأساسي: «{0}»', [p.target.name])}</dt>
          <dd><MoneyText value={p.target.balance} /></dd>
        </dl>
        <p className="text-xs text-slate-500">
          {p.source.movements > 0 && p.source.firstDate && p.source.lastDate
            ? t('{0} حركة على «{1}» من {2} إلى {3} — كلها تفضل عليها', [formatCount(p.source.movements), p.source.name, p.source.firstDate, p.source.lastDate])
            : t('لا توجد حركات على «{0}»', [p.source.name])}
        </p>
      </Section>
      <BalanceSource preview={p} />
      {p.possibleDuplicates.length > 0 && (
        <Section title={t('عمليات ممكن تكون متكررة (للعلم فقط)')}>
          <p className="text-xs text-slate-500">{t('نفس المبلغ ونفس النوع خلال يوم بين المحفظتين. مفيش أي إجراء تلقائي عليها.')}</p>
          <ul className="flex flex-col gap-1 text-xs">
            {p.possibleDuplicates.map((d, i) => (
              <li key={i} className="flex justify-between gap-2">
                <span>
                  <span className="num">{d.date}</span> · {d.kind === 'income' ? t('دخل') : t('مصروف')}
                  {d.sourceDescription && <span> · {d.sourceDescription}</span>}
                </span>
                <MoneyText value={d.amount} />
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title={t('اللي هينتقل إلى «{0}» (للمستقبل فقط)', [p.target.name])}>
        {p.settings.length === 0 ? (
          <p className="text-xs text-slate-500">{t('لا توجد إعدادات مرتبطة بالمحفظة القديمة')}</p>
        ) : (
          <ul className="list-inside list-disc text-xs">
            {p.settings.map((s) => (
              <li key={`${s.key}-${s.rowId}`}>{settingLine(s)}</li>
            ))}
          </ul>
        )}
        {p.goalWarning && (
          <p className="flex gap-1.5 text-xs text-amber-700 dark:text-amber-300">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            {t('تقدّم الأهداف المالية هيتقاس برصيد «{0}» بعد الدمج', [p.target.name])}
          </p>
        )}
      </Section>
      {p.notMoving.length > 0 && (
        <Section title={t('تنبيهات')}>
          <ul className="flex flex-col gap-1 text-xs text-slate-600 dark:text-slate-300">
            {p.notMoving.map((n) => (
              <li key={n} className="flex gap-1.5">
                <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                {t(CONSOLIDATION_NOT_MOVING_LABELS[n])}
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Unchanged />
    </div>
  );
}
