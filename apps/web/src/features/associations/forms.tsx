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
  collectionTurnWeights,
  associationPaymentCreateSchema,
  associationPaymentReverseSchema,
  associationTotal,
  associationPaymentUpdateSchema,
  associationPayoutCreateSchema,
  associationTurnCollectSchema,
  type CollectionTurn,
  associationUpdateSchema,
  isValidIsoDate,
  periodStartDate,
  resolveAssociationAmounts,
  today,
} from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { FieldShell, MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { segment, segmented } from '../../components/ui/Filters';
import { Modal } from '../../components/ui/Modal';
import { cn } from '../../lib/cn';
import { formatDate, formatShortDate } from '../../lib/format';
import { useMasterList } from '../settings/hooks';
import { optionLabel, selectableOptions } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { useAssociationMutations } from './hooks';

const footer = (formId: string, busy: boolean, onClose: () => void, label: string) => (
  <>
    <Button variant="secondary" onClick={onClose} disabled={busy}>
      إلغاء
    </Button>
    <Button type="submit" form={formId} loading={busy}>
      {label}
    </Button>
  </>
);

const int = (v: string) => (v.trim() === '' ? undefined : Number(v));

/** «نظام الجمعية»: monthly / every two weeks / weekly. */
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
    <FieldShell label="نظام الجمعية" required error={error} hint={hint}>
      {(id, describedBy) => (
        <div id={id} role="radiogroup" aria-describedby={describedBy} className={cn(segmented, 'grid grid-cols-3')}>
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
  schedule: { startDate: string; installmentsCount: number; frequency: AssociationFrequency } | null;
  disabled?: boolean;
  error?: string;
}) {
  const many = weights.length > 1;
  return (
    <fieldset className="flex flex-col gap-2 rounded-xl border border-slate-200/80 p-3 dark:border-slate-700/80">
      <legend className="px-1 text-[13px] font-semibold text-slate-700 dark:text-slate-300">{many ? 'أدوار الاستلام' : 'دور الاستلام'}</legend>
      <p className="text-xs leading-5 text-slate-500">
        {disabled
          ? 'لا تتغير بعد تسجيل استلام من الجمعية.'
          : many
            ? `لكل حصة دور استلام مستقل في فترة مختلفة (${weights.length} أدوار). اختياري حتى تعرفها.`
            : 'الفترة التي تستلم فيها (اختياري حتى تعرفها).'}
      </p>
      {schedule ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {weights.map((w, i) => (
            <SelectField
              key={i}
              label={`دور ${associationShareName(i + 1, w)}`}
              value={values[i] ?? ''}
              disabled={disabled}
              onChange={(e) => onChange(weights.map((_, j) => (j === i ? e.target.value : (values[j] ?? ''))))}
            >
              <option value="">اختر الفترة…</option>
              {Array.from({ length: schedule.installmentsCount }, (_, k) => k + 1).map((p) => (
                <option key={p} value={p} disabled={values.some((v, j) => j !== i && v === String(p))}>
                  {associationPeriodName(schedule.frequency, p)} · {formatShortDate(periodStartDate(schedule, p))}
                </option>
              ))}
            </SelectField>
          ))}
        </div>
      ) : (
        <p className="text-xs text-slate-400">أدخل تاريخ البداية وعدد الفترات أولاً.</p>
      )}
      {error && (
        <p role="alert" className="text-xs leading-5 text-rose-600 dark:text-rose-400">
          {error}
        </p>
      )}
    </fieldset>
  );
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
    installmentsCount: association ? String(association.installmentsCount) : '',
    shareAmount: association?.shareAmount ?? '',
    shares: association?.shares ?? '1',
    collectionTurns: association?.turns.map((t) => String(t.periodNumber)) ?? ([] as string[]),
    currentInstallment: association ? String(association.currentInstallment) : '0',
    defaultWalletId: association?.defaultWalletId ? String(association.defaultWalletId) : '',
    notes: association?.notes ?? '',
  });
  const busy = create.isPending || update.isPending;
  const locked = !!association && association.recordedPaymentsCount > 0;
  const turnsLocked = !!association && Money.of(association.receivedAmount).isPositive();
  let weights: string[] = [];
  try {
    weights = collectionTurnWeights(form.shares.trim());
  } catch {
    weights = association ? collectionTurnWeights(association.shares) : ['1'];
  }
  const prepare = (f: typeof form) => ({
    name: f.name,
    startDate: f.startDate,
    frequency: f.frequency,
    installmentsCount: int(f.installmentsCount),
    shareAmount: f.shareAmount,
    shares: f.shares.trim(),
    // Chosen turns in share order; none chosen = not decided yet. A partial choice is reported by validation.
    collectionTurns: f.collectionTurns.slice(0, weights.length).filter((v) => v !== '').map(Number),
    currentInstallment: int(f.currentInstallment) ?? 0,
    defaultWalletId: f.defaultWalletId ? Number(f.defaultWalletId) : null,
    notes: f.notes,
  });
  const onSubmit = association
    ? submit(associationUpdateSchema, (data) => update.mutateAsync({ id: association.id, patch: data }), 'تم حفظ الجمعية', onClose, prepare)
    : submit(associationCreateSchema, (data) => create.mutateAsync(data), 'تمت إضافة الجمعية', onClose, prepare);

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
  const terms = amounts && countOk && dateOk ? { installmentAmount: amounts.installmentAmount, installmentsCount: count, startDate: form.startDate, frequency: form.frequency } : null;
  const schedule = countOk && dateOk ? { startDate: form.startDate, installmentsCount: count, frequency: form.frequency } : null;
  const chosen = weights.map((w, i) => ({ w, period: int(form.collectionTurns[i] ?? '') }));

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={association ? 'تعديل الجمعية' : 'جمعية جديدة'}
      description="كل قسط تدفعه من التطبيق يُسجل مصروفاً تحت تصنيف «جمعيات» ويقلل رصيد المحفظة."
      footer={footer('association-form', busy, onClose, association ? 'حفظ التعديلات' : 'إضافة')}
    >
      <form id="association-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <TextField label="اسم الجمعية" required maxLength={80} value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name} />
        <TextField label="تاريخ البداية" required type="date" value={form.startDate} onChange={(e) => set('startDate', e.target.value)} error={errors.startDate} />
        <FrequencyField
          value={form.frequency}
          onChange={(f) => set('frequency', f)}
          disabled={locked}
          error={errors.frequency}
          hint={locked ? 'لا يتغير بعد تسجيل أقساط مدفوعة' : 'قسط واحد في كل فترة'}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label="عدد الفترات"
            required
            type="number"
            min={2}
            max={120}
            inputMode="numeric"
            value={form.installmentsCount}
            onChange={(e) => set('installmentsCount', e.target.value)}
            error={errors.installmentsCount}
            hint={countOk ? `${count} ${form.frequency === 'monthly' ? 'شهر' : form.frequency === 'weekly' ? 'أسبوع' : 'فترة (أسبوعان لكل فترة)'}` : undefined}
          />
          <MoneyField
            label={`قيمة الفرد لكل ${form.frequency === 'monthly' ? 'شهر' : form.frequency === 'weekly' ? 'أسبوع' : 'فترة'}`}
            required
            value={form.shareAmount}
            onChange={(e) => set('shareAmount', e.target.value)}
            error={errors.shareAmount ?? errors.installmentAmount}
            disabled={locked}
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label="عدد الحصص الخاصة بي"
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
            hint={locked || turnsLocked ? 'لا يتغير بعد تسجيل أقساط أو استلام' : 'بالحصة أو نصف الحصة: 1، 2، 1.5 (حصة ونصف)'}
          />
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
            <PreviewRow label="الدورية">{ASSOCIATION_FREQUENCY_LABELS[form.frequency]}</PreviewRow>
            <PreviewRow label="عدد الفترات">
              <span className="num">{terms.installmentsCount}</span>
            </PreviewRow>
            <PreviewRow label="قيمة الفرد">
              <MoneyText value={amounts.shareAmount} />
            </PreviewRow>
            <PreviewRow label="عدد الحصص">
              <span className="num">{amounts.shares}</span>
            </PreviewRow>
            <PreviewRow label="القسط لكل فترة" strong>
              <MoneyText value={amounts.installmentAmount} />
            </PreviewRow>
            <PreviewRow label="إجمالي الحصص في الجمعية">
              <span className="num">{terms.installmentsCount}</span> (حصة لكل فترة)
            </PreviewRow>
            <PreviewRow label="مبلغ الاستلام لكل دور">
              <MoneyText value={associationPoolPerPeriod(amounts.shareAmount, terms.installmentsCount)} />
            </PreviewRow>
            <PreviewRow label="عدد أدوار الاستلام">
              <span className="num">{weights.length}</span>
            </PreviewRow>
            {chosen.map(({ w, period }, i) => (
              <PreviewRow key={i} label={`دور ${associationShareName(i + 1, w)}`}>
                {period ? `${associationPeriodName(form.frequency, period)} · ${formatShortDate(periodStartDate(terms, period))} · ` : 'لم يُحدد · '}
                <MoneyText value={collectionTurnAmount(amounts.shareAmount, terms.installmentsCount, w)} />
              </PreviewRow>
            ))}
            <PreviewRow label="إجمالي المتوقع استلامه" strong>
              <MoneyText value={associationTotal(terms)} />
            </PreviewRow>
            <PreviewRow label="تاريخ البداية">{formatDate(form.startDate)}</PreviewRow>
            <PreviewRow label={`تاريخ النهاية (آخر ${noun === 'الشهر' ? 'شهر' : noun === 'الأسبوع' ? 'أسبوع' : 'فترة'})`}>
              {formatDate(associationEndDate(form.startDate, terms.installmentsCount, form.frequency))}
            </PreviewRow>
            {current > 0 && current <= terms.installmentsCount && (
              <PreviewRow label="المدفوع حتى الآن">
                <MoneyText value={associationPaid(terms, current)} />
              </PreviewRow>
            )}
          </dl>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label="أقساط مدفوعة قبل التسجيل"
            type="number"
            min={0}
            inputMode="numeric"
            value={form.currentInstallment}
            onChange={(e) => set('currentInstallment', e.target.value)}
            error={errors.currentInstallment}
            hint={association ? `لا يقل عن الأقساط المسجلة (${association.currentInstallment - association.priorPaidCount})` : 'عدد الفترات التي دفعت قسطها قبل التسجيل في التطبيق'}
          />
          <SelectField label="المحفظة المعتادة للدفع" value={form.defaultWalletId} onChange={(e) => set('defaultWalletId', e.target.value)} error={errors.defaultWalletId}>
            <option value="">بدون</option>
            {selectableOptions(wallets.data, association?.defaultWalletId ?? undefined).map((o) => (
              <option key={o.id} value={o.id}>
                {optionLabel(o)}
              </option>
            ))}
          </SelectField>
        </div>
        <TextAreaField label="ملاحظات" value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

/** Pay the next installment, or edit a recorded one (date / wallet / notes). */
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
  const { pay, updatePayment } = useAssociationMutations();
  const next = association.nextInstallment;
  const todayDate = today();
  // What is left of the next installment (all of it unless part was paid already); the default amount.
  const left = next?.remainingAmount ?? association.installmentAmount;
  const { form, set, errors, submit } = useEntityForm({
    date: payment?.date ?? (todayDate < association.startDate ? association.startDate : todayDate),
    walletId: String(payment?.walletId ?? association.defaultWalletId ?? ''),
    amount: payment ? '' : left,
    notes: payment?.notes ?? '',
  });
  const busy = pay.isPending || updatePayment.isPending;
  const prepare = ({ amount, ...f }: typeof form) => ({ ...f, ...(payment ? {} : { amount }), walletId: f.walletId ? Number(f.walletId) : undefined });
  // Live: what will be left of the installment after this payment.
  let after: Money | null = null;
  try {
    after = !payment && form.amount.trim() ? Money.of(left).minus(Money.of(form.amount.trim())) : null;
  } catch {
    after = null;
  }
  const onSubmit = payment
    ? submit(
        associationPaymentUpdateSchema,
        (data) => updatePayment.mutateAsync({ id: association.id, paymentId: payment.id, patch: data }),
        'تم حفظ القسط',
        onClose,
        prepare,
      )
    : submit(
        associationPaymentCreateSchema,
        (data) => pay.mutateAsync({ id: association.id, body: data }),
        after !== null && after.isPositive() ? 'تم تسجيل الدفعة كمصروف — القسط مدفوع جزئياً' : 'تم تسجيل القسط كمصروف',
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
      title={payment ? `تعديل دفعة القسط ${number}` : `دفع القسط ${number} — ${association.name}`}
      footer={footer('payment-form', busy, onClose, payment ? 'حفظ' : 'دفع')}
    >
      <form id="payment-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {payment ? (
          <div className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2.5 text-sm dark:bg-slate-800/50">
            <span className="text-slate-500">مبلغ الدفعة</span>
            <MoneyText value={payment.amount} className="font-bold" />
          </div>
        ) : (
          <div className="rounded-xl bg-slate-50 px-3 py-2.5 text-sm dark:bg-slate-800/50">
            <div className="grid grid-cols-3 gap-2 text-center text-xs">
              <div>
                <p className="text-slate-500">قيمة القسط</p>
                <MoneyText value={association.installmentAmount} className="text-sm font-bold" />
              </div>
              <div>
                <p className="text-slate-500">المدفوع منه</p>
                <MoneyText value={next?.paidAmount ?? '0.00'} className="text-sm font-bold" />
              </div>
              <div>
                <p className="text-slate-500">المتبقي منه</p>
                <MoneyText value={left} className="text-sm font-bold text-slate-900 dark:text-white" />
              </div>
            </div>
            {next && (
              <p className="mt-2 text-xs text-slate-500">
                {associationPeriodName(association.frequency, next.number)} · موعده {formatDate(next.dueDate)} · يُسجل مصروفاً تحت «جمعيات» بالمبلغ المدفوع فقط
              </p>
            )}
          </div>
        )}
        {!payment && (
          <MoneyField
            label="مبلغ الدفعة"
            required
            value={form.amount}
            onChange={(e) => set('amount', e.target.value)}
            error={errors.amount}
            hint={
              after === null
                ? 'ادفع القسط كاملاً أو جزءاً منه، وأكمل الباقي لاحقاً'
                : after.isNegative()
                  ? `أكبر من المتبقي من القسط (${formatMoney(left)})`
                  : after.isPositive()
                    ? `دفعة جزئية — يتبقى ${formatMoney(after.toString())} من القسط بعدها`
                    : 'يكتمل القسط بهذه الدفعة'
            }
          />
        )}
        <TextField label="تاريخ الدفع" type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        <SelectField label="المحفظة المدفوع منها" required value={form.walletId} onChange={(e) => set('walletId', e.target.value)} error={errors.walletId}>
          <option value="">اختر المحفظة…</option>
          {selectableOptions(wallets.data, payment?.walletId).map((o) => (
            <option key={o.id} value={o.id}>
              {optionLabel(o)}
            </option>
          ))}
        </SelectField>
        <TextAreaField label="ملاحظات" value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

/**
 * استلام الجمعية — record collecting the pot (or part of it) into a wallet.
 * The installments were already counted as expenses, so this is not income:
 * the wallet rises, monthly income does not.
 */
export function PayoutFormModal({ association, onClose }: { association: AssociationListItem; onClose: () => void }) {
  const wallets = useMasterList('wallets');
  const { receivePayout } = useAssociationMutations();
  const todayDate = today();
  const { form, set, errors, submit } = useEntityForm({
    date: association.payoutDate && association.payoutDate <= todayDate ? association.payoutDate : todayDate,
    amount: association.remainingToReceive,
    walletId: String(association.defaultWalletId ?? ''),
    notes: '',
  });
  const busy = receivePayout.isPending;
  const prepare = (f: typeof form) => ({ ...f, walletId: f.walletId ? Number(f.walletId) : undefined });
  const onSubmit = submit(
    associationPayoutCreateSchema,
    (data) => receivePayout.mutateAsync({ id: association.id, body: data }),
    'تم تسجيل استلام الجمعية',
    onClose,
    prepare,
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="sm"
      title={`استلام الجمعية — ${association.name}`}
      description="يدخل المبلغ المحفظة كاسترداد لأقساطك، ولا يُحتسب دخلاً."
      footer={footer('payout-form', busy, onClose, 'تسجيل الاستلام')}
    >
      <form id="payout-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-50 px-3 py-2.5 text-xs dark:bg-slate-800/50">
          <div>
            <p className="text-slate-500">إجمالي الجمعية</p>
            <MoneyText value={association.totalAmount} className="text-sm font-bold" />
          </div>
          <div>
            <p className="text-slate-500">المتبقي للاستلام</p>
            <MoneyText value={association.remainingToReceive} className="text-sm font-bold" />
          </div>
        </div>
        <MoneyField label="المبلغ المستلم" required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} />
        <TextField label="تاريخ الاستلام" type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        <SelectField label="المحفظة المستلم فيها" required value={form.walletId} onChange={(e) => set('walletId', e.target.value)} error={errors.walletId}>
          <option value="">اختر المحفظة…</option>
          {selectableOptions(wallets.data).map((o) => (
            <option key={o.id} value={o.id}>
              {optionLabel(o)}
            </option>
          ))}
        </SelectField>
        <TextAreaField label="ملاحظات" value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

/** Collect ONE turn: its amount is fixed (one share's pot, or half for a half share). */
export function TurnCollectModal({ association, turn, onClose }: { association: AssociationListItem; turn: CollectionTurn; onClose: () => void }) {
  const wallets = useMasterList('wallets');
  const { collectTurn } = useAssociationMutations();
  const todayDate = today();
  const { form, set, errors, submit } = useEntityForm({
    date: turn.date <= todayDate ? turn.date : todayDate,
    walletId: String(association.defaultWalletId ?? ''),
    notes: '',
  });
  const busy = collectTurn.isPending;
  const prepare = (f: typeof form) => ({ ...f, walletId: f.walletId ? Number(f.walletId) : undefined });
  const onSubmit = submit(
    associationTurnCollectSchema,
    (data) => collectTurn.mutateAsync({ id: association.id, turnId: turn.id, body: data }),
    `تم استلام ${turn.label}`,
    onClose,
    prepare,
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="sm"
      title={`استلام ${turn.label} — ${association.name}`}
      description="يدخل المبلغ المحفظة كاسترداد لأقساطك، ولا يُحتسب دخلاً."
      footer={footer('turn-collect-form', busy, onClose, 'تسجيل الاستلام')}
    >
      <form id="turn-collect-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-50 px-3 py-2.5 text-xs dark:bg-slate-800/50">
          <div>
            <p className="text-slate-500">مبلغ هذا الدور</p>
            <MoneyText value={turn.remainingAmount} className="text-sm font-bold" />
          </div>
          <div>
            <p className="text-slate-500">موعده</p>
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
              {turn.periodLabel} · {formatShortDate(turn.date)}
            </p>
          </div>
        </div>
        <TextField label="تاريخ الاستلام" type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        <SelectField label="المحفظة المستلم فيها" required value={form.walletId} onChange={(e) => set('walletId', e.target.value)} error={errors.walletId}>
          <option value="">اختر المحفظة…</option>
          {selectableOptions(wallets.data).map((o) => (
            <option key={o.id} value={o.id}>
              {optionLabel(o)}
            </option>
          ))}
        </SelectField>
        <TextAreaField label="ملاحظات" value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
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
  const paidAfter = Money.max(Money.of(installment.paidAmount).minus(payment.amount), Money.of(0));
  const remainingAfter = Money.of(installment.amount).minus(paidAfter);
  const onSubmit = submit(
    associationPaymentReverseSchema,
    (data) => reversePayment.mutateAsync({ id: association.id, paymentId: payment.id, body: data }),
    `تم التراجع عن الدفعة وعاد ${formatMoney(payment.amount)} إلى «${payment.walletName}»`,
    onClose,
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="sm"
      title="التراجع عن الدفعة"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            إلغاء
          </Button>
          <Button type="submit" form="reverse-payment-form" variant="danger" loading={busy}>
            التراجع عن الدفعة
          </Button>
        </>
      }
    >
      <form id="reverse-payment-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4 text-sm">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-xl bg-slate-50 px-3 py-2.5 dark:bg-slate-800/50">
          <dt className="text-slate-500">الجمعية</dt>
          <dd className="text-end font-semibold">{association.name}</dd>
          <dt className="text-slate-500">القسط</dt>
          <dd className="text-end">{associationPeriodName(association.frequency, payment.installmentNumber)}</dd>
          <dt className="text-slate-500">نوع الدفعة</dt>
          <dd className="text-end">{payment.kind === 'full' ? 'قسط كامل' : 'دفعة جزئية'}</dd>
          <dt className="text-slate-500">تاريخ الدفع</dt>
          <dd className="num text-end">{formatDate(payment.date)}</dd>
          <dt className="text-slate-500">المحفظة</dt>
          <dd className="text-end">{payment.walletName}</dd>
          <dt className="text-slate-500">المبلغ</dt>
          <dd className="text-end">
            <MoneyText value={payment.amount} className="font-bold" />
          </dd>
        </dl>
        <ul className="flex list-disc flex-col gap-1 ps-5 text-slate-600 dark:text-slate-300">
          <li>
            يعود <MoneyText value={payment.amount} className="font-semibold" /> إلى «{payment.walletName}».
          </li>
          <li>يُلغى المصروف المرتبط بها تحت «جمعيات» فلا يُحتسب في المصروفات والتقارير.</li>
          <li>
            {paidAfter.isPositive() ? (
              <>
                يصبح القسط مدفوعاً جزئياً: المدفوع <MoneyText value={paidAfter.toString()} /> والمتبقي <MoneyText value={remainingAfter.toString()} />.
              </>
            ) : (
              <>
                يعود القسط غير مدفوع والمتبقي <MoneyText value={remainingAfter.toString()} />.
              </>
            )}
          </li>
          <li>تبقى الدفعة في السجل موسومة «تم التراجع»، ولا تتأثر الدفعات الأخرى.</li>
        </ul>
        <TextAreaField
          label="سبب التراجع (اختياري)"
          value={form.reason}
          maxLength={300}
          onChange={(e) => set('reason', e.target.value)}
          error={errors.reason}
        />
      </form>
    </Modal>
  );
}
