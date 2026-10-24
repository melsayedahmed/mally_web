/** Building blocks shared by the three master-data sections. */
import { MASTER_STATUS_LABELS, type MasterStatus, type StatusDomain, statusDefinition } from '@pfm/shared';
import { Archive, ArchiveRestore, Lock, Pencil, Power, PowerOff, Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Badge } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { segment, segmented } from '../../components/ui/Filters';
import { type MasterResource, useMasterMutations } from './hooks';
import { t } from '@pfm/shared';

/** Badge for any status in the shared catalogue — same label and colour everywhere. */
export function StatusBadge({ domain, value }: { domain: StatusDomain; value: string }) {
  const def = statusDefinition(domain, value);
  return <Badge tone={def?.tone ?? 'neutral'}>{def?.label ?? value}</Badge>;
}

export function SystemBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-500 dark:bg-slate-800" title={t('من بيانات النظام')}>
      <Lock className="size-3" />
      {t('نظام')}
    </span>
  );
}

// ---------------------------------------------------------------- status filter

export type StatusFilterValue = MasterStatus | 'current' | 'all';

const FILTERS: { value: StatusFilterValue; label: string }[] = [
  { value: 'current', label: t('الحالية') },
  { value: 'active', label: MASTER_STATUS_LABELS.active },
  { value: 'inactive', label: MASTER_STATUS_LABELS.inactive },
  { value: 'archived', label: MASTER_STATUS_LABELS.archived },
  { value: 'all', label: t('الكل') },
];

export function matchesStatus(status: MasterStatus, filter: StatusFilterValue): boolean {
  if (filter === 'all') return true;
  if (filter === 'current') return status !== 'archived';
  return status === filter;
}

export function StatusFilter({
  value,
  onChange,
  rows,
}: {
  value: StatusFilterValue;
  onChange: (v: StatusFilterValue) => void;
  rows: { status: MasterStatus }[];
}) {
  return (
    <div role="radiogroup" aria-label={t('تصفية حسب الحالة')} className={cn(segmented, 'flex-wrap gap-0.5')}>
      {FILTERS.map((f) => {
        const n = rows.filter((r) => matchesStatus(r.status, f.value)).length;
        const active = value === f.value;
        return (
          <button
            key={f.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(f.value)}
            className={segment(active)}
          >
            {f.label}
            <span className={cn('num rounded-full px-1.5 text-[10px]', active ? 'bg-slate-100 dark:bg-slate-700' : 'bg-slate-200/70 dark:bg-slate-800')}>
              {n}
            </span>
          </button>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- row actions

export type RowAction = 'activate' | 'deactivate' | 'archive' | 'restore' | 'delete';

interface MasterRow {
  id: number;
  name: string;
  status: MasterStatus;
  usageCount: number;
  isSystem?: boolean;
}

function IconButton({ label, onClick, children, tone }: { label: string; onClick: () => void; children: ReactNode; tone?: 'danger' }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={cn(
        'grid size-8 place-items-center rounded-lg text-slate-500 transition hover:bg-slate-100 dark:hover:bg-slate-800',
        tone === 'danger' ? 'hover:text-rose-600' : 'hover:text-slate-800 dark:hover:text-slate-100',
      )}
    >
      {children}
    </button>
  );
}

export function RowActions({ row, onEdit, onAction }: { row: MasterRow; onEdit: () => void; onAction: (a: RowAction) => void }) {
  const icon = 'size-4';
  return (
    <div className="flex items-center justify-end gap-0.5">
      {row.status !== 'archived' && (
        <IconButton label={t('تعديل {0}', [row.name])} onClick={onEdit}>
          <Pencil className={icon} />
        </IconButton>
      )}
      {!row.isSystem && row.status === 'active' && (
        <IconButton label={t('إيقاف {0}', [row.name])} onClick={() => onAction('deactivate')}>
          <PowerOff className={icon} />
        </IconButton>
      )}
      {!row.isSystem && row.status === 'inactive' && (
        <IconButton label={t('تفعيل {0}', [row.name])} onClick={() => onAction('activate')}>
          <Power className={icon} />
        </IconButton>
      )}
      {!row.isSystem &&
        (row.status === 'archived' ? (
          <IconButton label={t('استعادة {0}', [row.name])} onClick={() => onAction('restore')}>
            <ArchiveRestore className={icon} />
          </IconButton>
        ) : (
          <IconButton label={t('أرشفة {0}', [row.name])} onClick={() => onAction('archive')}>
            <Archive className={icon} />
          </IconButton>
        ))}
      {!row.isSystem && row.usageCount === 0 && (
        <IconButton label={t('حذف {0}', [row.name])} tone="danger" onClick={() => onAction('delete')}>
          <Trash2 className={icon} />
        </IconButton>
      )}
    </div>
  );
}

const ACTION_STATUS: Record<Exclude<RowAction, 'delete'>, MasterStatus> = {
  activate: 'active',
  deactivate: 'inactive',
  archive: 'archived',
  restore: 'active',
};

/**
 * Runs row actions for a resource. Deactivate / archive / delete ask for
 * confirmation first; activate / restore run immediately.
 */
export function useRowActions(
  resource: MasterResource,
  noun: string,
  extraWarning?: (row: MasterRow, action: 'deactivate' | 'archive' | 'delete') => string | null,
) {
  const { update, remove } = useMasterMutations(resource);
  const toast = useToast();
  const [pending, setPending] = useState<{ row: MasterRow; action: RowAction } | null>(null);

  const run = async (row: MasterRow, action: RowAction) => {
    try {
      if (action === 'delete') {
        await remove.mutateAsync(row.id);
        toast.success(t('تم حذف "{0}"', [row.name]));
      } else {
        await update.mutateAsync({ id: row.id, patch: { status: ACTION_STATUS[action] } });
        const verb = { activate: t('تفعيل'), deactivate: t('إيقاف'), archive: t('أرشفة'), restore: t('استعادة') }[action];
        toast.success(t('تم {0} "{1}"', [verb, row.name]));
      }
      setPending(null);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('تعذر تنفيذ العملية'));
      setPending(null);
    }
  };

  const request = (row: MasterRow, action: RowAction) => {
    if (action === 'activate' || action === 'restore') void run(row, action);
    else setPending({ row, action });
  };

  const messages: Record<'deactivate' | 'archive' | 'delete', (r: MasterRow) => string> = {
    deactivate: (r) => t('لن يمكن استخدام {0} "{1}" في عمليات جديدة، لكنه سيبقى ظاهراً ويُحتسب في الأرصدة والتقارير. يمكنك تفعيله في أي وقت.', [noun, r.name]),
    archive: (r) =>
      t('سيتم إخفاء {0} "{1}" من القوائم.{2} يمكنك استعادته لاحقاً.', [noun, r.name, r.usageCount ? t(' العمليات السابقة المرتبطة به ({0}) ستبقى كما هي.', [r.usageCount]) : '']),
    delete: (r) => t('سيتم حذف {0} "{1}" نهائياً. هذا الإجراء لا يمكن التراجع عنه.', [noun, r.name]),
  };
  const titles = { deactivate: t('إيقاف'), archive: t('أرشفة'), delete: t('حذف نهائي') };

  const dialogAction = pending?.action as 'deactivate' | 'archive' | 'delete' | undefined;
  const warning = pending && dialogAction && extraWarning ? extraWarning(pending.row, dialogAction) : null;

  const dialog = (
    <ConfirmDialog
      open={!!pending}
      title={dialogAction ? `${titles[dialogAction]} ${noun}` : ''}
      message={pending && dialogAction ? `${messages[dialogAction](pending.row)}${warning ? `\n\n${warning}` : ''}` : ''}
      confirmLabel={dialogAction ? titles[dialogAction] : t('تأكيد')}
      tone={dialogAction === 'deactivate' ? 'primary' : 'danger'}
      busy={update.isPending || remove.isPending}
      onConfirm={() => pending && void run(pending.row, pending.action)}
      onCancel={() => setPending(null)}
    />
  );

  return { request, dialog };
}

export function UsageText({ count }: { count: number }) {
  return count ? (
    <span className="num text-slate-600 dark:text-slate-300">{count}</span>
  ) : (
    <span className="text-xs text-slate-400">{t('غير مستخدم')}</span>
  );
}
