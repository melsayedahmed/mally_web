/**
 * «التصنيفات الفرعية» of one category (in its edit form): the list with each one's own monthly budget, add one,
 * rename or set its budget in place, delete one (its expenses stay in the category). Optional: an expense may
 * stay in the category alone.
 */
import { type ExpenseSubcategory, t } from '@pfm/shared';
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { MoneyField, TextField } from '../../components/ui/Field';
import { MoneyText } from '../../components/ui/Card';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { useMasterList, useSubcategoryMutations } from './hooks';

export function Subcategories({ categoryId, color }: { categoryId: number; color: string }) {
  const list = useMasterList('categories');
  const subs: ExpenseSubcategory[] = list.data?.find((c) => c.id === categoryId)?.subcategories ?? [];
  const m = useSubcategoryMutations();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [name, setName] = useState('');
  const [budget, setBudget] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ExpenseSubcategory | null>(null);
  const busy = m.create.isPending || m.update.isPending || m.remove.isPending;

  const reset = () => {
    setAdding(false);
    setEditing(null);
    setName('');
    setBudget('');
    setError(null);
  };
  const fail = (e: unknown) => setError(e instanceof ApiError ? e.message : t('تعذر الحفظ'));
  const save = async () => {
    if (!name.trim()) return setError(t('اكتب اسم التصنيف الفرعي'));
    try {
      const body = { name: name.trim(), monthlyBudget: budget.trim() || null };
      if (editing !== null) await m.update.mutateAsync({ id: editing, patch: body });
      else await m.create.mutateAsync({ categoryId, input: body });
      toast.success(editing !== null ? t('تم حفظ التصنيف الفرعي') : t('تمت إضافة «{0}»', [name.trim()]));
      reset();
    } catch (e) {
      fail(e);
    }
  };
  const remove = async () => {
    if (!deleting) return;
    try {
      await m.remove.mutateAsync(deleting.id);
      toast.success(t('تم حذف «{0}»', [deleting.name]));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('تعذر الحذف'));
    }
    setDeleting(null);
  };

  const form = (
    <div className="flex flex-col gap-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
      <div className="grid gap-2 sm:grid-cols-[1fr_10rem]">
        <TextField label={t('اسم التصنيف الفرعي')} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} error={error ?? undefined} autoFocus />
        <MoneyField label={t('ميزانية شهرية (اختياري)')} value={budget} onChange={(e) => setBudget(e.target.value)} />
      </div>
      <div className="flex gap-2">
        <Button type="button" size="sm" icon={<Check className="size-4" />} loading={busy} onClick={save}>
          {editing !== null ? t('حفظ') : t('إضافة')}
        </Button>
        <Button type="button" size="sm" variant="ghost" icon={<X className="size-4" />} onClick={reset} disabled={busy}>
          {t('إلغاء')}
        </Button>
      </div>
    </div>
  );

  return (
    <section className="flex flex-col gap-2" aria-label={t('التصنيفات الفرعية')}>
      <div>
        <p className="text-sm font-bold text-slate-800 dark:text-slate-100">{t('التصنيفات الفرعية')}</p>
        <p className="text-xs leading-5 text-slate-500">{t('اختيارية. يمكن أن تبقى المعاملة تحت التصنيف الرئيسي.')}</p>
      </div>
      <ul className="flex flex-col">
        {subs.map((s) =>
          editing === s.id ? (
            <li key={s.id}>{form}</li>
          ) : (
            <li key={s.id} className="flex min-h-11 items-center gap-2 border-b border-slate-100 last:border-0 dark:border-slate-800">
              <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden />
              <span className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{s.name}</span>
              {s.monthlyBudget !== null && (
                <span className="shrink-0 text-xs text-slate-500">
                  <MoneyText value={s.monthlyBudget} /> {t('شهرياً')}
                </span>
              )}
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={t('تعديل {0}', [s.name])}
                icon={<Pencil className="size-4" />}
                onClick={() => {
                  setAdding(false);
                  setEditing(s.id);
                  setName(s.name);
                  setBudget(s.monthlyBudget ?? '');
                  setError(null);
                }}
              />
              <Button type="button" size="icon-sm" variant="ghost" aria-label={t('حذف {0}', [s.name])} icon={<Trash2 className="size-4 text-rose-600" />} onClick={() => setDeleting(s)} />
            </li>
          ),
        )}
      </ul>
      {adding ? (
        form
      ) : (
        editing === null && (
          <Button
            type="button"
            variant="ghost"
            className="self-start text-brand-700 dark:text-brand-400"
            icon={<Plus className="size-4" />}
            onClick={() => {
              reset();
              setAdding(true);
            }}
          >
            {t('تصنيف فرعي جديد')}
          </Button>
        )
      )}
      <ConfirmDialog
        open={deleting !== null}
        title={t('حذف «{0}»', [deleting?.name ?? ''])}
        message={
          deleting && deleting.usageCount > 0
            ? t('{0} من المصروفات عليه هتفضل في التصنيف الرئيسي من غير تصنيف فرعي.', [deleting.usageCount])
            : t('مفيش مصروفات عليه.')
        }
        confirmLabel={t('حذف')}
        busy={m.remove.isPending}
        onConfirm={remove}
        onCancel={() => setDeleting(null)}
      />
    </section>
  );
}
