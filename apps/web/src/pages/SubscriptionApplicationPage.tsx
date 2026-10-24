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
import { t } from '@pfm/shared';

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
  const step = (s: Parameters<typeof applicationStep.mutateAsync>[0]['step'], body?: unknown, done = t('تم')) =>
    applicationStep.mutateAsync({ id, step: s, body }).then(
      () => (toast.success(done), close()),
      (err: unknown) => toast.error(err instanceof ApiError ? err.message : t('تعذر التنفيذ')),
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
          <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل الطلب')} onRetry={() => q.refetch()} />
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
        <ArrowRight className="size-3.5" aria-hidden />{' '}{t('طلباتي')}
      </Link>

      <section className={cn(panel, 'flex flex-col gap-4 p-4 sm:p-5')} aria-labelledby="app-title">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 id="app-title" className="text-lg font-bold text-slate-900 dark:text-white">
              {t('طلب اكتتاب:{0}', [' '])}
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
              {a.historical && <Badge tone="neutral">{t('سجل سابق')}</Badge>}
              <VerificationBadge v={a.verification} />
              <span>
                {t('{0} · قُدِّم {1}', [a.portfolioName, dateText(a.applicationDate)])}
                {a.referenceNumber ? t(' · مرجع {0}', [a.referenceNumber]) : ''}
              </span>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {a.status === 'draft' && (
              <>
                <Button size="sm" onClick={() => setDialog('submit')}>
                  {t('قدّمته — تسجيل التقديم')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setDialog('delete')}>
                  {t('حذف المسودة')}
                </Button>
              </>
            )}
            {a.status !== 'cancelled' && a.status !== 'rejected' && (
              <Button size="sm" variant="secondary" icon={<Pencil className="size-4" />} onClick={() => setDialog('edit')}>
                {t('تعديل')}
              </Button>
            )}
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="flex flex-col gap-1">
            <dt className="text-[11px] text-slate-500">{t('حالة الطلب')}</dt>
            <dd>
              <ApplicationStateBadge state={d.state} />
            </dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="text-[11px] text-slate-500">{t('الدفع')}</dt>
            <dd>
              <PaymentBadge s={f.paymentStatus} />
            </dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="text-[11px] text-slate-500">{t('التخصيص')}</dt>
            <dd>
              <AllocationBadge s={f.allocationStatus} />
            </dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="text-[11px] text-slate-500">{t('الاسترداد')}</dt>
            <dd>
              <RefundBadge s={f.refundStatus} />
            </dd>
          </div>
        </dl>
        {d.nextSteps.length > 0 && (
          <div className="rounded-xl bg-brand-50/70 p-3 dark:bg-brand-500/10">
            <p className="mb-1 flex items-center gap-1.5 text-xs font-bold text-brand-800 dark:text-brand-200">
              <ListChecks className="size-4" aria-hidden />{' '}{t('الخطوة التالية')}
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
                {t('تسجيل دفع')}
              </Button>
            )}
            {submitted && !final && (
              <Button size="sm" variant="secondary" onClick={() => setDialog('allocation')}>
                {t('نتيجة تخصيص')}
              </Button>
            )}
            {submitted && !final && (
              <Button size="sm" variant="secondary" onClick={() => setDialog('final')}>
                {t('النتيجة نهائية')}
              </Button>
            )}
            {submitted && final && f.shortfall && (
              <Button size="sm" onClick={() => setDialog('payment')}>
                {t('تسجيل الدفعة المتبقية')}
              </Button>
            )}
            {canRefund && (
              <Button size="sm" onClick={() => setDialog('refund')}>
                {t('تسجيل استرداد')}
              </Button>
            )}
            {canRefund && (
              <Button size="sm" variant="secondary" onClick={() => setDialog('charge')}>
                {t('رسوم محتجزة')}
              </Button>
            )}
            {canComplete && (
              <Button size="sm" icon={<CheckCircle2 className="size-4" />} onClick={() => setDialog('complete')}>
                {t('إكمال الطلب')}
              </Button>
            )}
            {submitted && final && Money.of(f.refunded).isZero() && Money.of(f.retained).isZero() && (
              <Button size="sm" variant="ghost" onClick={() => setDialog('unfinal')}>
                {t('النتيجة ليست نهائية')}
              </Button>
            )}
            {submitted && live.length === 0 && (
              <Button size="sm" variant="ghost" onClick={() => setDialog('reject')}>
                {t('رُفض الطلب')}
              </Button>
            )}
            {submitted && live.length === 0 && (
              <Button size="sm" variant="ghost" onClick={() => setDialog('cancel')}>
                {t('إلغاء الطلب')}
              </Button>
            )}
          </div>
        )}
        {a.status === 'draft' && (
          <Button size="sm" variant="ghost" className="w-max" onClick={() => setDialog('cancel')}>
            {t('إلغاء المسودة')}
          </Button>
        )}
        {a.status === 'completed' && (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => setDialog('review')}>
              {a.outcomeReview ? t('تعديل المراجعة') : t('مراجعة النتيجة')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDialog('reopen')}>
              {t('إعادة فتح')}
            </Button>
          </div>
        )}
        {(a.closedReason || a.outcomeReview) && (
          <p className="whitespace-pre-line rounded-xl bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-700 dark:bg-slate-800/40 dark:text-slate-200">
            {a.closedReason ? t('السبب: {0}', [a.closedReason]) : t('مراجعتك: {0}', [a.outcomeReview])}
          </p>
        )}
      </section>

      <section className={cn(panel, 'flex flex-col gap-3 p-4 sm:p-5')} aria-labelledby="money-title">
        <h2 id="money-title" className="text-sm font-bold text-slate-900 dark:text-white">
          {t('المبالغ والكميات')}
        </h2>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          <Figure kind="estimate" label={t('التمويل المطلوب')} note={`${q4(a.requestedQuantity)} × ${q4(a.subscriptionPrice)}${a.expectedFees !== '0.00' ? t(' + رسوم متوقعة {0}', [a.expectedFees]) : ''}`}>
            <MoneyText value={f.requiredFunding} />
          </Figure>
          <Figure label={t('المدفوع فعلاً')}>
            <MoneyText value={f.paid} />
          </Figure>
          <Figure kind="pending" label={t('محجوز للطلب')} note={t('ليس نقداً متاحاً ولا قيمة سوقية')}>
            <MoneyText value={f.held} />
          </Figure>
          <Figure label={t('المخصص')} note={f.unallocatedQuantity !== null ? t('غير مخصص {0}', [f.unallocatedQuantity]) : t('قبل النتيجة النهائية')}>
            <Qty value={f.allocatedQuantity} />
          </Figure>
          <Figure label={t('التكلفة الفعلية للمخصص')} note={t('السعر × الكمية + الرسوم والضرائب')}>
            <MoneyText value={f.allocatedCost} />
          </Figure>
          <Figure label={t('مستلم في المحفظة')} note={new FinanceDecimal(f.linkedQuantity).gt(0) ? t('منها {0} مربوطة بعملية سابقة', [f.linkedQuantity]) : undefined}>
            <Qty value={new FinanceDecimal(f.deliveredQuantity).plus(f.linkedQuantity).toFixed(4)} />
          </Figure>
          <Figure kind="pending" label={t('الاسترداد المستحق')} note={t('لا يُضاف للنقدية قبل استلامه')}>
            <MoneyOrDash value={f.expectedRefund} />
          </Figure>
          <Figure label={t('الاسترداد المستلم')}>
            <MoneyText value={f.refunded} />
          </Figure>
          <Figure label={t('رسوم احتُجزت')}>
            <MoneyText value={f.retained} />
          </Figure>
          {f.shortfall && (
            <Figure kind="pending" label={t('عجز في المدفوع')} note={t('تكلفة الأسهم المخصصة أكبر من المحجوز')}>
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
          {t('نتائج التخصيص والأسهم المستلمة')}
        </h2>
        <p className="mb-3 text-xs text-slate-500">
          {final ? t('النتيجة نهائية منذ {0}{1}.', [dateText(a.allocationFinalOn), a.allocationReference ? ` — ${a.allocationReference}` : '']) : t('النتيجة لم تُسجَّل كنهائية بعد.')}{' '}{t('تُضاف الأسهم إلى المحفظة عند تسجيل استلامها فقط، مرة واحدة.')}
        </p>
        {d.allocations.length === 0 ? (
          <p className="text-sm text-slate-500">{final ? t('لم يُخصَّص لهذا الطلب أي أسهم.') : t('لا توجد نتائج مسجلة.')}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {d.allocations.map((l) => (
              <li key={l.id} className={cn('flex flex-wrap items-center justify-between gap-2 rounded-xl p-3 ring-1 ring-slate-200/80 dark:ring-slate-800', l.voidedAt && 'opacity-60')}>
                <div className="min-w-0 text-sm">
                  <p className={cn('font-semibold text-slate-900 dark:text-white', l.voidedAt && 'line-through')}>
                    <span className="num">{q4(l.quantity)}</span>{' '}{t('سهم ×')}{' '}<span className="num">{q4(l.unitPrice)}</span> = <MoneyText value={l.cost} />
                    {(l.fees !== '0.00' || l.taxes !== '0.00') && <span className="text-xs font-normal text-slate-500">{' '}{t('(شامل رسوم {0} وضرائب {1})', [l.fees, l.taxes])}</span>}
                  </p>
                  <p className="text-xs text-slate-500">
                    {t('نتيجة {0}{1}', [dateText(l.resultDate), l.reference ? ` · ${l.reference}` : ''])}
                    {l.deliveredOn ? t(' · استُلمت {0}{1}', [dateText(l.deliveredOn), l.linkedExisting ? t(' (مربوطة بعملية سابقة)') : '']) : l.expectedDeliveryDate ? t(' · إيداع متوقع {0}', [dateText(l.expectedDeliveryDate)]) : ''}
                    {l.voidedAt ? t(' · ملغاة: {0}', [l.voidReason]) : ''}
                  </p>
                </div>
                {!l.voidedAt && a.status === 'submitted' && (
                  <div className="flex flex-wrap gap-1.5">
                    {!l.transactionId ? (
                      <>
                        <Button size="sm" icon={<PackageCheck className="size-4" />} onClick={() => setDialog({ deliver: l })}>
                          {t('استلمت الأسهم')}
                        </Button>
                        {Money.of(f.paid).isZero() && (
                          <Button size="sm" variant="secondary" icon={<Link2 className="size-4" />} onClick={() => setDialog({ link: l })}>
                            {t('ربط بعملية مسجلة')}
                          </Button>
                        )}
                        {!final && (
                          <Button size="sm" variant="ghost" onClick={() => setDialog({ voidAllocation: l })}>
                            {t('إلغاء النتيجة')}
                          </Button>
                        )}
                      </>
                    ) : (
                      <Button size="sm" variant="ghost" icon={<Undo2 className="size-4" />} onClick={() => setDialog({ undoDelivery: l })}>
                        {t('التراجع عن الاستلام')}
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
            {t('عمليات شراء مسجلة قد تكون أسهم هذا الطلب')}
          </h2>
          <p className="mb-3 text-xs text-slate-500">{t('نفس السهم أو سعر الاكتتاب منذ تاريخ الطلب. إن كانت إحداها أسهم هذا الاكتتاب فاربطها بالتخصيص بدلاً من إضافة أسهم جديدة.')}</p>
          <ul className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
            {d.candidates.map((c) => (
              <li key={c.transactionId} className="flex flex-wrap justify-between gap-2 py-2">
                <span className="text-slate-800 dark:text-slate-100">
                  {dateText(c.tradeDate)} · {c.assetName}: <span className="num">{q4(c.quantity)}</span> × <span className="num">{q4(c.unitPrice)}</span>
                </span>
                <span className="flex items-center gap-2">
                  <MoneyText value={c.netAmount} />
                  {c.linked && <Badge tone="neutral">{t('مرتبطة بسجل آخر')}</Badge>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className={cn(panel, 'p-4 sm:p-5')} aria-labelledby="cash-title">
        <h2 id="cash-title" className="mb-3 text-sm font-bold text-slate-900 dark:text-white">
          {t('الحركات النقدية للطلب')}
        </h2>
        {d.cash.length === 0 ? (
          <p className="text-sm text-slate-500">{t('لا توجد مدفوعات أو استردادات مسجلة — لم يُخصم شيء من أي رصيد.')}</p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {d.cash.map((c) => (
              <li key={c.transactionId} className={cn('flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm', c.reversedAt && 'opacity-60')}>
                <span className="min-w-0">
                  <span className={cn('font-semibold text-slate-800 dark:text-slate-100', c.reversedAt && 'line-through')}>{SUBSCRIPTION_CASH_ROLE_LABELS[c.role]}</span>
                  <span className="block text-xs text-slate-500">
                    {dateText(c.date)}
                    {c.reference ? t(' · مرجع {0}', [c.reference]) : ''}
                    {c.walletName ? ` · ${c.role === 'funding' ? t('من') : t('إلى')} ${c.walletName}` : ''}
                    {c.reversedAt ? t(' · معكوسة: {0}', [c.reversalReason]) : ''}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  <MoneyText value={c.amount} className="font-semibold" />
                  {!c.reversedAt && (c.role === 'payment' || c.role === 'refund' || c.role === 'charge') && a.status !== 'completed' && (
                    <Button size="icon-sm" variant="ghost" aria-label={t('التراجع عن {0} {1}', [SUBSCRIPTION_CASH_ROLE_LABELS[c.role], formatMoney(c.amount)])} title={t('تراجع')} onClick={() => setDialog({ undoCash: c })}>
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
          <h2 className="mb-1 font-bold text-slate-900 dark:text-white">{t('الحقوق المستخدمة')}</h2>
          <p className="text-xs text-slate-600 dark:text-slate-300">
            {t('{0} حق من «{1}» (المتبقي الآن {2}).{3}', [q4(a.rightsQuantity), d.rights.action.assetName, d.rights.position.remaining, ' '])}
            <Link to="/investments/subscriptions?tab=rights" className="text-brand-700 hover:underline dark:text-brand-300">
              {t('حقوق الاكتتاب')}
            </Link>
          </p>
        </section>
      )}

      <details className={cn(panel, 'p-4 sm:p-5')}>
        <summary className="cursor-pointer text-sm font-bold text-slate-900 dark:text-white">{t('تفاصيل الطلب وسجل التغييرات')}</summary>
        <dl className="mt-3 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
          <dt className="text-slate-500">{t('أُنشئ')}</dt>
          <dd>{formatTimestamp(a.createdAt)}</dd>
          <dt className="text-slate-500">{t('قُدِّم')}</dt>
          <dd>{a.submittedAt ? formatTimestamp(a.submittedAt) : '—'}</dd>
          <dt className="text-slate-500">{t('مستند الطلب')}</dt>
          <dd>
            {a.documentUrl ? (
              <a href={a.documentUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-brand-700 hover:underline dark:text-brand-300">
                {t('فتح')}{' '}<ExternalLink className="size-3" aria-hidden />
              </a>
            ) : (
              '—'
            )}
          </dd>
          <dt className="text-slate-500">{t('ملاحظات')}</dt>
          <dd className="whitespace-pre-line">{a.notes ?? '—'}</dd>
        </dl>
        <ul className="mt-3 flex flex-col gap-1 text-xs text-slate-600 dark:text-slate-300">
          {d.history.map((h, i) => (
            <li key={i}>
              {formatTimestamp(h.changedAt)} — {h.action === 'UPDATE' ? t('تعديل') : h.action}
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
          title={dialog === 'cancel' ? t('إلغاء الطلب') : t('رُفض الطلب')}
          description={dialog === 'cancel' ? t('تعود الحقوق المستخدمة (إن وُجدت). المبلغ المدفوع يبقى مستحق الاسترداد حتى تسجله.') : t('كما أبلغتك الجهة. المبلغ المدفوع يبقى مستحق الاسترداد حتى تسجله.')}
          onClose={close}
          onSubmit={(reason) => applicationStep.mutateAsync({ id, step: dialog, body: { reason } })}
        />
      )}
      {dialog && typeof dialog === 'object' && 'deliver' in dialog && <DeliverModal d={d} allocation={dialog.deliver} onClose={close} />}
      {dialog && typeof dialog === 'object' && 'link' in dialog && <LinkModal d={d} allocation={dialog.link} onClose={close} />}
      {dialog && typeof dialog === 'object' && 'undoDelivery' in dialog && (
        <ReasonModal
          title={t('التراجع عن الاستلام')}
          description={dialog.undoDelivery.linkedExisting ? t('يُفك الربط فقط؛ عملية الشراء السابقة تبقى كما هي.') : t('تُعكس عملية الشراء (تبقى في السجل مع السبب) ويعود المبلغ للمحجوز. يُرفض إن كانت عمليات لاحقة تعتمد على هذه الأسهم.')}
          onClose={close}
          onSubmit={(reason) => allocationStep.mutateAsync({ id: dialog.undoDelivery.id, step: 'undo-delivery', body: { reason } })}
        />
      )}
      {dialog && typeof dialog === 'object' && 'voidAllocation' in dialog && (
        <ReasonModal title={t('إلغاء نتيجة التخصيص')} onClose={close} onSubmit={(reason) => allocationStep.mutateAsync({ id: dialog.voidAllocation.id, step: 'void', body: { reason } })} />
      )}
      {dialog && typeof dialog === 'object' && 'undoCash' in dialog && (
        <ReasonModal
          title={t('التراجع عن {0}', [SUBSCRIPTION_CASH_ROLE_LABELS[dialog.undoCash.role]])}
          description={t('تُعكس العملية (مع حركة المحفظة المسجلة معها إن وُجدت) وتبقى في السجل مع السبب.')}
          onClose={close}
          onSubmit={(reason) => undoCash.mutateAsync({ id, transactionId: dialog.undoCash.transactionId, reason })}
        />
      )}
      <ConfirmDialog
        open={dialog === 'complete'}
        tone="primary"
        title={t('إكمال الطلب')}
        message={t('النتيجة نهائية، كل الأسهم المخصصة مستلمة، ولم يعد أي مبلغ محجوزاً. يُغلق الطلب كمكتمل (يمكن إعادة فتحه).')}
        confirmLabel={t('إكمال')}
        busy={applicationStep.isPending}
        onCancel={close}
        onConfirm={() => step('complete', undefined, t('اكتمل الطلب'))}
      />
      <ConfirmDialog
        open={dialog === 'unfinal'}
        tone="primary"
        title={t('النتيجة ليست نهائية')}
        message={t('تعود النتيجة «جزئية» ولا يُحسب الاسترداد المستحق حتى تسجلها نهائية مرة أخرى.')}
        busy={applicationStep.isPending}
        onCancel={close}
        onConfirm={() => step('allocation-final/undo')}
      />
      <ConfirmDialog
        open={dialog === 'reopen'}
        tone="primary"
        title={t('إعادة فتح الطلب')}
        message={t('يعود الطلب «مقدَّماً» لتصحيح مدفوعاته أو نتيجته، ثم تكمله من جديد.')}
        busy={applicationStep.isPending}
        onCancel={close}
        onConfirm={() => step('reopen', undefined, t('أُعيد فتح الطلب'))}
      />
      <ConfirmDialog
        open={dialog === 'delete'}
        title={t('حذف المسودة')}
        message={t('مسودة لم تُقدَّم: لا مدفوعات ولا نتائج عليها.')}
        confirmLabel={t('حذف')}
        busy={removeApplication.isPending}
        onCancel={close}
        onConfirm={() =>
          removeApplication.mutateAsync(id).then(
            () => (toast.success(t('حُذفت المسودة')), navigate('/investments/subscriptions?tab=applications')),
            (err: unknown) => toast.error(err instanceof ApiError ? err.message : t('تعذر الحذف')),
          )
        }
      />
    </div>
  );
}
