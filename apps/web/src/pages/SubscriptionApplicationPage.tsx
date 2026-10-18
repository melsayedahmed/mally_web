import { type AllocationRecord, FinanceDecimal, Money, SUBSCRIPTION_CASH_ROLE_LABELS, type SubscriptionCashRecord } from '@pfm/shared';
import { formatMoney } from '../lib/money';
import { ArrowRight, CheckCircle2, ExternalLink, Link2, ListChecks, PackageCheck, Pencil, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Button } from '../components/ui/Button';
import { Badge, MoneyText } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { ErrorState, Skeleton } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { useApplication, useSubscriptionMutations } from '../features/investments/hooks';
import { InvestmentSectionNav } from '../features/investments/section-nav';
import {
  AllocationModal,
  ApplicationFormModal,
  ChargeModal,
  DeliverModal,
  FinalModal,
  LinkModal,
  PaymentModal,
  ReasonModal,
  RefundModal,
  ReviewModal,
  SubmitModal,
} from '../features/investments/subscriptions/forms';
import {
  AllocationBadge,
  ApplicationStateBadge,
  Figure,
  FigureLegend,
  MoneyOrDash,
  OfferingTypeBadge,
  PaymentBadge,
  Qty,
  RefundBadge,
  VerificationBadge,
  dateText,
  panel,
  q4,
} from '../features/investments/subscriptions/ui';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatTimestamp } from '../lib/format';

type Dialog =
  | 'edit'
  | 'submit'
  | 'payment'
  | 'refund'
  | 'charge'
  | 'allocation'
  | 'final'
  | 'review'
  | 'cancel'
  | 'reject'
  | 'delete'
  | 'complete'
  | 'unfinal'
  | 'reopen'
  | { deliver: AllocationRecord }
  | { link: AllocationRecord }
  | { undoDelivery: AllocationRecord }
  | { voidAllocation: AllocationRecord }
  | { undoCash: SubscriptionCashRecord };

/**
 * /investments/subscriptions/applications/:id — one application: its status
 * (separately: application, payment, allocation, refund), what to do next,
 * the money (actual vs pending), allocation results and delivered shares,
 * every cash record, purchases that may already be these shares, and the
 * record of changes.
 */
export function SubscriptionApplicationPage() {
  const id = Number(useParams().id);
  const q = useApplication(id);
  const navigate = useNavigate();
  const toast = useToast();
  const { applicationStep, removeApplication, allocationStep, undoCash } = useSubscriptionMutations();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const close = () => setDialog(null);
  const step = (s: Parameters<typeof applicationStep.mutateAsync>[0]['step'], body?: unknown, done = 'تم') =>
    applicationStep.mutateAsync({ id, step: s, body }).then(
      () => (toast.success(done), close()),
      (err: unknown) => toast.error(err instanceof ApiError ? err.message : 'تعذر التنفيذ'),
    );

  if (q.isPending)
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <InvestmentSectionNav />
        <Skeleton className="h-40 rounded-2xl" />
        <Skeleton className="h-64 rounded-2xl" />
      </div>
    );
  if (q.isError)
    return (
      <div className="flex flex-col gap-4">
        <InvestmentSectionNav />
        <div className={panel}>
          <ErrorState message={q.error instanceof ApiError ? q.error.message : 'تعذر تحميل الطلب'} onRetry={() => q.refetch()} />
        </div>
      </div>
    );
  const d = q.data;
  const a = d.application;
  const f = d.financials;
  const submitted = a.status === 'submitted';
  const final = a.allocationFinalOn !== null;
  const live = d.allocations.filter((l) => !l.voidedAt);
  const canRefund = (final || a.status === 'rejected' || a.status === 'cancelled') && f.expectedRefund !== null && Money.of(f.expectedRefund).isPositive();
  const canComplete = submitted && final && Money.of(f.held).isZero() && Money.of(f.undeliveredCost).isZero();

  return (
    <div className="flex flex-col gap-5">
      <InvestmentSectionNav />
      <Link to="/investments/subscriptions?tab=applications" className="inline-flex w-max items-center gap-1 text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200">
        <ArrowRight className="size-3.5" aria-hidden /> طلباتي
      </Link>

      <section className={cn(panel, 'flex flex-col gap-4 p-4 sm:p-5')} aria-labelledby="app-title">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 id="app-title" className="text-lg font-bold text-slate-900 dark:text-white">
              طلب اكتتاب:{' '}
              <Link to={`/investments/subscriptions/offerings/${d.offering.id}`} className="hover:underline">
                {d.offering.companyName}
              </Link>
              {d.offering.symbol && (
                <span className="num ms-2 text-sm font-medium text-slate-500" dir="ltr">
                  {d.offering.symbol}
                </span>
              )}
            </h1>
            <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
              <OfferingTypeBadge type={d.offering.offeringType} />
              <ApplicationStateBadge state={d.state} />
              {a.historical && <Badge tone="neutral">سجل سابق</Badge>}
              <VerificationBadge v={a.verification} />
              <span>
                {a.portfolioName} · قُدِّم {dateText(a.applicationDate)}
                {a.referenceNumber ? ` · مرجع ${a.referenceNumber}` : ''}
              </span>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {a.status === 'draft' && (
              <>
                <Button size="sm" onClick={() => setDialog('submit')}>
                  قدّمته — تسجيل التقديم
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setDialog('delete')}>
                  حذف المسودة
                </Button>
              </>
            )}
            {a.status !== 'cancelled' && a.status !== 'rejected' && (
              <Button size="sm" variant="secondary" icon={<Pencil className="size-4" />} onClick={() => setDialog('edit')}>
                تعديل
              </Button>
            )}
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="flex flex-col gap-1">
            <dt className="text-[11px] text-slate-500">حالة الطلب</dt>
            <dd>
              <ApplicationStateBadge state={d.state} />
            </dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="text-[11px] text-slate-500">الدفع</dt>
            <dd>
              <PaymentBadge s={f.paymentStatus} />
            </dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="text-[11px] text-slate-500">التخصيص</dt>
            <dd>
              <AllocationBadge s={f.allocationStatus} />
            </dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="text-[11px] text-slate-500">الاسترداد</dt>
            <dd>
              <RefundBadge s={f.refundStatus} />
            </dd>
          </div>
        </dl>
        {d.nextSteps.length > 0 && (
          <div className="rounded-xl bg-brand-50/70 p-3 dark:bg-brand-500/10">
            <p className="mb-1 flex items-center gap-1.5 text-xs font-bold text-brand-800 dark:text-brand-200">
              <ListChecks className="size-4" aria-hidden /> الخطوة التالية
            </p>
            <ul className="list-inside list-disc text-xs leading-6 text-slate-700 dark:text-slate-200">
              {d.nextSteps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </div>
        )}
        {(submitted || a.status === 'rejected' || a.status === 'cancelled') && (
          <div className="flex flex-wrap gap-2">
            {submitted && !final && (
              <Button size="sm" onClick={() => setDialog('payment')}>
                تسجيل دفع
              </Button>
            )}
            {submitted && !final && (
              <Button size="sm" variant="secondary" onClick={() => setDialog('allocation')}>
                نتيجة تخصيص
              </Button>
            )}
            {submitted && !final && (
              <Button size="sm" variant="secondary" onClick={() => setDialog('final')}>
                النتيجة نهائية
              </Button>
            )}
            {submitted && final && f.shortfall && (
              <Button size="sm" onClick={() => setDialog('payment')}>
                تسجيل الدفعة المتبقية
              </Button>
            )}
            {canRefund && (
              <Button size="sm" onClick={() => setDialog('refund')}>
                تسجيل استرداد
              </Button>
            )}
            {canRefund && (
              <Button size="sm" variant="secondary" onClick={() => setDialog('charge')}>
                رسوم محتجزة
              </Button>
            )}
            {canComplete && (
              <Button size="sm" icon={<CheckCircle2 className="size-4" />} onClick={() => setDialog('complete')}>
                إكمال الطلب
              </Button>
            )}
            {submitted && final && Money.of(f.refunded).isZero() && Money.of(f.retained).isZero() && (
              <Button size="sm" variant="ghost" onClick={() => setDialog('unfinal')}>
                النتيجة ليست نهائية
              </Button>
            )}
            {submitted && live.length === 0 && (
              <Button size="sm" variant="ghost" onClick={() => setDialog('reject')}>
                رُفض الطلب
              </Button>
            )}
            {submitted && live.length === 0 && (
              <Button size="sm" variant="ghost" onClick={() => setDialog('cancel')}>
                إلغاء الطلب
              </Button>
            )}
          </div>
        )}
        {a.status === 'draft' && (
          <Button size="sm" variant="ghost" className="w-max" onClick={() => setDialog('cancel')}>
            إلغاء المسودة
          </Button>
        )}
        {a.status === 'completed' && (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => setDialog('review')}>
              {a.outcomeReview ? 'تعديل المراجعة' : 'مراجعة النتيجة'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDialog('reopen')}>
              إعادة فتح
            </Button>
          </div>
        )}
        {(a.closedReason || a.outcomeReview) && (
          <p className="whitespace-pre-line rounded-xl bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-700 dark:bg-slate-800/40 dark:text-slate-200">
            {a.closedReason ? `السبب: ${a.closedReason}` : `مراجعتك: ${a.outcomeReview}`}
          </p>
        )}
      </section>

      <section className={cn(panel, 'flex flex-col gap-3 p-4 sm:p-5')} aria-labelledby="money-title">
        <h2 id="money-title" className="text-sm font-bold text-slate-900 dark:text-white">
          المبالغ والكميات
        </h2>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          <Figure kind="estimate" label="التمويل المطلوب" note={`${q4(a.requestedQuantity)} × ${q4(a.subscriptionPrice)}${a.expectedFees !== '0.00' ? ` + رسوم متوقعة ${a.expectedFees}` : ''}`}>
            <MoneyText value={f.requiredFunding} />
          </Figure>
          <Figure label="المدفوع فعلاً">
            <MoneyText value={f.paid} />
          </Figure>
          <Figure kind="pending" label="محجوز للطلب" note="ليس نقداً متاحاً ولا قيمة سوقية">
            <MoneyText value={f.held} />
          </Figure>
          <Figure label="المخصص" note={f.unallocatedQuantity !== null ? `غير مخصص ${f.unallocatedQuantity}` : 'قبل النتيجة النهائية'}>
            <Qty value={f.allocatedQuantity} />
          </Figure>
          <Figure label="التكلفة الفعلية للمخصص" note="السعر × الكمية + الرسوم والضرائب">
            <MoneyText value={f.allocatedCost} />
          </Figure>
          <Figure label="مستلم في المحفظة" note={new FinanceDecimal(f.linkedQuantity).gt(0) ? `منها ${f.linkedQuantity} مربوطة بعملية سابقة` : undefined}>
            <Qty value={new FinanceDecimal(f.deliveredQuantity).plus(f.linkedQuantity).toFixed(4)} />
          </Figure>
          <Figure kind="pending" label="الاسترداد المستحق" note="لا يُضاف للنقدية قبل استلامه">
            <MoneyOrDash value={f.expectedRefund} />
          </Figure>
          <Figure label="الاسترداد المستلم">
            <MoneyText value={f.refunded} />
          </Figure>
          <Figure label="رسوم احتُجزت">
            <MoneyText value={f.retained} />
          </Figure>
          {f.shortfall && (
            <Figure kind="pending" label="عجز في المدفوع" note="تكلفة الأسهم المخصصة أكبر من المحجوز">
              <span className="text-rose-700 dark:text-rose-300">
                <MoneyText value={f.shortfall} />
              </span>
            </Figure>
          )}
        </dl>
        <FigureLegend />
      </section>

      <section className={cn(panel, 'p-4 sm:p-5')} aria-labelledby="alloc-title">
        <h2 id="alloc-title" className="mb-1 text-sm font-bold text-slate-900 dark:text-white">
          نتائج التخصيص والأسهم المستلمة
        </h2>
        <p className="mb-3 text-xs text-slate-500">
          {final ? `النتيجة نهائية منذ ${dateText(a.allocationFinalOn)}${a.allocationReference ? ` — ${a.allocationReference}` : ''}.` : 'النتيجة لم تُسجَّل كنهائية بعد.'} تُضاف الأسهم إلى المحفظة عند تسجيل استلامها فقط، مرة واحدة.
        </p>
        {d.allocations.length === 0 ? (
          <p className="text-sm text-slate-500">{final ? 'لم يُخصَّص لهذا الطلب أي أسهم.' : 'لا توجد نتائج مسجلة.'}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {d.allocations.map((l) => (
              <li key={l.id} className={cn('flex flex-wrap items-center justify-between gap-2 rounded-xl p-3 ring-1 ring-slate-200/80 dark:ring-slate-800', l.voidedAt && 'opacity-60')}>
                <div className="min-w-0 text-sm">
                  <p className={cn('font-semibold text-slate-900 dark:text-white', l.voidedAt && 'line-through')}>
                    <span className="num">{q4(l.quantity)}</span> سهم × <span className="num">{q4(l.unitPrice)}</span> = <MoneyText value={l.cost} />
                    {(l.fees !== '0.00' || l.taxes !== '0.00') && <span className="text-xs font-normal text-slate-500"> (شامل رسوم {l.fees} وضرائب {l.taxes})</span>}
                  </p>
                  <p className="text-xs text-slate-500">
                    نتيجة {dateText(l.resultDate)}
                    {l.reference ? ` · ${l.reference}` : ''}
                    {l.deliveredOn ? ` · استُلمت ${dateText(l.deliveredOn)}${l.linkedExisting ? ' (مربوطة بعملية سابقة)' : ''}` : l.expectedDeliveryDate ? ` · إيداع متوقع ${dateText(l.expectedDeliveryDate)}` : ''}
                    {l.voidedAt ? ` · ملغاة: ${l.voidReason}` : ''}
                  </p>
                </div>
                {!l.voidedAt && a.status === 'submitted' && (
                  <div className="flex flex-wrap gap-1.5">
                    {!l.transactionId ? (
                      <>
                        <Button size="sm" icon={<PackageCheck className="size-4" />} onClick={() => setDialog({ deliver: l })}>
                          استلمت الأسهم
                        </Button>
                        {Money.of(f.paid).isZero() && (
                          <Button size="sm" variant="secondary" icon={<Link2 className="size-4" />} onClick={() => setDialog({ link: l })}>
                            ربط بعملية مسجلة
                          </Button>
                        )}
                        {!final && (
                          <Button size="sm" variant="ghost" onClick={() => setDialog({ voidAllocation: l })}>
                            إلغاء النتيجة
                          </Button>
                        )}
                      </>
                    ) : (
                      <Button size="sm" variant="ghost" icon={<Undo2 className="size-4" />} onClick={() => setDialog({ undoDelivery: l })}>
                        التراجع عن الاستلام
                      </Button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {d.candidates.length > 0 && a.status !== 'completed' && (
        <section className={cn(panel, 'p-4 sm:p-5')} aria-labelledby="cand-title">
          <h2 id="cand-title" className="mb-1 text-sm font-bold text-slate-900 dark:text-white">
            عمليات شراء مسجلة قد تكون أسهم هذا الطلب
          </h2>
          <p className="mb-3 text-xs text-slate-500">نفس السهم أو سعر الاكتتاب منذ تاريخ الطلب. إن كانت إحداها أسهم هذا الاكتتاب فاربطها بالتخصيص بدلاً من إضافة أسهم جديدة.</p>
          <ul className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
            {d.candidates.map((c) => (
              <li key={c.transactionId} className="flex flex-wrap justify-between gap-2 py-2">
                <span className="text-slate-800 dark:text-slate-100">
                  {dateText(c.tradeDate)} · {c.assetName}: <span className="num">{q4(c.quantity)}</span> × <span className="num">{q4(c.unitPrice)}</span>
                </span>
                <span className="flex items-center gap-2">
                  <MoneyText value={c.netAmount} />
                  {c.linked && <Badge tone="neutral">مرتبطة بسجل آخر</Badge>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className={cn(panel, 'p-4 sm:p-5')} aria-labelledby="cash-title">
        <h2 id="cash-title" className="mb-3 text-sm font-bold text-slate-900 dark:text-white">
          الحركات النقدية للطلب
        </h2>
        {d.cash.length === 0 ? (
          <p className="text-sm text-slate-500">لا توجد مدفوعات أو استردادات مسجلة — لم يُخصم شيء من أي رصيد.</p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {d.cash.map((c) => (
              <li key={c.transactionId} className={cn('flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm', c.reversedAt && 'opacity-60')}>
                <span className="min-w-0">
                  <span className={cn('font-semibold text-slate-800 dark:text-slate-100', c.reversedAt && 'line-through')}>{SUBSCRIPTION_CASH_ROLE_LABELS[c.role]}</span>
                  <span className="block text-xs text-slate-500">
                    {dateText(c.date)}
                    {c.reference ? ` · مرجع ${c.reference}` : ''}
                    {c.walletName ? ` · ${c.role === 'funding' ? 'من' : 'إلى'} ${c.walletName}` : ''}
                    {c.reversedAt ? ` · معكوسة: ${c.reversalReason}` : ''}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  <MoneyText value={c.amount} className="font-semibold" />
                  {!c.reversedAt && (c.role === 'payment' || c.role === 'refund' || c.role === 'charge') && a.status !== 'completed' && (
                    <Button size="icon-sm" variant="ghost" aria-label={`التراجع عن ${SUBSCRIPTION_CASH_ROLE_LABELS[c.role]} ${formatMoney(c.amount)}`} title="تراجع" onClick={() => setDialog({ undoCash: c })}>
                      <Undo2 className="size-4" />
                    </Button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {d.rights && (
        <section className={cn(panel, 'p-4 text-sm sm:p-5')}>
          <h2 className="mb-1 font-bold text-slate-900 dark:text-white">الحقوق المستخدمة</h2>
          <p className="text-xs text-slate-600 dark:text-slate-300">
            {q4(a.rightsQuantity)} حق من «{d.rights.action.assetName}» (المتبقي الآن {d.rights.position.remaining}).{' '}
            <Link to="/investments/subscriptions?tab=rights" className="text-brand-700 hover:underline dark:text-brand-300">
              حقوق الاكتتاب
            </Link>
          </p>
        </section>
      )}

      <details className={cn(panel, 'p-4 sm:p-5')}>
        <summary className="cursor-pointer text-sm font-bold text-slate-900 dark:text-white">تفاصيل الطلب وسجل التغييرات</summary>
        <dl className="mt-3 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
          <dt className="text-slate-500">أُنشئ</dt>
          <dd>{formatTimestamp(a.createdAt)}</dd>
          <dt className="text-slate-500">قُدِّم</dt>
          <dd>{a.submittedAt ? formatTimestamp(a.submittedAt) : '—'}</dd>
          <dt className="text-slate-500">مستند الطلب</dt>
          <dd>
            {a.documentUrl ? (
              <a href={a.documentUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-brand-700 hover:underline dark:text-brand-300">
                فتح <ExternalLink className="size-3" aria-hidden />
              </a>
            ) : (
              '—'
            )}
          </dd>
          <dt className="text-slate-500">ملاحظات</dt>
          <dd className="whitespace-pre-line">{a.notes ?? '—'}</dd>
        </dl>
        <ul className="mt-3 flex flex-col gap-1 text-xs text-slate-600 dark:text-slate-300">
          {d.history.map((h, i) => (
            <li key={i}>
              {formatTimestamp(h.changedAt)} — {h.action === 'UPDATE' ? 'تعديل' : h.action}
            </li>
          ))}
        </ul>
      </details>

      {dialog === 'edit' && <ApplicationFormModal editing={d} onClose={close} onSaved={close} />}
      {dialog === 'submit' && <SubmitModal d={d} onClose={close} />}
      {dialog === 'payment' && <PaymentModal d={d} onClose={close} />}
      {dialog === 'refund' && <RefundModal d={d} onClose={close} />}
      {dialog === 'charge' && <ChargeModal d={d} onClose={close} />}
      {dialog === 'allocation' && <AllocationModal d={d} onClose={close} />}
      {dialog === 'final' && <FinalModal d={d} onClose={close} />}
      {dialog === 'review' && <ReviewModal d={d} onClose={close} />}
      {(dialog === 'cancel' || dialog === 'reject') && (
        <ReasonModal
          title={dialog === 'cancel' ? 'إلغاء الطلب' : 'رُفض الطلب'}
          description={dialog === 'cancel' ? 'تعود الحقوق المستخدمة (إن وُجدت). المبلغ المدفوع يبقى مستحق الاسترداد حتى تسجله.' : 'كما أبلغتك الجهة. المبلغ المدفوع يبقى مستحق الاسترداد حتى تسجله.'}
          onClose={close}
          onSubmit={(reason) => applicationStep.mutateAsync({ id, step: dialog, body: { reason } })}
        />
      )}
      {dialog && typeof dialog === 'object' && 'deliver' in dialog && <DeliverModal d={d} allocation={dialog.deliver} onClose={close} />}
      {dialog && typeof dialog === 'object' && 'link' in dialog && <LinkModal d={d} allocation={dialog.link} onClose={close} />}
      {dialog && typeof dialog === 'object' && 'undoDelivery' in dialog && (
        <ReasonModal
          title="التراجع عن الاستلام"
          description={dialog.undoDelivery.linkedExisting ? 'يُفك الربط فقط؛ عملية الشراء السابقة تبقى كما هي.' : 'تُعكس عملية الشراء (تبقى في السجل مع السبب) ويعود المبلغ للمحجوز. يُرفض إن كانت عمليات لاحقة تعتمد على هذه الأسهم.'}
          onClose={close}
          onSubmit={(reason) => allocationStep.mutateAsync({ id: dialog.undoDelivery.id, step: 'undo-delivery', body: { reason } })}
        />
      )}
      {dialog && typeof dialog === 'object' && 'voidAllocation' in dialog && (
        <ReasonModal title="إلغاء نتيجة التخصيص" onClose={close} onSubmit={(reason) => allocationStep.mutateAsync({ id: dialog.voidAllocation.id, step: 'void', body: { reason } })} />
      )}
      {dialog && typeof dialog === 'object' && 'undoCash' in dialog && (
        <ReasonModal
          title={`التراجع عن ${SUBSCRIPTION_CASH_ROLE_LABELS[dialog.undoCash.role]}`}
          description="تُعكس العملية (مع حركة المحفظة المسجلة معها إن وُجدت) وتبقى في السجل مع السبب."
          onClose={close}
          onSubmit={(reason) => undoCash.mutateAsync({ id, transactionId: dialog.undoCash.transactionId, reason })}
        />
      )}
      <ConfirmDialog
        open={dialog === 'complete'}
        tone="primary"
        title="إكمال الطلب"
        message="النتيجة نهائية، كل الأسهم المخصصة مستلمة، ولم يعد أي مبلغ محجوزاً. يُغلق الطلب كمكتمل (يمكن إعادة فتحه)."
        confirmLabel="إكمال"
        busy={applicationStep.isPending}
        onCancel={close}
        onConfirm={() => step('complete', undefined, 'اكتمل الطلب')}
      />
      <ConfirmDialog
        open={dialog === 'unfinal'}
        tone="primary"
        title="النتيجة ليست نهائية"
        message="تعود النتيجة «جزئية» ولا يُحسب الاسترداد المستحق حتى تسجلها نهائية مرة أخرى."
        busy={applicationStep.isPending}
        onCancel={close}
        onConfirm={() => step('allocation-final/undo')}
      />
      <ConfirmDialog
        open={dialog === 'reopen'}
        tone="primary"
        title="إعادة فتح الطلب"
        message="يعود الطلب «مقدَّماً» لتصحيح مدفوعاته أو نتيجته، ثم تكمله من جديد."
        busy={applicationStep.isPending}
        onCancel={close}
        onConfirm={() => step('reopen', undefined, 'أُعيد فتح الطلب')}
      />
      <ConfirmDialog
        open={dialog === 'delete'}
        title="حذف المسودة"
        message="مسودة لم تُقدَّم: لا مدفوعات ولا نتائج عليها."
        confirmLabel="حذف"
        busy={removeApplication.isPending}
        onCancel={close}
        onConfirm={() =>
          removeApplication.mutateAsync(id).then(
            () => (toast.success('حُذفت المسودة'), navigate('/investments/subscriptions?tab=applications')),
            (err: unknown) => toast.error(err instanceof ApiError ? err.message : 'تعذر الحذف'),
          )
        }
      />
    </div>
  );
}
