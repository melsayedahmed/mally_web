import {
  WALLET_TYPES,
  WALLET_TYPE_LABELS,
  type WalletListItem,
  type WalletType,
  today,
  walletCreateSchema,
  walletUpdateSchema,
} from '@pfm/shared';
import { Button } from '../../components/ui/Button';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { TransferFeeSection, transferFeeForm, transferFeePayload } from '../wallets/TransferFeeSection';
import { ColorPicker } from './ColorPicker';
import { useMasterMutations } from './hooks';
import { useEntityForm } from './useEntityForm';

export function WalletFormModal({ wallet, onClose }: { wallet?: WalletListItem; onClose: () => void }) {
  const { create, update } = useMasterMutations('wallets');
  const { form, set, errors, submit } = useEntityForm({
    name: wallet?.name ?? '',
    type: (wallet?.type ?? 'cash') as WalletType,
    openingBalance: wallet?.openingBalance ?? '0',
    openingDate: wallet?.openingDate ?? today(),
    color: wallet?.color ?? '#0f766e',
    notes: wallet?.notes ?? '',
    isSavings: wallet?.isSavings ?? false,
    ...transferFeeForm(wallet),
  });
  const busy = create.isPending || update.isPending;

  const prepare = (f: typeof form) => ({ ...f, ...transferFeePayload(f) });
  const onSubmit = wallet
    ? submit(walletUpdateSchema, (data) => update.mutateAsync({ id: wallet.id, patch: data }), 'تم حفظ المحفظة', onClose, prepare)
    : submit(walletCreateSchema, (data) => create.mutateAsync(data), `تمت إضافة محفظة "${form.name.trim()}"`, onClose, prepare);

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={wallet ? 'تعديل المحفظة' : 'محفظة جديدة'}
      description="الرصيد الحالي يُحسب تلقائياً من الرصيد الافتتاحي وكل العمليات المسجلة. تغيير الاسم لا يغيّر أي عملية سابقة."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            إلغاء
          </Button>
          <Button type="submit" form="wallet-form" loading={busy}>
            {wallet ? 'حفظ التعديلات' : 'إضافة المحفظة'}
          </Button>
        </>
      }
    >
      <form id="wallet-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <TextField
          label="اسم المحفظة"
          required
          maxLength={60}
          value={form.name}
          onChange={(e) => set('name', e.target.value)}
          error={errors.name}
          placeholder="مثال: كاش، إنستاباي، فودافون كاش"
        />
        <SelectField label="النوع" required value={form.type} onChange={(e) => set('type', e.target.value as WalletType)} error={errors.type}>
          {WALLET_TYPES.map((t) => (
            <option key={t} value={t}>
              {WALLET_TYPE_LABELS[t]}
            </option>
          ))}
        </SelectField>
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField
            label="الرصيد الافتتاحي"
            value={form.openingBalance}
            onChange={(e) => set('openingBalance', e.target.value)}
            error={errors.openingBalance}
            hint={form.type === 'card' ? 'يمكن أن يكون سالباً للبطاقات الائتمانية' : 'المبلغ المتاح في بداية فترة المتابعة'}
          />
          <TextField
            label="تاريخ بداية المتابعة"
            type="date"
            required
            value={form.openingDate}
            onChange={(e) => set('openingDate', e.target.value)}
            error={errors.openingDate}
          />
        </div>
        <ColorPicker value={form.color} onChange={(c) => set('color', c)} />
        <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-700">
          <input type="checkbox" className="mt-0.5 size-4 accent-brand-600" checked={form.isSavings} onChange={(e) => set('isSavings', e.target.checked)} />
          <span>
            <span className="block font-semibold text-slate-800 dark:text-slate-100">محفظة ادخار</span>
            <span className="block text-xs leading-5 text-slate-500">
              ما تضيفه إليها (تحويل من محفظة أخرى أو دخل فيها) يُحسب ادخاراً في تحديات رحلتك المالية. التحويل بين محفظتي ادخار لا يُحسب ادخاراً جديداً.
            </span>
          </span>
        </label>
        <TransferFeeSection form={form} set={(k, v) => set(k, v as never)} errors={errors} />
        <TextAreaField label="ملاحظات" value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}
