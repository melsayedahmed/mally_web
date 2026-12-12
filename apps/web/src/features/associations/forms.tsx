import {
  ASSOCIATION_FREQUENCIES,
  ASSOCIATION_FREQUENCY_LABELS,
  ASSOCIATION_PERIOD_NOUNS,
  type AssociationFrequency,
  type AssociationInstallmentItem,
  type AssociationListItem,
  type AssociationPaymentItem,
  Money,
  associationCreateSchema,
  associationEndDate,
  associationPaid,
  associationPeriodName,
  associationPoolPerPeriod,
  associationShareName,
  collectionTurnAmount,
  collectionTurnLayouts,
  collectionTurnWeights,
  associationPaymentCreateSchema,
  associationPaymentReverseSchema,
  associationTotal,
  associationPaymentUpdateSchema,
  associationPayoutCreateSchema,
  associationTurnCollectSchema,
  type CollectionTurn,
  associationUpdateSchema,
  associationScheduleProblem,
  isValidIsoDate,
  nextMonthDayDate,
  periodStartDate,
  resolveAssociationAmounts,
  type TransferFeeQuote,
  quoteTransferFee,
  today,
  paymentFeeRule,
} from '@pfm/shared';
import { useState } from 'react';
import { formatMoney } from '../../lib/money';
import { MoneyCurrency } from '../../lib/currency';
import { newRequestId } from '../../lib/request-id';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { FieldShell, MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { segment, segmented } from '../../components/ui/Filters';
import { Modal } from '../../components/ui/Modal';
import { cn } from '../../lib/cn';
import { formatDate, formatShortDate } from '../../lib/format';
import { useMasterList } from '../settings/hooks';
import { optionLabel, selectableOptions, inCurrency } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { useAssociationMutations } from './hooks';
import { useInstruments } from '../instruments/hooks';
import { instrumentAfterWalletChange, instrumentLabel } from '../instruments/logic';
import { t as tl } from '@pfm/shared';
import { orDash } from '../../lib/display';

const footer = (formId: string, busy: boolean, onClose: () => void, label: string) => (
  <>
    <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
      {tl('إلغاء')}
    </Button>
    <Button type="submit" form={formId} loading={busy}>
      {label}
    </Button>
  </>
);

const int = (v: string) => (v.trim() === '' ? undefined : Number(v));

/** «نظام الجمعية»: monthly / twice a month (two fixed days) / every two weeks / weekly. */
function FrequencyField({
  value,
  onChange,
  disabled,
  error,
  hint,
}: {
  value: AssociationFrequency;
  onChange: (f: AssociationFrequency) => void;
  disabled?: boolean;
  error?: string;
  hint?: string;
}) {
  return (
    <FieldShell label={tl('نظام الجمعية')} required error={error} hint={hint}>
      {(id, describedBy) => (
        <div id={id} role="radiogroup" aria-describedby={describedBy} className={cn(segmented, 'grid grid-cols-2 sm:grid-cols-4')}>
          {ASSOCIATION_FREQUENCIES.map((f) => (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={value === f}
              disabled={disabled}
              onClick={() => onChange(f)}
              className={cn(segment(value === f), 'justify-center py-2 text-sm disabled:cursor-not-allowed disabled:opacity-60')}
            >
              {ASSOCIATION_FREQUENCY_LABELS[f]}
            </button>
          ))}
        </div>
      )}
    </FieldShell>
  );
}

/**
 * «دور الاستلام» / «أدوار الاستلام»: one period per share, each different
 * (a period is one collection slot). A half share picks the slot it shares.
 */
function TurnsField({
  weights,
  values,
  onChange,
  schedule,
  disabled,
  error,
}: {
  weights: string[];
  values: string[];
  onChange: (values: string[]) => void;
  schedule: { startDate: string; installmentsCount: number; frequency: AssociationFrequency; monthDay1: number | null; monthDay2: number | null } | null;
  disabled?: boolean;
  error?: string;
}) {
  const many = weights.length > 1;
  return (
    <fieldset className="flex flex-col gap-2 rounded-xl border border-slate-200/80 p-3 dark:border-slate-700/80">
      <legend className="px-1 text-[13px] font-semibold text-slate-700 dark:text-slate-300">{many ? tl('أدوار الاستلام') : tl('دور الاستلام')}</legend>
      <p className="text-xs leading-5 text-slate-500">
        {disabled
          ? tl('لا تتغير بعد تسجيل استلام من الجمعية.')
          : many
            ? tl('لكل حصة دور استلام مستقل في فترة مختلفة ({0} أدوار). اختياري حتى تعرفها.', [weights.length])
            : tl('الفترة التي تستلم فيها (اختياري حتى تعرفها).')}
      </p>
      {schedule ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {weights.map((w, i) => (
            <SelectField
              key={i}
              label={tl('دور {0}', [associationShareName(i + 1, w)])}
              value={values[i] ?? ''}
              disabled={disabled}
              onChange={(e) => onChange(weights.map((_, j) => (j === i ? e.target.value : (values[j] ?? ''))))}
            >
              <option value="">{tl('اختر الفترة…')}</option>
              {Array.from({ length: schedule.installmentsCount }, (_, k) => k + 1).map((p) => (
                <option key={p} value={p} disabled={values.some((v, j) => j !== i && v === String(p))}>
                  {associationPeriodName(schedule.frequency, p)} · {formatShortDate(periodStartDate(schedule, p))}
                </option>
              ))}
            </SelectField>
          ))}
        </div>
      ) : (
        <p className="text-xs text-slate-400">{tl('أدخل تاريخ البداية وعدد الفترات أولاً.')}</p>
      )}
      {error && (
        <p role="alert" className="text-xs leading-5 text-rose-600 dark:text-rose-400">
          {error}
        </p>
      )}
    </fieldset>
  );
}

/** «1 دور كامل + 2 دور نص فرد»: how a split of the shares reads in the picker. */
function layoutLabel(weights: string[]): string {
  const whole = weights.filter((w) => w === '1').length;
  const half = weights.length - whole;
  const parts = [];
  if (whole) parts.push(whole === 1 ? tl('دور كامل') : tl('{0} أدوار كاملة', [whole]));
  if (half) parts.push(half === 1 ? tl('دور نص فرد') : tl('{0} أدوار، كل دور نص فرد', [half]));
  return parts.join(' + ');
}

function PreviewRow({ label, children, strong }: { label: string; children: React.ReactNode; strong?: boolean }) {
  return (
    <>
      <dt className="text-slate-500">{label}</dt>
      <dd className={cn('text-end text-slate-800 dark:text-slate-100', strong && 'font-bold')}>{children}</dd>
    </>
  );
}

export function AssociationFormModal({ association, onClose }: { association?: AssociationListItem; onClose: () => void }) {
  const wallets = useMasterList('wallets');
  const { create, update } = useAssociationMutations();
  const { form, set, errors, submit } = useEntityForm({
    name: association?.name ?? '',
    startDate: association?.startDate ?? today(),
    frequency: (association?.frequency ?? 'monthly') as AssociationFrequency,
    // Twice a month: the two fixed days (1 and 15 until the user picks others).
    monthDay1: String(association?.monthDay1 ?? 1),
    monthDay2: String(association?.monthDay2 ?? 15),
    installmentsCount: association ? String(association.installmentsCount) : '',
    shareAmount: association?.shareAmount ?? '',
    shares: association?.shares ?? '1',
    // How the shares split into turns: '' = the default (a whole turn per share), else the number of half turns.
    halfTurns: association?.halfTurns === null || association?.halfTurns === undefined ? '' : String(association.halfTurns),
    collectionTurns: association?.turns.map((t) => String(t.periodNumber)) ?? ([] as string[]),
    currentInstallment: association ? String(association.currentInstallment) : '0',
    defaultWalletId: association?.defaultWalletId ? String(association.defaultWalletId) : '',
    notes: association?.notes ?? '',
  });
  const busy = create.isPending || update.isPending;
  const locked = !!association && association.recordedPaymentsCount > 0;
  const turnsLocked = !!association && Money.of(association.receivedAmount).isPositive();
  // The schedule gave recorded installments and collections their dates: it stays as it is once there are any.
  const scheduleLocked = locked || turnsLocked;
  const halfTurns = form.halfTurns === '' ? null : Number(form.halfTurns);
  let weights: string[] = [];
  try {
    weights = collectionTurnWeights(form.shares.trim(), halfTurns);
  } catch {
    try {
      weights = collectionTurnWeights(form.shares.trim());
    } catch {
      weights = association ? collectionTurnWeights(association.shares, association.halfTurns) : ['1'];
    }
  }
  let layouts: ReturnType<typeof collectionTurnLayouts> = [];
  try {
    layouts = collectionTurnLayouts(form.shares.trim());
  } catch {
    layouts = [];
  }
  const prepare = (f: typeof form) => ({
    name: f.name,
    startDate: f.startDate,
    frequency: f.frequency,
    monthDay1: f.frequency === 'semimonthly' ? (int(f.monthDay1) ?? null) : null,
    monthDay2: f.frequency === 'semimonthly' ? (int(f.monthDay2) ?? null) : null,
    installmentsCount: int(f.installmentsCount),
    shareAmount: f.shareAmount,
    shares: f.shares.trim(),
    // A split that no longer fits the shares (they changed) falls back to the default.
    halfTurns: layouts.some((l) => l.halfTurns === halfTurns) ? halfTurns : null,
    // Chosen turns in share order; none chosen = not decided yet. A partial choice is reported by validation.
    collectionTurns: f.collectionTurns.slice(0, weights.length).filter((v) => v !== '').map(Number),
    currentInstallment: int(f.currentInstallment) ?? 0,
    defaultWalletId: f.defaultWalletId ? Number(f.defaultWalletId) : null,
    notes: f.notes,
  });
  const onSubmit = association
    ? submit(associationUpdateSchema, (data) => update.mutateAsync({ id: association.id, patch: data }), tl('تم حفظ الجمعية'), onClose, prepare)
    : submit(associationCreateSchema, (data) => create.mutateAsync(data), tl('تمت إضافة الجمعية'), onClose, prepare);

  // Live preview: the same engine functions the server uses, recomputed on every change.
  const noun = ASSOCIATION_PERIOD_NOUNS[form.frequency];
  const count = int(form.installmentsCount);
  const current = int(form.currentInstallment) ?? 0;
  const countOk = count !== undefined && Number.isInteger(count) && count >= 2 && count <= 120;
  const dateOk = isValidIsoDate(form.startDate);
  let amounts: ReturnType<typeof resolveAssociationAmounts> | null = null;
  try {
    const shares = form.shares.trim();
    if (Money.isValid(form.shareAmount) && Money.of(form.shareAmount).isPositive() && /^\d{1,3}(\.(5|0))?$/.test(shares) && Number(shares) > 0) {
      amounts = resolveAssociationAmounts({ shares, shareAmount: form.shareAmount });
    }
  } catch {
    amounts = null;
  }
  const twiceAMonth = form.frequency === 'semimonthly';
  const day1 = twiceAMonth ? (int(form.monthDay1) ?? null) : null;
  const day2 = twiceAMonth ? (int(form.monthDay2) ?? null) : null;
  // A twice-a-month schedule is previewed only once its days and start date fit together.
  let scheduleProblem: string | null = null;
  if (dateOk) {
    try {
      scheduleProblem = associationScheduleProblem({ startDate: form.startDate, frequency: form.frequency, monthDay1: day1, monthDay2: day2 });
    } catch {
      scheduleProblem = tl('يوم الدفع يكون من 1 إلى 31');
    }
  }
  const scheduleOk = countOk && dateOk && scheduleProblem === null;
  const suggestedStart = twiceAMonth && dateOk && day1 !== null && day2 !== null && scheduleProblem !== null && day1 < day2 && day1 <= 27 && day2 <= 31 && day1 >= 1
    ? nextMonthDayDate(form.startDate, day1, day2)
    : null;
  const terms = amounts && scheduleOk
    ? { installmentAmount: amounts.installmentAmount, installmentsCount: count, startDate: form.startDate, frequency: form.frequency, monthDay1: day1, monthDay2: day2 }
    : null;
  const schedule = scheduleOk ? { startDate: form.startDate, installmentsCount: count, frequency: form.frequency, monthDay1: day1, monthDay2: day2 } : null;
  const periodWord = form.frequency === 'monthly' ? tl('شهر') : form.frequency === 'weekly' ? tl('أسبوع') : tl('فترة');
  const chosen = weights.map((w, i) => ({ w, period: int(form.collectionTurns[i] ?? '') }));

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={association ? tl('تعديل الجمعية') : tl('جمعية جديدة')}
      description={tl('كل قسط تدفعه من التطبيق يُسجل مصروفاً تحت تصنيف «جمعيات» ويقلل رصيد المحفظة.')}
      footer={footer('association-form', busy, onClose, association ? tl('حفظ التعديلات') : tl('إضافة'))}
    >
      <form id="association-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <TextField label={tl('اسم الجمعية')} required maxLength={80} value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name} />
        <TextField label={tl('تاريخ البداية')} required type="date" value={form.startDate} onChange={(e) => set('startDate', e.target.value)} error={errors.startDate} />
        <FrequencyField
          value={form.frequency}
          onChange={(f) => set('frequency', f)}
          disabled={scheduleLocked}
          error={errors.frequency}
          hint={
            scheduleLocked
              ? tl('لا يتغير بعد تسجيل أقساط مدفوعة أو استلام')
              : twiceAMonth
                ? tl('قسطان في كل شهر في يومين ثابتين، وليس كل 14 يومًا')
                : tl('قسط واحد في كل فترة')
          }
        />
        {twiceAMonth && (
          <fieldset className="flex flex-col gap-2 rounded-xl border border-slate-200/80 p-3 dark:border-slate-700/80">
            <legend className="px-1 text-[13px] font-semibold text-slate-700 dark:text-slate-300">{tl('يوما الدفع في كل شهر')}</legend>
            <div className="grid grid-cols-2 gap-3">
              <TextField
                label={tl('اليوم الأول')}
                required
                type="number"
                min={1}
                max={27}
                inputMode="numeric"
                value={form.monthDay1}
                onChange={(e) => set('monthDay1', e.target.value)}
                error={errors.monthDay1}
                disabled={scheduleLocked}
              />
              <TextField
                label={tl('اليوم الثاني')}
                required
                type="number"
                min={2}
                max={31}
                inputMode="numeric"
                value={form.monthDay2}
                onChange={(e) => set('monthDay2', e.target.value)}
                error={errors.monthDay2}
                disabled={scheduleLocked}
              />
            </div>
            <p className="text-xs leading-5 text-slate-500">
              {scheduleLocked
                ? tl('لا يتغيران بعد تسجيل أقساط مدفوعة أو استلام.')
                : tl('حسب اتفاق الجمعية (مثل 1 و15). اليوم غير الموجود في شهر أقصر (مثل 31 أو 30 في فبراير) يصبح آخر يوم فيه.')}
            </p>
            {scheduleProblem && !errors.monthDay1 && !errors.monthDay2 && !errors.startDate && (
              <p role="alert" className="text-xs leading-5 text-amber-700 dark:text-amber-400">
                {scheduleProblem}
                {suggestedStart && !scheduleLocked && (
                  <>
                    {' '}
                    <button type="button" className="font-semibold underline" onClick={() => set('startDate', suggestedStart)}>
                      {tl('ابدأ من {0}', [formatDate(suggestedStart)])}
                    </button>
                  </>
                )}
              </p>
            )}
          </fieldset>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label={tl('عدد الفترات')}
            required
            type="number"
            min={2}
            max={120}
            inputMode="numeric"
            value={form.installmentsCount}
            onChange={(e) => set('installmentsCount', e.target.value)}
            error={errors.installmentsCount}
            hint={
              countOk
                ? `${count} ${form.frequency === 'monthly' ? tl('شهر') : form.frequency === 'weekly' ? tl('أسبوع') : twiceAMonth ? tl('فترة (قسطان في الشهر)') : tl('فترة (أسبوعان لكل فترة)')}`
                : undefined
            }
          />
          <MoneyField
            label={tl('قيمة الفرد لكل {0}', [periodWord])}
            required
            value={form.shareAmount}
            onChange={(e) => set('shareAmount', e.target.value)}
            error={errors.shareAmount ?? errors.installmentAmount}
            disabled={locked}
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label={tl('عدد الحصص الخاصة بي')}
            required
            inputMode="decimal"
            value={form.shares}
            onChange={(e) => {
              set('shares', e.target.value);
              // The number of turns follows the shares: a previous turns error no longer applies.
              set('collectionTurns', form.collectionTurns);
            }}
            error={errors.shares}
            disabled={locked || turnsLocked}
            hint={locked || turnsLocked ? tl('لا يتغير بعد تسجيل أقساط أو استلام') : tl('بالحصة أو نصف الحصة: 1، 2، 1.5 (حصة ونصف)')}
          />
          {layouts.length > 1 && (
            <SelectField
              label={tl('تقسيم الأدوار')}
              value={String(layouts.find((l) => l.halfTurns === halfTurns)?.halfTurns ?? layouts[0]!.halfTurns)}
              onChange={(e) => {
                const h = Number(e.target.value);
                set('halfTurns', h === layouts[0]!.halfTurns ? '' : String(h));
                // The number of turns follows the split: a previous turns error no longer applies.
                set('collectionTurns', form.collectionTurns);
              }}
              error={errors.halfTurns}
              disabled={turnsLocked}
              hint={
                turnsLocked
                  ? tl('لا يتغير بعد تسجيل استلام من الجمعية')
                  : tl('دور نص فرد: تستلم نص مبلغ الدور، وكل دورين نص = حصة واحدة في القسط')
              }
            >
              {layouts.map((l) => (
                <option key={l.halfTurns} value={l.halfTurns}>
                  {layoutLabel(l.weights)}
                </option>
              ))}
            </SelectField>
          )}
        </div>
        <TurnsField
          weights={weights}
          values={form.collectionTurns}
          onChange={(v) => set('collectionTurns', v)}
          schedule={schedule}
          disabled={turnsLocked}
          error={errors.collectionTurns ?? errors.myTurnNumber}
        />

        {terms && amounts && (
          <dl aria-live="polite" className="grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-xl bg-slate-50 p-3.5 text-[13px] dark:bg-slate-800/50">
            <PreviewRow label={tl('الدورية')}>{ASSOCIATION_FREQUENCY_LABELS[form.frequency]}</PreviewRow>
            {twiceAMonth && day1 !== null && day2 !== null && (
              <>
                <PreviewRow label={tl('يوما الدفع')}>{tl('يوم {0} ويوم {1} من كل شهر', [day1, day2])}</PreviewRow>
                <PreviewRow label={tl('أول المواعيد')}>
                  {Array.from({ length: Math.min(4, terms.installmentsCount) }, (_, k) => formatShortDate(periodStartDate(terms, k + 1))).join(' · ')}
                </PreviewRow>
              </>
            )}
            <PreviewRow label={tl('عدد الفترات')}>
              <span className="num">{terms.installmentsCount}</span>
            </PreviewRow>
            <PreviewRow label={tl('قيمة الفرد')}>
              <MoneyText value={amounts.shareAmount} />
            </PreviewRow>
            <PreviewRow label={tl('عدد الحصص')}>
              <span className="num">{amounts.shares}</span>
            </PreviewRow>
            <PreviewRow label={tl('القسط لكل فترة')} strong>
              <MoneyText value={amounts.installmentAmount} />
            </PreviewRow>
            <PreviewRow label={tl('إجمالي الحصص في الجمعية')}>
              <span className="num">{terms.installmentsCount}</span>{' '}{tl('(حصة لكل فترة)')}
            </PreviewRow>
            <PreviewRow label={tl('مبلغ الاستلام لكل دور')}>
              <MoneyText value={associationPoolPerPeriod(amounts.shareAmount, terms.installmentsCount)} />
            </PreviewRow>
            <PreviewRow label={tl('عدد أدوار الاستلام')}>
              <span className="num">{weights.length}</span>
            </PreviewRow>
            {chosen.map(({ w, period }, i) => (
              <PreviewRow key={i} label={tl('دور {0}', [associationShareName(i + 1, w)])}>
                {period ? `${associationPeriodName(form.frequency, period)} · ${formatShortDate(periodStartDate(terms, period))} · ` : tl('لم يُحدد · ')}
                <MoneyText value={collectionTurnAmount(amounts.shareAmount, terms.installmentsCount, w)} />
              </PreviewRow>
            ))}
            <PreviewRow label={tl('إجمالي المتوقع استلامه')} strong>
              <MoneyText value={associationTotal(terms)} />
            </PreviewRow>
            <PreviewRow label={tl('تاريخ البداية')}>{formatDate(form.startDate)}</PreviewRow>
            <PreviewRow label={`تاريخ النهاية (آخر ${noun === 'الشهر' ? tl('شهر') : noun === 'الأسبوع' ? tl('أسبوع') : tl('فترة')})`}>
              {formatDate(associationEndDate(terms, terms.installmentsCount))}
            </PreviewRow>
            {current > 0 && current <= terms.installmentsCount && (
              <PreviewRow label={tl('المدفوع حتى الآن')}>
                <MoneyText value={associationPaid(terms, current)} />
              </PreviewRow>
            )}
          </dl>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label={tl('أقساط مدفوعة قبل التسجيل')}
            type="number"
            min={0}
            inputMode="numeric"
            value={form.currentInstallment}
            onChange={(e) => set('currentInstallment', e.target.value)}
            error={errors.currentInstallment}
            hint={association ? tl('لا يقل عن الأقساط المسجلة ({0})', [association.currentInstallment - association.priorPaidCount]) : tl('عدد الفترات التي دفعت قسطها قبل التسجيل في التطبيق')}
          />
          <SelectField label={tl('المحفظة المعتادة للدفع')} value={form.defaultWalletId} onChange={(e) => set('defaultWalletId', e.target.value)} error={errors.defaultWalletId}>
            <option value="">{tl('بدون')}</option>
            {selectableOptions(inCurrency(wallets.data), association?.defaultWalletId ?? undefined).map((o) => (
              <option key={o.id} value={o.id}>
                {optionLabel(o)}
              </option>
            ))}
          </SelectField>
        </div>
        <TextAreaField label={tl('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

/** Pay the next installment, or edit a recorded one (date / wallet / payment method / notes). */
export function PaymentFormModal({
  association,
  payment,
  onClose,
}: {
  association: AssociationListItem;
  payment?: AssociationPaymentItem;
  onClose: () => void;
}) {
  const wallets = useMasterList('wallets');
  const instruments = useInstruments();
  const { pay, updatePayment } = useAssociationMutations();
  const next = association.nextInstallment;
  const todayDate = today();
  // What is left of the next installment (all of it unless part was paid already); the default amount.
  const left = next?.remainingAmount ?? association.installmentAmount;
  const { form, set, errors, submit } = useEntityForm({
    date: payment?.date ?? (todayDate < association.startDate ? association.startDate : todayDate),
    walletId: String(payment?.walletId ?? association.defaultWalletId ?? ''),
    // How it was paid (InstaPay, a card… of that wallet): its own fee replaces the wallet's when it has one.
    instrumentId: payment?.instrumentId ? String(payment.instrumentId) : '',
    amount: payment ? '' : left,
    notes: payment?.notes ?? '',
    // "تطبيق رسوم العملية": on for a new payment from a wallet with fees; an edit starts from what it recorded.
    applyFee: payment ? payment.applyFee : true,
  });
  const busy = pay.isPending || updatePayment.isPending;

  // The paying wallet's fee, as the server will work it out (its saved rule, paid by the wallet itself), shown live
  // and recalculated whenever the wallet, the amount or the choice changes. An edit keeps the recorded fee unless the
  // wallet or the choice changes. Only the choice is sent — the server always works the fee and the total out itself.
  const wallet = wallets.data?.find((w) => String(w.id) === form.walletId);
  const instrument = form.instrumentId ? instruments.data?.find((i) => String(i.id) === form.instrumentId) : undefined;
  // The payment methods of the chosen wallet (active ones, and the one this payment was made with).
  const methods = (instruments.data ?? []).filter((i) => String(i.walletId) === form.walletId && (i.status === 'active' || String(i.id) === form.instrumentId));
  const instrumentFee = !!instrument?.transferFeeEnabled;
  const walletHasFee = !!wallet?.transferFeeEnabled || instrumentFee;
  const recordedFee = !!payment && Money.of(payment.feeAmount).isPositive();
  const showFee = !!wallet && (walletHasFee || recordedFee);
  const base = payment ? payment.amount : form.amount.trim();
  const amountValid = Money.isValid(base) && Money.of(base).isPositive();
  const refigured =
    !payment || String(payment.walletId) !== form.walletId || form.applyFee !== payment.applyFee || form.instrumentId !== (payment.instrumentId ? String(payment.instrumentId) : '');
  let fee: TransferFeeQuote | null = null;
  let feeError: string | null = null;
  if (showFee && wallet && amountValid) {
    try {
      fee = refigured
        ? quoteTransferFee({ ...paymentFeeRule(wallet, instrument), payer: 'source' }, base, form.applyFee)
        : { ...quoteTransferFee(null, base), enabled: recordedFee, fee: payment!.feeAmount };
    } catch (err) {
      feeError = err instanceof Error ? err.message : null;
    }
  }
  const feeCharged = !!fee && Money.of(fee.fee).isPositive();
  const total = fee && amountValid ? Money.of(base).plus(fee.fee).toString() : null;

  const prepare = ({ amount, applyFee, instrumentId, ...f }: typeof form) => ({
    ...f,
    ...(payment ? {} : { amount }),
    walletId: f.walletId ? Number(f.walletId) : undefined,
    instrumentId: instrumentId ? Number(instrumentId) : payment ? null : undefined,
    ...(showFee ? { applyFee } : payment ? {} : { applyFee: false }),
  });
  // Live: what will be left of the installment after this payment.
  let after: Money | null = null;
  try {
    after = !payment && form.amount.trim() ? Money.of(left).minus(Money.of(form.amount.trim())) : null;
  } catch {
    after = null;
  }
  // One id per opened form: a resubmitted (retried) save is recorded once (SEC-05).
  const [requestId] = useState(newRequestId);
  const onSubmit = payment
    ? submit(
        associationPaymentUpdateSchema,
        (data) => updatePayment.mutateAsync({ id: association.id, paymentId: payment.id, patch: data }),
        tl('تم حفظ القسط'),
        onClose,
        prepare,
      )
    : submit(
        associationPaymentCreateSchema,
        (data) => pay.mutateAsync({ id: association.id, body: { ...data, requestId } }),
        after !== null && after.isPositive() ? tl('تم تسجيل الدفعة كمصروف — القسط مدفوع جزئياً') : tl('تم تسجيل القسط كمصروف'),
        onClose,
        prepare,
      );

  const number = payment?.installmentNumber ?? next?.number;
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="sm"
      title={payment ? tl('تعديل دفعة القسط {0}', [number]) : tl('دفع القسط {0} — {1}', [number, association.name])}
      footer={footer('payment-form', busy, onClose, payment ? tl('حفظ') : tl('دفع'))}
    >
      <form id="payment-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {payment ? (
          <div className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2.5 text-sm dark:bg-slate-800/50">
            <span className="text-slate-500">{tl('مبلغ الدفعة')}</span>
            <MoneyText value={payment.amount} className="font-bold" />
          </div>
        ) : (
          <div className="rounded-xl bg-slate-50 px-3 py-2.5 text-sm dark:bg-slate-800/50">
            <div className="grid grid-cols-3 gap-2 text-center text-xs">
              <div>
                <p className="text-slate-500">{tl('قيمة القسط')}</p>
                <MoneyText value={association.installmentAmount} className="text-sm font-bold" />
              </div>
              <div>
                <p className="text-slate-500">{tl('المدفوع منه')}</p>
                <MoneyText value={next?.paidAmount ?? '0.00'} className="text-sm font-bold" />
              </div>
              <div>
                <p className="text-slate-500">{tl('المتبقي منه')}</p>
                <MoneyText value={left} className="text-sm font-bold text-slate-900 dark:text-white" />
              </div>
            </div>
            {next && (
              <p className="mt-2 text-xs text-slate-500">
                {tl('{0} · موعده {1} · يُسجل مصروفاً تحت «جمعيات» بالمبلغ المدفوع فقط', [associationPeriodName(association.frequency, next.number), formatDate(next.dueDate)])}
              </p>
            )}
          </div>
        )}
        {!payment && (
          <MoneyField
            label={tl('مبلغ الدفعة')}
            required
            value={form.amount}
            onChange={(e) => set('amount', e.target.value)}
            error={errors.amount}
            hint={
              after === null
                ? tl('ادفع القسط كاملاً أو جزءاً منه، وأكمل الباقي لاحقاً')
                : after.isNegative()
                  ? tl('أكبر من المتبقي من القسط ({0})', [formatMoney(left)])
                  : after.isPositive()
                    ? tl('دفعة جزئية — يتبقى {0} من القسط بعدها', [formatMoney(after.toString())])
                    : tl('يكتمل القسط بهذه الدفعة')
            }
          />
        )}
        <TextField label={tl('تاريخ الدفع')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        <SelectField
          label={tl('المحفظة المدفوع منها')}
          required
          value={form.walletId}
          onChange={(e) => {
            set('walletId', e.target.value);
            set('instrumentId', instrumentAfterWalletChange(instruments.data, form.instrumentId, e.target.value));
          }}
          error={errors.walletId}
        >
          <option value="">{tl('اختر المحفظة…')}</option>
          {selectableOptions(inCurrency(wallets.data), payment?.walletId).map((o) => (
            <option key={o.id} value={o.id}>
              {optionLabel(o)}
            </option>
          ))}
        </SelectField>
        {methods.length > 0 && (
          <SelectField
            label={tl('وسيلة الدفع')}
            value={form.instrumentId}
            onChange={(e) => set('instrumentId', e.target.value)}
            error={errors.instrumentId}
            hint={instrumentFee ? tl('لهذه الوسيلة رسوم خاصة بها تُحسب بدل رسوم المحفظة.') : tl('اختياري — مثل إنستاباي أو الكارت.')}
          >
            <option value="">{tl('بدون — من المحفظة مباشرة')}</option>
            {methods.map((i) => (
              <option key={i.id} value={i.id}>
                {instrumentLabel(i)}
              </option>
            ))}
          </SelectField>
        )}
        {showFee && wallet && (
          <MoneyCurrency currency={wallet.currency}>
            <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-700">
              <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-brand-600" checked={form.applyFee} onChange={(e) => set('applyFee', e.target.checked)} />
              <span className="min-w-0">
                <span className="block font-semibold text-slate-800 dark:text-slate-100">{tl('تطبيق رسوم العملية')}</span>
                <span className="block text-xs leading-5 text-slate-500">
                  {instrumentFee && instrument
                    ? tl('سيتم تطبيق رسوم «{0}» على هذه الدفعة. يمكنك إلغاء التحديد لتسجيلها بدون رسوم.', [instrument.name])
                    : tl('سيتم تطبيق الرسوم المحددة لمحفظة «{0}» على هذه الدفعة. يمكنك إلغاء التحديد لتسجيلها بدون رسوم.', [wallet.name])}
                </span>
                {walletHasFee && !form.applyFee && <span className="mt-1 block text-xs text-slate-400">{tl('لهذه الدفعة فقط — إعدادات رسوم المحفظة لا تتغير.')}</span>}
              </span>
            </label>
            {feeError && <p className="rounded-xl bg-rose-50 p-3 text-xs text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">{feeError}</p>}
            {fee && total && (
              <div
                aria-live="polite"
                className={cn(
                  'rounded-xl border p-3 text-sm',
                  feeCharged ? 'border-amber-200 bg-amber-50 dark:border-amber-900/60 dark:bg-amber-950/30' : 'border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800/50',
                )}
              >
                <p className={cn('mb-2 text-xs font-medium', feeCharged ? 'text-amber-800 dark:text-amber-300' : 'text-slate-500')}>
                  {tl('ملخص الدفعة')}{payment && !refigured ? tl(' (الرسوم المسجلة)') : ''}
                </p>
                <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-[13px]">
                  <dt className="text-slate-600 dark:text-slate-400">{tl('مبلغ القسط')}</dt>
                  <dd className="text-end">
                    <MoneyText value={base} />
                  </dd>
                  <dt className="text-slate-600 dark:text-slate-400">
                    {tl('رسوم الدفع')}
                    {refigured && fee.limit && <span className="ms-1 text-[11px]">({fee.limit === 'min' ? tl('الحد الأدنى') : tl('الحد الأقصى')}{tl('؛ المحسوب {0})', [fee.calculatedFee])}</span>}
                  </dt>
                  <dd className="text-end font-semibold">
                    <MoneyText value={fee.fee} />
                  </dd>
                  <dt className="text-slate-600 dark:text-slate-400">{tl('الإجمالي المخصوم من «{0}»', [wallet.name])}</dt>
                  <dd className="text-end font-semibold">
                    <MoneyText value={total} />
                  </dd>
                </dl>
                {feeCharged && <p className="mt-2 text-[11px] text-slate-500">{tl('تُسجل الرسوم مصروفاً منفصلاً تحت «رسوم التحويل»؛ القسط يُحتسب بمبلغه فقط.')}</p>}
                {payment && refigured && <p className="mt-1 text-[11px] text-amber-800 dark:text-amber-300">{tl('تغيير المحفظة أو اختيار الرسوم يعيد حساب الرسوم بإعدادات المحفظة الحالية.')}</p>}
              </div>
            )}
          </MoneyCurrency>
        )}
        <TextAreaField label={tl('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

/**
 * استلام الجمعية — record collecting the pot (or part of it) into a wallet.
 * The amount received is booked as income under «استلام جمعيات» (the server
 * does it with the collection, in one transaction). requestId is fixed for
 * the dialog, so a retried submit records nothing twice.
 */
export function PayoutFormModal({ association, onClose }: { association: AssociationListItem; onClose: () => void }) {
  const wallets = useMasterList('wallets');
  const { receivePayout } = useAssociationMutations();
  const [requestId] = useState(newRequestId);
  const todayDate = today();
  const { form, set, errors, submit } = useEntityForm({
    date: association.payoutDate && association.payoutDate <= todayDate ? association.payoutDate : todayDate,
    amount: association.remainingToReceive,
    walletId: String(association.defaultWalletId ?? ''),
    notes: '',
  });
  const busy = receivePayout.isPending;
  const prepare = (f: typeof form) => ({ ...f, walletId: f.walletId ? Number(f.walletId) : undefined, requestId });
  const onSubmit = submit(
    associationPayoutCreateSchema,
    (data) => receivePayout.mutateAsync({ id: association.id, body: data }),
    tl('تم تسجيل استلام الجمعية'),
    onClose,
    prepare,
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="sm"
      title={tl('استلام الجمعية — {0}', [association.name])}
      description={tl('يُسجل المبلغ المستلم فعلاً دخلاً تحت «استلام جمعيات» ويدخل المحفظة المختارة.')}
      footer={footer('payout-form', busy, onClose, tl('تسجيل الاستلام'))}
    >
      <form id="payout-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-50 px-3 py-2.5 text-xs dark:bg-slate-800/50">
          <div>
            <p className="text-slate-500">{tl('إجمالي الجمعية')}</p>
            <MoneyText value={association.totalAmount} className="text-sm font-bold" />
          </div>
          <div>
            <p className="text-slate-500">{tl('المتبقي للاستلام')}</p>
            <MoneyText value={association.remainingToReceive} className="text-sm font-bold" />
          </div>
        </div>
        <MoneyField label={tl('المبلغ المستلم')} required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} />
        <TextField label={tl('تاريخ الاستلام')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        <SelectField label={tl('المحفظة المستلم فيها')} required value={form.walletId} onChange={(e) => set('walletId', e.target.value)} error={errors.walletId}>
          <option value="">{tl('اختر المحفظة…')}</option>
          {selectableOptions(inCurrency(wallets.data)).map((o) => (
            <option key={o.id} value={o.id}>
              {optionLabel(o)}
            </option>
          ))}
        </SelectField>
        <TextAreaField label={tl('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

/**
 * Collect ONE turn (one share's pot, or half for a half share): what is left
 * of it, or part of it — the rest can be collected later. The amount received
 * is booked as income (server side, with the collection); requestId is fixed
 * for the dialog, so a retried submit records nothing twice.
 */
export function TurnCollectModal({ association, turn, onClose }: { association: AssociationListItem; turn: CollectionTurn; onClose: () => void }) {
  const wallets = useMasterList('wallets');
  const { collectTurn } = useAssociationMutations();
  const [requestId] = useState(newRequestId);
  const todayDate = today();
  const { form, set, errors, submit } = useEntityForm({
    date: turn.date <= todayDate ? turn.date : todayDate,
    amount: turn.remainingAmount,
    walletId: String(association.defaultWalletId ?? ''),
    notes: '',
  });
  const busy = collectTurn.isPending;
  const prepare = (f: typeof form) => ({ ...f, walletId: f.walletId ? Number(f.walletId) : undefined, requestId });
  const onSubmit = submit(
    associationTurnCollectSchema,
    (data) => collectTurn.mutateAsync({ id: association.id, turnId: turn.id, body: data }),
    tl('تم استلام {0}', [turn.label]),
    onClose,
    prepare,
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="sm"
      title={tl('استلام {0} — {1}', [turn.label, association.name])}
      description={tl('يُسجل المبلغ المستلم فعلاً دخلاً تحت «استلام جمعيات» ويدخل المحفظة المختارة. يمكنك استلام جزء الآن والباقي لاحقاً.')}
      footer={footer('turn-collect-form', busy, onClose, tl('تسجيل الاستلام'))}
    >
      <form id="turn-collect-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 px-3 py-2.5 text-xs dark:bg-slate-800/50">
          <div>
            <p className="text-slate-500">{tl('المتوقع')}</p>
            <MoneyText value={turn.amount} className="text-sm font-bold" />
          </div>
          <div>
            <p className="text-slate-500">{tl('المستلم')}</p>
            <MoneyText value={turn.receivedAmount} className="text-sm font-bold" />
          </div>
          <div>
            <p className="text-slate-500">{tl('المتبقي')}</p>
            <MoneyText value={turn.remainingAmount} className="text-sm font-bold" />
          </div>
        </div>
        <p className="text-xs text-slate-500">
          {tl('موعده')}: {turn.periodLabel} · {formatShortDate(turn.date)}
        </p>
        <MoneyField
          label={tl('المبلغ المستلم')}
          required
          value={form.amount}
          onChange={(e) => set('amount', e.target.value)}
          error={errors.amount}
          hint={tl('حتى {0}', [formatMoney(turn.remainingAmount)])}
        />
        <TextField label={tl('تاريخ الاستلام')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        <SelectField label={tl('المحفظة المستلم فيها')} required value={form.walletId} onChange={(e) => set('walletId', e.target.value)} error={errors.walletId}>
          <option value="">{tl('اختر المحفظة…')}</option>
          {selectableOptions(inCurrency(wallets.data)).map((o) => (
            <option key={o.id} value={o.id}>
              {optionLabel(o)}
            </option>
          ))}
        </SelectField>
        <TextAreaField label={tl('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

/**
 * التراجع عن دفعة: names the exact payment (date, amount, wallet, full or
 * partial), says what will happen to the wallet, the expense and the
 * installment, and asks for an optional reason. The payment stays in the
 * history, marked as reversed.
 */
export function ReversePaymentModal({
  association,
  installment,
  payment,
  onClose,
}: {
  association: AssociationListItem;
  installment: AssociationInstallmentItem;
  payment: AssociationPaymentItem;
  onClose: () => void;
}) {
  const { reversePayment } = useAssociationMutations();
  const { form, set, errors, submit } = useEntityForm({ reason: '' });
  const busy = reversePayment.isPending;
  // The installment once this payment no longer counts.
  // The wallet gets back what it paid: the amount and the fee charged with it.
  const refund = Money.of(payment.amount).plus(payment.feeAmount).toString();
  const paidAfter = Money.max(Money.of(installment.paidAmount).minus(payment.amount), Money.of(0));
  const remainingAfter = Money.of(installment.amount).minus(paidAfter);
  const onSubmit = submit(
    associationPaymentReverseSchema,
    (data) => reversePayment.mutateAsync({ id: association.id, paymentId: payment.id, body: data }),
    tl('تم التراجع عن الدفعة وعاد {0} إلى «{1}»', [formatMoney(refund), payment.walletName]),
    onClose,
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="sm"
      title={tl('التراجع عن الدفعة')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {tl('إلغاء')}
          </Button>
          <Button type="submit" form="reverse-payment-form" variant="danger" loading={busy}>
            {tl('التراجع عن الدفعة')}
          </Button>
        </>
      }
    >
      <form id="reverse-payment-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4 text-sm">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-xl bg-slate-50 px-3 py-2.5 dark:bg-slate-800/50">
          <dt className="text-slate-500">{tl('الجمعية')}</dt>
          <dd className="text-end font-semibold">{association.name}</dd>
          <dt className="text-slate-500">{tl('القسط')}</dt>
          <dd className="text-end">{associationPeriodName(association.frequency, payment.installmentNumber)}</dd>
          <dt className="text-slate-500">{tl('نوع الدفعة')}</dt>
          <dd className="text-end">{payment.kind === 'full' ? tl('قسط كامل') : tl('دفعة جزئية')}</dd>
          <dt className="text-slate-500">{tl('تاريخ الدفع')}</dt>
          <dd className="num text-end">{formatDate(payment.date)}</dd>
          <dt className="text-slate-500">{tl('المحفظة')}</dt>
          <dd className="text-end">{orDash(payment.walletName)}</dd>
          <dt className="text-slate-500">{tl('المبلغ')}</dt>
          <dd className="text-end">
            <MoneyText value={payment.amount} className="font-bold" />
          </dd>
        </dl>
        <ul className="flex list-disc flex-col gap-1 ps-5 text-slate-600 dark:text-slate-300">
          <li>
            {tl('يعود')}{' '}<MoneyText value={refund} className="font-semibold" />{' '}{tl('إلى «{0}».', [payment.walletName])}
            {Money.of(payment.feeAmount).isPositive() && <> {tl('(شاملاً رسوم الدفع {0})', [formatMoney(payment.feeAmount)])}</>}
          </li>
          <li>{tl('يُلغى المصروف المرتبط بها تحت «جمعيات» فلا يُحتسب في المصروفات والتقارير.')}</li>
          <li>
            {paidAfter.isPositive() ? (
              <>
                {tl('يصبح القسط مدفوعاً جزئياً: المدفوع')}{' '}<MoneyText value={paidAfter.toString()} />{' '}{tl('والمتبقي')}{' '}<MoneyText value={remainingAfter.toString()} />.
              </>
            ) : (
              <>
                {tl('يعود القسط غير مدفوع والمتبقي')}{' '}<MoneyText value={remainingAfter.toString()} />.
              </>
            )}
          </li>
          <li>{tl('تبقى الدفعة في السجل موسومة «تم التراجع»، ولا تتأثر الدفعات الأخرى.')}</li>
        </ul>
        <TextAreaField
          label={tl('سبب التراجع (اختياري)')}
          value={form.reason}
          maxLength={300}
          onChange={(e) => set('reason', e.target.value)}
          error={errors.reason}
        />
      </form>
    </Modal>
  );
}
