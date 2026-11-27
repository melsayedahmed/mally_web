import { INSTALLMENT_PLAN_STATUS_LABELS, type InstallmentDue, type InstallmentPlanSummary, Money } from '@pfm/shared';
import { formatMoney } from '../lib/money';
import { AlertTriangle, CalendarClock, CalendarRange, Eye, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Button, buttonClass } from '../components/ui/Button';
import { Badge, Card, CardHeader, MoneyText } from '../components/ui/Card';
import { MoneyCurrency } from '../lib/currency';
import { SelectField, TextField } from '../components/ui/Field';
import { Pager, usePaged } from '../components/ui/Pager';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { type InstallmentFilters, useCreditCards, useInstallmentPlans } from '../features/credit-cards/hooks';
import { CardPurchaseDialog, LINE_STATUS, PLAN_STATUS, PlanProgress, lineTitle } from '../features/credit-cards/installments';
import { CardsSectionNav } from '../features/credit-cards/ui';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatShortDate } from '../lib/format';
import { t } from '@pfm/shared';
import { FirstUseHint } from '../features/hints/FirstUseHint';

function Total({ label, value, tone, hint }: { label: string; value: string; tone?: 'danger'; hint?: string }) {
  return (
    <div className="min-w-0 rounded-xl bg-white/80 px-3.5 py-3 ring-1 ring-inset ring-slate-200/70 dark:bg-slate-900/60 dark:ring-slate-700/60">
      <p className="truncate text-xs text-slate-500">{label}</p>
      <MoneyText value={value} className={tone === 'danger' && Money.of(value).isPositive() ? 'mt-1 text-lg font-bold text-rose-600 dark:text-rose-400' : 'mt-1 text-lg font-bold text-slate-900 dark:text-white'} />
      {hint && <p className="mt-0.5 truncate text-[11px] text-slate-400">{hint}</p>}
    </div>
  );
}

function PlanTile({ p }: { p: InstallmentPlanSummary }) {
  const s = PLAN_STATUS[p.status];
  return (
    <MoneyCurrency currency={p.currency}>
      <Card className={cn('flex flex-col gap-3 p-4', p.status === 'cancelled' && 'opacity-70')}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <Link to={`/credit-cards/installments/${p.id}`} className="block truncate font-bold text-slate-900 hover:underline dark:text-white">
              {p.description}
            </Link>
            <p className="truncate text-xs text-slate-500">
              {p.cardName} · <span className="num">{formatShortDate(p.purchaseDate)}</span>{' '}{t('· {0} شهر', [p.count])}
            </p>
          </div>
          <Badge tone={s.tone}>{s.label}</Badge>
        </div>
        {p.status !== 'cancelled' && <PlanProgress plan={p} />}
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <dt className="text-xs text-slate-500">{t('المتبقي')}</dt>
            <dd className="font-bold text-slate-900 dark:text-white">
              <MoneyText value={p.remaining} />
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">{t('الإجمالي')}</dt>
            <dd className="font-semibold text-slate-700 dark:text-slate-200">
              <MoneyText value={p.totalPayable} />
            </dd>
          </div>
        </dl>
        <div className="rounded-xl bg-slate-50 px-3 py-2 text-xs dark:bg-slate-800/60">
          {p.next ? (
            <span className="flex flex-wrap justify-between gap-1">
              <span className="text-slate-500">
                {t('القسط القادم')}{' '}<span className="num font-semibold text-slate-700 dark:text-slate-200">{formatShortDate(p.next.dueDate)}</span>
              </span>
              <MoneyText value={p.next.amount} className="font-semibold" />
            </span>
          ) : (
            <span className="text-slate-500">{p.status === 'cancelled' ? t('ملغاة: {0}', [p.cancelReason ?? '']) : t('لا أقساط متبقية')}</span>
          )}
          {Money.of(p.overdue).isPositive() && (
            <span className="mt-1 flex justify-between font-semibold text-rose-600 dark:text-rose-400">
              {t('متأخر')}{' '}<MoneyText value={p.overdue} />
            </span>
          )}
        </div>
        <Link to={`/credit-cards/installments/${p.id}`} className={buttonClass('ghost', 'sm', 'mt-auto self-end')}>
          <Eye className="size-4" aria-hidden />{' '}{t('التفاصيل')}
        </Link>
      </Card>
    </MoneyCurrency>
  );
}

function DueList({ items, empty }: { items: InstallmentDue[]; empty: string }) {
  if (!items.length) return <EmptyState compact icon={<CalendarClock />} title={empty} />;
  return (
    <ul className="divide-y divide-slate-100 dark:divide-slate-800">
      {items.map((d) => (
        <li key={d.lineId}>
          <Link to={`/credit-cards/installments/${d.planId}`} className="flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-slate-50 dark:hover:bg-slate-800/50">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold text-slate-800 dark:text-slate-100">{d.description}</span>
              <span className="text-xs text-slate-500">
                {lineTitle(d, d.count)} · {d.cardName} · <span className="num">{formatShortDate(d.dueDate)}</span>
              </span>
            </span>
            <Badge tone={LINE_STATUS[d.status].tone}>{LINE_STATUS[d.status].label}</Badge>
            <MoneyText value={d.remaining} currency={d.currency} className="font-bold" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

const DURATIONS = [
  { value: '', label: t('كل المدد'), min: undefined, max: undefined },
  { value: '1-6', label: t('حتى 6 شهور'), min: 1, max: 6 },
  { value: '7-12', label: t('7 – 12 شهراً'), min: 7, max: 12 },
  { value: '13-24', label: t('13 – 24 شهراً'), min: 13, max: 24 },
  { value: '25-120', label: t('أكثر من 24 شهراً'), min: 25, max: 120 },
] as const;

/** /credit-cards/installments — every installment plan: totals, what is due, filters and each plan's progress. */
export function CreditCardInstallmentsPage() {
  const navigate = useNavigate();
  const cards = useCreditCards();
  const [cardId, setCardId] = useState('');
  const [status, setStatus] = useState('');
  const [duration, setDuration] = useState('');
  const [dueFrom, setDueFrom] = useState('');
  const [dueTo, setDueTo] = useState('');
  const [adding, setAdding] = useState(false);
  const range = DURATIONS.find((d) => d.value === duration)!;
  const filters: InstallmentFilters = { cardId: cardId ? Number(cardId) : undefined, status: status || undefined, minCount: range.min, maxCount: range.max, dueFrom: dueFrom || undefined, dueTo: dueTo || undefined };
  const q = useInstallmentPlans(filters);
  const plansPage = usePaged(q.data?.plans ?? [], { resetKey: JSON.stringify(filters) });
  const activeCards = cards.data?.cards.filter((c) => c.status === 'active') ?? [];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <CardsSectionNav />
        {activeCards.length > 0 && (
          <Button icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
            {t('شراء بالتقسيط')}
          </Button>
        )}
      </div>
      <p className="max-w-3xl text-sm leading-6 text-slate-500">
        {t('الشراء بالتقسيط يُسجَّل مصروفاً واحداً على البطاقة؛ الأقساط تحدد متى يُستحق سداده. المتبقي من الأقساط جزء من المستحق على البطاقة وليس ديناً إضافياً. القسط لا يُعتبر مدفوعاً إلا بسداد مسجَّل.')}
      </p>

      {q.isPending ? (
        <Skeleton className="h-28" />
      ) : q.isError ? (
        <Card>
          <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل خطط التقسيط')} onRetry={() => q.refetch()} />
        </Card>
      ) : (
        <>
          <FirstUseHint id="installments" />
          <Card className="flex flex-col gap-4 p-4 sm:p-5">
            {/* One group per currency: plans on cards of different currencies are never added together. */}
            {q.data.totalsByCurrency.map((x) => (
              <MoneyCurrency key={x.currency} currency={x.currency}>
                <div>
                  <p className="mb-3 text-xs font-semibold text-slate-500">
                    {q.data.totalsByCurrency.length > 1
                      ? t('ملخص التقسيط بعملة {0} ({1} خطة مفتوحة)', [x.currency, x.activePlans])
                      : t('ملخص التقسيط ({0} خطة مفتوحة)', [x.activePlans])}
                  </p>
                  <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-3 xl:grid-cols-6">
                    <Total label={t('المتبقي من الأقساط')} value={x.remaining} hint={t('ضمن مستحق البطاقات')} />
                    <Total label={t('مفوتر / مستحق')} value={x.billedRemaining} />
                    <Total label={t('أقساط مستقبلية')} value={x.scheduled} />
                    <Total label={t('مستحق هذا الشهر')} value={x.dueThisMonth} />
                    <Total label={t('متأخر')} value={x.overdue} tone="danger" />
                    <Total label={t('الالتزام الشهري التقديري')} value={x.monthlyCommitment} hint={t('مجموع القسط القادم لكل خطة')} />
                  </div>
                </div>
              </MoneyCurrency>
            ))}
          </Card>

          <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <div className="flex flex-col gap-4">
              <Card className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-5">
                <SelectField label={t('البطاقة')} value={cardId} onChange={(e) => setCardId(e.target.value)}>
                  <option value="">{t('كل البطاقات')}</option>
                  {cards.data?.cards.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </SelectField>
                <SelectField label={t('الحالة')} value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="">{t('كل الحالات')}</option>
                  <option value="open">{t('مفتوحة (عليها متبقٍ)')}</option>
                  {(['active', 'completed', 'settled', 'cancelled'] as const).map((s) => (
                    <option key={s} value={s}>
                      {INSTALLMENT_PLAN_STATUS_LABELS[s]}
                    </option>
                  ))}
                </SelectField>
                <SelectField label={t('المدة')} value={duration} onChange={(e) => setDuration(e.target.value)}>
                  {DURATIONS.map((d) => (
                    <option key={d.value} value={d.value}>
                      {d.label}
                    </option>
                  ))}
                </SelectField>
                <TextField label={t('أقساط مستحقة من')} type="date" value={dueFrom} onChange={(e) => setDueFrom(e.target.value)} />
                <TextField label={t('إلى')} type="date" value={dueTo} onChange={(e) => setDueTo(e.target.value)} />
              </Card>
              {q.data.plans.length === 0 ? (
                <Card>
                  <EmptyState
                    icon={<CalendarRange />}
                    title={t('لا خطط تقسيط')}
                    description={Object.values(filters).some((v) => v !== undefined) ? t('لا توجد خطط تطابق الفلاتر.') : t('سجّل شراءً بالتقسيط على إحدى بطاقاتك لتتابع أقساطه هنا.')}
                    action={
                      activeCards.length > 0 ? (
                        <Button icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
                          {t('شراء بالتقسيط')}
                        </Button>
                      ) : undefined
                    }
                  />
                </Card>
              ) : (
                <div className="flex flex-col gap-2">
                  <div className="grid gap-4 md:grid-cols-2">
                    {plansPage.visible.map((p) => (
                      <PlanTile key={p.id} p={p} />
                    ))}
                  </div>
                  <Pager {...plansPage.pager} className="rounded-2xl border-0 px-1" />
                </div>
              )}
            </div>
            <div className="flex flex-col gap-4 self-start">
              {q.data.overdue.length > 0 && (
                <Card>
                  <CardHeader title={t('أقساط متأخرة')} subtitle={t('لم يُسجَّل سدادها بعد موعدها')} icon={<AlertTriangle className="size-4" />} />
                  <DueList items={q.data.overdue} empty="" />
                </Card>
              )}
              <Card>
                <CardHeader title={t('الأقساط القادمة')} subtitle={t('أقرب {0} قسط', [q.data.upcoming.length])} icon={<CalendarClock className="size-4" />} />
                <DueList items={q.data.upcoming} empty={t('لا أقساط قادمة')} />
              </Card>
              {q.data.totalsByCurrency.some((x) => Money.of(x.remaining).isPositive()) && (
                <p className="px-1 text-xs leading-5 text-slate-500">
                  {t('إجمالي المتبقي {0} محسوب مرة واحدة داخل مستحق البطاقات — لا يُضاف إليه.', [
                    q.data.totalsByCurrency
                      .filter((x) => Money.of(x.remaining).isPositive())
                      .map((x) => formatMoney(x.remaining, { currency: x.currency }))
                      .join(' · '),
                  ])}
                </p>
              )}
            </div>
          </div>
        </>
      )}

      {adding && cards.data && (
        <CardPurchaseDialog cards={cards.data.cards} initialMode="installments" onClose={() => setAdding(false)} onCreated={(id) => navigate(`/credit-cards/installments/${id}`)} />
      )}
    </div>
  );
}
