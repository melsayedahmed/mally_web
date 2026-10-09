import { Lock, Pencil, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { Modal } from '../../components/ui/Modal';
import { formatDate, formatTimestamp, formatWeekday } from '../../lib/format';
import { TX_CONFIG, type TxKind, type TxRow, refOf } from './config';

const LINK_TEXT: Record<'association' | 'certificate' | 'transfer', string> = {
  association: 'هذا المصروف ناتج عن قسط جمعية ويُدار من شاشة الجمعيات.',
  transfer: 'هذا المصروف رسوم تحويل ويُدار من شاشة التحويلات: يتغير أو يُحذف مع التحويل.',
  certificate: 'هذا الدخل ناتج عن عائد شهادة بنكية ويُدار من شاشة الشهادات.',
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <dt className="text-sm text-slate-500">{label}</dt>
      <dd className="text-end text-sm font-medium text-slate-800 dark:text-slate-100">{children}</dd>
    </div>
  );
}

export function TransactionDetailsModal({
  kind,
  row,
  onClose,
  onEdit,
  onDelete,
}: {
  kind: TxKind;
  row: TxRow;
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const cfg = TX_CONFIG[kind];
  const ref = refOf(row);
  return (
    <Modal
      open
      onClose={onClose}
      title={kind === 'income' ? 'تفاصيل الدخل' : 'تفاصيل المصروف'}
      size="sm"
      footer={
        row.linkedTo ? undefined : (
          <>
            <Button variant="secondary" icon={<Trash2 className="size-4" />} onClick={onDelete}>
              حذف
            </Button>
            <Button icon={<Pencil className="size-4" />} onClick={onEdit}>
              تعديل
            </Button>
          </>
        )
      }
    >
      <div className="mb-2 rounded-xl bg-slate-50 px-4 py-4 text-center dark:bg-slate-800/50">
        <MoneyText value={row.amount} className="text-2xl font-bold text-slate-900 dark:text-white" />
        <p className="mt-1 text-xs text-slate-500">
          {formatWeekday(row.date)} · {formatDate(row.date)}
        </p>
      </div>
      <dl className="divide-y divide-slate-100 dark:divide-slate-800">
        <Row label={cfg.refLabel}>
          <span className="inline-flex items-center gap-2">
            {ref.color && <span className="size-2.5 rounded-full" style={{ backgroundColor: ref.color }} aria-hidden />}
            {ref.name}
          </span>
        </Row>
        <Row label="المحفظة">{row.walletName}</Row>
        <Row label="ملاحظات">{row.notes ?? row.description ?? <span className="text-slate-400">—</span>}</Row>
        <Row label="تاريخ التسجيل">
          <span className="num text-xs">{formatTimestamp(row.createdAt)}</span>
        </Row>
        {row.updatedAt !== row.createdAt && (
          <Row label="آخر تعديل">
            <span className="num text-xs">{formatTimestamp(row.updatedAt)}</span>
          </Row>
        )}
      </dl>
      {row.linkedTo && (
        <p className="mt-3 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2.5 text-xs leading-5 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
          <Lock className="mt-0.5 size-3.5 shrink-0" />
          {LINK_TEXT[row.linkedTo]}
        </p>
      )}
    </Modal>
  );
}
