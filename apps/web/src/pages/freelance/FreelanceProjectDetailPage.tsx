/**
 * One project: overview (contract, collected, outstanding, deadline, progress),
 * its own stages (add, edit, reorder, move on — never a payment), payment
 * obligations and every receipt (by method; reversals kept), activity history.
 */
import { FREELANCE_RECEIPT_METHOD_LABELS, type FreelanceEvent, type FreelanceObligation, type FreelanceReceipt, type FreelanceStage } from '@pfm/shared';
import { Archive, ArchiveRestore, ArrowDown, ArrowRight, ArrowUp, Ban, HandCoins, Pencil, Plus, RotateCcw, Undo2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Badge, Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Pager, usePaged } from '../../components/ui/Pager';
import { segment, segmented } from '../../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ObligationFormModal, ProjectFormModal, ReasonModal, ReceiptFormModal, StageFormModal } from '../../features/freelance/forms';
import { useFreelanceMutations, useFreelanceProject } from '../../features/freelance/hooks';
import { EVENT_LABELS, FreelanceNav, eventText } from '../../features/freelance/nav';
import { FiguresGrid, ObligationStatusBadge, PaymentStatusBadge, PriorityBadge, ProgressBar, ProjectStatusBadge, StageStatusBadge, TagChips } from '../../features/freelance/ui';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { formatMoney } from '../../lib/money';
import { t as tl } from '@pfm/shared';
import { orDash } from '../../lib/display';

const TABS = [
  { key: 'overview', label: tl('نظرة عامة') },
  { key: 'stages', label: tl('المراحل') },
  { key: 'payments', label: tl('الدفعات والتحصيل') },
  { key: 'activity', label: tl('السجل') },
] as const;
type Tab = (typeof TABS)[number]['key'];

type Dialog =
  | { kind: 'edit' }
  | { kind: 'archive' }
  | { kind: 'stage'; stage?: FreelanceStage }
  | { kind: 'obligation'; obligation?: FreelanceObligation }
  | { kind: 'receipt'; obligationId?: number | null }
  | { kind: 'cancel'; obligation: FreelanceObligation }
  | { kind: 'reverse'; receipt: FreelanceReceipt };

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3 py-1.5 text-sm">
      <dt className="text-slate-500">{label}</dt>
      <dd className="text-end">{orDash(children)}</dd>
    </div>
  );
}

/** The project's history, newest first, a page at a time. */
function ProjectEvents({ events }: { events: FreelanceEvent[] }) {
  const { visible, pager } = usePaged(events, { initialSize: 25 });
  return (
    <>
      <ol className="divide-y divide-slate-100 dark:divide-slate-800">
        {visible.map((e) => (
          <li key={e.id} className="flex flex-wrap items-baseline gap-x-2 px-5 py-2.5 text-sm">
            <span className="font-semibold text-slate-800 dark:text-slate-100">{EVENT_LABELS[e.kind]}</span>
            <span className="min-w-0 flex-1 break-words text-xs text-slate-500">{eventText(e)}</span>
            <span className="num text-[11px] text-slate-400">{formatTimestamp(e.createdAt)}</span>
          </li>
        ))}
      </ol>
      <Pager {...pager} />
    </>
  );
}

function ReceiptLine({ r, onReverse }: { r: FreelanceReceipt; onReverse?: () => void }) {
  return (
    <li className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm', r.reversedAt && 'opacity-70')}>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="num">{formatShortDate(r.date)}</span>
          <Badge tone={r.method === 'wallet' ? 'brand' : 'neutral'} dot={false}>
            {r.method === 'wallet' ? tl('إلى {0}', [r.walletName ?? tl('محفظة')]) : tl('بدون محفظة')}
          </Badge>
          {r.reversedAt && (
            <Badge tone="neutral" dot={false}>
              <Undo2 className="me-0.5 size-3" aria-hidden />{' '}{tl('تم التراجع عنه')}
            </Badge>
          )}
        </span>
        <span className="block text-xs text-slate-500">
          {r.method === 'wallet' ? tl('دخل تحت «{0}»', [r.incomeSourceName ?? '']) : FREELANCE_RECEIPT_METHOD_LABELS.no_wallet}
          {r.notes ? ` · ${r.notes}` : ''}
          {r.reversalReason ? tl(' · السبب: {0}', [r.reversalReason]) : ''}
        </span>
      </span>
      <MoneyText value={r.amount} className={cn('font-semibold', r.reversedAt ? 'text-slate-400 line-through' : 'text-emerald-700 dark:text-emerald-400')} />
      {onReverse && !r.reversedAt && (
        <Button size="icon-sm" variant="ghost" aria-label={tl('التراجع عن التحصيل')} title={tl('التراجع عن التحصيل')} icon={<Undo2 className="size-4" />} onClick={onReverse} />
      )}
    </li>
  );
}

export function FreelanceProjectDetailPage() {
  const id = Number(useParams().id);
  const q = useFreelanceProject(id);
  const m = useFreelanceMutations();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find((t) => t.key === params.get('tab'))?.key ?? 'overview') as Tab;
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const close = () => setDialog(null);
  const fail = (e: unknown) => toast.error(e instanceof ApiError ? e.message : tl('تعذر الحفظ'));
  const p = q.data;
  if (q.isLoading) return <Skeleton className="h-72" />;
  if (q.isError || !p) return <ErrorState message={q.error instanceof ApiError ? q.error.message : tl('تعذر تحميل المشروع')} onRetry={() => void q.refetch()} />;
  const open = !p.archivedAt;
  const move = (stage: FreelanceStage, dir: -1 | 1) => {
    const ids = p.stagesList.map((s) => s.id);
    const i = ids.indexOf(stage.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    void m.reorderStages.mutateAsync({ projectId: p.id, stageIds: ids }).catch(fail);
  };
  const receiptsOf = (oid: number | null) => p.receipts.filter((r) => r.obligationId === oid);
  const advances = receiptsOf(null);

  return (
    <div className="flex flex-col gap-4">
      <FreelanceNav />
      <Card className="p-5">
        <Link to="/freelance/projects" className="mb-2 inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200">
          <ArrowRight className="size-3.5" aria-hidden />{' '}{tl('المشاريع')}
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-xl font-extrabold text-slate-900 dark:text-white">{p.name}</h2>
            <p className="text-sm text-slate-500">
              <Link to={`/freelance/clients/${p.clientId}`} className="hover:underline">
                {p.clientName}
              </Link>
              {p.serviceType ? ` · ${p.serviceType}` : ''}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <ProjectStatusBadge status={p.status} />
              <PriorityBadge priority={p.priority} />
              <PaymentStatusBadge status={p.figures.paymentStatus} />
              {p.archivedAt && <Badge tone="neutral">{tl('مؤرشف')}</Badge>}
              <TagChips tags={p.tags} />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {open && (
              <Button size="sm" variant="success" icon={<HandCoins className="size-4" />} onClick={() => setDialog({ kind: 'receipt' })}>
                {tl('تسجيل تحصيل')}
              </Button>
            )}
            {open && (
              <Button size="sm" variant="secondary" icon={<Pencil className="size-4" />} onClick={() => setDialog({ kind: 'edit' })}>
                {tl('تعديل')}
              </Button>
            )}
            <Button size="sm" variant="ghost" icon={open ? <Archive className="size-4" /> : <ArchiveRestore className="size-4" />} onClick={() => setDialog({ kind: 'archive' })}>
              {open ? tl('أرشفة') : tl('استعادة')}
            </Button>
          </div>
        </div>
      </Card>

      <div role="tablist" aria-label={tl('أقسام المشروع')} className={cn(segmented, 'w-max max-w-full overflow-x-auto')}>
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className={cn(segment(tab === t.key), 'whitespace-nowrap px-3 py-1.5 text-sm')}
            onClick={() => setParams(t.key === 'overview' ? {} : { tab: t.key }, { replace: true })}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Card className="p-5">
            <FiguresGrid f={p.figures} />
            {p.description && <p className="mt-4 whitespace-pre-wrap text-sm text-slate-600 dark:text-slate-300">{p.description}</p>}
            {p.notes && (
              <div className="mt-4 rounded-xl bg-slate-50 p-3 text-sm dark:bg-slate-800/50">
                <p className="mb-1 text-xs font-semibold text-slate-500">{tl('ملاحظات')}</p>
                <p className="whitespace-pre-wrap text-slate-700 dark:text-slate-200">{p.notes}</p>
              </div>
            )}
          </Card>
          <Card className="p-5">
            <dl className="divide-y divide-slate-100 dark:divide-slate-800">
              <Row label={tl('تاريخ البدء')}>{p.startDate ? formatShortDate(p.startDate) : '—'}</Row>
              <Row label={tl('الموعد النهائي')}>
                {p.deadline ? (
                  <span className={cn(p.daysToDeadline! < 0 && !['completed', 'cancelled'].includes(p.status) && 'font-semibold text-rose-600 dark:text-rose-400')}>
                    {formatShortDate(p.deadline)} ({p.daysToDeadline! < 0 ? tl('فات منذ {0} يوم', [-p.daysToDeadline!]) : tl('بعد {0} يوم', [p.daysToDeadline])})
                  </span>
                ) : (
                  '—'
                )}
              </Row>
              <Row label={tl('التقدم')}>
                <ProgressBar value={p.progress} label={tl('تقدم المراحل')} />
              </Row>
              <Row label={tl('المراحل')}>
                {tl('{0} من {1} منتهية', [p.stages.done, p.stages.total])}
              </Row>
              <Row label={tl('الدفعة القادمة')}>
                {p.nextDue ? (
                  <>
                    <MoneyText value={p.nextDue.remaining} /> · {formatShortDate(p.nextDue.dueDate)}
                  </>
                ) : (
                  '—'
                )}
              </Row>
            </dl>
          </Card>
        </div>
      )}

      {tab === 'stages' && (
        <Card>
          <CardHeader
            title={tl('مراحل المشروع')}
            subtitle={tl('خاصة بهذا المشروع — إنهاء مرحلة لا يسجّل أي تحصيل')}
            actions={
              open && (
                <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setDialog({ kind: 'stage' })}>
                  {tl('مرحلة')}
                </Button>
              )
            }
          />
          {p.stagesList.length === 0 ? (
            <EmptyState compact title={tl('لا مراحل بعد')} description={tl('أضف مراحل هذا المشروع بالترتيب الذي يناسبه.')} />
          ) : (
            <ol className="divide-y divide-slate-100 dark:divide-slate-800">
              {p.stagesList.map((s, i) => (
                <li key={s.id} className={cn('flex flex-wrap items-center gap-3 px-5 py-3 text-sm', s.status === 'cancelled' && 'opacity-60')}>
                  <span className="num grid size-7 shrink-0 place-items-center rounded-full bg-slate-100 text-xs font-bold dark:bg-slate-800">{i + 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-800 dark:text-slate-100">{s.name}</span>
                      <StageStatusBadge status={s.status} />
                    </span>
                    <span className="block text-xs text-slate-500">
                      {[s.startDate && tl('من {0}', [formatShortDate(s.startDate)]), s.dueDate && tl('حتى {0}', [formatShortDate(s.dueDate)]), s.completedAt && tl('أُنجزت {0}', [formatShortDate(s.completedAt)]), s.obligationIds.length && tl('{0} دفعة مرتبطة', [s.obligationIds.length])]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  {open && (
                    <span className="flex items-center gap-1">
                      <Button size="icon-sm" variant="ghost" aria-label={tl('نقل {0} لأعلى', [s.name])} disabled={i === 0 || m.reorderStages.isPending} icon={<ArrowUp className="size-4" />} onClick={() => move(s, -1)} />
                      <Button size="icon-sm" variant="ghost" aria-label={tl('نقل {0} لأسفل', [s.name])} disabled={i === p.stagesList.length - 1 || m.reorderStages.isPending} icon={<ArrowDown className="size-4" />} onClick={() => move(s, 1)} />
                      <Button size="icon-sm" variant="ghost" aria-label={tl('تعديل {0}', [s.name])} icon={<Pencil className="size-4" />} onClick={() => setDialog({ kind: 'stage', stage: s })} />
                    </span>
                  )}
                </li>
              ))}
            </ol>
          )}
        </Card>
      )}

      {tab === 'payments' && (
        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader
              title={tl('الدفعات المستحقة')}
              subtitle={tl('المتوقع من العميل — لا تحرك أي مال حتى تسجّل تحصيلها')}
              actions={
                open && (
                  <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setDialog({ kind: 'obligation' })}>
                    {tl('دفعة')}
                  </Button>
                )
              }
            />
            {p.obligations.length === 0 ? (
              <EmptyState compact title={tl('لا دفعات مجدولة')} description={tl('قسّم قيمة التعاقد إلى دفعات بمواعيدها.')} />
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {p.obligations.map((o) => (
                  <li key={o.id} className="flex flex-col gap-2 px-5 py-3">
                    <div className="flex flex-wrap items-center gap-3 text-sm">
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-slate-800 dark:text-slate-100">{o.description}</span>
                          <ObligationStatusBadge status={o.status} />
                        </span>
                        <span className="block text-xs text-slate-500">
                          {tl('استحقاق {0}{1}', [formatShortDate(o.dueDate), o.stageName ? ` · ${o.stageName}` : ''])}
                          {o.cancelReason ? tl(' · أُلغيت: {0}', [o.cancelReason]) : ''}
                        </span>
                      </span>
                      <span className="flex flex-col items-end text-xs text-slate-500">
                        <MoneyText value={o.amount} className="text-sm font-semibold text-slate-800 dark:text-slate-100" />
                        <span>
                          {tl('حُصِّل')}{' '}<MoneyText value={o.collected} />{' '}{tl('· متبقٍ')}{' '}<MoneyText value={o.remaining} />
                        </span>
                      </span>
                      {open && (
                        <span className="flex items-center gap-1">
                          {o.status !== 'paid' && o.status !== 'cancelled' && (
                            <Button size="sm" variant="success" onClick={() => setDialog({ kind: 'receipt', obligationId: o.id })}>
                              {tl('تحصيل')}
                            </Button>
                          )}
                          {o.status !== 'cancelled' && <Button size="icon-sm" variant="ghost" aria-label={tl('تعديل {0}', [o.description])} icon={<Pencil className="size-4" />} onClick={() => setDialog({ kind: 'obligation', obligation: o })} />}
                          {o.status === 'cancelled' ? (
                            <Button size="icon-sm" variant="ghost" aria-label={tl('إعادة فتح {0}', [o.description])} title={tl('إعادة فتح')} icon={<RotateCcw className="size-4" />} onClick={() => void m.reopenObligation.mutateAsync(o.id).then(() => toast.success(tl('أُعيد فتح الدفعة')), fail)} />
                          ) : (
                            Number(o.collected) === 0 && <Button size="icon-sm" variant="ghost" aria-label={tl('إلغاء {0}', [o.description])} title={tl('إلغاء الدفعة')} icon={<Ban className="size-4" />} onClick={() => setDialog({ kind: 'cancel', obligation: o })} />
                          )}
                        </span>
                      )}
                    </div>
                    {receiptsOf(o.id).length > 0 && (
                      <ul className="ms-4 divide-y divide-slate-100 border-s-2 border-slate-100 ps-3 dark:divide-slate-800 dark:border-slate-800" aria-label={tl('تحصيلات {0}', [o.description])}>
                        {receiptsOf(o.id).map((r) => (
                          <ReceiptLine key={r.id} r={r} onReverse={open ? () => setDialog({ kind: 'reverse', receipt: r }) : undefined} />
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {advances.length > 0 && (
            <Card>
              <CardHeader title={tl('دفعات مقدمة')} subtitle={tl('تحصيلات على المشروع بدون دفعة محددة')} />
              <ul className="divide-y divide-slate-100 px-5 dark:divide-slate-800">
                {advances.map((r) => (
                  <ReceiptLine key={r.id} r={r} onReverse={open ? () => setDialog({ kind: 'reverse', receipt: r }) : undefined} />
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}

      {tab === 'activity' && (
        <Card>
          <CardHeader title={tl('سجل المشروع')} subtitle={tl('كل تغيير مهم يُحفظ هنا')} />
          <ProjectEvents events={p.events} />
        </Card>
      )}

      {dialog?.kind === 'edit' && <ProjectFormModal project={p} onClose={close} />}
      {dialog?.kind === 'stage' && <StageFormModal projectId={p.id} stage={dialog.stage} onClose={close} />}
      {dialog?.kind === 'obligation' && <ObligationFormModal project={p} obligation={dialog.obligation} onClose={close} />}
      {dialog?.kind === 'receipt' && <ReceiptFormModal project={p} obligationId={dialog.obligationId} onClose={close} />}
      {dialog?.kind === 'cancel' && (
        <ReasonModal
          title={tl('إلغاء دفعة «{0}»', [dialog.obligation.description])}
          message={tl('لن تُنتظر {0} من العميل بعد الآن. تبقى الدفعة في السجل ويمكن إعادة فتحها.', [formatMoney(dialog.obligation.amount)])}
          confirmLabel={tl('إلغاء الدفعة')}
          success={tl('تم إلغاء الدفعة')}
          busy={m.cancelObligation.isPending}
          onConfirm={(reason) => m.cancelObligation.mutateAsync({ id: dialog.obligation.id, reason })}
          onClose={close}
        />
      )}
      {dialog?.kind === 'reverse' && (
        <ReasonModal
          title={tl('التراجع عن تحصيل')}
          message={
            dialog.receipt.method === 'wallet'
              ? tl('يُحذف دخل {0} من «{1}» (يقل رصيدها بنفس المبلغ مرة واحدة)، ويعود المبلغ مستحقاً. يبقى التحصيل في السجل مع السبب.', [formatMoney(dialog.receipt.amount), dialog.receipt.walletName ?? tl('المحفظة')])
              : tl('يعود {0} مستحقاً دون أي أثر على محافظك. يبقى التحصيل في السجل مع السبب.', [formatMoney(dialog.receipt.amount)])
          }
          confirmLabel={tl('تأكيد التراجع')}
          success={tl('تم التراجع عن التحصيل')}
          busy={m.reverseReceipt.isPending}
          onConfirm={(reason) => m.reverseReceipt.mutateAsync({ id: dialog.receipt.id, reason })}
          onClose={close}
        />
      )}
      <ConfirmDialog
        open={dialog?.kind === 'archive'}
        title={open ? tl('أرشفة المشروع') : tl('استعادة المشروع')}
        message={open ? tl('يُخفى المشروع من القوائم الحالية. دفعاته وتحصيلاته والدخل المسجل في المحافظ تبقى كما هي.') : tl('يعود المشروع إلى القوائم الحالية.')}
        confirmLabel={open ? tl('أرشفة') : tl('استعادة')}
        tone={open ? 'danger' : 'primary'}
        busy={m.archiveProject.isPending}
        onConfirm={() => void m.archiveProject.mutateAsync({ id: p.id, archived: open }).then(() => (toast.success(open ? tl('تمت أرشفة المشروع') : tl('تمت استعادة المشروع')), close()), fail)}
        onCancel={close}
      />
    </div>
  );
}
