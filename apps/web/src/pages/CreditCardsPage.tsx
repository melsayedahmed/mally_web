import { type CreditCardDue, type CreditCardSummary, Money } from '@pfm/shared';
import { formatMoney } from '../lib/money';
import { ArchiveRestore, CalendarClock, CalendarRange, CreditCard, Eye, Plus, ShoppingBag, Trash2, Wallet } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Button, buttonClass } from '../components/ui/Button';
import { Badge, Card, CardHeader, MoneyText } from '../components/ui/Card';
import { currencyName } from '../features/currency/CurrencySelect';
import { CurrencyAmounts, totalsByCurrency } from '../features/currency/ui';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { DeleteCardDialog } from '../features/credit-cards/delete-card';
import { CardFormModal, RepaymentModal } from '../features/credit-cards/forms';
import { useCardMutations, useCreditCards, useInstallmentPlans } from '../features/credit-cards/hooks';
import { CardPurchaseDialog } from '../features/credit-cards/installments';
import { CARD_STATUS, CardFace, CardsSectionNav, DUE_STATUS, UtilizationBar, daysText } from '../features/credit-cards/ui';
import { ApiError } from '../lib/api';
import { MoneyCurrency } from '../lib/currency';
import { formatDate, formatShortDate, formatWeekday } from '../lib/format';
import { t as tl } from '@pfm/shared';

function Total({ label, value, tone }: { label: string; value: string; tone?: 'danger' | 'muted' }) {
  return (
    <div className="min-w-0 rounded-xl bg-white/80 px-3.5 py-3 ring-1 ring-inset ring-slate-200/70 dark:bg-slate-900/60 dark:ring-slate-700/60">
      <p className="truncate text-xs text-slate-500">{label}</p>
      <MoneyText value={value} className={tone === 'danger' && Money.of(value).isPositive() ? 'mt-1 text-lg font-bold text-rose-600 dark:text-rose-400' : 'mt-1 text-lg font-bold text-slate-900 dark:text-white'} />
    </div>
  );
}

function CardTile({ c, onPurchase, onRepay, onDelete }: { c: CreditCardSummary; onPurchase: () => void; onRepay: () => void; onDelete: () => void }) {
  const f = c.figures;
  const s = CARD_STATUS[f.status];
  return (
    <MoneyCurrency currency={c.currency}>
      <Card className="flex flex-col gap-4 p-4">
        <Link to={`/credit-cards/${c.id}`} className="rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/60" aria-label={tl('تفاصيل {0}', [c.name])}>
          <CardFace card={c} compact />
        </Link>
        <div className="flex items-center justify-between gap-2">
          {c.status === 'active' ? <Badge tone={s.tone}>{s.label}</Badge> : <Badge tone="neutral">{c.status === 'archived' ? tl('مؤرشفة') : tl('موقوفة مؤقتاً')}</Badge>}
          <span className="text-xs text-slate-500">{c.repaymentMode === 'statement' ? tl('كشف يوم {0}', [c.statementClosingDay]) : tl('السداد بعد {0} يوماً', [c.repaymentDays])}</span>
        </div>
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <dt className="text-xs text-slate-500">{tl('المستحق (دين)')}</dt>
            <dd className="font-bold text-slate-900 dark:text-white">
              <MoneyText value={f.outstanding} />
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">{tl('المتاح للاستخدام')}</dt>
            <dd className="font-bold text-emerald-700 dark:text-emerald-400">
              <MoneyText value={f.available} />
            </dd>
          </div>
        </dl>
        <div>
          <div className="mb-1 flex justify-between text-xs text-slate-500">
            <span>{tl('نسبة الاستخدام')}</span>
            <span className="num">{tl('{0}% من {1}', [f.utilizationPercent ?? '0.00', formatMoney(c.creditLimit, { currency: c.currency })])}</span>
          </div>
          <UtilizationBar card={c} />
        </div>
        <div className="rounded-xl bg-slate-50 px-3 py-2 text-xs dark:bg-slate-800/60">
          {f.nextDue ? (
            <span className="flex flex-wrap justify-between gap-1">
              <span className="text-slate-500">
                {tl('السداد القادم')}{' '}<span className="num font-semibold text-slate-700 dark:text-slate-200">{formatShortDate(f.nextDue.date)}</span>
              </span>
              <MoneyText value={f.nextDue.amount} className="font-semibold" />
            </span>
          ) : (
            <span className="text-slate-500">{tl('لا مستحقات قادمة')}</span>
          )}
          {Money.of(f.overdue).isPositive() && (
            <span className="mt-1 flex justify-between font-semibold text-rose-600 dark:text-rose-400">
              {tl('متأخر')}{' '}<MoneyText value={f.overdue} />
            </span>
          )}
          {Money.of(f.scheduledInstallments).isPositive() && (
            <span className="mt-1 flex justify-between text-slate-500">
              {tl('منها أقساط مستقبلية')}{' '}<MoneyText value={f.scheduledInstallments} />
            </span>
          )}
        </div>
        <div className="mt-auto flex flex-wrap gap-2">
          {c.status === 'active' && (
            <Button size="sm" variant="secondary" icon={<ShoppingBag className="size-4" />} onClick={onPurchase}>
              {tl('شراء')}
            </Button>
          )}
          {c.status !== 'archived' && Money.of(f.outstanding).isPositive() && (
            <Button size="sm" variant="success" icon={<Wallet className="size-4" />} onClick={onRepay}>
              {tl('سداد')}
            </Button>
          )}
          <Link to={`/credit-cards/${c.id}`} className={buttonClass('ghost', 'sm', 'ms-auto')}>
            <Eye className="size-4" aria-hidden />{' '}{tl('التفاصيل')}
          </Link>
          <Button size="sm" variant="ghost" className="text-rose-600! hover:bg-rose-50! dark:text-rose-400! dark:hover:bg-rose-500/10!" icon={<Trash2 className="size-4" />} onClick={onDelete} aria-label={tl('حذف البطاقة {0}', [c.name])}>
            {tl('حذف')}
          </Button>
        </div>
      </Card>
    </MoneyCurrency>
  );
}

/** Deleted cards: history kept; a card that still owes stays payable from its page. */
function DeletedCards({ cards }: { cards: CreditCardSummary[] }) {
  const { restore } = useCardMutations();
  const toast = useToast();
  return (
    <Card>
      <CardHeader title={tl('البطاقات المحذوفة')} subtitle={tl('سجلها محفوظ، وما عليها من مستحق باقٍ حتى تسدّده')} icon={<Trash2 className="size-4" />} />
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">
        {cards.map((c) => {
          const owes = Money.of(c.figures.outstanding).isPositive();
          return (
            <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm">
              <div className="min-w-0 flex-1">
                <Link to={`/credit-cards/${c.id}`} className="font-semibold text-slate-800 hover:underline dark:text-slate-100">
                  {c.name}
                </Link>
                <p className="text-xs text-slate-500">{tl('حُذفت في {0}', [formatDate(c.deletedAt!.slice(0, 10))])}</p>
              </div>
              {owes ? (
                <span className="flex items-center gap-2">
                  <Badge tone={Money.of(c.figures.overdue).isPositive() ? 'danger' : 'warning'}>{Money.of(c.figures.overdue).isPositive() ? tl('عليها متأخرات') : tl('عليها مستحق')}</Badge>
                  <MoneyText value={c.figures.outstanding} currency={c.currency} className="font-bold" />
                </span>
              ) : (
                <span className="text-xs text-slate-500">{tl('لا مستحق عليها')}</span>
              )}
              <span className="flex gap-1.5">
                <Link to={`/credit-cards/${c.id}`} className={buttonClass(owes ? 'success' : 'ghost', 'sm')}>
                  {owes ? <Wallet className="me-1 size-4" aria-hidden /> : <Eye className="me-1 size-4" aria-hidden />}
                  {owes ? tl('سداد') : tl('السجل')}
                </Link>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<ArchiveRestore className="size-4" />}
                  loading={restore.isPending && restore.variables === c.id}
                  onClick={() => restore.mutate(c.id, { onSuccess: () => toast.success(tl('تمت استعادة البطاقة «{0}»', [c.name])), onError: (e) => toast.error(e instanceof ApiError ? e.message : tl('تعذرت استعادة البطاقة')) })}
                >
                  {tl('استعادة')}
                </Button>
              </span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function Calendar({ items }: { items: CreditCardDue[] }) {
  if (!items.length) return <EmptyState compact icon={<CalendarClock />} title={tl('لا مدفوعات قادمة خلال 60 يوماً')} />;
  const byDate = new Map<string, CreditCardDue[]>();
  for (const d of items) byDate.set(d.dueDate, [...(byDate.get(d.dueDate) ?? []), d]);
  return (
    <ol className="divide-y divide-slate-100 dark:divide-slate-800">
      {[...byDate.entries()].map(([date, list]) => (
        <li key={date} className="px-4 py-3">
          <div className="mb-1.5 flex items-center justify-between gap-2 text-xs text-slate-500">
            <span>
              {formatWeekday(date)} <span className="num font-semibold text-slate-700 dark:text-slate-200">{formatShortDate(date)}</span> · {daysText(list[0]!.daysUntil)}
            </span>
            {list.length > 1 && (
              <span>
                {tl('الإجمالي')}{' '}
                <CurrencyAmounts amounts={totalsByCurrency(list, (d) => d.currency, (d) => d.remaining)} className="font-bold text-slate-800 dark:text-slate-100" />
              </span>
            )}
          </div>
          <ul className="flex flex-col gap-1.5">
            {list.map((d) => (
              <li key={`${d.cardId}-${d.kind}`} className="flex items-center gap-2 text-sm">
                <CreditCard className="size-4 shrink-0 text-slate-400" aria-hidden />
                <Link to={`/credit-cards/${d.cardId}`} className="min-w-0 flex-1 truncate font-semibold text-slate-800 hover:underline dark:text-slate-100">
                  {d.cardName}
                  {d.kind === 'unbilled' && <span className="ms-1 text-xs font-normal text-slate-400">{tl('(كشف لم يُغلق — تقديري)')}</span>}
                </Link>
                <Badge tone={DUE_STATUS[d.status].tone}>{DUE_STATUS[d.status].label}</Badge>
                <MoneyText value={d.remaining} currency={d.currency} className="font-bold" />
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}

type Dialog = { type: 'add' } | { type: 'purchase'; cardId?: number; installments?: boolean } | { type: 'repay'; card: CreditCardSummary } | { type: 'delete'; card: CreditCardSummary };

/** Installment plans at a glance (only when there are any). */
function InstallmentsSummary() {
  const q = useInstallmentPlans({ status: 'open' });
  // Per currency: plans on cards of different currencies are never added together.
  const all = (q.data?.totalsByCurrency ?? []).filter((x) => x.activePlans > 0);
  const plans = all.reduce((n, x) => n + x.activePlans, 0);
  if (!plans) return null;
  const amounts = (pick: (x: (typeof all)[number]) => string) => all.map((x) => ({ currency: x.currency, amount: pick(x) }));
  const overdue = all.filter((x) => Money.of(x.overdue).isPositive());
  return (
    <Card className="flex flex-wrap items-center gap-x-6 gap-y-3 p-4">
      <span className="flex items-center gap-2 text-sm font-bold text-slate-800 dark:text-slate-100">
        <CalendarRange className="size-4 text-slate-400" aria-hidden />{' '}{tl('التقسيط ({0} خطة)', [plans])}
      </span>
      <span className="text-sm text-slate-500">
        {tl('المتبقي')}{' '}<CurrencyAmounts amounts={amounts((x) => x.remaining)} className="font-bold text-slate-900 dark:text-white" />
      </span>
      <span className="text-sm text-slate-500">
        {tl('مستحق هذا الشهر')}{' '}<CurrencyAmounts amounts={amounts((x) => x.dueThisMonth)} className="font-bold text-slate-900 dark:text-white" />
      </span>
      {overdue.length > 0 && (
        <span className="text-sm font-semibold text-rose-600 dark:text-rose-400">
          {tl('متأخر')}{' '}<CurrencyAmounts amounts={overdue.map((x) => ({ currency: x.currency, amount: x.overdue }))} />
        </span>
      )}
      <Link to="/credit-cards/installments" className={buttonClass('ghost', 'sm', 'ms-auto')}>
        <Eye className="size-4" aria-hidden />{' '}{tl('كل الأقساط')}
      </Link>
    </Card>
  );
}

/** /credit-cards — every card of the signed-in user, combined totals and the payment calendar. */
export function CreditCardsPage() {
  const q = useCreditCards();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  if (q.isPending) {
    return (
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-80" />
        ))}
      </div>
    );
  }
  if (q.isError) return <Card><ErrorState message={q.error instanceof ApiError ? q.error.message : tl('تعذر تحميل البطاقات')} onRetry={() => q.refetch()} /></Card>;
  const { cards, deletedCards, totalsByCurrency: totals, calendar } = q.data;
  const severalCurrencies = totals.length > 1;
  const live = cards.filter((c) => c.status !== 'archived');
  const archived = cards.filter((c) => c.status === 'archived');

  return (
    <div className="flex flex-col gap-6">
      <CardsSectionNav />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm leading-6 text-slate-500">
          {tl('كل بطاقة مستقلة بحدها وإعداداتها ومشترياتها وسدادها. المشتريات تُسجَّل مصروفاً على البطاقة دون خصم من محافظك، والسداد ينقل المال من محفظتك إلى البطاقة دون مصروف جديد.')}
        </p>
        <div className="flex gap-2">
          {live.some((c) => c.status === 'active') && (
            <Button variant="secondary" icon={<ShoppingBag className="size-4" />} onClick={() => setDialog({ type: 'purchase' })}>
              {tl('تسجيل شراء')}
            </Button>
          )}
          <Button icon={<Plus className="size-4" />} onClick={() => setDialog({ type: 'add' })}>
            {tl('إضافة بطاقة')}
          </Button>
        </div>
      </div>

      {cards.length === 0 && deletedCards.length === 0 ? (
        <Card>
          <EmptyState
            icon={<CreditCard />}
            title={tl('لا توجد بطاقات ائتمان بعد')}
            description={tl('أضف بطاقاتك (بدون رقم البطاقة الكامل) لتتابع حدودها ومشترياتها ومواعيد سدادها.')}
            action={
              <Button icon={<Plus className="size-4" />} onClick={() => setDialog({ type: 'add' })}>
                {tl('إضافة بطاقة')}
              </Button>
            }
          />
        </Card>
      ) : (
        <>
          <Card className="flex flex-col gap-4 p-4 sm:p-5">
            {/* One group per currency: cards of different currencies are never added together. */}
            {totals.map((x) => (
              <MoneyCurrency key={x.currency} currency={x.currency}>
                <div>
                  <p className="mb-3 text-xs font-semibold text-slate-500">
                    {severalCurrencies
                      ? tl('بطاقات {0} ({1}) — الحد المتاح ليس مالاً تملكه', [currencyName(x.currency), x.cards])
                      : tl('مجموع كل البطاقات ({0}) — الحد المتاح ليس مالاً تملكه', [x.cards])}
                  </p>
                  <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-5">
                    <Total label={tl('إجمالي الحدود')} value={x.limit} />
                    <Total label={tl('إجمالي المستحق (دين)')} value={x.outstanding} />
                    <Total label={tl('إجمالي المتاح')} value={x.available} />
                    <Total label={tl('مستحق الآن')} value={x.dueNow} tone="danger" />
                    <Total label={tl('متأخر')} value={x.overdue} tone="danger" />
                  </div>
                </div>
              </MoneyCurrency>
            ))}
          </Card>

          <InstallmentsSummary />

          <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <div className="grid content-start gap-4 md:grid-cols-2">
              {live.map((c) => (
                <CardTile key={c.id} c={c} onPurchase={() => setDialog({ type: 'purchase', cardId: c.id })} onRepay={() => setDialog({ type: 'repay', card: c })} onDelete={() => setDialog({ type: 'delete', card: c })} />
              ))}
            </div>
            <Card className="self-start">
              <CardHeader title={tl('مواعيد السداد')} subtitle={tl('القادمة والمتأخرة لكل بطاقة')} icon={<CalendarClock className="size-4" />} />
              <Calendar items={calendar} />
            </Card>
          </div>

          {archived.length > 0 && (
            <section aria-label={tl('البطاقات المؤرشفة')}>
              <h3 className="mb-2 text-sm font-bold text-slate-600 dark:text-slate-300">{tl('المؤرشفة')}</h3>
              <ul className="flex flex-wrap gap-2">
                {archived.map((c) => (
                  <li key={c.id}>
                    <Link to={`/credit-cards/${c.id}`} className={buttonClass('secondary', 'sm')}>
                      {c.name}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {deletedCards.length > 0 && <DeletedCards cards={deletedCards} />}
        </>
      )}

      {dialog?.type === 'add' && <CardFormModal onClose={() => setDialog(null)} />}
      {dialog?.type === 'purchase' && (
        <CardPurchaseDialog cards={cards} defaultCardId={dialog.cardId} onClose={() => setDialog(null)} onCreated={(id) => navigate(`/credit-cards/installments/${id}`)} />
      )}
      {dialog?.type === 'repay' && <RepaymentModal card={dialog.card} onClose={() => setDialog(null)} />}
      {dialog?.type === 'delete' && <DeleteCardDialog card={dialog.card} onClose={() => setDialog(null)} />}
    </div>
  );
}
