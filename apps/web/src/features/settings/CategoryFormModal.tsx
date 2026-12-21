import {
  CATEGORY_KINDS,
  CATEGORY_KIND_LABELS,
  type CategoryKind,
  type ExpenseCategoryListItem,
  categoryCreateSchema,
  categoryUpdateSchema,
} from '@pfm/shared';
import { Button } from '../../components/ui/Button';
import { MoneyField, SelectField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { ColorPicker } from './ColorPicker';
import { Subcategories } from './Subcategories';
import { useMasterMutations } from './hooks';
import { useEntityForm } from './useEntityForm';
import { t } from '@pfm/shared';

export function CategoryFormModal({ category, onClose }: { category?: ExpenseCategoryListItem; onClose: () => void }) {
  const { create, update } = useMasterMutations('categories');
  const { form, set, errors, submit } = useEntityForm({
    name: category?.name ?? '',
    monthlyBudget: category?.monthlyBudget ?? '',
    kind: (category?.kind ?? 'essential') as CategoryKind,
    color: category?.color ?? '#0f766e',
  });
  const busy = create.isPending || update.isPending;

  const onSubmit = category
    ? submit(categoryUpdateSchema, (data) => update.mutateAsync({ id: category.id, patch: data }), t('تم حفظ التصنيف'), onClose)
    : submit(categoryCreateSchema, (data) => create.mutateAsync(data), t('تمت إضافة تصنيف "{0}"', [form.name.trim()]), onClose);

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={category ? t('تعديل التصنيف') : t('تصنيف جديد')}
      description={t('تعديل الميزانية الشهرية ينعكس فوراً على حسابات الميزانية.')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="category-form" loading={busy}>
            {category ? t('حفظ التعديلات') : t('إضافة التصنيف')}
          </Button>
        </>
      }
    >
      <form id="category-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <TextField
          label={t('اسم التصنيف')}
          required
          maxLength={60}
          value={form.name}
          onChange={(e) => set('name', e.target.value)}
          error={errors.name}
          disabled={category?.isSystem}
          hint={category?.isSystem ? t('تصنيف نظام — لا يمكن تغيير اسمه') : t('مثال: بنزين، أكل، قهوة')}
        />
        <MoneyField
          label={t('الميزانية الشهرية')}
          value={form.monthlyBudget}
          onChange={(e) => set('monthlyBudget', e.target.value)}
          error={errors.monthlyBudget}
          hint={t('اتركها فارغة إذا لم تكن هناك ميزانية لهذا التصنيف')}
        />
        <SelectField label={t('نوع المصروف')} value={form.kind} onChange={(e) => set('kind', e.target.value as CategoryKind)} error={errors.kind}>
          {CATEGORY_KINDS.map((k) => (
            <option key={k} value={k}>
              {CATEGORY_KIND_LABELS[k]}
            </option>
          ))}
        </SelectField>
        <ColorPicker value={form.color} onChange={(c) => set('color', c)} />
      </form>
      <div className="mt-5 border-t border-slate-100 pt-4 dark:border-slate-800">
        {category ? (
          <Subcategories categoryId={category.id} color={form.color} />
        ) : (
          <p className="text-xs leading-5 text-slate-500">{t('بعد إضافة التصنيف تقدر تضيف له تصنيفات فرعية من «تعديل».')}</p>
        )}
      </div>
    </Modal>
  );
}
