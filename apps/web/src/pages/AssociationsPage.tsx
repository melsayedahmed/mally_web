import { type AssociationListItem, type AssociationPaymentItem, type AssociationPayoutItem, Money, formatMoney } from '@pfm/shared';
import { CalendarCheck, CheckCircle2, HandCoins, Info, Pencil, Plus, Trash2, Users } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../components/ui/Button';
import { Badge, Card, CardHeader, MoneyText } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { Modal } from '../components/ui/Modal';
import { EmptyState, ErrorState, Skeleton, Spinner } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { AssociationFormModal, PaymentFormModal, PayoutFormModal } from '../features/associations/forms';
import { useAssociationDetail, useAssociationMutations, useAssociations, useObligations } from '../features/associations/hooks';
import { StatusBadge } from '../features/settings/components';
import { ProgressBar } from '../features/settlements/SettlementDetailsModal';
import { StatTile } from '../features/transactions/charts';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { segment, segmented } from '../components/ui/Filters';
import { formatDate, formatShortDate } from '../lib/format';
import { usePeriod } from '../state/period';

type Filter = 'all' | 'active' | 'completed';

function ObligationsCard({ associations, onPay }: { associations: AssociationListItem[]; onPay: (a: AssociationListItem) => void }) {
  const { period } = usePeriod();
  const q = useObligations(period);
  return (
    <Card>
      <CardHeader
        title={`التزامات الجمعيات — ${q.data?.label ?? ''}`}
        subtitle="قسط واحد كامل لكل جمعية في الشهر"
        actions={
          q.data && (
            <span className="flex gap-3 text-xs text-slate-500">
              <span>
                الإجمالي <MoneyText value={q.data.total} className="font-semibold text-slate-800 dark:text-slate-100" />
              </span>
              <span>
                المتبقي <MoneyText value={q.data.unpaid} className="font-semibold text-slate-800 dark:text-slate-100" />
              </span>
            </span>
          )
        }
      />
      {q.isPending ? (
        <Spinner />
      ) : q.isError ? (
        <ErrorState message="تعذر تحميل الالتزامات" onRetry={() => q.refetch()} />
      ) : q.data.items.length === 0 ? (
        <EmptyState icon={<CalendarCheck className="size-7" />} title="لا توجد أقساط مستحقة في هذا الشهر" />
      ) : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {q.data.items.map((o) => {
            const a = associations.find((x) => x.id === o.associationId);
            const isNext = a?.nextInstallment?.number === o.installmentNumber;
            return (
              <li key={o.associationId} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-slate-800 dark:text-slate-100">{o.name}</span>
                  <span className="text-xs text-slate-500">
                    القسط {o.installmentNumber} · يستحق {formatShortDate(o.dueDate)}
                  </span>
                </span>
                <MoneyText value={o.amount} className="font-semibold" />
                {o.paid ? (
                  <Badge tone="success">
                    <CheckCircle2 className="me-1 size-3.5" /> مدفوع
                  </Badge>
                ) : a && isNext ? (
                  <Button size="sm" onClick={() => onPay(a)}>
                    دفع
                  </Button>
                ) : (
                  <Badge tone="warning">غير مدفوع</Badge>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function DetailsModal({
  id,
  onClose,
  onEdit,
  onPay,
  onDelete,
}: {
  id: number;
  onClose: () => void;
  onEdit: (a: AssociationListItem) => void;
  onPay: (a: AssociationListItem) => void;
  onDelete: (a: AssociationListItem) => void;
}) {
  const q = useAssociationDetail(id);
  const toast = useToast();
  const { removePayment, removePayout } = useAssociationMutations();
  const [editPayment, setEditPayment] = useState<AssociationPaymentItem | null>(null);
  const [toRemove, setToRemove] = useState<AssociationPaymentItem | null>(null);
  const [receiving, setReceiving] = useState(false);
  const [payoutToRemove, setPayoutToRemove] = useState<AssociationPayoutItem | null>(null);
  const a = q.data;

  const confirmRemovePayout = async () => {
    if (!payoutToRemove || !a) return;
    try {
      await removePayout.mutateAsync({ id: a.id, payoutId: payoutToRemove.id });
      toast.success('تم حذف الاستلام');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'تعذر الحذف');
    }
    setPayoutToRemove(null);
  };

  const confirmRemove = async () => {
    if (!toRemove || !a) return;
    try {
      await removePayment.mutateAsync({ id: a.id, paymentId: toRemove.id });
      toast.success('تم حذف القسط والمصروف المرتبط به');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'تعذر الحذف');
    }
    setToRemove(null);
  };
  const latest = a?.payments[a.payments.length - 1];

  return (
    <>
      <Modal
        open
        onClose={onClose}
        title={a?.name ?? 'الجمعية'}
        footer={
          a && (
            <>
              <Button variant="secondary" icon={<Trash2 className="size-4" />} onClick={() => onDelete(a)}>
                حذف
              </Button>
              <Button variant="secondary" icon={<Pencil className="size-4" />} onClick={() => onEdit(a)}>
                تعديل
              </Button>
              {Money.of(a.remainingToReceive).isPositive() && (
                <Button variant="success" icon={<HandCoins className="size-4" />} onClick={() => setReceiving(true)}>
                  استلام الجمعية
                </Button>
              )}
              {a.nextInstallment && (
                <Button icon={<Plus className="size-4" />} onClick={() => onPay(a)}>
                  دفع القسط {a.nextInstallment.number}
                </Button>
              )}
            </>
          )
        }
      >
        {q.isPending ? (
          <Spinner />
        ) : q.isError || !a ? (
          <ErrorState message="تعذر التحميل" onRetry={() => q.refetch()} />
        ) : (
          <div className="flex flex-col gap-4 text-sm">
            <div className="rounded-xl bg-slate-50 p-4 dark:bg-slate-800/50">
              <div className="flex items-center justify-between">
                <StatusBadge domain="association" value={a.status} />
                <span className="num text-xs text-slate-500">
                  {a.currentInstallment} / {a.installmentsCount} قسط
                </span>
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 text-center text-xs">
                {[
                  { l: 'الإجمالي', v: a.totalAmount },
                  { l: 'المدفوع', v: a.paidAmount },
                  { l: 'المتبقي', v: a.remainingAmount },
                ].map((x) => (
                  <div key={x.l}>
                    <p className="text-slate-500">{x.l}</p>
                    <MoneyText value={x.v} className="text-sm font-bold text-slate-900 dark:text-white" />
                  </div>
                ))}
              </div>
              <div className="mt-3">
                <ProgressBar percent={a.progressPercent} settled={a.status === 'completed'} />
              </div>
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
              <dt className="text-slate-500">القسط الشهري</dt>
              <dd className="text-end">
                <MoneyText value={a.installmentAmount} />
              </dd>
              <dt className="text-slate-500">البداية</dt>
              <dd className="text-end">{formatDate(a.startDate)}</dd>
              <dt className="text-slate-500">النهاية</dt>
              <dd className="text-end">{formatDate(a.endDate)}</dd>
              {a.payoutDate && (
                <>
                  <dt className="text-slate-500">موعد قبضك (الدور {a.myTurnNumber})</dt>
                  <dd className="text-end">{formatDate(a.payoutDate)}</dd>
                </>
              )}
              {a.priorPaidCount > 0 && (
                <>
                  <dt className="text-slate-500">مدفوع قبل التسجيل</dt>
                  <dd className="num text-end">{a.priorPaidCount} قسط</dd>
                </>
              )}
            </dl>
            <div>
              <h3 className="mb-2 font-semibold text-slate-800 dark:text-slate-100">الأقساط المسجلة كمصروفات ({a.payments.length})</h3>
              {a.payments.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-200 px-3 py-4 text-slate-500 dark:border-slate-700">لم يُسجل أي قسط من التطبيق بعد.</p>
              ) : (
                <ul className="divide-y divide-slate-100 rounded-xl border border-slate-100 dark:divide-slate-800 dark:border-slate-800">
                  {a.payments.map((p) => (
                    <li key={p.id} className="flex items-center gap-3 px-3 py-2.5">
                      <span className="num w-8 shrink-0 font-semibold text-slate-500">#{p.installmentNumber}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-slate-700 dark:text-slate-200">
                          {formatShortDate(p.date)} · {p.walletName}
                        </span>
                        <span className="text-xs text-slate-400">موعده {formatShortDate(p.dueDate)}</span>
                      </span>
                      <MoneyText value={p.amount} className="font-semibold" />
                      <Button size="sm" variant="ghost" aria-label="تعديل" title="تعديل" onClick={() => setEditPayment(p)} icon={<Pencil className="size-4" />} />
                      {p.id === latest?.id && (
                        <Button size="sm" variant="ghost" aria-label="حذف" title="حذف آخر قسط" onClick={() => setToRemove(p)} icon={<Trash2 className="size-4" />} />
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <h3 className="mb-1 font-semibold text-slate-800 dark:text-slate-100">استلام الجمعية ({a.payouts.length})</h3>
              <p className="mb-2 text-xs leading-5 text-slate-500">
                المستلم <MoneyText value={a.receivedAmount} className="font-semibold text-slate-700 dark:text-slate-200" /> · المتبقي للاستلام{' '}
                <MoneyText value={a.remainingToReceive} className="font-semibold text-slate-700 dark:text-slate-200" />. الاستلام يزيد رصيد المحفظة ولا يُحتسب دخلاً.
              </p>
              {a.payouts.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-200 px-3 py-4 text-slate-500 dark:border-slate-700">لم تستلم هذه الجمعية بعد.</p>
              ) : (
                <ul className="divide-y divide-slate-100 rounded-xl border border-slate-100 dark:divide-slate-800 dark:border-slate-800">
                  {a.payouts.map((p) => (
                    <li key={p.id} className="flex items-center gap-3 px-3 py-2.5">
                      <span className="min-w-0 flex-1">
                        <span className="block text-slate-700 dark:text-slate-200">
                          {formatShortDate(p.date)} · {p.walletName}
                        </span>
                        {p.notes && <span className="text-xs text-slate-400">{p.notes}</span>}
                      </span>
                      <MoneyText value={p.amount} signed className="font-semibold text-emerald-600 dark:text-emerald-400" />
                      <Button size="sm" variant="ghost" aria-label="حذف الاستلام" title="حذف" onClick={() => setPayoutToRemove(p)} icon={<Trash2 className="size-4" />} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </Modal>
      {receiving && a && <PayoutFormModal association={a} onClose={() => setReceiving(false)} />}
      <ConfirmDialog
        open={!!payoutToRemove}
        title="حذف الاستلام"
        message={payoutToRemove ? `سيتم حذف استلام ${formatMoney(payoutToRemove.amount)} ويُخصم من رصيد "${payoutToRemove.walletName}".` : ''}
        confirmLabel="حذف"
        busy={removePayout.isPending}
        onConfirm={confirmRemovePayout}
        onCancel={() => setPayoutToRemove(null)}
      />
      {editPayment && a && <PaymentFormModal association={a} payment={editPayment} onClose={() => setEditPayment(null)} />}
      <ConfirmDialog
        open={!!toRemove}
        title="حذف القسط"
        message={toRemove ? `سيتم حذف القسط رقم ${toRemove.installmentNumber} (${formatMoney(toRemove.amount)}) والمصروف المرتبط به، ويعود المبلغ إلى "${toRemove.walletName}".` : ''}
        confirmLabel="حذف"
        busy={removePayment.isPending}
        onConfirm={confirmRemove}
        onCancel={() => setToRemove(null)}
      />
    </>
  );
}

export function AssociationsPage() {
  const toast = useToast();
  const list = useAssociations();
  const { remove } = useAssociationMutations();
  const [filter, setFilter] = useState<Filter>('active');
  const [form, setForm] = useState<{ association?: AssociationListItem } | null>(null);
  const [paying, setPaying] = useState<AssociationListItem | null>(null);
  const [detailsId, setDetailsId] = useState<number | null>(null);
  const [toDelete, setToDelete] = useState<AssociationListItem | null>(null);

  const confirmDelete = async () => {
    if (!toDelete) return;
    try {
      await remove.mutateAsync(toDelete.id);
      toast.success('تم حذف الجمعية');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'تعذر الحذف');
    }
    setToDelete(null);
  };

  const all = list.data ?? [];
  const active = all.filter((a) => a.status === 'active');
  const visible = all.filter((a) => filter === 'all' || a.status === filter);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="flex max-w-3xl items-start gap-2 text-sm leading-6 text-slate-500">
          <Info className="mt-1 size-4 shrink-0 text-brand-600" />
          الإجمالي = القسط × عدد الأقساط، المدفوع = رقم القسط الحالي × القسط، وتاريخ النهاية = تاريخ البداية + (عدد الأقساط − 1) شهر. عند دفع قسط يُسجل مصروفاً تحت «جمعيات».
        </p>
        <Button icon={<Plus className="size-4" />} onClick={() => setForm({})}>
          جمعية جديدة
        </Button>
      </div>

      {list.isPending ? (
        <div className="grid gap-3 sm:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Card key={i} className="px-5 py-4">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="mt-3 h-7 w-28" />
            </Card>
          ))}
        </div>
      ) : list.isError ? (
        <Card>
          <ErrorState message={list.error instanceof ApiError ? list.error.message : 'حدث خطأ غير متوقع'} onRetry={() => list.refetch()} />
        </Card>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <StatTile label="جمعيات نشطة">
              <span className="num">{active.length}</span>
            </StatTile>
            <StatTile label="المتبقي في الجمعيات النشطة">
              <MoneyText value={Money.sum(active.map((a) => a.remainingAmount))} />
            </StatTile>
            <StatTile label="أقساط متأخرة" hint="مستحقة حتى اليوم ولم تُدفع">
              <span className={cn('num', active.some((a) => a.installmentsBehind > 0) && 'text-rose-600')}>
                {active.reduce((n, a) => n + a.installmentsBehind, 0)}
              </span>
            </StatTile>
          </div>

          <ObligationsCard associations={all} onPay={setPaying} />

          <section className="flex flex-col gap-3" aria-label="الجمعيات">
            <div role="radiogroup" aria-label="الحالة" className={cn(segmented, 'self-start')}>
              {(
                [
                  ['active', `نشطة (${active.length})`],
                  ['completed', `منتهية (${all.length - active.length})`],
                  ['all', `الكل (${all.length})`],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={filter === v}
                  onClick={() => setFilter(v)}
                  className={segment(filter === v)}
                >
                  {label}
                </button>
              ))}
            </div>

            {visible.length === 0 ? (
              <Card>
                <EmptyState
                  icon={<Users className="size-7" />}
                  title={all.length ? 'لا توجد جمعيات بهذه الحالة' : 'لا توجد جمعيات'}
                  description={all.length ? undefined : 'أضف جمعيتك لتتابع أقساطها والمتبقي منها.'}
                  action={
                    !all.length && (
                      <Button icon={<Plus className="size-4" />} onClick={() => setForm({})}>
                        جمعية جديدة
                      </Button>
                    )
                  }
                />
              </Card>
            ) : (
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {visible.map((a) => (
                  <Card key={a.id} className="flex flex-col gap-3 p-4">
                    <button type="button" className="flex flex-col gap-3 text-start" onClick={() => setDetailsId(a.id)}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-800 dark:text-slate-100">{a.name}</span>
                        <span className="flex gap-1">
                          {a.installmentsBehind > 0 && <Badge tone="danger">متأخر {a.installmentsBehind}</Badge>}
                          <StatusBadge domain="association" value={a.status} />
                        </span>
                      </div>
                      <div className="flex items-end justify-between gap-2">
                        <span>
                          <span className="block text-xs text-slate-500">المتبقي</span>
                          <MoneyText value={a.remainingAmount} className="text-lg font-bold text-slate-900 dark:text-white" />
                        </span>
                        <span className="num text-xs text-slate-500">
                          القسط {a.currentInstallment} / {a.installmentsCount}
                        </span>
                      </div>
                      <ProgressBar percent={a.progressPercent} settled={a.status === 'completed'} />
                      <p className="flex flex-wrap justify-between gap-x-3 text-xs text-slate-500">
                        <span>
                          <MoneyText value={a.installmentAmount} /> شهرياً · الإجمالي <MoneyText value={a.totalAmount} />
                        </span>
                        <span>ينتهي {formatShortDate(a.endDate)}</span>
                      </p>
                    </button>
                    <div className="flex items-center justify-end gap-1 border-t border-slate-100 pt-3 dark:border-slate-800">
                      <Button size="sm" variant="ghost" aria-label="تعديل" title="تعديل" onClick={() => setForm({ association: a })} icon={<Pencil className="size-4" />} />
                      <Button size="sm" variant="ghost" aria-label="حذف" title="حذف" onClick={() => setToDelete(a)} icon={<Trash2 className="size-4" />} />
                      {a.nextInstallment && (
                        <Button size="sm" onClick={() => setPaying(a)}>
                          دفع القسط {a.nextInstallment.number}
                        </Button>
                      )}
                    </div>
                  </Card>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {form && <AssociationFormModal key={form.association?.id ?? 'new'} association={form.association} onClose={() => setForm(null)} />}
      {paying && <PaymentFormModal key={`pay-${paying.id}`} association={paying} onClose={() => setPaying(null)} />}
      {detailsId !== null && (
        <DetailsModal
          id={detailsId}
          onClose={() => setDetailsId(null)}
          onEdit={(a) => {
            setDetailsId(null);
            setForm({ association: a });
          }}
          onPay={(a) => setPaying(a)}
          onDelete={(a) => {
            setDetailsId(null);
            setToDelete(a);
          }}
        />
      )}
      <ConfirmDialog
        open={!!toDelete}
        title="حذف الجمعية"
        message={
          toDelete
            ? `سيتم حذف "${toDelete.name}" نهائياً${
                toDelete.recordedPaymentsCount ? ` مع ${toDelete.recordedPaymentsCount} قسط مسجل والمصروفات المرتبطة بها، وتعود المبالغ لمحافظها` : ''
              }.`
            : ''
        }
        confirmLabel="حذف"
        busy={remove.isPending}
        onConfirm={confirmDelete}
        onCancel={() => setToDelete(null)}
      />
    </div>
  );
}
