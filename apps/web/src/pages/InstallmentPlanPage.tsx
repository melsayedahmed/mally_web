import { INSTALLMENT_METHOD_LABELS, INSTALLMENT_RATE_BASIS_LABELS, type InstallmentEvent, type InstallmentPlanDetail, Money } from '@pfm/shared';
import { formatMoney } from '../lib/money';
import { MoneyCurrency, useFormatMoney } from '../lib/currency';
import { ArrowRight, Ban, CalendarCog, CircleCheck, History, Lock, Pencil, Trash2, Undo2, Wallet, Zap } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link, useParams } from 'react-router';
import { Button } from '../components/ui/Button';
import { Badge, Card, CardHeader, MoneyText } from '../components/ui/Card';
import { EmptyState, ErrorState, SkeletonPage } from '../components/ui/States';
import { type RepaymentToReverse, ReverseRepaymentModal } from '../features/credit-cards/forms';
import { useCreditCard, useInstallmentPlan } from '../features/credit-cards/hooks';
import { DeletePurchaseModal, UndoDownPaymentModal } from '../features/credit-cards/delete-purchase';
import { InstallmentLineModal } from '../features/credit-cards/installment-line';
import { CancelPlanModal, EditPlanModal, LINE_STATUS, PLAN_STATUS, PayInstallmentsModal, PlanProgress, RescheduleModal, SettleModal, lineTitle } from '../features/credit-cards/installments';
import { CardsSectionNav } from '../features/credit-cards/ui';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatDate, formatShortDate, formatTimestamp } from '../lib/format';
import { t } from '@pfm/shared';

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : t('حدث خطأ غير متوقع'));

function Figure({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'danger' | 'good' }) {
  return (
    <div className="min-w-0 rounded-xl bg-slate-50 px-3.5 py-3 dark:bg-slate-800/50">
      <dt className="truncate text-xs text-slate-500">{label}</dt>
      <dd className={cn('mt-1 truncate text-base font-bold', tone === 'danger' ? 'text-rose-600 dark:text-rose-400' : tone === 'good' ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-900 dark:text-white')}>{value}</dd>
      {hint && <dd className="mt-0.5 truncate text-[11px] text-slate-400">{hint}</dd>}
    </div>
  );
}

const EVENT_LABELS: Record<InstallmentEvent['kind'], string> = {
  created: t('إنشاء الخطة'),
  edited: t('تعديل البيانات'),
  rescheduled: t('إعادة جدولة'),
  settled: t('سداد مبكر'),
  cancelled: t('إلغاء'),
  paid: t('اكتمال سداد'),
  payment_reversed: t('تراجع عن سداد'),
  renumbered: t('تغيير رقم قسط'),
  payment_assigned: t('سداد قسط محدد'),
};

/** `currency`: the plan's (its card's) — every amount of the history is in it. */
function eventText(e: InstallmentEvent, count: number, currency: string): string {
  const d = e.detail as Record<string, unknown>;
  const money = (v: unknown) => (typeof v === 'string' ? formatMoney(v, { currency }) : '—');
  switch (e.kind) {
    case 'created':
      return t('{0} على {1} قسط ({2} للقسط)', [money(d.totalPayable), String(d.count), money(d.regularAmount)]);
    case 'rescheduled': {
      if (d.action === 'down_payment_undone') {
        return t('التراجع عن المقدم {0}: عاد إلى المبلغ الممول{1}', [money(d.downPayment), d.reason ? ` — ${String(d.reason)}` : '']);
      }
      const after = (d.after ?? {}) as Record<string, unknown>;
      return t('{0} قسط جديد بقيمة {1}{2}', [String(after.count), money(after.regularAmount), d.reason ? ` — ${String(d.reason)}` : '']);
    }
    case 'settled':
      return t('مبلغ السداد المبكر {0}{1}', [money(d.total), Money.of(String(d.interestWaived ?? '0')).isPositive() ? t(' — فوائد مُعفاة {0}', [money(d.interestWaived)]) : '']);
    case 'cancelled':
      if (d.action === 'deleted') {
        const back = Array.isArray(d.walletRefunds) ? (d.walletRefunds as { walletName: string; amount: string }[]) : [];
        const n = Array.isArray(d.reversedPayments) ? d.reversedPayments.length : 0;
        return t('حذف عملية الشراء — {0}{1}{2}', [String(d.reason ?? ''), n ? t(' · تراجع عن {0} سداد', [n]) : '', back.map((w) => t(' · عاد {0} إلى {1}', [money(w.amount), w.walletName])).join('')]);
      }
      return String(d.reason ?? '');
    case 'paid':
      return Number(d.number) === 0 ? t('الدفعة المقدمة') : t('القسط {0} من {1}', [String(d.number), count]);
    case 'edited': {
      if (d.action === 'due_date_changed') {
        const from = (d.before ?? {}) as Record<string, unknown>;
        const to = (d.after ?? {}) as Record<string, unknown>;
        return t('القسط {0}: موعد الاستحقاق {1} ← {2}', [String(d.number), formatShortDate(String(from.dueDate)), formatShortDate(String(to.dueDate))]);
      }
      return t('الوصف / التصنيف / الملاحظات');
    }
    case 'renumbered': {
      const swap = d.swappedWith as { from: number; to: number } | null;
      return t('القسط {0} ← {1}{2}', [String(d.from), String(d.to), swap ? t(' (والقسط {0} ← {1})', [swap.from, swap.to]) : '']);
    }
    case 'payment_assigned': {
      const n = t('القسط {0}', [String(d.number)]);
      const how = (x: Record<string, unknown>) => (x.method === 'external' ? t(' بدون محفظة') : '');
      if (d.action === 'paid') return t('{0}: سداد {1}{2}', [n, money(d.amount), how(d)]);
      if (d.action === 'unpaid') return t('{0}: غير مدفوع{1}', [n, d.reason ? ` — ${String(d.reason)}` : '']);
      if (d.action === 'corrected') {
        const to = (d.to ?? {}) as Record<string, unknown>;
        return t('{0}: تصحيح السداد إلى {1}{2}{3}', [n, money(to.amount), how(to), d.reason ? ` — ${String(d.reason)}` : '']);
      }
      if (d.action === 'assigned') return t('{0}: رُبط به سداد {1}', [n, money(d.amount)]);
      return t('نُقل سداد إلى خطة أخرى');
    }
    case 'payment_reversed': {
      const lines = Array.isArray(d.lines) ? (d.lines as { number: number; paidBefore: string; paidAfter: string }[]) : [];
      const which = lines.map((l) => (l.number === 0 ? t('الدفعة المقدمة') : t('القسط {0}', [l.number]))).join(t('، '));
      return t('سداد {0} من {1}{2}{3}', [money(d.amount), String(d.fromWalletName ?? t('محفظة')), which ? t(' — تأثر: {0}', [which]) : '', d.reason ? ` — ${String(d.reason)}` : '']);
    }
  }
}

type Dialog = 'pay' | 'edit' | 'reschedule' | 'settle' | 'cancel' | 'delete' | 'undoDownPayment' | { payLine: number } | { manageLine: number } | { reverse: RepaymentToReverse };

function Body({ p }: { p: InstallmentPlanDetail }) {
  const formatMoney = useFormatMoney();
  const card = useCreditCard(p.cardId);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const close = () => setDialog(null);
  const s = PLAN_STATUS[p.status];
  const live = p.lines.filter((l) => !l.superseded);
  const superseded = p.lines.filter((l) => l.superseded);
  const canPay = p.status !== 'cancelled' && Money.of(p.remaining).isPositive();
  const walletId = card.data?.walletId;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <CardsSectionNav />
        <Link to="/credit-cards/installments" className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700 hover:underline dark:text-brand-300">
          <ArrowRight className="size-4" aria-hidden />{' '}{t('كل خطط التقسيط')}
        </Link>
      </div>

      <Card className="p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-bold text-slate-900 dark:text-white">{p.description}</h2>
            <p className="text-sm text-slate-500">
              <Link to={`/credit-cards/${p.cardId}`} className="font-semibold hover:underline">
                {p.cardName}
              </Link>{t('{0}· شراء', [' '])}{' '}<span className="num">{formatDate(p.purchaseDate)}</span>
              {p.categoryName && <> · {p.categoryName}</>}
            </p>
          </div>
          <Badge tone={s.tone}>{s.label}</Badge>
        </div>
        {p.status !== 'cancelled' && <PlanProgress plan={p} className="mb-4" />}
        <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
          <Figure label={t('مبلغ الشراء')} value={<MoneyText value={p.purchaseAmount} />} hint={Money.of(p.downPayment).isPositive() ? t('مقدم {0}', [formatMoney(p.downPayment)]) : undefined} />
          <Figure label={t('الممول')} value={<MoneyText value={p.financed} />} />
          <Figure label={t('الفوائد')} value={<MoneyText value={p.totalInterest} />} hint={p.rate ? `${p.rate}% ${p.rateBasis ? INSTALLMENT_RATE_BASIS_LABELS[p.rateBasis] : ''}` : INSTALLMENT_METHOD_LABELS[p.method]} />
          <Figure label={t('المصاريف')} value={<MoneyText value={p.totalFees} />} />
          <Figure label={t('المدفوع')} value={<MoneyText value={p.paidTotal} />} tone="good" hint={t('من {0}', [formatMoney(p.totalPayable)])} />
          <Figure label={t('المتبقي')} value={<MoneyText value={p.remaining} />} tone={Money.of(p.overdue).isPositive() ? 'danger' : undefined} hint={Money.of(p.overdue).isPositive() ? t('متأخر {0}', [formatMoney(p.overdue)]) : p.next ? t('القادم {0}', [formatShortDate(p.next.dueDate)]) : undefined} />
        </dl>
        <div className="mt-4 flex flex-wrap gap-2">
          {canPay && (
            <Button size="sm" variant="success" icon={<Wallet className="size-4" />} onClick={() => setDialog('pay')}>
              {t('سداد أقساط')}
            </Button>
          )}
          {p.canReschedule && (
            <Button size="sm" variant="secondary" icon={<CalendarCog className="size-4" />} onClick={() => setDialog('reschedule')}>
              {t('إعادة جدولة')}
            </Button>
          )}
          {p.canReschedule && (
            <Button size="sm" variant="secondary" icon={<Zap className="size-4" />} onClick={() => setDialog('settle')}>
              {t('سداد مبكر')}
            </Button>
          )}
          {p.status !== 'cancelled' && (
            <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => setDialog('edit')}>
              {t('تعديل البيانات')}
            </Button>
          )}
          {p.canUndoDownPayment && (
            <Button size="sm" variant="ghost" icon={<Undo2 className="size-4" />} onClick={() => setDialog('undoDownPayment')}>
              {t('التراجع عن تسجيل المقدم')}
            </Button>
          )}
          {p.canCancel && (
            <Button size="sm" variant="ghost" icon={<Ban className="size-4" />} onClick={() => setDialog('cancel')}>
              {t('إلغاء الخطة')}
            </Button>
          )}
          <Button size="sm" variant="ghost" className="text-rose-700 dark:text-rose-300" icon={<Trash2 className="size-4" />} onClick={() => setDialog('delete')}>
            {t('حذف عملية الشراء نهائياً')}
          </Button>
        </div>
        {!p.canCancel && p.status === 'settled' && p.cancelBlockedReason && (
          <p className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">{p.cancelBlockedReason}</p>
        )}
        {p.status === 'cancelled' && <p className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">{t('أُلغيت الخطة: {0}', [p.cancelReason])}</p>}
        {p.notes && <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">{p.notes}</p>}
      </Card>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader
            title={t('جدول الأقساط')}
            subtitle={t('القسط لا يُعتبر مدفوعاً إلا بسداد مسجَّل · السداد يُخصم من الأقدم استحقاقاً على البطاقة')}
            actions={
              superseded.length > 0 ? (
                <Button size="sm" variant="ghost" icon={<History className="size-4" />} onClick={() => setShowHistory((v) => !v)} aria-expanded={showHistory}>
                  {showHistory ? t('إخفاء القديم') : t('الأقساط السابقة ({0})', [superseded.length])}
                </Button>
              ) : undefined
            }
          />
          {/* Phones and tablets (under 1024px): the schedule as a list; the table from the desktop up. */}
          <ul className="divide-y divide-slate-100 lg:hidden dark:divide-slate-800">
            {[...live, ...(showHistory ? superseded : [])].map((l) => (
              <li key={l.id} className={cn('flex flex-col gap-1.5 px-4 py-3 text-sm', l.superseded && 'opacity-60', l.status === 'paid' && 'opacity-70')}>
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 font-semibold text-slate-800 dark:text-slate-100">
                    {lineTitle(l, p.count)}
                    {l.statementId !== null && <Lock className="ms-1 inline size-3.5 text-slate-400" aria-label={t('ضمن كشف مغلق')} />}
                  </span>
                  <Badge tone={LINE_STATUS[l.status].tone}>{l.superseded ? t('مستبدل') : LINE_STATUS[l.status].label}</Badge>
                </div>
                <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                  <span>
                    {t('مستحق')}{' '}<span className="num">{formatShortDate(l.dueDate)}</span>
                  </span>
                  <MoneyText value={l.amount} className={cn('text-sm font-bold text-slate-900 dark:text-white', l.superseded && 'line-through')} />
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                  <span className="min-w-0 truncate">
                    {t('أصل {0}', [formatMoney(l.principal)])}
                    {Money.of(l.interest).isPositive() && t(' · فائدة {0}', [formatMoney(l.interest)])}
                    {Money.of(l.fees).isPositive() && t(' · مصاريف {0}', [formatMoney(l.fees)])}
                  </span>
                  {!l.superseded && Money.of(l.paid).isPositive() && Money.of(l.remaining).isPositive() && <span className="shrink-0">{t('المتبقي {0}', [formatMoney(l.remaining)])}</span>}
                </div>
                {p.status !== 'cancelled' && !l.superseded && (
                  <Button size="sm" variant="secondary" className="self-start" onClick={() => setDialog({ manageLine: l.id })} aria-label={t('إدارة {0}', [lineTitle(l, p.count)])}>
                    {t('إدارة هذا القسط')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto lg:block">
            <table className="w-full min-w-[40rem] text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-800/60">
                <tr>
                  <th className="px-3 py-2 text-start font-semibold">{t('القسط')}</th>
                  <th className="px-3 py-2 text-start font-semibold">{t('الاستحقاق')}</th>
                  <th className="px-3 py-2 text-end font-semibold">{t('أصل')}</th>
                  <th className="px-3 py-2 text-end font-semibold">{t('فائدة')}</th>
                  <th className="px-3 py-2 text-end font-semibold">{t('مصاريف')}</th>
                  <th className="px-3 py-2 text-end font-semibold">{t('المبلغ')}</th>
                  <th className="px-3 py-2 text-end font-semibold">{t('المتبقي')}</th>
                  <th className="px-3 py-2 text-start font-semibold">{t('الحالة')}</th>
                  <th className="px-2 py-2" aria-label={t('إجراء')} />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {[...live, ...(showHistory ? superseded : [])].map((l) => (
                  <tr key={l.id} className={cn(l.superseded && 'text-slate-400 line-through decoration-slate-300 dark:decoration-slate-600', l.status === 'paid' && 'opacity-70')}>
                    <td className="px-3 py-2 font-medium text-slate-800 no-underline dark:text-slate-100">
                      <span className="inline-flex items-center gap-1">
                        {lineTitle(l, p.count)}
                        {l.statementId !== null && <Lock className="size-3.5 text-slate-400" aria-label={t('ضمن كشف مغلق')} />}
                      </span>
                    </td>
                    <td className="num whitespace-nowrap px-3 py-2">{formatShortDate(l.dueDate)}</td>
                    <td className="num whitespace-nowrap px-3 py-2 text-end">{formatMoney(l.principal)}</td>
                    <td className="num whitespace-nowrap px-3 py-2 text-end">{formatMoney(l.interest)}</td>
                    <td className="num whitespace-nowrap px-3 py-2 text-end">{formatMoney(l.fees)}</td>
                    <td className="num whitespace-nowrap px-3 py-2 text-end font-semibold">{formatMoney(l.amount)}</td>
                    <td className="num whitespace-nowrap px-3 py-2 text-end">{l.superseded ? '—' : formatMoney(l.remaining)}</td>
                    <td className="px-3 py-2">
                      <Badge tone={LINE_STATUS[l.status].tone}>{l.superseded ? t('مستبدل') : LINE_STATUS[l.status].label}</Badge>
                    </td>
                    <td className="px-2 py-2">
                      {p.status !== 'cancelled' && !l.superseded && (
                        <Button size="sm" variant="ghost" onClick={() => setDialog({ manageLine: l.id })} aria-label={t('إدارة {0}', [lineTitle(l, p.count)])}>
                          {t('إدارة')}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader title={t('المدفوعات على البطاقة')} subtitle={t('منذ تاريخ الشراء (تُخصم من الأقدم استحقاقاً)')} />
            {p.payments.length === 0 ? (
              <EmptyState compact icon={<Wallet />} title={t('لا مدفوعات بعد')} />
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {p.payments.map((x) => {
                  const credit = x.method === 'wallet' ? card.data?.credits.find((c) => c.isRepayment && c.sourceId === x.transferId) : undefined;
                  return (
                    <li key={`${x.method}-${x.transferId ?? x.paymentId}-${x.reversedAt ?? ''}`} className={cn('flex items-center gap-3 px-4 py-2.5 text-sm', x.reversedAt && 'bg-slate-50/70 dark:bg-slate-800/30')}>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-slate-800 dark:text-slate-100">{x.method === 'external' ? t('بدون محفظة') : t('من {0}', [x.fromWalletName ?? t('محفظة')])}</span>
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                          <span className="num">{formatShortDate(x.date)}</span>
                          {x.lineId !== null && (() => {
                            const assigned = p.lines.find((l) => l.id === x.lineId);
                            return assigned ? <Badge tone="info" dot={false}>{t('لـ{0}', [lineTitle(assigned, p.count)])}</Badge> : null;
                          })()}
                          {x.reversedAt && (
                            <>
                              <Badge tone="neutral" dot={false}>
                                <Undo2 className="me-0.5 size-3" aria-hidden />{' '}{t('تم التراجع عنه')}
                              </Badge>
                              {x.reversalReason && <span className="min-w-0 break-words">{t('السبب: {0}', [x.reversalReason])}</span>}
                            </>
                          )}
                        </span>
                      </span>
                      <MoneyText value={x.amount} className={cn('font-semibold', x.reversedAt ? 'text-slate-400 line-through dark:text-slate-500' : 'text-emerald-700 dark:text-emerald-400')} />
                      {!x.reversedAt && x.method === 'wallet' && x.transferId !== null && (
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={t('التراجع عن السداد')}
                          title={credit?.reverseBlockedReason ?? t('التراجع عن السداد')}
                          disabled={!credit?.canReverse}
                          icon={<Undo2 className="size-4" />}
                          onClick={() => setDialog({ reverse: { transferId: x.transferId!, date: x.date, amount: x.amount, fromWalletName: x.fromWalletName, feeAmount: credit?.feeAmount, feeCurrency: credit?.feeCurrency } })}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
          <Card>
            <CardHeader title={t('سجل الخطة')} subtitle={t('كل تغيير مهم يُحفظ هنا')} icon={<History className="size-4" />} />
            <ol className="divide-y divide-slate-100 dark:divide-slate-800">
              {p.events.map((e) => (
                <li key={e.id} className="flex gap-3 px-4 py-2.5 text-sm">
                  <CircleCheck className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold text-slate-800 dark:text-slate-100">{EVENT_LABELS[e.kind]}</span>
                    <span className="block text-xs text-slate-500">{eventText(e, p.count, p.currency)}</span>
                    <span className="num text-[11px] text-slate-400">{formatTimestamp(e.createdAt)}</span>
                  </span>
                </li>
              ))}
            </ol>
          </Card>
        </div>
      </div>

      {typeof dialog === 'object' && dialog !== null && 'reverse' in dialog && card.data && (
        <ReverseRepaymentModal card={card.data} payment={dialog.reverse} planDescription={p.description} onClose={close} />
      )}
      {(dialog === 'pay' || (typeof dialog === 'object' && dialog !== null && 'payLine' in dialog)) && (
        <PayInstallmentsModal plan={p} walletIdOfCard={walletId} preselected={typeof dialog === 'object' && dialog ? [dialog.payLine] : undefined} onClose={close} />
      )}
      {typeof dialog === 'object' && dialog !== null && 'manageLine' in dialog && <InstallmentLineModal plan={p} lineId={dialog.manageLine} walletIdOfCard={walletId} onClose={close} />}
      {dialog === 'edit' && <EditPlanModal plan={p} onClose={close} />}
      {dialog === 'reschedule' && <RescheduleModal plan={p} onClose={close} />}
      {dialog === 'settle' && <SettleModal plan={p} walletIdOfCard={walletId} onClose={close} />}
      {dialog === 'cancel' && <CancelPlanModal plan={p} onClose={close} />}
      {dialog === 'delete' && <DeletePurchaseModal plan={p} onClose={close} />}
      {dialog === 'undoDownPayment' && <UndoDownPaymentModal plan={p} onClose={close} />}
    </div>
  );
}

/** /credit-cards/installments/:id — one installment plan: progress, schedule, payments, history and actions. */
export function InstallmentPlanPage() {
  const id = Number(useParams().id);
  const q = useInstallmentPlan(id);
  if (q.isPending) return <SkeletonPage stats={4} panels={0} />;
  if (q.isError) return <Card><ErrorState message={errorText(q.error)} onRetry={() => q.refetch()} /></Card>;
  // Every amount of the plan is in its card's currency.
  return (
    <MoneyCurrency currency={q.data.currency}>
      <Body p={q.data} />
    </MoneyCurrency>
  );
}
