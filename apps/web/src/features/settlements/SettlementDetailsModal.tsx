import { type RepaymentItem, type SettlementDetail } from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import { CalendarClock, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, MoneyText } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Modal } from '../../components/ui/Modal';
import { ErrorState, Spinner } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { formatDate, formatShortDate } from '../../lib/format';
import { StatusBadge } from '../settings/components';
import { SETTLEMENT_CONFIG, type SettlementKind } from './config';
import { RepaymentFormModal } from './forms';
import { useSettlementDetail, useSettlementMutations } from './hooks';

export function ProgressBar({ percent, settled }: { percent: string; settled: boolean }) {
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" role="progressbar" aria-valuenow={Number(percent)} aria-valuemin={0} aria-valuemax={100}>
      <div className={settled ? 'h-full rounded-full bg-emerald-500' : 'h-full rounded-full bg-brand-600'} style={{ width: `${percent}%` }} />
    </div>
  );
}

export function SettlementDetailsModal({
  kind,
  id,
  onClose,
  onEdit,
  onDelete,
}: {
  kind: SettlementKind;
  id: number;
  onClose: () => void;
  onEdit: (record: SettlementDetail) => void;
  onDelete: (record: SettlementDetail) => void;
}) {
  const cfg = SETTLEMENT_CONFIG[kind];
  const toast = useToast();
  const q = useSettlementDetail(kind, id);
  const { removeRepayment } = useSettlementMutations(kind);
  const [repaymentForm, setRepaymentForm] = useState<{ repayment?: RepaymentItem } | null>(null);
  const [toRemove, setToRemove] = useState<RepaymentItem | null>(null);

  const r = q.data;
  const confirmRemove = async () => {
    if (!toRemove || !r) return;
    try {
      await removeRepayment.mutateAsync({ id: r.id, repaymentId: toRemove.id });
      toast.success(`تم حذف ${cfg.repaymentNoun}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'تعذر الحذف');
    }
    setToRemove(null);
  };

  return (
    <>
      <Modal
        open
        onClose={onClose}
        title={r ? `${cfg.noun}: ${r.personName}` : cfg.noun}
        size="md"
        footer={
          r && (
            <>
              <Button variant="secondary" icon={<Trash2 className="size-4" />} onClick={() => onDelete(r)}>
                حذف
              </Button>
              <Button variant="secondary" icon={<Pencil className="size-4" />} onClick={() => onEdit(r)}>
                تعديل
              </Button>
              {r.status === 'open' && (
                <Button icon={<Plus className="size-4" />} onClick={() => setRepaymentForm({})}>
                  {cfg.repayAction}
                </Button>
              )}
            </>
          )
        }
      >
        {q.isPending ? (
          <Spinner />
        ) : q.isError || !r ? (
          <ErrorState message={q.error instanceof ApiError ? q.error.message : 'تعذر التحميل'} onRetry={() => q.refetch()} />
        ) : (
          <div className="flex flex-col gap-4">
            <div className="rounded-xl bg-slate-50 p-4 dark:bg-slate-800/50">
              <div className="flex items-center justify-between gap-3">
                <StatusBadge domain={kind} value={r.status} />
                {r.isOverdue && <Badge tone="danger">متأخر</Badge>}
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 text-center text-xs">
                {[
                  { l: 'المبلغ', v: r.principal },
                  { l: kind === 'loan' ? 'تم رده' : 'تم سداده', v: r.settled },
                  { l: 'المتبقي', v: r.remaining },
                ].map((x) => (
                  <div key={x.l}>
                    <p className="text-slate-500">{x.l}</p>
                    <MoneyText value={x.v} className="text-sm font-bold text-slate-900 dark:text-white" />
                  </div>
                ))}
              </div>
              <div className="mt-3">
                <ProgressBar percent={r.settledPercent} settled={r.status === 'settled'} />
              </div>
            </div>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              <dt className="text-slate-500">{cfg.dateLabel}</dt>
              <dd className="text-end">{formatDate(r.date)}</dd>
              <dt className="text-slate-500">{cfg.walletLabel}</dt>
              <dd className="text-end">{r.walletName ?? <span className="text-xs text-slate-500">مسجل بدون التأثير على المحافظ</span>}</dd>
              <dt className="text-slate-500">{cfg.dueLabel}</dt>
              <dd className="text-end">{r.dueDate ? formatDate(r.dueDate) : '—'}</dd>
              {r.notes && (
                <>
                  <dt className="text-slate-500">ملاحظات</dt>
                  <dd className="text-end">{r.notes}</dd>
                </>
              )}
            </dl>

            <div>
              <h3 className="mb-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
                {kind === 'loan' ? 'عمليات الرد' : 'عمليات السداد'} (<span className="num">{r.repayments.length}</span>)
              </h3>
              {r.repayments.length === 0 ? (
                <p className="flex items-center gap-2 rounded-xl border border-dashed border-slate-200 px-3 py-4 text-sm text-slate-500 dark:border-slate-700">
                  <CalendarClock className="size-4" />
                  {kind === 'loan' ? 'لم يُرد أي مبلغ بعد.' : 'لم يُسدد أي مبلغ بعد.'}
                </p>
              ) : (
                <ul className="divide-y divide-slate-100 rounded-xl border border-slate-100 dark:divide-slate-800 dark:border-slate-800">
                  {r.repayments.map((p) => (
                    <li key={p.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                      <span className="num w-20 shrink-0 text-slate-500">{formatShortDate(p.date)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-slate-700 dark:text-slate-200">{p.walletName}</span>
                        {p.notes && <span className="block truncate text-xs text-slate-400">{p.notes}</span>}
                      </span>
                      <MoneyText value={p.amount} className="font-semibold" />
                      <span className="flex gap-0.5">
                        <Button size="sm" variant="ghost" aria-label="تعديل" title="تعديل" onClick={() => setRepaymentForm({ repayment: p })} icon={<Pencil className="size-4" />} />
                        <Button size="sm" variant="ghost" aria-label="حذف" title="حذف" onClick={() => setToRemove(p)} icon={<Trash2 className="size-4" />} />
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </Modal>

      {repaymentForm && r && (
        <RepaymentFormModal key={repaymentForm.repayment?.id ?? 'new'} kind={kind} record={r} repayment={repaymentForm.repayment} onClose={() => setRepaymentForm(null)} />
      )}
      <ConfirmDialog
        open={!!toRemove}
        title={`حذف ${cfg.repaymentNoun}`}
        message={
          toRemove
            ? `سيتم حذف ${cfg.repaymentNoun} بمبلغ ${formatMoney(toRemove.amount)} بتاريخ ${formatDate(toRemove.date)}. سيتحدث رصيد "${toRemove.walletName}" والمتبقي وحالة ${cfg.noun} فوراً.`
            : ''
        }
        confirmLabel="حذف"
        busy={removeRepayment.isPending}
        onConfirm={confirmRemove}
        onCancel={() => setToRemove(null)}
      />
    </>
  );
}
