/**
 * The quick tags menu of one income or expense record (from its row in the
 * table or its details): tick or untick tags — each change is saved at once
 * and only the record's tags change, never the record — or create a tag by
 * typing its name. Works for records managed by another module too (an
 * association payment, a card instalment): a tag is only a label.
 */
import { TAG_COLORS, type TagRef, type TaggableKind, t } from '@pfm/shared';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { TagPicker, useSetTransactionTags, useTagMutations, useTransactionTags } from './ui';
import { Link } from 'react-router';

export function RecordTagsDialog({ kind, record, onClose, onChange }: { kind: TaggableKind; record: { id: number; tags: readonly TagRef[] }; onClose: () => void; onChange?: (tags: TagRef[]) => void }) {
  const tags = useTransactionTags();
  const save = useSetTransactionTags(kind);
  const { create } = useTagMutations();
  const toast = useToast();
  const [selected, setSelected] = useState<number[]>(record.tags.map((x) => x.id));
  const fail = (e: unknown) => toast.error(e instanceof ApiError ? e.message : t('تعذر حفظ الوسوم، حاول مرة أخرى'));

  const apply = (ids: number[]) => {
    const before = selected;
    setSelected(ids);
    save.mutate({ id: record.id, tagIds: ids }, { onSuccess: (saved) => onChange?.(saved), onError: (e) => (setSelected(before), fail(e)) });
  };
  const createAndAdd = async (name: string) => {
    try {
      const list = await create.mutateAsync({ name, color: TAG_COLORS[(tags.data?.length ?? 0) % TAG_COLORS.length]! });
      const made = list.find((x) => x.name.trim() === name.trim());
      if (made) apply([...selected, made.id]);
    } catch (e) {
      fail(e);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={t('وسوم العملية')}
      description={t('للتنظيم والتصفية فقط: لا تغيّر المبلغ أو التصنيف أو أي رصيد.')}
      footer={<Button onClick={onClose}>{t('تم')}</Button>}
    >
      {tags.isPending ? (
        <p className="py-4 text-sm text-slate-500">{t('جارٍ التحميل…')}</p>
      ) : tags.isError ? (
        <div className="flex items-center justify-between gap-2 py-2 text-sm text-rose-600 dark:text-rose-400">
          {t('تعذر تحميل الوسوم')}
          <Button size="sm" variant="secondary" onClick={() => void tags.refetch()}>
            {t('إعادة المحاولة')}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {tags.data.length === 0 && <p className="text-sm text-slate-500">{t('لا توجد وسوم بعد. اكتب اسماً لإنشاء أول وسم، أو أضف الوسوم المقترحة من الإعدادات.')}</p>}
          <TagPicker tags={tags.data} selected={selected} onChange={apply} onCreate={(name) => void createAndAdd(name)} busy={create.isPending} />
          <Link to="/settings/transaction-tags" className="self-start text-xs font-medium text-brand-700 hover:underline dark:text-brand-300" onClick={onClose}>
            {t('إدارة الوسوم')}
          </Link>
        </div>
      )}
    </Modal>
  );
}

