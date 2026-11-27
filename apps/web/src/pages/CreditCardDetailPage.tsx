import { CREDIT_CARD_REPAYMENT_MODE_LABELS, type ConversionSide, type CreditCardDetail, Money } from '@pfm/shared';
import { ArrowRight, Archive, ArchiveRestore, CalendarRange, Lock, Pause, Pencil, Play, ReceiptText, ShoppingBag, Trash2, Undo2, Wallet } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Button } from '../components/ui/Button';
import { Badge, Card, CardHeader, MoneyText } from '../components/ui/Card';
import { MoneyCurrency, useFormatMoney } from '../lib/currency';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { Modal } from '../components/ui/Modal';
import { Pager, usePaged } from '../components/ui/Pager';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { DeleteCardDialog } from '../features/credit-cards/delete-card';
import { CardFormModal, RepaymentModal, type RepaymentToReverse, ReverseRepaymentModal } from '../features/credit-cards/forms';
import { useCardMutations, useCardStatement, useCreditCard, useInstallmentPlans } from '../features/credit-cards/hooks';
import { CardPurchaseDialog, PLAN_STATUS, PlanProgress, lineTitle } from '../features/credit-cards/installments';
import { CARD_STATUS, CardFace, DUE_STATUS, UtilizationBar, daysText } from '../features/credit-cards/ui';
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

/** A payment made from a wallet in another currency: what left that wallet, and the rate. */
function ConversionNote({ conversion: c }: { conversion: ConversionSide }) {
  return (
    <span className="mt-0.5 block text-[11px] text-sky-700 dark:text-sky-300">
      {t('خُصم')} <MoneyText value={c.amount} currency={c.currency} /> <span className="num">{t('· بسعر 1 {0} = {1} {2}', [c.rateBase, c.rate, c.rateQuote])}</span>
    </span>
  );
}

function StatementModal({ cardId, statementId, onClose }: { cardId: number; statementId: number; onClose: () => void }) {
  const formatMoney = useFormatMoney();
  const q = useCardStatement(cardId, statementId);
  const s = q.data;
  return (
    <Modal open onClose={onClose} title={t('كشف الحساب')} description={s ? t('من {0} إلى {1} — مغلق ولا تتغير أرقامه', [formatDate(s.periodStart), formatDate(s.periodEnd)]) : undefined}>
      {!s ? (
        <Skeleton className="h-40" />
      ) : (
        <div className="flex flex-col gap-4">
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Figure label={t('رصيد الكشف')} value={<MoneyText value={s.balance} />} />
            <Figure label={t('موعد السداد')} value={<span className="num">{formatShortDate(s.dueDate)}</span>} />
            <Figure label={t('الحد الأدنى')} value={s.minimumPayment ? <MoneyText value={s.minimumPayment} /> : '—'} />
            {Money.of(s.credited).isPositive() && <Figure label={t('أرصدة دائنة بعد الإغلاق')} value={<MoneyText value={s.credited} />} tone="good" />}
            <Figure label={t('المدفوع')} value={<MoneyText value={s.paid} />} tone="good" />
            <Figure label={t('المتبقي')} value={<MoneyText value={s.remaining} />} tone={Money.of(s.remaining).isPositive() ? 'danger' : undefined} />
            <Figure label={t('الحالة')} value={<Badge tone={DUE_STATUS[s.status].tone}>{DUE_STATUS[s.status].label}</Badge>} />
          </dl>
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-700">
            {s.items.map((i) => (
              <li key={`${i.movementKind}-${i.sourceId}`} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="block truncate font-medium text-slate-800 dark:text-slate-100">{i.description ?? i.categoryName ?? t('عملية')}</span>
                  <span className="text-xs text-slate-500">
                    <span className="num">{formatShortDate(i.date)}</span>
                    {i.categoryName && <> · {i.categoryName}</>}
                  </span>
                </span>
                <MoneyText value={i.amount} className="font-semibold" />
              </li>
            ))}
            {s.installments.map((i) => (
              <li key={`line-${i.lineId}`} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="min-w-0">
                  <Link to={`/credit-cards/installments/${i.planId}`} className="block truncate font-medium text-slate-800 hover:underline dark:text-slate-100">
                    {i.description}
                  </Link>
                  <span className="text-xs text-slate-500">
                    {lineTitle(i, i.count)}
                    {Money.of(i.interest).isPositive() && <>{' '}{t('· فائدة {0}', [formatMoney(i.interest)])}</>}
                    {Money.of(i.fees).isPositive() && <>{' '}{t('· مصاريف {0}', [formatMoney(i.fees)])}</>}
                  </span>
                </span>
                <MoneyText value={i.amount} className="font-semibold" />
              </li>
            ))}
            {s.credits.map((c) => (
              <li key={`credit-${c.id}`} className="flex items-center justify-between gap-3 bg-emerald-50/60 px-3 py-2 text-sm dark:bg-emerald-500/10">
                <span className="min-w-0">
                  <span className="block truncate font-medium text-slate-800 dark:text-slate-100">{c.description}</span>
                  <span className="text-xs text-slate-500">
                    {t('رصيد دائن بعد إغلاق الكشف')} · <span className="num">{formatShortDate(c.createdAt.slice(0, 10))}</span>
                  </span>
                </span>
                <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                  −<MoneyText value={c.amount} />
                </span>
              </li>
            ))}
          </ul>
          {s.credits.length > 0 && <p className="text-xs text-slate-500">{t('الكشف يبقى كما صدر؛ الأرصدة الدائنة تخص عمليات حُذفت أو أُلغيت بعد إغلاقه وتُخصم مما يستحقه.')}</p>}
          {s.installments.length > 0 && <p className="text-xs text-slate-500">{t('أقساط التقسيط تظهر بقيمة القسط فقط — لا يُضاف مبلغ الشراء الأصلي للكشف.')}</p>}
        </div>
      )}
    </Modal>
  );
}

type Dialog = 'edit' | 'purchase' | 'installments' | 'repay' | 'archive' | 'delete' | { statement: number } | { removePurchase: number; onStatement: boolean } | { reverse: RepaymentToReverse };

/** This card's installment plans. */
function CardPlans({ cardId, onAdd }: { cardId: number; onAdd?: () => void }) {
  const q = useInstallmentPlans({ cardId });
  const plans = q.data?.plans ?? [];
  return (
    <Card>
      <CardHeader
        title={t('خطط التقسيط')}
        subtitle={t('المتبقي منها ضمن المستحق على البطاقة')}
        icon={<CalendarRange className="size-4" />}
        actions={
          onAdd ? (
            <Button size="sm" variant="ghost" onClick={onAdd}>
              {t('شراء بالتقسيط')}
            </Button>
          ) : undefined
        }
      />
      {q.isPending ? (
        <Skeleton className="m-4 h-16" />
      ) : plans.length === 0 ? (
        <EmptyState compact icon={<CalendarRange />} title={t('لا خطط تقسيط على هذه البطاقة')} />
      ) : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {plans.map((p) => (
            <li key={p.id}>
              <Link to={`/credit-cards/installments/${p.id}`} className="flex flex-col gap-2 px-4 py-3 text-sm hover:bg-slate-50 dark:hover:bg-slate-800/50">
                <span className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-semibold text-slate-800 dark:text-slate-100">{p.description}</span>
                  <Badge tone={PLAN_STATUS[p.status].tone}>{PLAN_STATUS[p.status].label}</Badge>
                  <MoneyText value={p.remaining} className="font-bold" />
                </span>
                {p.status !== 'cancelled' && <PlanProgress plan={p} />}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Body({ d }: { d: CreditCardDetail }) {
  const formatMoney = useFormatMoney();
  const toast = useToast();
  const navigate = useNavigate();
  const m = useCardMutations();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const f = d.figures;
  // Long histories page in the browser (the card's ledger is read whole for its balances anyway).
  const statementsPage = usePaged(d.statements);
  const chargesPage = usePaged(d.charges);
  const paymentKeys = [...d.credits.map((c) => `${c.movementKind}-${c.sourceId}`), ...d.reversedPayments.map((r) => `reversed-${r.id}`)];
  const paymentsPage = usePaged(paymentKeys);
  const paymentsShown = new Set(paymentsPage.visible);
  const close = () => setDialog(null);
  const fail = (e: unknown) => toast.error(errorText(e));
  const s = CARD_STATUS[f.status];
  const deleted = d.deletedAt !== null;
  const owes = Money.of(f.outstanding).isPositive();

  return (
    <div className="flex flex-col gap-6">
      <Link to="/credit-cards" className="inline-flex items-center gap-1 self-start text-sm font-semibold text-brand-700 hover:underline dark:text-brand-300">
        <ArrowRight className="size-4" aria-hidden />{' '}{t('كل البطاقات')}
      </Link>

      {deleted && (
        <div role="status" className={cn('flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4 text-sm', owes ? 'border-amber-200 bg-amber-50 dark:border-amber-500/30 dark:bg-amber-500/10' : 'border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800/50')}>
          <div className="min-w-0 flex-1">
            <p className="font-bold text-slate-900 dark:text-white">{t('هذه البطاقة محذوفة منذ {0}', [formatDate(d.deletedAt!.slice(0, 10))])}</p>
            <p className="mt-1 leading-6 text-slate-600 dark:text-slate-300">
              {owes
                ? t('سجلها محفوظ كما هو، والمستحق عليها ({0}) لم يُلغَ: يظل في مواعيد السداد وخطة يوم القبض حتى تسدّده من هنا.', [formatMoney(f.outstanding)])
                : t('سجلها محفوظ كما هو للرجوع إليه، ولا يمكن تسجيل عمليات جديدة عليها.')}
            </p>
          </div>
          <Button
            size="sm"
            variant="secondary"
            icon={<ArchiveRestore className="size-4" />}
            loading={m.restore.isPending}
            onClick={() => m.restore.mutate(d.id, { onSuccess: () => toast.success(t('تمت استعادة البطاقة')), onError: fail })}
          >
            {t('استعادة البطاقة')}
          </Button>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[22rem_minmax(0,1fr)]">
        <div className="flex flex-col gap-3">
          <CardFace card={d} />
          <div className="flex flex-wrap gap-2">
            {d.status === 'active' && (
              <Button size="sm" variant="secondary" icon={<ShoppingBag className="size-4" />} onClick={() => setDialog('purchase')}>
                {t('شراء')}
              </Button>
            )}
            {d.status === 'active' && (
              <Button size="sm" variant="secondary" icon={<CalendarRange className="size-4" />} onClick={() => setDialog('installments')}>
                {t('شراء بالتقسيط')}
              </Button>
            )}
            {d.status !== 'archived' && Money.of(f.outstanding).isPositive() && (
              <Button size="sm" variant="success" icon={<Wallet className="size-4" />} onClick={() => setDialog('repay')}>
                {t('سداد')}
              </Button>
            )}
            {d.status !== 'archived' && !deleted && (
              <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => setDialog('edit')}>
                {t('الإعدادات')}
              </Button>
            )}
          </div>
          {!deleted && (
          <div className="flex flex-wrap gap-2 text-xs">
            {d.status === 'active' && (
              <Button size="sm" variant="ghost" icon={<Pause className="size-4" />} loading={m.setStatus.isPending} onClick={() => m.setStatus.mutate({ id: d.id, status: 'disabled' }, { onSuccess: () => toast.success(t('تم إيقاف البطاقة مؤقتاً')), onError: fail })}>
                {t('إيقاف مؤقت')}
              </Button>
            )}
            {d.status !== 'active' && (
              <Button size="sm" variant="ghost" icon={<Play className="size-4" />} loading={m.setStatus.isPending} onClick={() => m.setStatus.mutate({ id: d.id, status: 'active' }, { onSuccess: () => toast.success(t('تم تفعيل البطاقة')), onError: fail })}>
                {t('تفعيل')}
              </Button>
            )}
            {d.status !== 'archived' && (
              <Button size="sm" variant="ghost" icon={<Archive className="size-4" />} onClick={() => setDialog('archive')}>
                {t('أرشفة')}
              </Button>
            )}
            <Button size="sm" variant="ghost" className="text-rose-600! hover:bg-rose-50! hover:text-rose-700! dark:text-rose-400! dark:hover:bg-rose-500/10!" icon={<Trash2 className="size-4" />} onClick={() => setDialog('delete')}>
              {t('حذف البطاقة')}
            </Button>
          </div>
          )}
        </div>

        <Card className="p-4 sm:p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {deleted ? <Badge tone="danger">{t('محذوفة')}</Badge> : d.status === 'active' ? <Badge tone={s.tone}>{s.label}</Badge> : <Badge tone="neutral">{d.status === 'archived' ? t('مؤرشفة') : t('موقوفة مؤقتاً')}</Badge>}
              <span className="text-xs text-slate-500">{t('{0} (قاعدة حددتها أنت)', [CREDIT_CARD_REPAYMENT_MODE_LABELS[d.repaymentMode]])}</span>
            </div>
            {d.utilizationAlert !== null && <Badge tone="warning">{t('تجاوزت {0}% من الحد', [d.utilizationAlert])}</Badge>}
          </div>
          <div className="mb-4">
            <div className="mb-1 flex justify-between text-xs text-slate-500">
              <span>{t('نسبة الاستخدام')}</span>
              <span className="num">{f.utilizationPercent ?? '0.00'}%</span>
            </div>
            <UtilizationBar card={d} className="h-2.5" />
          </div>
          <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-4">
            <Figure label={t('الحد الائتماني')} value={<MoneyText value={d.creditLimit} />} />
            <Figure label={t('المستحق الكلي (دين)')} value={<MoneyText value={f.outstanding} />} hint={Money.of(f.creditBalance).isPositive() ? t('رصيد دائن {0}', [formatMoney(f.creditBalance)]) : undefined} />
            <Figure label={t('المتاح للاستخدام')} value={deleted ? '—' : <MoneyText value={f.available} />} tone={deleted ? undefined : 'good'} hint={Money.of(f.overLimit).isPositive() ? t('متجاوز للحد {0}', [formatMoney(f.overLimit)]) : undefined} />
            <Figure label={t('متأخر')} value={<MoneyText value={f.overdue} />} tone={Money.of(f.overdue).isPositive() ? 'danger' : undefined} />
            <Figure label={t('مستحق اليوم')} value={<MoneyText value={f.dueToday} />} />
            <Figure label={t('مستحق خلال 7 أيام')} value={<MoneyText value={f.dueSoon} />} />
            <Figure
              label={t('السداد القادم')}
              value={f.nextDue ? <MoneyText value={f.nextDue.amount} /> : '—'}
              hint={f.nextDue ? <span className="num">{formatShortDate(f.nextDue.date)}</span> : undefined}
            />
            <Figure label={t('المدفوع حتى الآن')} value={<MoneyText value={d.paidTotal} />} />
            {Money.of(f.scheduledInstallments).isPositive() && (
              <Figure
                label={t('أقساط مستقبلية')}
                value={<MoneyText value={f.scheduledInstallments} />}
                hint={Money.of(f.limitUsed).lt(f.outstanding) ? t('من الحد {0} (الأصل)', [formatMoney(f.limitUsed)]) : t('ضمن المستحق الكلي')}
              />
            )}
            {d.repaymentMode === 'statement' && (
              <>
                <Figure label={t('رصيد آخر كشف')} value={d.currentStatement ? <MoneyText value={d.currentStatement.balance} /> : '—'} hint={d.currentStatement ? t('المتبقي {0}', [formatMoney(d.currentStatement.remaining)]) : undefined} />
                <Figure label={t('الحد الأدنى للكشف')} value={d.currentStatement?.minimumPayment ? <MoneyText value={d.currentStatement.minimumPayment} /> : '—'} />
                <Figure label={t('مشتريات لم تُفوتر')} value={<MoneyText value={f.unbilled} />} hint={t('تظهر في الكشف القادم')} />
              </>
            )}
          </dl>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title={t('جدول السداد')} subtitle={t('المدفوعات تُخصم من الأقدم استحقاقاً أولاً')} />
          {d.obligations.filter((o) => Money.of(o.remaining).isPositive() || o.status === 'paid').length === 0 ? (
            <EmptyState compact icon={<ReceiptText />} title={t('لا مستحقات')} />
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {d.obligations.map((o) => (
                <li key={o.key} className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm', o.status === 'paid' && 'opacity-60')}>
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold text-slate-800 dark:text-slate-100">
                      {o.kind === 'statement'
                        ? t('كشف')
                        : o.kind === 'unbilled'
                          ? t('كشف قادم (تقديري)')
                          : o.kind === 'opening'
                            ? t('الرصيد السابق')
                            : o.kind === 'installment'
                              ? t('قسط تقسيط')
                              : o.kind === 'scheduled'
                                ? t('قسط مستقبلي')
                                : t('مشتريات')}{' '}
                      <span className="num text-xs font-normal text-slate-500">{o.kind !== 'opening' && o.kind !== 'installment' && o.kind !== 'scheduled' ? formatShortDate(o.label) : ''}</span>
                    </span>
                    <span className="text-xs text-slate-500">
                      {t('مستحق')}{' '}<span className="num">{formatShortDate(o.dueDate)}</span> · {daysText(o.daysUntil)}
                    </span>
                  </span>
                  <Badge tone={DUE_STATUS[o.status].tone}>{DUE_STATUS[o.status].label}</Badge>
                  <span className="text-end">
                    <MoneyText value={o.remaining} className="font-bold" />
                    {Money.of(o.paid).isPositive() && <span className="block text-[11px] text-slate-400">{t('من {0}', [formatMoney(o.amount)])}</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {d.repaymentMode === 'statement' && (
          <Card>
            <CardHeader title={t('كشوف الحساب')} subtitle={t('الكشوف المغلقة تحتفظ بأرقامها ومواعيدها')} />
            {d.statements.length === 0 ? (
              <EmptyState compact icon={<ReceiptText />} title={t('لا كشوف مغلقة بعد')} description={t('يُغلق الكشف تلقائياً بعد يوم الإغلاق.')} />
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {statementsPage.visible.map((st) => (
                  <li key={st.id}>
                    <button type="button" className="flex w-full items-center gap-3 px-4 py-3 text-start text-sm hover:bg-slate-50 dark:hover:bg-slate-800/50" onClick={() => setDialog({ statement: st.id })}>
                      <span className="min-w-0 flex-1">
                        <span className="block font-semibold text-slate-800 dark:text-slate-100">
                          <span className="num">{formatShortDate(st.periodStart)}</span> — <span className="num">{formatShortDate(st.periodEnd)}</span>
                        </span>
                        <span className="text-xs text-slate-500">
                          {t('{0} عملية · السداد', [st.charges])}{' '}<span className="num">{formatShortDate(st.dueDate)}</span>
                        </span>
                      </span>
                      <Badge tone={DUE_STATUS[st.status].tone}>{DUE_STATUS[st.status].label}</Badge>
                      <MoneyText value={st.balance} className="font-bold" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <Pager {...statementsPage.pager} />
          </Card>
        )}

        <CardPlans cardId={d.id} onAdd={d.status === 'active' ? () => setDialog('installments') : undefined} />

        <Card>
          <CardHeader title={t('المشتريات والعمليات')} subtitle={t('تُسجَّل مصروفاً مرة واحدة')} />
          {d.charges.length === 0 ? (
            <EmptyState compact icon={<ShoppingBag />} title={t('لا مشتريات بعد')} />
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {chargesPage.visible.map((c) => (
                <li key={`${c.movementKind}-${c.sourceId}`} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-slate-800 dark:text-slate-100">{c.description ?? c.categoryName ?? (c.movementKind === 'transfer_out' ? t('سحب / تحويل من البطاقة') : t('عملية'))}</span>
                    <span className="text-xs text-slate-500">
                      <span className="num">{formatShortDate(c.date)}</span>
                      {c.categoryName && <> · {c.categoryName}</>}
                      {c.dueDate && (
                        <>
                          {t('{0}· السداد', [' '])}{' '}<span className="num">{formatShortDate(c.dueDate)}</span>
                        </>
                      )}
                    </span>
                  </span>
                  {c.installmentPlanId !== null && (
                    <Link to={`/credit-cards/installments/${c.installmentPlanId}`} className="shrink-0 text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300">
                      {t('تقسيط')}
                    </Link>
                  )}
                  <MoneyText value={c.amount} className="font-semibold" />
                  {c.locked && <Lock className="size-4 text-slate-400" aria-label={t('ضمن كشف مغلق')} />}
                  {c.isPurchase && (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={t('حذف عملية الشراء نهائياً')}
                      icon={<Trash2 className="size-4" />}
                      onClick={() => setDialog({ removePurchase: c.sourceId, onStatement: c.locked })}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
          <Pager {...chargesPage.pager} />
        </Card>

        <Card>
          <CardHeader title={t('المدفوعات')} subtitle={t('سداد من محافظك (ليس مصروفاً)')} />
          {d.credits.length === 0 && d.reversedPayments.length === 0 ? (
            <EmptyState compact icon={<Wallet />} title={t('لا مدفوعات بعد')} />
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {d.credits.filter((c) => paymentsShown.has(`${c.movementKind}-${c.sourceId}`)).map((c) => (
                <li key={`${c.movementKind}-${c.sourceId}`} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-slate-800 dark:text-slate-100">{c.isRepayment ? t('سداد من {0}', [c.fromWalletName ?? t('محفظة')]) : (c.description ?? t('استرداد'))}</span>
                    <span className="num text-xs text-slate-500">{formatShortDate(c.date)}</span>
                    {c.conversion && <ConversionNote conversion={c.conversion} />}
                  </span>
                  <MoneyText value={c.amount} className="font-semibold text-emerald-700 dark:text-emerald-400" />
                  {c.isRepayment && (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={t('التراجع عن السداد')}
                      title={c.reverseBlockedReason ?? t('التراجع عن السداد')}
                      disabled={!c.canReverse}
                      icon={<Undo2 className="size-4" />}
                      onClick={() => setDialog({ reverse: { transferId: c.sourceId, date: c.date, amount: c.amount, fromWalletName: c.fromWalletName, feeAmount: c.feeAmount, feeCurrency: c.feeCurrency, conversion: c.conversion } })}
                    />
                  )}
                </li>
              ))}
              {d.reversedPayments.filter((r) => paymentsShown.has(`reversed-${r.id}`)).map((r) => (
                <li key={`reversed-${r.id}`} className="flex items-center gap-3 bg-slate-50/70 px-4 py-2.5 text-sm dark:bg-slate-800/30">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-slate-600 dark:text-slate-300">{t('سداد من {0}', [r.fromWalletName])}</span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                      <span className="num">{formatShortDate(r.date)}</span>
                      <Badge tone="neutral" dot={false}>
                        <Undo2 className="me-0.5 size-3" aria-hidden />{' '}{t('تم التراجع عنه')}
                      </Badge>
                      <span>{formatTimestamp(r.reversedAt)}</span>
                      {r.reason && <span className="min-w-0 break-words">{t('السبب: {0}', [r.reason])}</span>}
                    </span>
                    {r.conversion && <ConversionNote conversion={r.conversion} />}
                  </span>
                  <MoneyText value={r.amount} className="font-semibold text-slate-400 line-through dark:text-slate-500" />
                </li>
              ))}
            </ul>
          )}
          <Pager {...paymentsPage.pager} />
        </Card>
      </div>

      {dialog === 'edit' && <CardFormModal card={d} onClose={close} />}
      {(dialog === 'purchase' || dialog === 'installments') && (
        <CardPurchaseDialog cards={[d]} defaultCardId={d.id} initialMode={dialog === 'installments' ? 'installments' : 'full'} onClose={close} onCreated={(id) => navigate(`/credit-cards/installments/${id}`)} />
      )}
      {dialog === 'repay' && <RepaymentModal card={d} onClose={close} />}
      {typeof dialog === 'object' && dialog !== null && 'statement' in dialog && <StatementModal cardId={d.id} statementId={dialog.statement} onClose={close} />}
      <ConfirmDialog
        open={dialog === 'archive'}
        title={t('أرشفة البطاقة')}
        message={t('تبقى كل عملياتها وكشوفها في السجل، ولا يمكن تسجيل مشتريات جديدة عليها. متاحة فقط عندما لا يكون عليها مبلغ مستحق.')}
        confirmLabel={t('أرشفة')}
        busy={m.setStatus.isPending}
        onCancel={close}
        onConfirm={() => m.setStatus.mutate({ id: d.id, status: 'archived' }, { onSuccess: () => toast.success(t('تمت أرشفة البطاقة')), onError: fail, onSettled: close })}
      />
      {dialog === 'delete' && <DeleteCardDialog card={d} onClose={close} onDeleted={() => navigate('/credit-cards')} />}
      <ConfirmDialog
        open={typeof dialog === 'object' && dialog !== null && 'removePurchase' in dialog}
        title={t('حذف عملية الشراء نهائياً')}
        message={
          typeof dialog === 'object' && dialog && 'removePurchase' in dialog && dialog.onStatement
            ? t('هذا الشراء ضمن كشف مغلق: يبقى الكشف كما صدر، ويُسجَّل عليه رصيد دائن بقيمة الشراء فيقل المستحق بنفس المبلغ. يُحذف المصروف نهائياً ولا يمكن التراجع.')
            : t('سيُحذف المصروف المرتبط نهائياً ويقل المستحق على البطاقة بنفس المبلغ. لا يمكن التراجع.')
        }
        confirmLabel={t('حذف نهائياً')}
        busy={m.removePurchase.isPending}
        onCancel={close}
        onConfirm={() =>
          typeof dialog === 'object' && dialog && 'removePurchase' in dialog &&
          m.removePurchase.mutate({ id: d.id, expenseId: dialog.removePurchase }, { onSuccess: () => toast.success(t('تم حذف عملية الشراء نهائياً')), onError: fail, onSettled: close })
        }
      />
      {typeof dialog === 'object' && dialog !== null && 'reverse' in dialog && <ReverseRepaymentModal card={d} payment={dialog.reverse} onClose={close} />}
    </div>
  );
}

/** /credit-cards/:id — one card: figures, payment schedule, statements, purchases and repayments. */
export function CreditCardDetailPage() {
  const id = Number(useParams().id);
  const q = useCreditCard(id);
  if (q.isPending) return <Skeleton className="h-96" />;
  if (q.isError) return <Card><ErrorState message={errorText(q.error)} onRetry={() => q.refetch()} /></Card>;
  // Every amount of the card — limit, balance, purchases, payments, statements — is in its currency.
  return (
    <MoneyCurrency currency={q.data.currency}>
      <Body d={q.data} />
    </MoneyCurrency>
  );
}
