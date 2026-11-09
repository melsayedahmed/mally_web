import { AlertTriangle } from 'lucide-react';
import { Button } from './Button';
import { Modal } from './Modal';
import { t } from '@pfm/shared';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  /** The label of the button that backs out (default "Cancel"). */
  cancelLabel?: string;
  /** Focus the backing-out button first (for a question where the safe answer should be the default). */
  focusCancel?: boolean;
  tone?: 'danger' | 'primary';
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = t('تأكيد'),
  cancelLabel,
  focusCancel,
  tone = 'danger',
  busy,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      size="sm"
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} disabled={busy} data-autofocus={focusCancel || undefined}>
            {cancelLabel ?? t('إلغاء')}
          </Button>
          <Button variant={tone} onClick={onConfirm} loading={busy} data-autofocus={focusCancel ? undefined : true}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="flex gap-3">
        <span
          className={
            tone === 'danger'
              ? 'grid size-10 shrink-0 place-items-center rounded-xl bg-rose-50 text-rose-600 ring-1 ring-inset ring-rose-200/70 dark:bg-rose-500/10 dark:text-rose-400 dark:ring-rose-500/20'
              : 'grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-200/70 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20'
          }
        >
          <AlertTriangle className="size-5" />
        </span>
        <p className="whitespace-pre-line pt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">{message}</p>
      </div>
    </Modal>
  );
}
