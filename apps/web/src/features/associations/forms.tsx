import {
  ASSOCIATION_FREQUENCIES,
  ASSOCIATION_FREQUENCY_LABELS,
  ASSOCIATION_PERIOD_NOUNS,
  type AssociationFrequency,
  type AssociationListItem,
  type AssociationPaymentItem,
  Money,
  associationCreateSchema,
  associationEndDate,
  associationPaid,
  associationPeriodName,
  associationPaymentCreateSchema,
  associationTotal,
  associationPaymentUpdateSchema,
  associationPayoutCreateSchema,
  associationUpdateSchema,
  isValidIsoDate,
  periodStartDate,
  resolveAssociationAmounts,
  today,
} from '@pfm/shared';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { FieldShell, MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { segment, segmented } from '../../components/ui/Filters';
import { Modal } from '../../components/ui/Modal';
import { cn } from '../../lib/cn';
import { formatDate } from '../../lib/format';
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
    myTurnNumber: association?.myTurnNumber ? String(association.myTurnNumber) : '',
    currentInstallment: association ? String(association.currentInstallment) : '0',
    defaultWalletId: association?.defaultWalletId ? String(association.defaultWalletId) : '',
    notes: association?.notes ?? '',
  });
  const busy = create.isPending || update.isPending;
  const locked = !!association && association.recordedPaymentsCount > 0;
  const prepare = (f: typeof form) => ({
    name: f.name,
    startDate: f.startDate,
    frequency: f.frequency,
    installmentsCount: int(f.installmentsCount),
    shareAmount: f.shareAmount,
    shares: f.shares.trim(),
    myTurnNumber: int(f.myTurnNumber) ?? null,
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
  const turn = int(form.myTurnNumber);
  const current = int(form.currentInstallment) ?? 0;
  const countOk = count !== undefined && Number.isInteger(count) && count >= 2 && count <= 120;
  const dateOk = isValidIsoDate(form.startDate);
  let amounts: ReturnType<typeof resolveAssociationAmounts> | null = null;
  try {
    const shares = form.shares.trim();
    if (Money.isValid(form.shareAmount) && Money.of(form.shareAmount).isPositive() && /^\d{1,3}(\.\d{1,2})?$/.test(shares) && Number(shares) > 0) {
      amounts = resolveAssociationAmounts({ shares, shareAmount: form.shareAmount });
    }
  } catch {
    amounts = null;
  }
  const terms = amounts && countOk && dateOk ? { installmentAmount: amounts.installmentAmount, installmentsCount: count, startDate: form.startDate, frequency: form.frequency } : null;
  const turnOk = turn !== undefined && Number.isInteger(turn) && turn >= 1 && countOk && turn <= count;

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
            label="عدد الأفراد / الحصص الخاصة بي"
            required
            inputMode="decimal"
            value={form.shares}
            onChange={(e) => set('shares', e.target.value)}
            error={errors.shares}
            disabled={locked}
            hint={locked ? 'لا يتغير بعد تسجيل أقساط مدفوعة' : 'مثل 1 أو 1.5 (فرد ونصف) أو 0.5'}
          />
          <TextField
            label="دور الاستلام"
            type="number"
            min={1}
            max={countOk ? count : undefined}
            inputMode="numeric"
            value={form.myTurnNumber}
            onChange={(e) => set('myTurnNumber', e.target.value)}
            error={errors.myTurnNumber}
            hint={turnOk ? `تستلم في ${associationPeriodName(form.frequency, turn)}` : 'رقم الفترة التي تستلم فيها (اختياري)'}
          />
        </div>

        {terms && amounts && (
          <dl aria-live="polite" className="grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-xl bg-slate-50 p-3.5 text-[13px] dark:bg-slate-800/50">
            <PreviewRow label="الدورية">{ASSOCIATION_FREQUENCY_LABELS[form.frequency]}</PreviewRow>
            <PreviewRow label="عدد الفترات">
              <span className="num">{terms.installmentsCount}</span>
            </PreviewRow>
            <PreviewRow label="قيمة الفرد">
              <MoneyText value={amounts.shareAmount} />
            </PreviewRow>
            <PreviewRow label="عدد الأفراد">
              <span className="num">{amounts.shares}</span>
            </PreviewRow>
            <PreviewRow label="القسط لكل فترة" strong>
              <MoneyText value={amounts.installmentAmount} />
            </PreviewRow>
            <PreviewRow label="دور الاستلام">{turnOk ? `${associationPeriodName(form.frequency, turn)} · ${formatDate(periodStartDate(terms, turn))}` : '—'}</PreviewRow>
            <PreviewRow label="مبلغ الاستلام المتوقع" strong>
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
            hint={association ? `لا يقل عن الأقساط المسجلة (${association.recordedPaymentsCount})` : 'عدد الفترات التي دفعت قسطها قبل التسجيل في التطبيق'}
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
  const { form, set, errors, submit } = useEntityForm({
    date: payment?.date ?? (todayDate < association.startDate ? association.startDate : todayDate),
    walletId: String(payment?.walletId ?? association.defaultWalletId ?? ''),
    notes: payment?.notes ?? '',
  });
  const busy = pay.isPending || updatePayment.isPending;
  const prepare = (f: typeof form) => ({ ...f, walletId: f.walletId ? Number(f.walletId) : undefined });
  const onSubmit = payment
    ? submit(
        associationPaymentUpdateSchema,
        (data) => updatePayment.mutateAsync({ id: association.id, paymentId: payment.id, patch: data }),
        'تم حفظ القسط',
        onClose,
        prepare,
      )
    : submit(associationPaymentCreateSchema, (data) => pay.mutateAsync({ id: association.id, body: data }), 'تم تسجيل القسط كمصروف', onClose, prepare);

  const number = payment?.installmentNumber ?? next?.number;
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="sm"
      title={payment ? `تعديل القسط ${number}` : `دفع القسط ${number} — ${association.name}`}
      footer={footer('payment-form', busy, onClose, payment ? 'حفظ' : 'دفع')}
    >
      <form id="payment-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="rounded-xl bg-slate-50 px-3 py-2.5 text-sm dark:bg-slate-800/50">
          <div className="flex items-center justify-between">
            <span className="text-slate-500">المبلغ</span>
            <MoneyText value={association.installmentAmount} className="font-bold" />
          </div>
          {!payment && next && (
            <p className="mt-1 text-xs text-slate-500">
              {associationPeriodName(association.frequency, next.number)} · موعده {formatDate(next.dueDate)} · يُسجل مصروفاً تحت «جمعيات»
            </p>
          )}
        </div>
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
