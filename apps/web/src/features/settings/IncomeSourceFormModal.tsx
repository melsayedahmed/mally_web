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
import { t as tl } from '@pfm/shared';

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
    ? submit(incomeSourceUpdateSchema, (data) => update.mutateAsync({ id: source.id, patch: data }), tl('تم حفظ مصدر الدخل'), onClose)
    : submit(incomeSourceCreateSchema, (data) => create.mutateAsync(data), tl('تمت إضافة مصدر "{0}"', [form.name.trim()]), onClose);

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={source ? tl('تعديل مصدر الدخل') : tl('مصدر دخل جديد')}
      description={tl('تغيير اسم المصدر لا يؤثر على الدخل المسجل سابقاً.')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {tl('إلغاء')}
          </Button>
          <Button type="submit" form="source-form" loading={busy}>
            {source ? tl('حفظ التعديلات') : tl('إضافة المصدر')}
          </Button>
        </>
      }
    >
      <form id="source-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <TextField
          label={tl('اسم المصدر')}
          required
          maxLength={60}
          value={form.name}
          onChange={(e) => set('name', e.target.value)}
          error={errors.name}
          disabled={source?.isSystem}
          hint={source?.isSystem ? tl('مصدر نظام — لا يمكن تغيير اسمه') : tl('مثال: مرتب، فريلانس، من الأهل')}
        />
        <SelectField label={tl('النوع')} value={form.type} onChange={(e) => set('type', e.target.value as IncomeSourceType)} error={errors.type}>
          {INCOME_SOURCE_TYPES.map((t) => (
            <option key={t} value={t}>
              {INCOME_SOURCE_TYPE_LABELS[t]}
            </option>
          ))}
        </SelectField>
        <MoneyField
          label={tl('المبلغ الشهري المتوقع')}
          value={form.expectedMonthlyAmount}
          onChange={(e) => set('expectedMonthlyAmount', e.target.value)}
          error={errors.expectedMonthlyAmount}
          hint={tl('اختياري — يُستخدم لاحقاً في تخطيط الدخل')}
        />
        <TextAreaField label={tl('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}
