/**
 * Settings → Transaction tags: the account's tags with how many records carry
 * each, create / rename / recolour from the palette, delete (only the tag and
 * its links go; the records stay exactly as they are), and the suggested
 * starting tags on request.
 */
import { MAX_TAGS_PER_ACCOUNT, TAG_COLORS, TAG_NAME_MAX, type TagColor, type TransactionTag, formatCount, t } from '@pfm/shared';
import { Pencil, Plus, Sparkles, Tag as TagIcon, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Card, CardHeader } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { EmptyState, ErrorState, SkeletonList } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { TAG_COLOR_LABELS, TAG_STYLE, TagBadge, useTagMutations, useTransactionTags } from './ui';

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : t('حدث خطأ غير متوقع'));

export function TagsSection() {
  const tags = useTransactionTags();
  const { remove, suggested } = useTagMutations();
  const toast = useToast();
  const [editing, setEditing] = useState<TransactionTag | 'new' | null>(null);
  const [toDelete, setToDelete] = useState<TransactionTag | null>(null);
  const count = tags.data?.length ?? 0;

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <Card>
        <CardHeader
          title={t('وسوم العمليات')}
          subtitle={t('وسوم ملوّنة شخصية لتنظيم الدخل والمصروفات وتصفيتها. لا تغيّر التصنيف أو المبلغ أو أي رصيد أو تقرير.')}
          icon={<TagIcon className="size-4" />}
          actions={
            <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setEditing('new')} disabled={!tags.data || count >= MAX_TAGS_PER_ACCOUNT}>
              {t('وسم جديد')}
            </Button>
          }
        />
        {tags.isPending ? (
          <SkeletonList rows={4} />
        ) : tags.isError ? (
          <ErrorState message={errorText(tags.error)} onRetry={() => void tags.refetch()} />
        ) : count === 0 ? (
          <EmptyState
            icon={<TagIcon />}
            title={t('لا توجد وسوم بعد')}
            description={t('أنشئ وسومك بنفسك، أو ابدأ بالوسوم المقترحة: أساسي، شخصي، عمل، عائلة، قابل للاسترداد، مناسبة.')}
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <Button icon={<Sparkles className="size-4" />} loading={suggested.isPending} onClick={() => suggested.mutate(undefined, { onError: (e) => toast.error(errorText(e)) })}>
                  {t('إضافة الوسوم المقترحة')}
                </Button>
                <Button variant="secondary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
                  {t('وسم جديد')}
                </Button>
              </div>
            }
          />
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {tags.data.map((tag) => (
              <li key={tag.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <TagBadge tag={tag} className="max-w-[14rem] text-xs" />
                <span className="text-xs text-slate-500">
                  {tag.usageCount === 0 ? t('غير مستخدم') : t('{0} عملية', [formatCount(tag.usageCount)])}
                  {tag.usageCount > 0 && <span className="text-slate-400"> · {t('دخل {0} · مصروفات {1}', [formatCount(tag.incomeCount), formatCount(tag.expenseCount)])}</span>}
                </span>
                <span className="ms-auto flex gap-0.5">
                  <Button size="sm" variant="ghost" aria-label={t('تعديل {0}', [tag.name])} title={t('تعديل')} icon={<Pencil className="size-4" />} onClick={() => setEditing(tag)} />
                  <Button size="sm" variant="ghost" aria-label={t('حذف {0}', [tag.name])} title={t('حذف')} icon={<Trash2 className="size-4" />} onClick={() => setToDelete(tag)} />
                </span>
              </li>
            ))}
          </ul>
        )}
        {count > 0 && (
          <p className="border-t border-slate-100 px-5 py-2.5 text-[11px] text-slate-400 dark:border-slate-800">
            {t('{0} من {1} وسماً · يمكن وضع حتى 10 وسوم على العملية الواحدة.', [count, MAX_TAGS_PER_ACCOUNT])}
          </p>
        )}
      </Card>

      {editing && <TagFormModal key={editing === 'new' ? 'new' : editing.id} tag={editing === 'new' ? null : editing} used={tags.data ?? []} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={!!toDelete}
        title={t('حذف الوسم')}
        message={
          toDelete
            ? toDelete.usageCount
              ? t('سيُحذف الوسم «{0}» ويُزال من {1} عملية. العمليات نفسها لن تتغير.', [toDelete.name, formatCount(toDelete.usageCount)])
              : t('سيُحذف الوسم «{0}».', [toDelete.name])
            : ''
        }
        confirmLabel={t('حذف')}
        busy={remove.isPending}
        onConfirm={() =>
          toDelete &&
          remove.mutate(toDelete.id, {
            onSuccess: () => {
              toast.success(t('تم حذف الوسم «{0}»', [toDelete.name]));
              setToDelete(null);
            },
            onError: (e) => {
              toast.error(errorText(e));
              setToDelete(null);
            },
          })
        }
        onCancel={() => setToDelete(null)}
      />
    </div>
  );
}

function TagFormModal({ tag, used, onClose }: { tag: TransactionTag | null; used: readonly TransactionTag[]; onClose: () => void }) {
  const { create, update } = useTagMutations();
  const toast = useToast();
  // A new tag starts with a colour not yet used, when there is one.
  const [name, setName] = useState(tag?.name ?? '');
  const [color, setColor] = useState<TagColor>(tag?.color ?? TAG_COLORS.find((c) => !used.some((u) => u.color === c)) ?? 'teal');
  const [error, setError] = useState<string | null>(null);
  const busy = create.isPending || update.isPending;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setError(t('اكتب اسم الوسم'));
    const body = { name: name.trim(), color };
    const done = {
      onSuccess: () => {
        toast.success(tag ? t('تم تحديث الوسم «{0}»', [body.name]) : t('تم إنشاء الوسم «{0}»', [body.name]));
        onClose();
      },
      onError: (err: unknown) => setError(errorText(err)),
    };
    if (tag) update.mutate({ id: tag.id, ...body }, done);
    else create.mutate(body, done);
  };
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      busy={busy}
      title={tag ? t('تعديل الوسم') : t('وسم جديد')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="tag-form" loading={busy}>
            {t('حفظ')}
          </Button>
        </>
      }
    >
      <form id="tag-form" onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <TextField label={t('اسم الوسم')} value={name} maxLength={TAG_NAME_MAX} onChange={(e) => (setName(e.target.value), setError(null))} error={error ?? undefined} required autoFocus />
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium text-slate-700 dark:text-slate-300">{t('اللون')}</legend>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('اللون')}>
            {TAG_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={color === c}
                aria-label={TAG_COLOR_LABELS[c]()}
                title={TAG_COLOR_LABELS[c]()}
                onClick={() => setColor(c)}
                className={cn('grid size-8 place-items-center rounded-full ring-offset-2 transition dark:ring-offset-slate-900', TAG_STYLE[c].dot, color === c ? 'ring-2 ring-slate-800 dark:ring-white' : 'hover:scale-110')}
              />
            ))}
          </div>
        </fieldset>
        <div>
          <p className="mb-1.5 text-xs text-slate-500">{t('معاينة')}</p>
          <TagBadge tag={{ name: name.trim() || t('اسم الوسم'), color }} />
        </div>
      </form>
    </Modal>
  );
}
