import {
  INCOME_SOURCE_TYPES,
  INCOME_SOURCE_TYPE_LABELS,
  type IncomeSourceListItem,
  type IncomeSourceType,
  incomeSourceCreateSchema,
  incomeSourceUpdateSchema,
} from '@pfm/shared';
import { Button } from '../../components/ui/Button';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { useMasterMutations } from './hooks';
import { useEntityForm } from './useEntityForm';

export function IncomeSourceFormModal({ source, onClose }: { source?: IncomeSourceListItem; onClose: () => void }) {
  const { create, update } = useMasterMutations('income-sources');
  const { form, set, errors, submit } = useEntityForm({
    name: source?.name ?? '',
    type: (source?.type ?? 'other') as IncomeSourceType,
    expectedMonthlyAmount: source?.expectedMonthlyAmount ?? '',
    notes: source?.notes ?? '',
  });
  const busy = create.isPending || update.isPending;

  const onSubmit = source
    ? submit(incomeSourceUpdateSchema, (data) => update.mutateAsync({ id: source.id, patch: data }), 'تم حفظ مصدر الدخل', onClose)
    : submit(incomeSourceCreateSchema, (data) => create.mutateAsync(data), `تمت إضافة مصدر "${form.name.trim()}"`, onClose);

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={source ? 'تعديل مصدر الدخل' : 'مصدر دخل جديد'}
      description="تغيير اسم المصدر لا يؤثر على الدخل المسجل سابقاً."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            إلغاء
          </Button>
          <Button type="submit" form="source-form" loading={busy}>
            {source ? 'حفظ التعديلات' : 'إضافة المصدر'}
          </Button>
        </>
      }
    >
      <form id="source-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <TextField
          label="اسم المصدر"
          required
          maxLength={60}
          value={form.name}
          onChange={(e) => set('name', e.target.value)}
          error={errors.name}
          disabled={source?.isSystem}
          hint={source?.isSystem ? 'مصدر نظام — لا يمكن تغيير اسمه' : 'مثال: مرتب، فريلانس، من الأهل'}
        />
        <SelectField label="النوع" value={form.type} onChange={(e) => set('type', e.target.value as IncomeSourceType)} error={errors.type}>
          {INCOME_SOURCE_TYPES.map((t) => (
            <option key={t} value={t}>
              {INCOME_SOURCE_TYPE_LABELS[t]}
            </option>
          ))}
        </SelectField>
        <MoneyField
          label="المبلغ الشهري المتوقع"
          value={form.expectedMonthlyAmount}
          onChange={(e) => set('expectedMonthlyAmount', e.target.value)}
          error={errors.expectedMonthlyAmount}
          hint="اختياري — يُستخدم لاحقاً في تخطيط الدخل"
        />
        <TextAreaField label="ملاحظات" value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}
