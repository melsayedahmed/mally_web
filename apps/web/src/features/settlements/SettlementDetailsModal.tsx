import { DEBT_TYPE_LABELS, LOAN_FREQUENCY_LABELS, type LoanInstallmentItem, Money, type RepaymentItem, type SettlementDetail } from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import { CalendarClock, CheckCheck, History, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, MoneyText } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Modal } from '../../components/ui/Modal';
import { ErrorState, SkeletonDetails } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { formatDate, formatShortDate } from '../../lib/format';
import { StatusBadge } from '../settings/components';
import { SETTLEMENT_CONFIG, type SettlementKind } from './config';
import { PriorInstallmentsModal, RepaymentFormModal, walletImpactText } from './forms';
import { useSettlementDetail, useSettlementMutations } from './hooks';
import { InstallmentEditModal, LoanScheduleTable, SettleLoanModal } from './loans';
import { t } from '@pfm/shared';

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
  const [repaymentForm, setRepaymentForm] = useState<{ repayment?: RepaymentItem; installment?: LoanInstallmentItem; partial?: boolean } | null>(null);
  const [prior, setPrior] = useState(false);
  const [toRemove, setToRemove] = useState<RepaymentItem | null>(null);
  const [settling, setSettling] = useState(false);
  const [editing, setEditing] = useState<LoanInstallmentItem | null>(null);

  const r = q.data;
  const loan = r?.loan ?? null;
  const confirmRemove = async () => {
    if (!toRemove || !r) return;
    try {
      await removeRepayment.mutateAsync({ id: r.id, repaymentId: toRemove.id });
      toast.success(t('تم حذف {0}', [cfg.repaymentNoun]));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('تعذر الحذف'));
    }
    setToRemove(null);
  };

  return (
    <>
      <Modal
        open
        onClose={onClose}
        title={r ? `${loan ? t('القرض') : cfg.noun}: ${r.personName}` : cfg.noun}
        size={loan ? 'lg' : 'md'}
        footer={
          r && (
            <>
              <Button variant="secondary" icon={<Trash2 className="size-4" />} onClick={() => onDelete(r)}>
                {t('حذف')}
              </Button>
              <Button variant="secondary" icon={<Pencil className="size-4" />} onClick={() => onEdit(r)}>
                {t('تعديل')}
              </Button>
              {r.status === 'open' && loan && (
                <Button variant="secondary" icon={<CheckCheck className="size-4" />} onClick={() => setSettling(true)}>
                  {t('سداد مبكر')}
                </Button>
              )}
              {r.status === 'open' && (
                <Button icon={<Plus className="size-4" />} onClick={() => setRepaymentForm({})}>
                  {loan ? t('تسجيل دفعة') : cfg.repayAction}
                </Button>
              )}
            </>
          )
        }
      >
        {q.isPending ? (
          <SkeletonDetails />
        ) : q.isError || !r ? (
          <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر التحميل')} onRetry={() => q.refetch()} />
        ) : (
          <div className="flex flex-col gap-4">
            <div className="rounded-xl bg-slate-50 p-4 dark:bg-slate-800/50">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex flex-wrap items-center gap-2">
                  <StatusBadge domain={kind} value={r.status} />
                  {kind === 'debt' && r.debtType && <Badge tone={loan ? 'brand' : 'neutral'} dot={false}>{DEBT_TYPE_LABELS[r.debtType]}</Badge>}
                </span>
                {r.isOverdue && <Badge tone="danger">{loan ? t('{0} قسط متأخر', [loan.overdueCount]) : t('متأخر')}</Badge>}
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 text-center text-xs">
                {[
                  { l: t('المبلغ'), v: r.principal },
                  { l: kind === 'loan' ? t('تم رده') : t('تم سداده'), v: r.settled },
                  { l: t('المتبقي'), v: r.remaining },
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
              {loan && (
                <div className="mt-3 grid grid-cols-2 gap-2 border-t border-slate-200/70 pt-3 text-center text-xs sm:grid-cols-4 dark:border-slate-700/60">
                  {[
                    { l: t('إجمالي العقد'), v: loan.contractTotal },
                    { l: t('المتبقي بالعقد'), v: loan.contractRemaining },
                    { l: t('فوائد ورسوم العقد'), v: Money.of(loan.totalInterest).plus(loan.totalFees).toString() },
                    { l: t('فوائد ورسوم مدفوعة'), v: Money.of(loan.interestPaid).plus(loan.feesPaid).toString() },
                  ].map((x) => (
                    <div key={x.l}>
                      <p className="text-slate-500">{x.l}</p>
                      <MoneyText value={x.v} className="text-sm font-bold text-slate-900 dark:text-white" />
                    </div>
                  ))}
                </div>
              )}
            </div>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              <dt className="text-slate-500">{cfg.dateLabel}</dt>
              <dd className="text-end">{formatDate(r.date)}</dd>
              <dt className="text-slate-500">{cfg.walletLabel}</dt>
              <dd className="text-end">{r.walletName ?? <span className="text-xs text-slate-500">{t('مسجل بدون التأثير على المحافظ')}</span>}</dd>
              {loan ? (
                <>
                  <dt className="text-slate-500">{t('الأقساط')}</dt>
                  <dd className="text-end">
                    {t('{0} من {1} مدفوعة · {2}', [loan.paidCount, loan.count, LOAN_FREQUENCY_LABELS[loan.frequency]])}
                  </dd>
                  <dt className="text-slate-500">{t('القسط القادم')}</dt>
                  <dd className="text-end">
                    {loan.nextInstallment ? (
                      <>
                        <MoneyText value={loan.nextInstallment.remaining} /> · <span className="num">{formatDate(loan.nextInstallment.dueDate)}</span>
                      </>
                    ) : (
                      '—'
                    )}
                  </dd>
                  <dt className="text-slate-500">{t('آخر قسط')}</dt>
                  <dd className="text-end">{r.dueDate ? formatDate(r.dueDate) : '—'}</dd>
                </>
              ) : (
                <>
                  <dt className="text-slate-500">{cfg.dueLabel}</dt>
                  <dd className="text-end">{r.dueDate ? formatDate(r.dueDate) : '—'}</dd>
                </>
              )}
              {r.notes && (
                <>
                  <dt className="text-slate-500">{t('ملاحظات')}</dt>
                  <dd className="text-end">{r.notes}</dd>
                </>
              )}
            </dl>

            {r.installments && (
              <div>
                <h3 className="mb-2 text-sm font-semibold text-slate-800 dark:text-slate-100">{t('جدول الأقساط')}</h3>
                <LoanScheduleTable items={r.installments} onEdit={setEditing} onPay={(installment, partial) => setRepaymentForm({ installment, partial })} />
                {r.installments.some((i) => i.status !== 'paid') && (
                  <Button size="sm" variant="ghost" className="mt-2" icon={<History className="size-4" />} onClick={() => setPrior(true)}>
                    {t('أقساط مدفوعة قبل تسجيل القرض')}
                  </Button>
                )}
              </div>
            )}

            <div>
              <h3 className="mb-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
                {kind === 'loan' ? t('عمليات الرد') : t('عمليات السداد')} (<span className="num">{r.repayments.length}</span>)
              </h3>
              {r.repayments.length === 0 ? (
                <p className="flex items-center gap-2 rounded-xl border border-dashed border-slate-200 px-3 py-4 text-sm text-slate-500 dark:border-slate-700">
                  <CalendarClock className="size-4" />
                  {kind === 'loan' ? t('لم يُرد أي مبلغ بعد.') : t('لم يُسدد أي مبلغ بعد.')}
                </p>
              ) : (
                <ul className="divide-y divide-slate-100 rounded-xl border border-slate-100 dark:divide-slate-800 dark:border-slate-800">
                  {r.repayments.map((p) => (
                    <li key={p.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                      <span className="num w-20 shrink-0 text-slate-500">{formatShortDate(p.date)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-slate-700 dark:text-slate-200">{kind === 'debt' ? walletImpactText(p) : p.walletName}</span>
                        {loan && (
                          <span className="block truncate text-xs text-slate-500">
                            {t('أصل {0}', [formatMoney(p.amount)])}
                            {Money.of(p.interestPaid ?? '0').isPositive() && t(' · فائدة {0}', [formatMoney(p.interestPaid!)])}
                            {Money.of(p.feesPaid ?? '0').isPositive() && t(' · رسوم {0}', [formatMoney(p.feesPaid!)])}
                            {p.installmentNumbers?.length ? t(' · الأقساط {0}', [p.installmentNumbers.join('، ')]) : ''}
                          </span>
                        )}
                        {p.notes && <span className="block truncate text-xs text-slate-400">{p.notes}</span>}
                      </span>
                      <MoneyText value={loan ? (p.total ?? p.amount) : p.amount} className="font-semibold" />
                      <span className="flex gap-0.5">
                        <Button size="sm" variant="ghost" aria-label={t('تعديل')} title={t('تعديل')} onClick={() => setRepaymentForm({ repayment: p })} icon={<Pencil className="size-4" />} />
                        <Button size="sm" variant="ghost" aria-label={t('حذف')} title={t('حذف')} onClick={() => setToRemove(p)} icon={<Trash2 className="size-4" />} />
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </Modal>

      {settling && r && <SettleLoanModal record={r} onClose={() => setSettling(false)} />}
      {prior && r && <PriorInstallmentsModal record={r} onClose={() => setPrior(false)} />}
      {editing && r && <InstallmentEditModal record={r} item={editing} onClose={() => setEditing(null)} />}
      {repaymentForm && r && (
        <RepaymentFormModal
          key={repaymentForm.repayment?.id ?? `new-${repaymentForm.installment?.id ?? ''}`}
          kind={kind}
          record={r}
          repayment={repaymentForm.repayment}
          installment={repaymentForm.installment}
          partial={repaymentForm.partial}
          onClose={() => setRepaymentForm(null)}
        />
      )}
      <ConfirmDialog
        open={!!toRemove}
        title={t('حذف {0}', [cfg.repaymentNoun])}
        message={
          toRemove
            ? loan
              ? toRemove.walletId === null
                ? t('سيتم حذف الدفعة بمبلغ {0} بتاريخ {1}. لم تؤثر على أي محفظة، وتعود الأقساط التي غطتها غير مدفوعة.', [formatMoney(toRemove.total ?? toRemove.amount), formatDate(toRemove.date)])
                : t('سيتم حذف الدفعة بمبلغ {0} بتاريخ {1} مع فوائدها ورسومها. يعود رصيد "{2}" وتعود الأقساط التي غطتها غير مدفوعة.', [formatMoney(toRemove.total ?? toRemove.amount), formatDate(toRemove.date), toRemove.walletName])
              : toRemove.walletId === null
                ? t('سيتم حذف {0} بمبلغ {1} بتاريخ {2}. لم يؤثر على أي محفظة؛ يتحدث المتبقي وحالة {3} فوراً.', [cfg.repaymentNoun, formatMoney(toRemove.amount), formatDate(toRemove.date), cfg.noun])
                : t('سيتم حذف {0} بمبلغ {1} بتاريخ {2}. سيتحدث رصيد "{3}" والمتبقي وحالة {4} فوراً.', [cfg.repaymentNoun, formatMoney(toRemove.amount), formatDate(toRemove.date), toRemove.walletName, cfg.noun])
            : ''
        }
        confirmLabel={t('حذف')}
        busy={removeRepayment.isPending}
        onConfirm={confirmRemove}
        onCancel={() => setToRemove(null)}
      />
    </>
  );
}
