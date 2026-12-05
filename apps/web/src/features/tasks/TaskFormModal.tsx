/** Add or edit a calendar task: what, when (date, optional time and deadline), its kind, priority, repetition and link. */
import {
  type CalendarTask,
  TASK_CATEGORIES,
  TASK_CATEGORY_LABELS,
  TASK_LINK_LABELS,
  TASK_LINK_TYPES,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_RECURRENCES,
  TASK_RECURRENCE_LABELS,
  type TaskLinkType,
  t,
  taskCreateSchema,
  taskUpdateSchema,
  today,
} from '@pfm/shared';
import { Button } from '../../components/ui/Button';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { useEntityForm } from '../settings/useEntityForm';
import { useTaskLinkOptions, useTaskMutations } from './hooks';

export function TaskFormModal({ task, defaultDate, onClose }: { task?: CalendarTask; defaultDate?: string; onClose: () => void }) {
  const { create, update } = useTaskMutations();
  const { form, set, errors, submit } = useEntityForm({
    title: task?.title ?? '',
    description: task?.description ?? '',
    date: task?.date ?? defaultDate ?? today(),
    time: task?.time ?? '',
    deadline: task?.deadline ?? '',
    category: task?.category ?? 'other',
    priority: task?.priority ?? 'medium',
    recurrence: task?.recurrence ?? 'none',
    recurrenceUntil: task?.recurrenceUntil ?? '',
    linkType: (task?.link?.type ?? '') as TaskLinkType | '',
    linkId: task?.link ? String(task.link.id) : '',
    remind: task?.remind ?? true,
  });
  const options = useTaskLinkOptions(form.linkType);
  const busy = create.isPending || update.isPending;

  const prepare = (f: typeof form) => ({
    title: f.title,
    description: f.description,
    date: f.date,
    time: f.time || null,
    deadline: f.deadline || null,
    category: f.category,
    priority: f.priority,
    recurrence: f.recurrence,
    recurrenceUntil: f.recurrence === 'none' ? null : f.recurrenceUntil || null,
    link: f.linkType && f.linkId ? { type: f.linkType, id: Number(f.linkId) } : null,
    remind: f.remind,
  });
  const onSubmit = task
    ? submit(taskUpdateSchema, (data) => update.mutateAsync({ id: task.id, patch: data }), t('تم حفظ المهمة'), onClose, prepare)
    : submit(taskCreateSchema, (data) => create.mutateAsync(data), t('تمت إضافة المهمة'), onClose, prepare);

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      title={task ? t('تعديل المهمة') : t('مهمة جديدة')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="task-form" loading={busy}>
            {task ? t('حفظ') : t('إضافة')}
          </Button>
        </>
      }
    >
      <form id="task-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <TextField label={t('العنوان')} required value={form.title} onChange={(e) => set('title', e.target.value)} error={errors.title} maxLength={200} placeholder={t('مثال: اتصل بالمحاسب بخصوص الإقرار')} />
        <TextAreaField label={t('الوصف')} value={form.description} onChange={(e) => set('description', e.target.value)} error={errors.description} />
        <div className="grid gap-4 sm:grid-cols-3">
          <TextField label={t('التاريخ')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
          <TextField label={t('الوقت (اختياري)')} type="time" value={form.time} onChange={(e) => set('time', e.target.value)} error={errors.time} />
          <TextField label={t('الموعد النهائي (اختياري)')} type="date" min={form.date} value={form.deadline} onChange={(e) => set('deadline', e.target.value)} error={errors.deadline} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label={t('النوع')} value={form.category} onChange={(e) => set('category', e.target.value as typeof form.category)} error={errors.category}>
            {TASK_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {TASK_CATEGORY_LABELS[c]()}
              </option>
            ))}
          </SelectField>
          <SelectField label={t('الأولوية')} value={form.priority} onChange={(e) => set('priority', e.target.value as typeof form.priority)} error={errors.priority}>
            {TASK_PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {TASK_PRIORITY_LABELS[p]()}
              </option>
            ))}
          </SelectField>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label={t('التكرار')} value={form.recurrence} onChange={(e) => set('recurrence', e.target.value as typeof form.recurrence)} error={errors.recurrence}>
            {TASK_RECURRENCES.map((r) => (
              <option key={r} value={r}>
                {TASK_RECURRENCE_LABELS[r]()}
              </option>
            ))}
          </SelectField>
          {form.recurrence !== 'none' && (
            <TextField
              label={t('حتى تاريخ (اختياري)')}
              type="date"
              min={form.date}
              value={form.recurrenceUntil}
              onChange={(e) => set('recurrenceUntil', e.target.value)}
              error={errors.recurrenceUntil}
              hint={t('إكمال الموعد أو إلغاؤه يضيف الموعد التالي تلقائياً')}
            />
          )}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label={t('مرتبطة بـ (اختياري)')}
            value={form.linkType}
            onChange={(e) => {
              set('linkType', e.target.value as TaskLinkType | '');
              set('linkId', '');
            }}
            error={errors.link}
          >
            <option value="">{t('بدون ربط')}</option>
            {TASK_LINK_TYPES.map((l) => (
              <option key={l} value={l}>
                {TASK_LINK_LABELS[l]()}
              </option>
            ))}
          </SelectField>
          {form.linkType && (
            <SelectField label={TASK_LINK_LABELS[form.linkType]()} value={form.linkId} onChange={(e) => set('linkId', e.target.value)} error={errors.link}>
              <option value="">{options.isLoading ? t('جارٍ التحميل…') : options.data?.length ? t('اختر…') : t('لا توجد سجلات')}</option>
              {options.data?.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </SelectField>
          )}
        </div>
        <label className="flex items-start gap-2.5 text-sm">
          <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-brand-600" checked={form.remind} onChange={(e) => set('remind', e.target.checked)} />
          <span>
            <span className="block font-semibold text-slate-800 dark:text-slate-100">{t('تذكير')}</span>
            <span className="block text-xs text-slate-500">{t('إشعار قبلها بيوم وفي يومها، ومرة إذا تأخرت.')}</span>
          </span>
        </label>
      </form>
    </Modal>
  );
}
