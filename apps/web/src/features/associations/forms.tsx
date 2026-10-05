import {
  type AssociationListItem,
  type AssociationPaymentItem,
  Money,
  associationCreateSchema,
  associationEndDate,
  associationPaid,
  associationPaymentCreateSchema,
  associationTotal,
  associationPaymentUpdateSchema,
  associationPayoutCreateSchema,
  associationUpdateSchema,
  isValidIsoDate,
  today,
} from '@pfm/shared';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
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

export function AssociationFormModal({ association, onClose }: { association?: AssociationListItem; onClose: () => void }) {
  const wallets = useMasterList('wallets');
  const { create, update } = useAssociationMutations();
  const { form, set, errors, submit } = useEntityForm({
    name: association?.name ?? '',
    installmentAmount: association?.installmentAmount ?? '',
    installmentsCount: association ? String(association.installmentsCount) : '',
    currentInstallment: association ? String(association.currentInstallment) : '0',
    startDate: association?.startDate ?? today(),
    myTurnNumber: association?.myTurnNumber ? String(association.myTurnNumber) : '',
    defaultWalletId: association?.defaultWalletId ? String(association.defaultWalletId) : '',
    notes: association?.notes ?? '',
  });
  const busy = create.isPending || update.isPending;
  const prepare = (f: typeof form) => ({
    name: f.name,
    installmentAmount: f.installmentAmount,
    installmentsCount: int(f.installmentsCount),
    currentInstallment: int(f.currentInstallment) ?? 0,
    startDate: f.startDate,
    myTurnNumber: int(f.myTurnNumber) ?? null,
    defaultWalletId: f.defaultWalletId ? Number(f.defaultWalletId) : null,
    notes: f.notes,
  });
  const onSubmit = association
    ? submit(associationUpdateSchema, (data) => update.mutateAsync({ id: association.id, patch: data }), 'تم حفظ الجمعية', onClose, prepare)
    : submit(associationCreateSchema, (data) => create.mutateAsync(data), 'تمت إضافة الجمعية', onClose, prepare);

  // Live preview of the derived figures (the server computes the same with the engine).
  const count = int(form.installmentsCount);
  const current = int(form.currentInstallment) ?? 0;
  const amountOk = Money.isValid(form.installmentAmount) && Money.of(form.installmentAmount).isPositive();
  const terms = { installmentAmount: form.installmentAmount, installmentsCount: count ?? 0, startDate: form.startDate };
  const preview =
    amountOk && count && count >= 2 && count <= 120 && isValidIsoDate(form.startDate) && current <= count
      ? {
          total: associationTotal(terms),
          paid: associationPaid(terms, current),
          end: associationEndDate(form.startDate, count),
        }
      : null;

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
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField
            label="القسط الشهري"
            required
            value={form.installmentAmount}
            onChange={(e) => set('installmentAmount', e.target.value)}
            error={errors.installmentAmount}
            disabled={!!association && association.recordedPaymentsCount > 0}
            hint={association && association.recordedPaymentsCount > 0 ? 'لا يتغير بعد تسجيل أقساط مدفوعة' : undefined}
          />
          <TextField
            label="عدد الأقساط"
            required
            type="number"
            min={2}
            max={120}
            inputMode="numeric"
            value={form.installmentsCount}
            onChange={(e) => set('installmentsCount', e.target.value)}
            error={errors.installmentsCount}
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label="تاريخ البداية" required type="date" value={form.startDate} onChange={(e) => set('startDate', e.target.value)} error={errors.startDate} />
          <TextField
            label="رقم القسط الحالي"
            type="number"
            min={0}
            inputMode="numeric"
            value={form.currentInstallment}
            onChange={(e) => set('currentInstallment', e.target.value)}
            error={errors.currentInstallment}
            hint={association ? `لا يقل عن الأقساط المسجلة (${association.recordedPaymentsCount})` : 'الأقساط المدفوعة قبل التسجيل في التطبيق'}
          />
        </div>

        {preview && (
          <dl className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-3 text-center text-xs dark:bg-slate-800/50">
            <div>
              <dt className="text-slate-500">الإجمالي</dt>
              <dd>
                <MoneyText value={preview.total} className="text-sm font-semibold" />
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">المدفوع</dt>
              <dd>
                <MoneyText value={preview.paid} className="text-sm font-semibold" />
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">تاريخ النهاية</dt>
              <dd className="text-sm font-semibold">{formatDate(preview.end)}</dd>
            </div>
          </dl>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label="دورك في القبض"
            type="number"
            min={1}
            inputMode="numeric"
            value={form.myTurnNumber}
            onChange={(e) => set('myTurnNumber', e.target.value)}
            error={errors.myTurnNumber}
            hint="اختياري"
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
          {!payment && next && <p className="mt-1 text-xs text-slate-500">موعد القسط: {formatDate(next.dueDate)} · يُسجل مصروفاً تحت «جمعيات»</p>}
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
