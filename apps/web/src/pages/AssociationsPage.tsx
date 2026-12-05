import {
  ASSOCIATION_FREQUENCY_ADVERBS,
  type AssociationDetail,
  type AssociationInstallmentItem,
  type AssociationListItem,
  type AssociationPaymentItem,
  type AssociationPayoutItem,
  type CollectionTurn,
  type InstallmentPaymentStatus,
  Money,
  associationPeriodName,
  associationScheduleLabel,
} from '@pfm/shared';
import { formatMoney } from '../lib/money';
import { CalendarCheck, CheckCircle2, Circle, CircleDashed, HandCoins, Info, Pencil, Plus, Star, Trash2, Undo2, Users } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Button } from '../components/ui/Button';
import { Badge, Card, CardHeader, MoneyText } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { Modal } from '../components/ui/Modal';
import { EmptyState, ErrorState, Skeleton, SkeletonDetails, SkeletonList } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { AssociationFormModal, PaymentFormModal, PayoutFormModal, ReversePaymentModal, TurnCollectModal } from '../features/associations/forms';
import { useAssociationDetail, useAssociationMutations, useAssociations, useObligations } from '../features/associations/hooks';
import { StatusBadge } from '../features/settings/components';
import { ProgressBar } from '../features/settlements/SettlementDetailsModal';
import { StatTile } from '../features/transactions/charts';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { segment, segmented } from '../components/ui/Filters';
import { formatDate, formatShortDate, formatTimestamp } from '../lib/format';
import { usePeriod } from '../state/period';
import { t as tl } from '@pfm/shared';

type Filter = 'all' | 'active' | 'completed';

/** مدفوع / مدفوع جزئياً / غير مدفوع — never color alone (icon + words). */
function InstallmentStatusBadge({ status }: { status: InstallmentPaymentStatus }) {
  if (status === 'paid') {
    return (
      <Badge tone="success" dot={false}>
        <CheckCircle2 className="me-0.5 size-3" aria-hidden />{' '}{tl('مدفوع')}
      </Badge>
    );
  }
  if (status === 'partial') {
    return (
      <Badge tone="brand" dot={false}>
        <CircleDashed className="me-0.5 size-3" aria-hidden />{' '}{tl('مدفوع جزئياً')}
      </Badge>
    );
  }
  return (
    <Badge tone="warning" dot={false}>
      <Circle className="me-0.5 size-3" aria-hidden />{' '}{tl('غير مدفوع')}
    </Badge>
  );
}

/** «مدفوع 500 من 2,000 · المتبقي 1,500» for a partly paid installment. */
function PartialLine({ paid, amount, remaining, className }: { paid: string; amount: string; remaining: string; className?: string }) {
  return (
    <span className={cn('text-xs text-slate-500', className)}>
      {tl('مدفوع')}{' '}<MoneyText value={paid} className="font-semibold text-slate-700 dark:text-slate-200" />{' '}{tl('من')}{' '}<MoneyText value={amount} />{' '}{tl('· المتبقي{0}', [' '])}
      <MoneyText value={remaining} className="font-semibold text-slate-700 dark:text-slate-200" />
    </span>
  );
}

function ObligationsCard({ associations, onPay }: { associations: AssociationListItem[]; onPay: (a: AssociationListItem) => void }) {
  const { period } = usePeriod();
  const q = useObligations(period);
  return (
    <Card>
      <CardHeader
        title={tl('التزامات الجمعيات — {0}', [q.data?.label ?? ''])}
        subtitle={tl('كل قسط يستحق في الشهر (الجمعيات الأسبوعية وكل أسبوعين لها أكثر من قسط)')}
        actions={
          q.data && (
            <span className="flex gap-3 text-xs text-slate-500">
              <span>
                {tl('الإجمالي')}{' '}<MoneyText value={q.data.total} className="font-semibold text-slate-800 dark:text-slate-100" />
              </span>
              <span>
                {tl('المتبقي')}{' '}<MoneyText value={q.data.unpaid} className="font-semibold text-slate-800 dark:text-slate-100" />
              </span>
            </span>
          )
        }
      />
      {q.isPending ? (
        <SkeletonList rows={4} avatar={false} />
      ) : q.isError ? (
        <ErrorState message={tl('تعذر تحميل الالتزامات')} onRetry={() => q.refetch()} />
      ) : q.data.items.length === 0 ? (
        <EmptyState icon={<CalendarCheck className="size-7" />} title={tl('لا توجد أقساط مستحقة في هذا الشهر')} />
      ) : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {q.data.items.map((o) => {
            const a = associations.find((x) => x.id === o.associationId);
            const isNext = a?.nextInstallment?.number === o.installmentNumber;
            return (
              <li key={`${o.associationId}-${o.installmentNumber}`} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-slate-800 dark:text-slate-100">{o.name}</span>
                  <span className="text-xs text-slate-500">
                    {a ? associationPeriodName(a.frequency, o.installmentNumber) : tl('القسط {0}', [o.installmentNumber])}{' '}{tl('· يستحق {0}', [formatShortDate(o.dueDate)])}
                  </span>
                  {o.status === 'partial' && <PartialLine paid={o.paidAmount} amount={o.amount} remaining={o.remainingAmount} className="block" />}
                </span>
                <MoneyText value={o.amount} className="font-semibold" />
                {o.status !== 'unpaid' && <InstallmentStatusBadge status={o.status} />}
                {!o.paid && a && isNext ? (
                  <Button size="sm" onClick={() => onPay(a)}>
                    {o.status === 'partial' ? tl('إكمال') : tl('دفع')}
                  </Button>
                ) : (
                  o.status === 'unpaid' && <InstallmentStatusBadge status="unpaid" />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

/** «استلام الجمعية» during the member's turn, otherwise «دفع القسط» — decided by the server for today's period. */
type CollectTarget = { a: AssociationListItem; turn: CollectionTurn };

/** «استلام الجمعية» for the turn whose period is today (one share's amount), otherwise «دفع القسط». */
function ActionButton({ a, onPay, onCollect, size }: { a: AssociationListItem; onPay: (a: AssociationListItem) => void; onCollect: (t: CollectTarget) => void; size?: 'sm' }) {
  const turn = a.action.kind === 'collect' ? a.turns.find((t) => t.id === a.action.turnId) : undefined;
  if (turn) {
    return (
      <Button size={size} variant="success" icon={<HandCoins className="size-4" />} onClick={() => onCollect({ a, turn })}>
        {turn.collection === 'partial' ? tl('استلام المتبقي') : tl('استلام الجمعية')}{' '}<MoneyText value={a.action.amount!} className="font-bold" />
      </Button>
    );
  }
  if (a.action.kind === 'pay') {
    return (
      <Button size={size} icon={size ? undefined : <Plus className="size-4" />} onClick={() => onPay(a)}>
        {a.nextInstallment?.status === 'partial' ? tl('إكمال القسط') : tl('دفع القسط')} <MoneyText value={a.action.amount!} className="font-bold" />
      </Button>
    );
  }
  return null;
}

/** Today's period in words: «الأسبوع 3 من 10», «لم تبدأ بعد», «انتهت مدتها». */
function periodText(a: AssociationListItem): string {
  if (a.currentPeriod.state === 'upcoming') return tl('تبدأ {0}', [formatShortDate(a.startDate)]);
  if (a.currentPeriod.state === 'ended') return tl('انتهت مدتها');
  return tl('{0} من {1}', [associationPeriodName(a.frequency, a.currentPeriod.number!), a.installmentsCount]);
}

const TURN_STATUS: Record<CollectionTurn['status'], { label: string; tone: 'success' | 'brand' | 'neutral' | 'warning' }> = {
  collected: { label: tl('تم الاستلام'), tone: 'success' },
  current: { label: tl('موعده الآن'), tone: 'brand' },
  upcoming: { label: tl('قادم'), tone: 'neutral' },
  missed: { label: tl('فات موعده — لم يُسجل'), tone: 'warning' },
};

function TurnBadge({ status }: { status: CollectionTurn['status'] }) {
  const s = TURN_STATUS[status];
  return (
    <Badge tone={s.tone} dot={false}>
      {status === 'collected' ? <CheckCircle2 className="me-0.5 size-3" aria-hidden /> : <Circle className="me-0.5 size-3" aria-hidden />}
      {s.label}
    </Badge>
  );
}

/** How much of a turn was received: pending, partly or fully (the timing badge says when it is due). */
const COLLECTION_STATUS: Record<CollectionTurn['collection'], { label: string; tone: 'success' | 'warning' | 'neutral' }> = {
  pending: { label: tl('بانتظار الاستلام'), tone: 'neutral' },
  partial: { label: tl('استُلم جزئياً'), tone: 'warning' },
  received: { label: tl('استُلم بالكامل'), tone: 'success' },
};

/** «أدوار الاستلام»: each share's turn with its own amount and state, and the total across all of them. */
function TurnsList({ a, onCollect }: { a: AssociationListItem; onCollect: (t: CollectTarget) => void }) {
  return (
    <div>
      <h3 className="mb-1 font-semibold text-slate-800 dark:text-slate-100">
        {a.turnsRequired > 1 ? tl('أدوار الاستلام') : tl('دور الاستلام')} (<span className="num">{a.turnsRequired}</span>)
      </h3>
      <p className="mb-2 text-xs leading-5 text-slate-500">
        {tl('كل حصة لها دور مستقل. مبلغ الدور الواحد')}{' '}<MoneyText value={a.turnAmount} className="font-semibold text-slate-700 dark:text-slate-200" />{' '}{tl('(إجمالي الحصص{0}', [' '])}
        <span className="num">{a.totalShares}</span>{' '}{tl('× قيمة الحصة)، وإجمالي المتوقع استلامه من كل الأدوار{0}', [' '])}
        <MoneyText value={a.collectionAmount} className="font-semibold text-slate-700 dark:text-slate-200" />.
      </p>
      {a.turns.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-200 px-3 py-4 text-slate-500 dark:border-slate-700">{tl('لم تُحدد أدوار الاستلام بعد — حددها من «تعديل».')}</p>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-100 dark:divide-slate-800 dark:border-slate-800">
          {a.turns.map((t) => (
            <li key={t.id} className={cn('flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5', t.status === 'current' && 'bg-emerald-50 dark:bg-emerald-500/10')}>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold text-slate-800 dark:text-slate-100">{t.label}</span>
                <span className="text-xs text-slate-500">
                  {t.periodLabel} · {formatShortDate(t.date)}
                </span>
                {t.collection === 'partial' && (
                  <span className="block text-xs text-slate-500">
                    {tl('استُلم')}{' '}<MoneyText value={t.receivedAmount} className="font-semibold text-slate-700 dark:text-slate-200" />{' '}{tl('· المتبقي')}{' '}
                    <MoneyText value={t.remainingAmount} className="font-semibold text-slate-700 dark:text-slate-200" />
                  </span>
                )}
              </span>
              <MoneyText value={t.amount} className="font-semibold" />
              <Badge tone={COLLECTION_STATUS[t.collection].tone} dot={false}>
                {COLLECTION_STATUS[t.collection].label}
              </Badge>
              {t.collection !== 'received' && (t.status === 'current' || t.status === 'missed') && <TurnBadge status={t.status} />}
              {Money.of(t.remainingAmount).isPositive() && (
                <Button size="sm" variant={t.status === 'current' ? 'success' : 'secondary'} onClick={() => onCollect({ a, turn: t })}>
                  {t.collection === 'partial' ? tl('استلام المتبقي') : tl('استلام')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {a.turns.length > 0 && a.turns.length !== a.turnsRequired && (
        <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">{tl('عدد الأدوار لا يطابق عدد الحصص ({0}) — حدّث أدوار الاستلام من «تعديل».', [a.turnsRequired])}</p>
      )}
    </div>
  );
}

/** Every period with its dates; paid ones, today's period and each of the member's turns are marked. */
function Timeline({ a }: { a: AssociationDetail }) {
  return (
    <div>
      <h3 className="mb-2 font-semibold text-slate-800 dark:text-slate-100">{tl('الجدول الزمني')}</h3>
      <ol className="max-h-80 overflow-y-auto rounded-xl border border-slate-100 dark:border-slate-800">
        <li className="flex items-center gap-2 border-b border-slate-100 px-3 py-2 text-xs text-slate-500 dark:border-slate-800">
          <CalendarCheck className="size-3.5" aria-hidden />{' '}{tl('البداية {0}', [formatDate(a.startDate)])}
        </li>
        {a.timeline.map((p) => (
          <li
            key={p.number}
            aria-current={p.isCurrent ? 'step' : undefined}
            className={cn(
              'flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-100 px-3 py-2 last:border-b-0 dark:border-slate-800',
              p.isTurn && 'bg-emerald-50 dark:bg-emerald-500/10',
              p.isCurrent && 'ring-2 ring-inset ring-brand-500/40',
            )}
          >
            <span className={cn('w-20 shrink-0 font-semibold', p.isTurn ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-700 dark:text-slate-200')}>{p.label}</span>
            <span className="num min-w-0 flex-1 text-xs text-slate-500">
              {formatShortDate(p.start)} ← {formatShortDate(p.end)}
            </span>
            <span className="flex flex-wrap gap-1">
              {p.turn && (
                <Badge tone="success">
                  <Star className="me-0.5 size-3" aria-hidden />{' '}{tl('استلام {0} —', [p.turn.label])}{' '}<MoneyText value={p.turn.amount} />
                </Badge>
              )}
              {p.turn && <TurnBadge status={p.turn.status} />}
              {p.isCurrent && <Badge tone="brand">{tl('الحالية')}</Badge>}
              {p.paid ? (
                <Badge tone="neutral">
                  <CheckCircle2 className="me-0.5 size-3" aria-hidden />{' '}{tl('مدفوع')}
                </Badge>
              ) : p.paymentStatus === 'partial' ? (
                <Badge tone="brand" dot={false}>
                  <CircleDashed className="me-0.5 size-3" aria-hidden />{' '}{tl('مدفوع جزئياً — المتبقي')}{' '}<MoneyText value={p.remainingAmount} />
                </Badge>
              ) : null}
            </span>
          </li>
        ))}
        <li className="flex items-center gap-2 px-3 py-2 text-xs text-slate-500">
          <CheckCircle2 className="size-3.5" aria-hidden />{' '}{tl('النهاية {0}', [formatDate(a.timeline[a.timeline.length - 1]!.end)])}
        </li>
      </ol>
    </div>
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
  const { removePayout } = useAssociationMutations();
  const [editPayment, setEditPayment] = useState<AssociationPaymentItem | null>(null);
  const [toReverse, setToReverse] = useState<{ payment: AssociationPaymentItem; installment: AssociationInstallmentItem } | null>(null);
  const [receiving, setReceiving] = useState(false);
  const [collecting, setCollecting] = useState<CollectTarget | null>(null);
  const [payoutToRemove, setPayoutToRemove] = useState<AssociationPayoutItem | null>(null);
  const a = q.data;

  const confirmRemovePayout = async () => {
    if (!payoutToRemove || !a) return;
    try {
      await removePayout.mutateAsync({ id: a.id, payoutId: payoutToRemove.id });
      toast.success(tl('تم حذف الاستلام'));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : tl('تعذر الحذف'));
    }
    setPayoutToRemove(null);
  };

  // Some active payment can't be reversed yet (an older installment): say why once, under the list.
  const olderBlocked = !!a?.payments.some((p) => !p.reversedAt && !p.canReverse);

  return (
    <>
      <Modal
        open
        onClose={onClose}
        title={a?.name ?? tl('الجمعية')}
        footer={
          a && (
            <>
              <Button variant="secondary" icon={<Trash2 className="size-4" />} onClick={() => onDelete(a)}>
                {tl('حذف')}
              </Button>
              <Button variant="secondary" icon={<Pencil className="size-4" />} onClick={() => onEdit(a)}>
                {tl('تعديل')}
              </Button>
              {/* Without turns chosen, the pot can still be recorded as a free amount (as before). */}
              {a.turns.length === 0 && Money.of(a.remainingToReceive).isPositive() && (
                <Button variant="secondary" icon={<HandCoins className="size-4" />} onClick={() => setReceiving(true)}>
                  {tl('استلام الجمعية')}
                </Button>
              )}
              {a.action.kind === 'collect' && a.nextInstallment && (
                <Button variant="secondary" icon={<Plus className="size-4" />} onClick={() => onPay(a)}>
                  {a.nextInstallment.status === 'partial' ? tl('إكمال') : tl('دفع')}{' '}{tl('القسط {0}', [a.nextInstallment.number])}
                </Button>
              )}
              <ActionButton a={a} onPay={onPay} onCollect={setCollecting} />
            </>
          )
        }
      >
        {q.isPending ? (
          <SkeletonDetails />
        ) : q.isError || !a ? (
          <ErrorState message={tl('تعذر التحميل')} onRetry={() => q.refetch()} />
        ) : (
          <div className="flex flex-col gap-4 text-sm">
            <div className="rounded-xl bg-slate-50 p-4 dark:bg-slate-800/50">
              <div className="flex items-center justify-between">
                <StatusBadge domain="association" value={a.status} />
                <span className="text-xs text-slate-500">
                  <bdi className="num">
                    {a.currentInstallment} / {a.installmentsCount}
                  </bdi>{tl('{0}قسط ·', [' '])}{' '}<bdi>{periodText(a)}</bdi>
                </span>
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 text-center text-xs">
                {[
                  { l: tl('الإجمالي'), v: a.totalAmount },
                  { l: tl('المدفوع'), v: a.paidAmount },
                  { l: tl('المتبقي'), v: a.remainingAmount },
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
              {a.nextInstallment?.status === 'partial' && (
                <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">{tl('القسط {0}', [a.nextInstallment.number])}</span>
                  <InstallmentStatusBadge status="partial" />
                  <PartialLine paid={a.nextInstallment.paidAmount} amount={a.nextInstallment.amount} remaining={a.nextInstallment.remainingAmount} />
                </p>
              )}
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
              <dt className="text-slate-500">{tl('نظام الجمعية')}</dt>
              <dd className="text-end">{associationScheduleLabel(a)}</dd>
              <dt className="text-slate-500">{tl('عدد الفترات')}</dt>
              <dd className="text-end">
                <span className="num">{a.installmentsCount}</span>
              </dd>
              <dt className="text-slate-500">{tl('عدد الحصص')}</dt>
              <dd className="text-end">
                <span className="num">{a.shares}</span>
              </dd>
              <dt className="text-slate-500">{tl('القسط لكل فترة (الحصص × قيمة الحصة)')}</dt>
              <dd className="text-end">
                <MoneyText value={a.installmentAmount} className="font-semibold" />
              </dd>
              <dt className="text-slate-500">{tl('عدد أدوار الاستلام')}</dt>
              <dd className="text-end">
                <span className="num">{a.turnsRequired}</span>
              </dd>
              <dt className="text-slate-500">{tl('مبلغ الاستلام لكل دور')}</dt>
              <dd className="text-end">
                <MoneyText value={a.turnAmount} className="font-semibold" />
              </dd>
              <dt className="text-slate-500">{tl('إجمالي المتوقع استلامه')}</dt>
              <dd className="text-end">
                <MoneyText value={a.collectionAmount} className="font-semibold" />
              </dd>
              <dt className="text-slate-500">{tl('تاريخ البداية')}</dt>
              <dd className="text-end">{formatDate(a.startDate)}</dd>
              <dt className="text-slate-500">{tl('تاريخ النهاية (آخر قسط)')}</dt>
              <dd className="text-end">{formatDate(a.endDate)}</dd>
              {a.priorPaidCount > 0 && (
                <>
                  <dt className="text-slate-500">{tl('مدفوع قبل التسجيل')}</dt>
                  <dd className="num text-end">{tl('{0} قسط', [a.priorPaidCount])}</dd>
                </>
              )}
            </dl>
            <TurnsList a={a} onCollect={setCollecting} />
            <Timeline a={a} />
            <div>
              <h3 className="mb-1 font-semibold text-slate-800 dark:text-slate-100">
                {tl('الأقساط المسجلة كمصروفات (')}<span className="num">{a.installments.length}</span>)
              </h3>
              <p className="mb-2 text-xs leading-5 text-slate-500">
                {tl('كل دفعة مصروف مستقل بالمبلغ المدفوع فعلاً؛ يكتمل القسط عندما تبلغ دفعاته قيمته. التراجع عن دفعة يعيد مبلغها إلى محفظتها ويُبقيها في السجل.')}
              </p>
              {a.installments.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-200 px-3 py-4 text-slate-500 dark:border-slate-700">{tl('لم يُسجل أي قسط من التطبيق بعد.')}</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {a.installments.map((i) => (
                    <li key={i.installmentNumber} className="rounded-xl border border-slate-100 dark:border-slate-800">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-100 px-3 py-2 dark:border-slate-800">
                        <span className="min-w-0 flex-1">
                          <span className="block font-semibold text-slate-800 dark:text-slate-100">
                            {associationPeriodName(a.frequency, i.installmentNumber)} · <span className="text-xs font-normal text-slate-400">{tl('موعده {0}', [formatShortDate(i.dueDate)])}</span>
                          </span>
                          {i.status === 'partial' ? (
                            <PartialLine paid={i.paidAmount} amount={i.amount} remaining={i.remainingAmount} />
                          ) : (
                            <span className="text-xs text-slate-500">
                              <MoneyText value={i.paidAmount} />{' '}
                              {i.payments.filter((p) => !p.reversedAt).length > 1 && (
                                <>
                                  {tl('على')}{' '}<span className="num">{i.payments.filter((p) => !p.reversedAt).length}</span>{' '}{tl('دفعات')}
                                </>
                              )}
                            </span>
                          )}
                        </span>
                        <InstallmentStatusBadge status={i.status} />
                      </div>
                      <ul className="divide-y divide-slate-100 dark:divide-slate-800" aria-label={tl('دفعات {0}', [associationPeriodName(a.frequency, i.installmentNumber)])}>
                        {i.payments.map((p) => (
                          <li key={p.id} className={cn('flex items-center gap-2 px-3 py-2', p.reversedAt && 'bg-slate-50/70 dark:bg-slate-800/30')}>
                            <span className="min-w-0 flex-1 text-slate-700 dark:text-slate-200">
                              <span className="num">{formatShortDate(p.date)}</span> · {p.walletName} ·{' '}
                              <span className="text-xs text-slate-500">{p.kind === 'full' ? tl('قسط كامل') : tl('دفعة جزئية')}</span>
                              {p.reversedAt && (
                                <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                                  <Badge tone="neutral" dot={false}>
                                    <Undo2 className="me-0.5 size-3" aria-hidden />{' '}{tl('تم التراجع')}
                                  </Badge>
                                  <span>{formatTimestamp(p.reversedAt)}</span>
                                  {p.reversalReason && <span className="min-w-0 break-words">{tl('السبب: {0}', [p.reversalReason])}</span>}
                                </span>
                              )}
                              {!p.reversedAt && Money.of(p.feeAmount).isPositive() && (
                                <span className="block text-xs text-amber-700 dark:text-amber-400">{tl('+ رسوم الدفع {0}', [formatMoney(p.feeAmount)])}</span>
                              )}
                              {p.notes && <span className="block truncate text-xs text-slate-400">{p.notes}</span>}
                            </span>
                            <MoneyText value={p.amount} className={cn('font-semibold', p.reversedAt && 'text-slate-400 line-through dark:text-slate-500')} />
                            {!p.reversedAt && (
                              <>
                                <Button size="sm" variant="ghost" aria-label={tl('تعديل الدفعة')} title={tl('تعديل')} onClick={() => setEditPayment(p)} icon={<Pencil className="size-4" />} />
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  aria-label={tl('التراجع عن الدفعة')}
                                  title={p.reverseBlockedReason ?? tl('التراجع عن الدفعة')}
                                  disabled={!p.canReverse}
                                  onClick={() => setToReverse({ payment: p, installment: i })}
                                  icon={<Undo2 className="size-4" />}
                                />
                              </>
                            )}
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              )}
              {olderBlocked && <p className="mt-2 text-xs leading-5 text-slate-500">{tl('يمكن التراجع عن دفعات آخر قسط مسجل فقط؛ تراجع عن دفعات الأقساط الأحدث أولاً.')}</p>}
            </div>
            <div>
              <h3 className="mb-1 font-semibold text-slate-800 dark:text-slate-100">{tl('استلام الجمعية ({0})', [a.payouts.length])}</h3>
              <p className="mb-2 text-xs leading-5 text-slate-500">
                {tl('المستلم')}{' '}<MoneyText value={a.receivedAmount} className="font-semibold text-slate-700 dark:text-slate-200" />{' '}{tl('· المتبقي للاستلام{0}', [' '])}
                <MoneyText value={a.remainingToReceive} className="font-semibold text-slate-700 dark:text-slate-200" />{tl('. كل استلام يُسجل دخلاً بالمبلغ المستلم فعلاً ويزيد رصيد المحفظة.')}
              </p>
              {a.payouts.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-200 px-3 py-4 text-slate-500 dark:border-slate-700">{tl('لم تستلم هذه الجمعية بعد.')}</p>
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
                      <Button size="sm" variant="ghost" aria-label={tl('حذف الاستلام')} title={tl('حذف')} onClick={() => setPayoutToRemove(p)} icon={<Trash2 className="size-4" />} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </Modal>
      {receiving && a && <PayoutFormModal association={a} onClose={() => setReceiving(false)} />}
      {collecting && <TurnCollectModal association={collecting.a} turn={collecting.turn} onClose={() => setCollecting(null)} />}
      <ConfirmDialog
        open={!!payoutToRemove}
        title={tl('حذف الاستلام')}
        message={payoutToRemove ? tl('سيتم حذف استلام {0} ويُخصم من رصيد "{1}".', [formatMoney(payoutToRemove.amount), payoutToRemove.walletName]) : ''}
        confirmLabel={tl('حذف')}
        busy={removePayout.isPending}
        onConfirm={confirmRemovePayout}
        onCancel={() => setPayoutToRemove(null)}
      />
      {editPayment && a && <PaymentFormModal association={a} payment={editPayment} onClose={() => setEditPayment(null)} />}
      {toReverse && a && (
        <ReversePaymentModal association={a} installment={toReverse.installment} payment={toReverse.payment} onClose={() => setToReverse(null)} />
      )}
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
  const [collecting, setCollecting] = useState<CollectTarget | null>(null);
  // A calendar or reminder link (/associations?association=12) opens that association directly.
  const [searchParams] = useSearchParams();
  const [detailsId, setDetailsId] = useState<number | null>(() => Number(searchParams.get('association')) || null);
  const [toDelete, setToDelete] = useState<AssociationListItem | null>(null);

  const confirmDelete = async () => {
    if (!toDelete) return;
    try {
      await remove.mutateAsync(toDelete.id);
      toast.success(tl('تم حذف الجمعية'));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : tl('تعذر الحذف'));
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
          {tl('القسط لكل فترة = عدد الأفراد × قيمة الفرد، ومبلغ الاستلام = القسط × عدد الفترات. الفترة شهر أو أسبوعان أو أسبوع حسب نظام الجمعية. عند دفع قسط يُسجل مصروفاً تحت «جمعيات».')}
        </p>
        <Button icon={<Plus className="size-4" />} onClick={() => setForm({})}>
          {tl('جمعية جديدة')}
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
          <ErrorState message={list.error instanceof ApiError ? list.error.message : tl('حدث خطأ غير متوقع')} onRetry={() => list.refetch()} />
        </Card>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <StatTile label={tl('جمعيات نشطة')}>
              <span className="num">{active.length}</span>
            </StatTile>
            <StatTile label={tl('المتبقي في الجمعيات النشطة')}>
              <MoneyText value={Money.sum(active.map((a) => a.remainingAmount))} />
            </StatTile>
            <StatTile label={tl('أقساط متأخرة')} hint={tl('مستحقة حتى اليوم ولم تُدفع')}>
              <span className={cn('num', active.some((a) => a.installmentsBehind > 0) && 'text-rose-600')}>
                {active.reduce((n, a) => n + a.installmentsBehind, 0)}
              </span>
            </StatTile>
          </div>

          <ObligationsCard associations={all} onPay={setPaying} />

          <section className="flex flex-col gap-3" aria-label={tl('الجمعيات')}>
            <div role="radiogroup" aria-label={tl('الحالة')} className={cn(segmented, 'self-start')}>
              {(
                [
                  ['active', tl('نشطة ({0})', [active.length])],
                  ['completed', tl('منتهية ({0})', [all.length - active.length])],
                  ['all', tl('الكل ({0})', [all.length])],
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
                  title={all.length ? tl('لا توجد جمعيات بهذه الحالة') : tl('لا توجد جمعيات')}
                  description={all.length ? undefined : tl('أضف جمعيتك لتتابع أقساطها والمتبقي منها.')}
                  action={
                    !all.length && (
                      <Button icon={<Plus className="size-4" />} onClick={() => setForm({})}>
                        {tl('جمعية جديدة')}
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
                      {/* Wraps: on a narrow phone the badges move under the name instead of widening the card. */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-800 dark:text-slate-100">{a.name}</span>
                        <span className="flex flex-wrap gap-1">
                          {a.installmentsBehind > 0 && <Badge tone="danger">{tl('متأخر {0}', [a.installmentsBehind])}</Badge>}
                          <Badge tone="neutral" dot={false}>
                            {associationScheduleLabel(a)}
                          </Badge>
                          <StatusBadge domain="association" value={a.status} />
                        </span>
                      </div>
                      <div className="flex items-end justify-between gap-2">
                        <span>
                          <span className="block text-xs text-slate-500">{tl('المتبقي')}</span>
                          <MoneyText value={a.remainingAmount} className="text-lg font-bold text-slate-900 dark:text-white" />
                        </span>
                        <span className="num text-end text-xs text-slate-500">
                          {tl('القسط {0} / {1}', [a.currentInstallment, a.installmentsCount])}
                          <bdi className="block">{periodText(a)}</bdi>
                        </span>
                      </div>
                      <ProgressBar percent={a.progressPercent} settled={a.status === 'completed'} />
                      {a.nextInstallment?.status === 'partial' && (
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <InstallmentStatusBadge status="partial" />
                          <PartialLine paid={a.nextInstallment.paidAmount} amount={a.nextInstallment.amount} remaining={a.nextInstallment.remainingAmount} />
                        </span>
                      )}
                      <p className="flex flex-wrap justify-between gap-x-3 text-xs text-slate-500">
                        <span>
                          <MoneyText value={a.installmentAmount} />{' '}{tl('{0} · الإجمالي', [ASSOCIATION_FREQUENCY_ADVERBS[a.frequency]])}{' '}<MoneyText value={a.totalAmount} />
                        </span>
                        <span>{tl('ينتهي {0}', [formatShortDate(a.endDate)])}</span>
                      </p>
                    </button>
                    <div className="flex items-center justify-end gap-1 border-t border-slate-100 pt-3 dark:border-slate-800">
                      <Button size="sm" variant="ghost" aria-label={tl('تعديل')} title={tl('تعديل')} onClick={() => setForm({ association: a })} icon={<Pencil className="size-4" />} />
                      <Button size="sm" variant="ghost" aria-label={tl('حذف')} title={tl('حذف')} onClick={() => setToDelete(a)} icon={<Trash2 className="size-4" />} />
                      <ActionButton a={a} size="sm" onPay={setPaying} onCollect={setCollecting} />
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
      {collecting && <TurnCollectModal key={`collect-${collecting.turn.id}`} association={collecting.a} turn={collecting.turn} onClose={() => setCollecting(null)} />}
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
        title={tl('حذف الجمعية')}
        message={
          toDelete
            ? tl('سيتم حذف "{0}" نهائياً{1}.', [toDelete.name, toDelete.recordedPaymentsCount ? tl(' مع {0} دفعة مسجلة والمصروفات المرتبطة بها، وتعود المبالغ لمحافظها', [toDelete.recordedPaymentsCount]) : ''])
            : ''
        }
        confirmLabel={tl('حذف')}
        busy={remove.isPending}
        onConfirm={confirmDelete}
        onCancel={() => setToDelete(null)}
      />
    </div>
  );
}
