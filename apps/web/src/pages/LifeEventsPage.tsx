/**
 * Life Events Planner (Financial Lab, Pro): a wedding, a home, a car, a trip,
 * a business… Each event's cost, what is already covered and still needed,
 * its funding plans compared side by side, what-if changes tried without
 * saving, and what actually happened. Across events: each currency's actual
 * monthly capacity shared by priority, conflicts, overlaps, upcoming payments
 * and the obligations around each date.
 *
 * Every figure says what it is: actual (recorded), an assumption (typed by
 * the user) or a projection (worked out — never a promise). Amounts stay in
 * each event's own currency; nothing is added across currencies.
 */
import {
  ITEM_PRIORITY_LABELS,
  LIFE_ENTRY_LABELS,
  LIFE_EVENT_ACTIONS_BY_STATUS,
  LIFE_EVENT_PRIORITY_LABELS,
  LIFE_EVENT_STATUS_LABELS,
  LIFE_EVENT_TEMPLATE_LABELS,
  PLANNED_PAYMENT_METHOD_LABELS,
  PLAN_STRATEGY_LABELS,
  type LifeEntry,
  type LifeEntryKind,
  type LifeEventAction,
  type LifeEventDetail,
  type LifeEventItem,
  type LifeEventStatus,
  type LifeEventsOverview,
  type LifeItem,
  type LifeItemState,
  type LifePlan,
  type LifeRecommendation,
  type PlanSimulation,
  type PlanStrategy,
  type WhatIf,
  applyWhatIf,
  simulatePlan,
  simulationContext,
  t,
  today,
  whatIfSource,
} from '@pfm/shared';
import { ArrowDownToLine, ArrowUpFromLine, CalendarClock, Copy, Crown, Flag, Lightbulb, Pencil, Plus, Receipt, Scale, Sparkles, Star, Trash2, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Button, buttonClass } from '../components/ui/Button';
import { Badge, type BadgeTone, Card, CardHeader, MoneyText } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { MoneyField, TextField } from '../components/ui/Field';
import { Modal } from '../components/ui/Modal';
import { EmptyState, ErrorState, Skeleton, SkeletonCards } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { COPY_SUCCESS, copyText } from '../features/billing/checkout';
import { DropBar, Grip, useItemReorder } from '../features/life-events/item-order';
import { EntryEditModal, EntryFormModal, EventFormModal, ItemFormModal, Note, PlanFormModal, TEMPLATE_ICONS } from '../features/life-events/forms';
import { useLifeEvent, useLifeEventMutations, useLifeEvents, useLifeEventsAccess } from '../features/life-events/hooks';
import { Segmented } from '../features/payday/forms';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { DESKTOP_QUERY, useMediaQuery } from '../lib/media';
import { formatDate } from '../lib/format';
import { formatMoney } from '../lib/money';

type Filter = 'open' | 'completed' | 'cancelled' | 'all';
type Tab = 'overview' | 'items' | 'plans' | 'whatif' | 'history';

const STATUS_TONE: Record<LifeEventStatus, BadgeTone> = { active: 'brand', paused: 'warning', completed: 'success', cancelled: 'neutral' };
const ITEM_STATE_TONE: Record<LifeItemState, BadgeTone> = { paid: 'success', partial: 'info', overdue: 'danger', upcoming: 'warning', planned: 'neutral' };
const ITEM_STATE_LABELS: Record<LifeItemState, () => string> = {
  paid: () => t('مدفوع'),
  partial: () => t('مدفوع جزئياً'),
  overdue: () => t('متأخر'),
  upcoming: () => t('قريب'),
  planned: () => t('مخطط'),
};
const ACTION_LABELS: Record<LifeEventAction, () => string> = {
  pause: () => t('إيقاف مؤقت'),
  resume: () => t('استئناف'),
  complete: () => t('تحديد كمكتملة'),
  cancel: () => t('إلغاء المناسبة'),
  reopen: () => t('إعادة فتح'),
};

const money = (v: string | null | undefined, currency: string) => (v === null || v === undefined ? '—' : formatMoney(v, { currency }));
const clamp = (percent: string) => Math.min(100, Math.max(0, Number(percent)));
/** An amount on screen (hidden in privacy mode, right in RTL); '—' when there is none. */
function Amount({ value, currency, signed, className }: { value: string | null | undefined; currency: string; signed?: boolean; className?: string }) {
  return value === null || value === undefined ? <>—</> : <MoneyText value={value} currency={currency} signed={signed} className={className} />;
}

/** What a figure is: recorded, typed as a guess, or worked out. */
type Basis = 'actual' | 'assumption' | 'projection';
const BASIS_LABELS: Record<Basis, () => string> = { actual: () => t('فعلي'), assumption: () => t('افتراض'), projection: () => t('توقع') };
const BASIS_TONE: Record<Basis, BadgeTone> = { actual: 'success', assumption: 'warning', projection: 'info' };
function BasisBadge({ basis }: { basis: Basis }) {
  return (
    <Badge tone={BASIS_TONE[basis]} dot={false}>
      {BASIS_LABELS[basis]()}
    </Badge>
  );
}

function Stat({ label, basis, children }: { label: string; basis: Basis; children: React.ReactNode }) {
  return (
    <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/50">
      <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
        <p className="text-xs text-slate-500">{label}</p>
        <BasisBadge basis={basis} />
      </div>
      <div className="mt-1 text-sm font-bold text-slate-900 dark:text-white">{children}</div>
    </div>
  );
}

function Progress({ e, large = false }: { e: LifeEventItem; large?: boolean }) {
  return (
    <div className={cn('overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800', large ? 'h-3' : 'h-2')} role="progressbar" aria-valuenow={clamp(e.figures.percent)} aria-valuemin={0} aria-valuemax={100} aria-label={e.name}>
      <div
        className={cn('h-full rounded-full transition-[width]', e.figures.reached ? 'bg-emerald-500' : e.status === 'active' ? 'bg-brand-600 dark:bg-brand-500' : 'bg-slate-400')}
        style={{ width: `${clamp(e.figures.percent)}%` }}
      />
    </div>
  );
}

function daysText(days: number) {
  return days === 0 ? t('اليوم') : days > 0 ? t('باقٍ {0} يوم', [days]) : t('منذ {0} يوم', [-days]);
}

/** A recommendation in the user's language. */
function recommendationText(r: LifeRecommendation, names: Map<number, string>): string {
  const name = r.eventId !== null ? (names.get(r.eventId) ?? '') : '';
  const amount = r.amount && r.currency ? formatMoney(r.amount, { currency: r.currency }) : '';
  switch (r.kind) {
    case 'no_history':
      return t('لا يوجد سجل دخل ومصروفات كافٍ بعملة {0} لتقدير قدرتك الشهرية على الادخار — سجّل دخلك ومصروفاتك لنقارن خططك بها.', [r.currency ?? '']);
    case 'gap':
      return r.months
        ? t('«{0}» ينقصه {1} شهرياً بعد ترتيب الأولويات حسب قدرتك الفعلية — أجّله نحو {2} شهر، أو خفّض التكلفة، أو أضف مصدر تمويل.', [name, amount, r.months])
        : t('«{0}» ينقصه {1} شهرياً بعد ترتيب الأولويات — خفّض التكلفة أو أضف مصدر تمويل أو غيّر الأولوية.', [name, amount]);
    case 'overdue':
      return t('«{0}» فيه مبالغ فات موعدها ولم تُدفع بعد.', [name]);
    case 'over_budget':
      return t('بنود «{0}» تتجاوز ميزانيتها بـ {1}.', [name, amount]);
    case 'plan_shortfall':
      return t('الخطة المختارة لـ«{0}» ينقصها {1} حتى الموعد.', [name, amount]);
    case 'overlap':
      return t('«{0}» و«{1}» موعداهما متقاربان ({2} يوم) — رتّب أولويتهما حتى لا يتزاحما.', [name, names.get(r.otherEventId ?? 0) ?? '', r.days ?? 0]);
    case 'obligations':
      return t('عليك {0} التزامات معروفة ({1}) في الـ60 يوماً قبل «{2}» — من التقويم المالي.', [amount, r.count ?? 0, name]);
    case 'maturing':
      return t('شهادات تستحق قبل «{0}» بقيمة {1} — قد تموّل جزءاً منها.', [name, amount]);
  }
}

/** The plain-text summary a user can share — this event's plan only, nothing else of the account. */
function summaryText(e: LifeEventDetail): string {
  const c = e.currency;
  const lines = [
    `${e.name} — ${LIFE_EVENT_TEMPLATE_LABELS[e.template]()}`,
    `${t('الموعد المستهدف')}: ${formatDate(e.targetDate)}`,
    `${t('التكلفة المتوقعة')}: ${money(e.figures.projectedCost, c)}`,
    `${t('المغطى حتى الآن')}: ${money(e.figures.covered, c)}`,
    `${t('المتبقي')}: ${money(e.figures.remaining, c)}`,
  ];
  if (e.figures.requiredMonthly) lines.push(`${t('المطلوب شهرياً')}: ${money(e.figures.requiredMonthly, c)}`);
  if (e.items.length) {
    lines.push('', `${t('بنود التكلفة')}:`);
    for (const i of e.items) lines.push(`- ${i.name}: ${money(i.plannedAmount, c)}${i.dueDate ? ` (${formatDate(i.dueDate)})` : ''}`);
  }
  if (e.plans.length) {
    lines.push('', `${t('خطط التمويل')}:`);
    for (const p of e.plans) lines.push(`- ${p.name}: ${p.simulation.feasible ? t('ممولة بالكامل (توقع)') : t('عجز {0} (توقع)', [money(p.simulation.shortfall, c)])}`);
  }
  lines.push('', t('التوقعات مبنية على افتراضات وليست ضماناً.'));
  return lines.join('\n');
}

// ---------------------------------------------------------------- cards

function EventCard({ e, onOpen, onEntry }: { e: LifeEventItem; onOpen: () => void; onEntry: (kind: LifeEntryKind) => void }) {
  const f = e.figures;
  const Icon = TEMPLATE_ICONS[e.template];
  const open = e.status === 'active' || e.status === 'paused';
  return (
    <Card className="flex flex-col gap-4 p-5" data-life-event={e.id}>
      <button type="button" onClick={onOpen} className="flex flex-col gap-3 text-start">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-200">
              <Icon className="size-[18px]" aria-hidden />
            </span>
            <div className="min-w-0">
              <h3 className="truncate text-[15px] font-bold text-slate-900 dark:text-white">{e.name}</h3>
              <p className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-slate-500">
                <CalendarClock className="size-3.5" aria-hidden />
                {formatDate(e.targetDate)}
                {open && !f.reached && <span>· {daysText(f.daysLeft)}</span>}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <Badge tone={STATUS_TONE[e.status]}>{LIFE_EVENT_STATUS_LABELS[e.status]()}</Badge>
            {e.priority === 'high' && open && (
              <span className="flex items-center gap-0.5 text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                <Star className="size-3" aria-hidden />
                {LIFE_EVENT_PRIORITY_LABELS.high()}
              </span>
            )}
          </div>
        </div>
        <div className="flex items-end justify-between gap-2">
          <div>
            <MoneyText value={String(Number(f.projectedCost) - Number(f.remaining))} currency={e.currency} className="text-xl font-extrabold text-slate-900 dark:text-white" />
            <p className="text-xs text-slate-500">
              {t('من أصل')} <MoneyText value={f.projectedCost} currency={e.currency} />
            </p>
          </div>
          <span className="num text-lg font-bold text-slate-700 dark:text-slate-200">{Math.floor(Number(f.percent))}%</span>
        </div>
        <Progress e={e} />
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span>
            {t('المتبقي')}: <MoneyText value={f.remaining} currency={e.currency} className="font-semibold text-slate-700 dark:text-slate-200" />
          </span>
          {f.reached ? (
            <span className="font-semibold text-emerald-700 dark:text-emerald-400">{t('مغطاة بالكامل 🎉')}</span>
          ) : f.requiredMonthly ? (
            <span>
              {t('المطلوب شهرياً')}: <MoneyText value={f.requiredMonthly} currency={e.currency} className="font-semibold text-slate-700 dark:text-slate-200" />
            </span>
          ) : f.overdue ? (
            <span className="font-semibold text-rose-600 dark:text-rose-400">{t('فات الموعد')}</span>
          ) : null}
        </div>
        {e.activePlan && (
          <p className={cn('text-xs font-semibold', e.activePlan.feasible ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400')}>
            {e.activePlan.feasible ? t('خطة «{0}»: ممولة (توقع)', [e.activePlan.name]) : t('خطة «{0}»: عجز {1} (توقع)', [e.activePlan.name, money(e.activePlan.shortfall, e.currency)])}
          </p>
        )}
      </button>
      {open && (
        <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
          {e.status === 'active' && (
            <Button size="sm" icon={<ArrowDownToLine className="size-4" />} onClick={() => onEntry('contribution')}>
              {t('ادخار')}
            </Button>
          )}
          <Button size="sm" variant="secondary" icon={<Receipt className="size-4" />} onClick={() => onEntry('payment')}>
            {t('دفعة')}
          </Button>
        </div>
      )}
    </Card>
  );
}

function ProGate() {
  return (
    <Card>
      <EmptyState
        icon={<Crown />}
        title={t('مخطط المناسبات الكبرى — لمشتركي Pro')}
        description={t('خطط للزواج أو شراء شقة أو سيارة أو سفر أو مشروع: قسّم التكلفة إلى بنود، قارن الشراء النقدي بالتقسيط والتأجيل، واعرف ما تحتاجه شهرياً وأين تتعارض خططك مع دخلك والتزاماتك. ما خططته من قبل يبقى محفوظاً كما هو.')}
        action={
          <Link to="/subscription" className={buttonClass('primary')}>
            <Crown className="size-4" aria-hidden />
            {t('الترقية إلى Pro')}
          </Link>
        }
      />
    </Card>
  );
}

function CapacitySection({ o, names }: { o: LifeEventsOverview; names: Map<number, string> }) {
  if (!o.capacity.length) return null;
  return (
    <Card>
      <CardHeader title={t('قدرتك الشهرية والتعارضات')} subtitle={t('متوسط دخلك ومصروفاتك الفعلي في آخر 6 شهور مكتملة، موزعاً على المناسبات النشطة حسب الأولوية ثم الموعد.')} icon={<Scale className="size-4" />} />
      <div className="grid gap-4 p-4 lg:grid-cols-2">
        {o.capacity.map((c) => {
          const flow = o.cashflow.find((x) => x.currency === c.currency);
          return (
            <section key={c.currency} className="flex flex-col gap-3 rounded-xl p-3 ring-1 ring-inset ring-slate-200 dark:ring-slate-800" aria-label={c.currency}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">{c.currency}</h3>
                {c.conflict ? (
                  <Badge tone="danger">{t('تعارض')}</Badge>
                ) : c.monthlyCapacity ? (
                  <Badge tone="success">{t('تكفي القدرة الحالية')}</Badge>
                ) : (
                  <Badge tone="neutral">{t('لا يوجد سجل كافٍ')}</Badge>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                <Stat label={t('القدرة الشهرية')} basis="actual">
                  <Amount value={c.monthlyCapacity} currency={c.currency} />
                  {flow && flow.months > 0 && <span className="block text-[11px] font-normal text-slate-500">{t('من {0} شهر', [flow.months])}</span>}
                </Stat>
                <Stat label={t('المطلوب للمناسبات')} basis="projection">
                  <Amount value={c.requiredTotal} currency={c.currency} />
                </Stat>
                <Stat label={t('المتبقي بعدها')} basis="projection">
                  <Amount value={c.freeAfterEvents} currency={c.currency} className={cn(c.freeAfterEvents && Number(c.freeAfterEvents) < 0 && 'text-rose-600 dark:text-rose-400')} />
                </Stat>
              </div>
              {c.allocations.length > 0 && (
                <ul className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
                  {c.allocations.map((a) => (
                    <li key={a.eventId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <span className="min-w-0 font-semibold text-slate-700 dark:text-slate-200">
                        {names.get(a.eventId)} <span className="font-normal text-slate-500">· {LIFE_EVENT_PRIORITY_LABELS[a.priority]()}</span>
                      </span>
                      <span className="num flex flex-wrap items-baseline gap-1 text-slate-600 dark:text-slate-300">
                        <Amount value={a.allocated} currency={c.currency} />
                        <span aria-hidden>/</span>
                        <Amount value={a.required} currency={c.currency} />
                        {Number(a.gap) > 0 && (
                          <b className="text-rose-600 dark:text-rose-400">
                            ({t('ينقص')} <Amount value={a.gap} currency={c.currency} />)
                          </b>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </Card>
  );
}

function Overview({ o, onOpen }: { o: LifeEventsOverview; onOpen: (id: number) => void }) {
  const names = new Map(o.events.map((e) => [e.id, e.name]));
  return (
    <>
      {o.totals.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {o.totals.map((tot) => (
            <Card key={tot.currency} className="p-4">
              <p className="text-xs font-semibold text-slate-500">{t('مناسباتك المفتوحة ({0}) — {1}', [tot.events, tot.currency])}</p>
              <div className="mt-2 flex items-end justify-between gap-2">
                <MoneyText value={tot.covered} currency={tot.currency} className="text-xl font-extrabold text-slate-900 dark:text-white" />
                <span className="text-xs text-slate-500">
                  {t('من أصل')} <MoneyText value={tot.projectedCost} currency={tot.currency} />
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                {t('المتبقي')}: <MoneyText value={tot.remaining} currency={tot.currency} /> · {t('المطلوب شهرياً')}: <MoneyText value={tot.requiredMonthly} currency={tot.currency} />
              </p>
            </Card>
          ))}
        </div>
      )}

      <CapacitySection o={o} names={names} />

      {(o.recommendations.length > 0 || o.upcoming.length > 0) && (
        <div className="grid gap-4 lg:grid-cols-2">
          {o.recommendations.length > 0 && (
            <Card>
              <CardHeader title={t('اقتراحات')} subtitle={t('من أرقامك وافتراضاتك — للمراجعة، وليست نصيحة مضمونة.')} icon={<Lightbulb className="size-4" />} />
              <ul className="flex flex-col gap-2 p-4">
                {o.recommendations.map((r, n) => (
                  <li key={n} className={cn('flex items-start gap-2 rounded-xl p-3 text-[13px] leading-6', r.tone === 'warning' ? 'bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-100' : 'bg-slate-50 text-slate-700 dark:bg-slate-800/50 dark:text-slate-200')}>
                    {r.tone === 'warning' ? <TriangleAlert className="mt-1 size-4 shrink-0" aria-hidden /> : <Sparkles className="mt-1 size-4 shrink-0" aria-hidden />}
                    <span className="min-w-0 flex-1">{recommendationText(r, names)}</span>
                    {r.eventId !== null && (
                      <Button size="sm" variant="ghost" onClick={() => onOpen(r.eventId!)}>
                        {t('عرض')}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {o.upcoming.length > 0 && (
            <Card>
              <CardHeader title={t('مدفوعات قادمة')} subtitle={t('ما لم يُدفع بعد خلال 60 يوماً، أو فات موعده.')} icon={<CalendarClock className="size-4" />} />
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {o.upcoming.map((u) => (
                  <li key={`${u.eventId}:${u.itemId}:${u.date}`}>
                    <button type="button" onClick={() => onOpen(u.eventId)} className="flex w-full items-center gap-3 px-4 py-2.5 text-start hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{u.itemId ? `${u.eventName} — ${u.name}` : u.eventName}</p>
                        <p className="text-xs text-slate-500">{formatDate(u.date)}</p>
                      </div>
                      {u.overdue && <Badge tone="danger">{t('متأخر')}</Badge>}
                      <MoneyText value={u.amount} currency={u.currency} className="text-sm font-bold" />
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}

      {o.holdings.length > 0 && (
        <Card>
          <CardHeader title={t('ما تملكه الآن')} subtitle={t('من سجلاتك الفعلية، بقيم صفحاتها — كل عملة وحدها. لا يُستخدم شيء منه تلقائياً.')} icon={<Flag className="size-4" />} />
          <div className="grid gap-3 p-4 sm:grid-cols-2">
            {o.holdings.map((h) => (
              <dl key={h.currency} className="grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-xl p-3 text-xs ring-1 ring-inset ring-slate-200 dark:ring-slate-800">
                <dt className="col-span-2 mb-1 text-sm font-bold text-slate-800 dark:text-slate-100">{h.currency}</dt>
                {(
                  [
                    [t('المحافظ (دون البطاقات)'), h.liquid],
                    [t('مستحق على البطاقات'), h.cardDebt],
                    [t('الذهب'), h.gold],
                    [t('الفضة'), h.silver],
                    [t('الشهادات'), h.certificates],
                    [t('الأسهم'), h.stocks],
                    [t('الأصول'), h.assets],
                    [t('ديون عليك'), h.debtsOwed],
                    [t('سلف لك'), h.loansDue],
                    [t('المتبقي في الجمعيات'), h.associationsRemaining],
                  ] as const
                )
                  .filter(([, v]) => Number(v) !== 0)
                  .map(([label, v]) => (
                    <div key={label} className="contents">
                      <dt className="text-slate-500">{label}</dt>
                      <dd className="num text-end font-semibold text-slate-800 dark:text-slate-100"><Amount value={v} currency={h.currency} /></dd>
                    </div>
                  ))}
              </dl>
            ))}
          </div>
        </Card>
      )}
    </>
  );
}

// ---------------------------------------------------------------- one event

function SimulationTable({ rows, currency, onActivate, onEdit, onDelete }: { rows: { plan: LifePlan | null; sim: PlanSimulation }[]; currency: string; onActivate?: (p: LifePlan) => void; onEdit?: (p: LifePlan) => void; onDelete?: (p: LifePlan) => void }) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  if (!desktop) {
    // Phones and tablets: a card per plan — the same eight figures and the same actions as the table.
    return (
      <ul className="flex flex-col gap-2">
        {rows.map(({ plan, sim }) => (
          <li key={plan?.id ?? 'base'} className={cn('rounded-xl px-3 py-2.5 text-xs ring-1 ring-inset ring-slate-200 dark:ring-slate-800', plan?.active && 'bg-brand-50/60 ring-brand-300 dark:bg-brand-500/10 dark:ring-brand-500/30')}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-800 dark:text-slate-100">{plan ? plan.name : t('المدخر الحالي فقط')}</p>
                <p className="text-[11px] text-slate-500">
                  {PLAN_STRATEGY_LABELS[sim.strategy]()}
                  {plan?.active ? ` · ${t('الخطة المختارة')}` : ''}
                </p>
                {sim.missingRates.length > 0 && <p className="text-[11px] text-rose-600">{t('بلا سعر صرف: {0}', [sim.missingRates.join('، ')])}</p>}
              </div>
              <span className="flex shrink-0 flex-col items-end">
                <span className="text-[11px] text-slate-500">{t('عجز / فائض')}</span>
                <span className={cn('num text-sm font-bold', sim.feasible ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400')}>
                  {sim.feasible ? <Amount value={sim.surplus} currency={currency} signed /> : <Amount value={`-${sim.shortfall}`} currency={currency} />}
                </span>
              </span>
            </div>
            <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-slate-500">
              {[
                [t('الموعد'), formatDate(sim.targetDate)],
                [t('يكتمل في'), sim.completionDate ? formatDate(sim.completionDate) : t('خارج المدى')],
                [t('التكلفة الكلية'), <Amount key="a" value={sim.totalCost} currency={currency} />],
                [t('مطلوب نقداً'), <Amount key="b" value={sim.cashNeeded} currency={currency} />],
                [t('متاح حتى الموعد'), <Amount key="c" value={sim.fundsByTarget} currency={currency} />],
                [t('قسط شهري بعده'), <Amount key="d" value={sim.monthlyAfterTarget} currency={currency} />],
              ].map(([label, value], i) => (
                <div key={i} className="flex justify-between gap-2">
                  <dt>{label}</dt>
                  <dd className="num text-end font-semibold text-slate-700 dark:text-slate-200">{value}</dd>
                </div>
              ))}
            </dl>
            {onActivate && plan && (
              <div className="mt-2 flex flex-wrap justify-end gap-1">
                {!plan.active && (
                  <Button size="sm" variant="secondary" onClick={() => onActivate(plan)}>
                    {t('اختيار')}
                  </Button>
                )}
                <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => onEdit?.(plan)}>
                  {t('تعديل')}
                </Button>
                <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => onDelete?.(plan)}>
                  {t('حذف')}
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="overflow-x-auto rounded-xl ring-1 ring-inset ring-slate-200 dark:ring-slate-800">
      <table className="w-full min-w-[640px] text-xs">
        <thead className="bg-slate-50 text-slate-500 dark:bg-slate-800/50">
          <tr>
            <th className="p-2 text-start font-semibold">{t('الخطة')}</th>
            <th className="p-2 text-start font-semibold">{t('الموعد')}</th>
            <th className="p-2 text-end font-semibold">{t('التكلفة الكلية')}</th>
            <th className="p-2 text-end font-semibold">{t('مطلوب نقداً')}</th>
            <th className="p-2 text-end font-semibold">{t('متاح حتى الموعد')}</th>
            <th className="p-2 text-end font-semibold">{t('عجز / فائض')}</th>
            <th className="p-2 text-end font-semibold">{t('قسط شهري بعده')}</th>
            <th className="p-2 text-start font-semibold">{t('يكتمل في')}</th>
            {onActivate && <th className="p-2" />}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
          {rows.map(({ plan, sim }) => (
            <tr key={plan?.id ?? 'base'} className={cn(plan?.active && 'bg-brand-50/60 dark:bg-brand-500/10')}>
              <td className="p-2">
                <p className="font-semibold text-slate-800 dark:text-slate-100">{plan ? plan.name : t('المدخر الحالي فقط')}</p>
                <p className="text-[11px] text-slate-500">
                  {PLAN_STRATEGY_LABELS[sim.strategy]()}
                  {plan?.active ? ` · ${t('الخطة المختارة')}` : ''}
                </p>
                {sim.missingRates.length > 0 && <p className="text-[11px] text-rose-600">{t('بلا سعر صرف: {0}', [sim.missingRates.join('، ')])}</p>}
              </td>
              <td className="p-2">{formatDate(sim.targetDate)}</td>
              <td className="num p-2 text-end"><Amount value={sim.totalCost} currency={currency} /></td>
              <td className="num p-2 text-end"><Amount value={sim.cashNeeded} currency={currency} /></td>
              <td className="num p-2 text-end"><Amount value={sim.fundsByTarget} currency={currency} /></td>
              <td className={cn('num p-2 text-end font-semibold', sim.feasible ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400')}>{sim.feasible ? <Amount value={sim.surplus} currency={currency} signed /> : <Amount value={`-${sim.shortfall}`} currency={currency} />}</td>
              <td className="num p-2 text-end"><Amount value={sim.monthlyAfterTarget} currency={currency} /></td>
              <td className="p-2">{sim.completionDate ? formatDate(sim.completionDate) : t('خارج المدى')}</td>
              {onActivate && (
                <td className="p-2">
                  {plan && (
                    <div className="flex justify-end gap-1">
                      {!plan.active && (
                        <Button size="sm" variant="secondary" onClick={() => onActivate(plan)}>
                          {t('اختيار')}
                        </Button>
                      )}
                      <Button size="icon-sm" variant="ghost" aria-label={t('تعديل')} onClick={() => onEdit?.(plan)}>
                        <Pencil className="size-4" />
                      </Button>
                      <Button size="icon-sm" variant="ghost" aria-label={t('حذف')} onClick={() => onDelete?.(plan)}>
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function WhatIfPanel({ e }: { e: LifeEventDetail }) {
  const [w, setW] = useState({ targetDate: e.targetDate, costChangePercent: '', inflationRate: e.inflationRate === '0.00' ? '' : e.inflationRate, extraMonthly: '' });
  const valid = (v: string) => v === '' || /^-?\d{1,3}(\.\d{1,2})?$/.test(v);
  const changes: WhatIf = {
    ...(w.targetDate && w.targetDate !== e.targetDate ? { targetDate: w.targetDate } : {}),
    ...(w.costChangePercent && valid(w.costChangePercent) ? { costChangePercent: w.costChangePercent } : {}),
    ...(valid(w.inflationRate) ? { inflationRate: w.inflationRate || '0' } : {}),
    ...(w.extraMonthly && /^\d{1,12}(\.\d{1,2})?$/.test(w.extraMonthly) ? { extraMonthly: w.extraMonthly } : {}),
  };
  const ctx = applyWhatIf(simulationContext(e, e.figures), changes);
  const extra = whatIfSource(changes, e.currency, today());
  const rows = [
    { plan: null, sim: simulatePlan(ctx, { id: null, name: '', strategy: 'cash', postponeMonths: null, downPayment: '0.00', installmentMonths: null, financingRate: '0.00', sources: extra }, today()) },
    ...e.plans.map((p) => ({ plan: p, sim: simulatePlan(ctx, { ...p, sources: [...p.sources, ...extra] }, today()) })),
  ];
  return (
    <div className="flex flex-col gap-4">
      <Note>{t('جرّب تغييرات دون حفظ أي شيء: موعد آخر، تكلفة أعلى أو أقل، تضخم مختلف، أو ادخار شهري إضافي. كلها افتراضات ونتائجها توقعات.')}</Note>
      <div className="grid gap-4 sm:grid-cols-4">
        <TextField type="date" label={t('موعد آخر')} value={w.targetDate} onChange={(x) => setW({ ...w, targetDate: x.target.value })} min={today()} />
        <TextField label={t('تغيّر التكلفة %')} inputMode="decimal" value={w.costChangePercent} onChange={(x) => setW({ ...w, costChangePercent: x.target.value })} placeholder="10 / -5" error={valid(w.costChangePercent) ? undefined : t('أدخل نسبة صحيحة')} />
        <TextField label={t('التضخم السنوي %')} inputMode="decimal" value={w.inflationRate} onChange={(x) => setW({ ...w, inflationRate: x.target.value })} placeholder="0" error={valid(w.inflationRate) ? undefined : t('أدخل نسبة صحيحة')} />
        <MoneyField label={t('ادخار شهري إضافي')} value={w.extraMonthly} onChange={(x) => setW({ ...w, extraMonthly: x.target.value })} currency={e.currency} />
      </div>
      <SimulationTable rows={rows} currency={e.currency} />
      {rows[0]!.sim.extraMonthlyNeeded && (
        <p className="text-xs text-slate-500">{t('بهذه التغييرات تحتاج نحو {0} شهرياً فوق ما سبق لتصل في الموعد (توقع).', [money(rows[0]!.sim.extraMonthlyNeeded, e.currency)])}</p>
      )}
    </div>
  );
}

function EventDetailsModal({ id, onClose }: { id: number; onClose: () => void }) {
  const toast = useToast();
  const q = useLifeEvent(id);
  const m = useLifeEventMutations();
  const [tab, setTab] = useState<Tab>('overview');
  const [form, setForm] = useState<
    { kind: 'edit' } | { kind: 'item'; item?: LifeItem } | { kind: 'plan'; plan?: LifePlan; strategy?: PlanStrategy } | { kind: 'entry'; entry: LifeEntryKind; itemId?: number } | { kind: 'entry-edit'; entry: LifeEntry } | null
  >(null);
  const [confirm, setConfirm] = useState<{ kind: 'event' } | { kind: 'entry'; entryId: number } | { kind: 'item'; itemId: number } | { kind: 'plan'; planId: number } | null>(null);
  const e = q.data;
  const fail = (err: unknown) => toast.error(err instanceof ApiError ? err.message : t('تعذر الحفظ'));
  // Dropping saves the new order at once (shown straight away; back to the saved one if refused).
  const order = useItemReorder(
    e?.items.map((i) => i.id) ?? [],
    (itemId) => e?.items.find((i) => i.id === itemId)?.name ?? '',
    (ids) => m.reorderItems.mutate({ id, ids }, { onError: fail }),
  );
  const act = (action: LifeEventAction) => m.setStatus.mutate({ id, action }, { onSuccess: () => toast.success(t('تم تحديث حالة المناسبة')), onError: fail });
  const busy = m.remove.isPending || m.removeEntry.isPending || m.removeItem.isPending || m.removePlan.isPending;

  const onConfirm = () => {
    const done = { onError: fail, onSettled: () => setConfirm(null) };
    if (confirm?.kind === 'event')
      m.remove.mutate(id, {
        ...done,
        onSuccess: () => {
          toast.success(t('تم حذف المناسبة'));
          onClose();
        },
      });
    else if (confirm?.kind === 'entry') m.removeEntry.mutate({ id, entryId: confirm.entryId }, { ...done, onSuccess: () => toast.success(t('تم حذف العملية من المناسبة')) });
    else if (confirm?.kind === 'item') m.removeItem.mutate({ id, itemId: confirm.itemId }, { ...done, onSuccess: () => toast.success(t('تم حذف البند')) });
    else if (confirm?.kind === 'plan') m.removePlan.mutate({ id, planId: confirm.planId }, { ...done, onSuccess: () => toast.success(t('تم حذف الخطة')) });
  };

  return (
    <>
    <Modal open={!form} onClose={onClose} size="xl" title={e?.name ?? t('المناسبة')} description={e ? `${LIFE_EVENT_TEMPLATE_LABELS[e.template]()} · ${formatDate(e.targetDate)}` : undefined}>
      {q.isError ? (
        <ErrorState message={t('تعذر تحميل المناسبة')} onRetry={() => q.refetch()} />
      ) : !e ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <MoneyText value={String(Number(e.figures.projectedCost) - Number(e.figures.remaining))} currency={e.currency} className="text-2xl font-extrabold text-slate-900 dark:text-white" />
                <span className="ms-1 text-sm text-slate-500">
                  {t('من أصل')} <MoneyText value={e.figures.projectedCost} currency={e.currency} />
                </span>
              </div>
              <div className="flex gap-1.5">
                <Badge tone="neutral">{LIFE_EVENT_PRIORITY_LABELS[e.priority]()}</Badge>
                <Badge tone={STATUS_TONE[e.status]}>{LIFE_EVENT_STATUS_LABELS[e.status]()}</Badge>
              </div>
            </div>
            <Progress e={e} large />
          </div>

          <Segmented
            label={t('عرض')}
            value={tab}
            onChange={setTab}
            options={[
              { value: 'overview', label: t('الملخص') },
              { value: 'items', label: t('البنود ({0})', [e.items.length]) },
              { value: 'plans', label: t('خطط التمويل ({0})', [e.plans.length]) },
              { value: 'whatif', label: t('ماذا لو؟') },
              { value: 'history', label: t('السجل ({0})', [e.history.length]) },
            ]}
          />

          {tab === 'overview' && (
            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Stat label={t('ما كان لديك')} basis="actual">
                  <Amount value={e.figures.initial} currency={e.currency} />
                </Stat>
                <Stat label={t('المدخر للمناسبة')} basis="actual">
                  <Amount value={e.figures.onHand} currency={e.currency} />
                </Stat>
                <Stat label={t('المدفوع فعلاً')} basis="actual">
                  <Amount value={e.figures.paid} currency={e.currency} />
                </Stat>
                <Stat label={t('التكلفة بأسعار اليوم')} basis="assumption">
                  <Amount value={e.figures.plannedCost} currency={e.currency} />
                </Stat>
                <Stat label={t('التكلفة المتوقعة في موعدها')} basis="projection">
                  <Amount value={e.figures.projectedCost} currency={e.currency} />
                  {Number(e.figures.inflationImpact) > 0 && <span className="block text-[11px] font-normal text-slate-500">{t('منها تضخم {0}', [money(e.figures.inflationImpact, e.currency)])}</span>}
                </Stat>
                <Stat label={t('المتبقي')} basis="projection">
                  <Amount value={e.figures.remaining} currency={e.currency} />
                </Stat>
                <Stat label={t('المطلوب شهرياً')} basis="projection">
                  <Amount value={e.figures.requiredMonthly} currency={e.currency} />
                </Stat>
                <Stat label={t('موعد الاكتمال المتوقع')} basis="projection">
                  {e.figures.reached ? t('مغطاة') : e.activePlan?.completionDate ? formatDate(e.activePlan.completionDate) : e.figures.projectedDate ? formatDate(e.figures.projectedDate) : '—'}
                </Stat>
              </div>
              {e.figures.overBudget !== null && Number(e.figures.overBudget) > 0 && <Note tone="warning">{t('البنود تتجاوز الميزانية ({0}) بـ {1}.', [money(e.targetAmount, e.currency), money(e.figures.overBudget, e.currency)])}</Note>}
              <Note>{t('الأرقام الفعلية من سجلاتك، والافتراضات مما أدخلته، والتوقعات محسوبة منهما — وليست ضماناً لما سيحدث.')}</Note>

              <section aria-label={t('مراحل المناسبة')}>
                <h3 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-slate-800 dark:text-slate-100">
                  <Flag className="size-4" aria-hidden />
                  {t('مراحل المناسبة')}
                </h3>
                <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {e.figures.milestones.map((ms) => (
                    <li key={ms.percent} className={cn('rounded-xl p-3 ring-1 ring-inset', ms.reached ? 'bg-emerald-50 ring-emerald-200 dark:bg-emerald-500/10 dark:ring-emerald-500/20' : 'ring-slate-200 dark:ring-slate-800')}>
                      <p className="num text-sm font-bold text-slate-900 dark:text-white">{ms.percent}%</p>
                      <MoneyText value={ms.amount} currency={e.currency} className="text-xs text-slate-500" />
                      <p className="mt-1 text-[11px] text-slate-500">{ms.reached ? t('بلغتها') : t('لم تتحقق بعد')}</p>
                    </li>
                  ))}
                </ol>
              </section>

              <div className="flex flex-wrap gap-2">
                {e.status === 'active' && (
                  <Button size="sm" icon={<ArrowDownToLine className="size-4" />} onClick={() => setForm({ kind: 'entry', entry: 'contribution' })}>
                    {t('ادخار')}
                  </Button>
                )}
                {e.status !== 'cancelled' && (
                  <>
                    <Button size="sm" variant="secondary" icon={<Receipt className="size-4" />} onClick={() => setForm({ kind: 'entry', entry: 'payment' })}>
                      {t('دفعة')}
                    </Button>
                    <Button size="sm" variant="secondary" icon={<ArrowUpFromLine className="size-4" />} onClick={() => setForm({ kind: 'entry', entry: 'withdrawal' })} disabled={!(Number(e.figures.onHand) > 0)}>
                      {t('سحب')}
                    </Button>
                  </>
                )}
                <Button size="sm" variant="secondary" icon={<Pencil className="size-4" />} onClick={() => setForm({ kind: 'edit' })}>
                  {t('تعديل')}
                </Button>
                {LIFE_EVENT_ACTIONS_BY_STATUS[e.status].map((a) => (
                  <Button key={a} size="sm" variant={a === 'cancel' ? 'ghost' : 'secondary'} onClick={() => act(a)} loading={m.setStatus.isPending && m.setStatus.variables?.action === a}>
                    {ACTION_LABELS[a]()}
                  </Button>
                ))}
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Copy className="size-4" />}
                  onClick={async () => ((await copyText(summaryText(e))) ? toast.success(COPY_SUCCESS()) : toast.error(t('تعذر النسخ؛ انسخه يدوياً')))}
                  title={t('ملخص هذه الخطة فقط لتشاركه مع شريكك أو أسرتك — لا يتضمن أي بيانات أخرى من حسابك.')}
                >
                  {t('نسخ ملخص للمشاركة')}
                </Button>
                {e.entryCount === 0 && (
                  <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setConfirm({ kind: 'event' })}>
                    {t('حذف')}
                  </Button>
                )}
              </div>
            </div>
          )}

          {tab === 'items' && (
            <div className="flex flex-col gap-3">
              {e.mode === 'simple' && e.items.length === 0 && <Note>{t('مناسبة بتخطيط بسيط. أضف بنداً لتنتقل إلى التخطيط المتقدم وتتابع كل بند وحده.')}</Note>}
              {e.items.length === 0 ? (
                <EmptyState compact icon={<Receipt />} title={t('لا بنود بعد')} description={t('قسّم التكلفة إلى بنود لكل منها مبلغ وأولوية وموعد.')} />
              ) : (
                <ul
                  ref={order.list}
                  aria-label={t('ترتيب البنود')}
                  className={cn('divide-y divide-slate-100 rounded-xl ring-1 ring-inset ring-slate-200 dark:divide-slate-800 dark:ring-slate-800', order.dragId !== null && 'cursor-grabbing select-none')}
                >
                  {e.items.map((i, n) => {
                    const f = e.figures.items.find((x) => x.id === i.id);
                    return (
                      <li
                        key={i.id}
                        data-item-id={i.id}
                        className={cn('relative flex gap-1 p-3 ps-1.5', order.dragId === i.id && 'bg-brand-50/60 opacity-60 dark:bg-brand-500/10')}
                      >
                        <DropBar side={order.dropSide(i.id)} />
                        {e.items.length > 1 && (
                          <button {...order.handle(i.id, n)}>
                            <Grip />
                          </button>
                        )}
                        <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center">
                        <div className="min-w-0 flex-1">
                          <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
                            {i.name}
                            {f && <Badge tone={ITEM_STATE_TONE[f.state]}>{ITEM_STATE_LABELS[f.state]()}</Badge>}
                          </p>
                          <p className="text-xs text-slate-500">
                            {ITEM_PRIORITY_LABELS[i.priority]()} · {PLANNED_PAYMENT_METHOD_LABELS[i.paymentMethod]()} · {formatDate(f?.dueDate ?? i.dueDate ?? e.targetDate)}
                          </p>
                        </div>
                        <dl className="num grid grid-cols-3 gap-3 text-xs sm:w-80">
                          <div>
                            <dt className="text-slate-500">{t('مخطط')}</dt>
                            <dd className="font-semibold"><Amount value={i.plannedAmount} currency={e.currency} /></dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">{t('مخصص من المدخر')}</dt>
                            <dd className="font-semibold"><Amount value={f?.allocated ?? '0'} currency={e.currency} /></dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">{t('مدفوع')}</dt>
                            <dd className="font-semibold"><Amount value={f?.paid ?? '0'} currency={e.currency} /></dd>
                          </div>
                        </dl>
                        <div className="flex gap-1">
                          {e.status !== 'cancelled' && f && Number(f.unpaid) > 0 && (
                            <Button size="sm" variant="secondary" onClick={() => setForm({ kind: 'entry', entry: 'payment', itemId: i.id })}>
                              {t('دفع')}
                            </Button>
                          )}
                          <Button size="icon-sm" variant="ghost" aria-label={t('تعديل')} onClick={() => setForm({ kind: 'item', item: i })}>
                            <Pencil className="size-4" />
                          </Button>
                          <Button size="icon-sm" variant="ghost" aria-label={t('حذف')} onClick={() => setConfirm({ kind: 'item', itemId: i.id })}>
                            <Trash2 className="size-4" />
                          </Button>
                        </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="sr-only" aria-live="polite">
                {order.announcement}
              </p>
              <div>
                <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setForm({ kind: 'item' })}>
                  {t('إضافة بند')}
                </Button>
              </div>
            </div>
          )}

          {tab === 'plans' && (
            <div className="flex flex-col gap-3">
              <Note>{t('قارن طرق التمويل: الشراء النقدي، المقدم والتقسيط، التأجيل، أو خطة بديلة. كل خطة افتراضات، ونتائجها توقعات لا تنقل أي مال.')}</Note>
              <SimulationTable
                rows={[{ plan: null, sim: e.baseline }, ...e.plans.map((p) => ({ plan: p, sim: p.simulation }))]}
                currency={e.currency}
                onActivate={(p) => m.activatePlan.mutate({ id, planId: p.id }, { onSuccess: () => toast.success(t('تم اختيار الخطة')), onError: fail })}
                onEdit={(p) => setForm({ kind: 'plan', plan: p })}
                onDelete={(p) => setConfirm({ kind: 'plan', planId: p.id })}
              />
              <div className="flex flex-wrap gap-2">
                {(['cash', 'installment', 'postpone', 'custom'] as const).map((s) => (
                  <Button key={s} size="sm" variant={s === 'cash' ? 'primary' : 'secondary'} icon={<Plus className="size-4" />} onClick={() => setForm({ kind: 'plan', strategy: s })}>
                    {PLAN_STRATEGY_LABELS[s]()}
                  </Button>
                ))}
              </div>
            </div>
          )}

          {tab === 'whatif' && <WhatIfPanel e={e} />}

          {tab === 'history' &&
            (e.history.length === 0 ? (
              <EmptyState compact icon={<Receipt />} title={t('لا عمليات بعد')} description={t('سجّل ما تدخره وما تدفعه فعلاً لتتابع تقدمك هنا.')} />
            ) : (
              <ul className="divide-y divide-slate-100 rounded-xl ring-1 ring-inset ring-slate-200 dark:divide-slate-800 dark:ring-slate-800">
                {e.history.map((h) => (
                  <li key={h.id} className="flex items-center gap-3 px-3 py-2.5">
                    <span
                      className={cn(
                        'grid size-8 shrink-0 place-items-center rounded-lg',
                        h.kind === 'contribution' ? 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10' : h.kind === 'payment' ? 'bg-sky-50 text-sky-600 dark:bg-sky-500/10' : 'bg-amber-50 text-amber-600 dark:bg-amber-500/10',
                      )}
                    >
                      {h.kind === 'contribution' ? <ArrowDownToLine className="size-4" /> : h.kind === 'payment' ? <Receipt className="size-4" /> : <ArrowUpFromLine className="size-4" />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                        {LIFE_ENTRY_LABELS[h.kind]()}
                        {h.itemName && <span className="font-normal text-slate-500"> · {h.itemName}</span>}
                      </p>
                      <p className="truncate text-xs text-slate-500">
                        {formatDate(h.date)}
                        {h.walletName ? ` · ${h.walletName}` : ''}
                        {h.transferId ? ` · ${t('تحويل فعلي')}` : h.expenseId ? ` · ${t('مصروف فعلي')}` : ` · ${t('تسجيل فقط')}`}
                        {h.kind === 'payment' && !h.fromSavings ? ` · ${t('من مصدر آخر')}` : ''}
                        {h.notes ? ` · ${h.notes}` : ''}
                      </p>
                    </div>
                    <MoneyText value={h.amount} currency={e.currency} className="text-sm font-bold" />
                    <Button size="icon-sm" variant="ghost" aria-label={t('تعديل')} title={t('تعديل')} onClick={() => setForm({ kind: 'entry-edit', entry: h })}>
                      <Pencil className="size-4" />
                    </Button>
                    <Button size="icon-sm" variant="ghost" aria-label={t('حذف')} title={t('حذف')} onClick={() => setConfirm({ kind: 'entry', entryId: h.id })}>
                      <Trash2 className="size-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            ))}
        </div>
      )}
      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.kind === 'event' ? t('حذف المناسبة؟') : confirm?.kind === 'item' ? t('حذف البند؟') : confirm?.kind === 'plan' ? t('حذف الخطة؟') : t('حذف العملية؟')}
        message={
          confirm?.kind === 'event'
            ? t('تُحذف المناسبة وبنودها وخططها نهائياً. (المناسبة التي لها عمليات تُلغى بدلاً من حذفها ليبقى سجلها.)')
            : confirm?.kind === 'entry'
              ? t('تُحذف العملية من سجل المناسبة، ومعها التحويل أو المصروف الذي أنشأته إن وجد — فتعود أرصدة المحافظ كما كانت.')
              : t('يُحذف نهائياً. لا يتغير رصيد أي محفظة.')
        }
        confirmLabel={t('حذف')}
        busy={busy}
        onCancel={() => setConfirm(null)}
        onConfirm={onConfirm}
      />
    </Modal>
      {e && form?.kind === 'edit' && <EventFormModal event={e} onClose={() => setForm(null)} />}
      {e && form?.kind === 'item' && <ItemFormModal event={e} item={form.item} onClose={() => setForm(null)} />}
      {e && form?.kind === 'plan' && <PlanFormModal event={e} plan={form.plan} strategy={form.strategy} onClose={() => setForm(null)} />}
      {e && form?.kind === 'entry' && <EntryFormModal event={e} kind={form.entry} itemId={form.itemId} onClose={() => setForm(null)} />}
      {e && form?.kind === 'entry-edit' && <EntryEditModal event={e} entry={form.entry} onClose={() => setForm(null)} />}
    </>
  );
}

// ---------------------------------------------------------------- the page

export function LifeEventsPage() {
  const access = useLifeEventsAccess();
  const q = useLifeEvents(access.pro);
  const [searchParams] = useSearchParams();
  const [filter, setFilter] = useState<Filter>('open');
  const [creating, setCreating] = useState(false);
  const [entry, setEntry] = useState<{ id: number; kind: LifeEntryKind } | null>(null);
  // A calendar link (/life-events?event=12) opens that event directly.
  const [detailsId, setDetailsId] = useState<number | null>(() => Number(searchParams.get('event')) || null);
  const entryEvent = useLifeEvent(entry?.id ?? null);

  const intro = <p className="max-w-3xl text-sm leading-6 text-slate-500">{t('خطط للمناسبات الكبرى — الزواج، شراء أو تأثيث أو تجديد البيت، سيارة، سفر، أو بدء مشروع: ما تحتاجه شهرياً، وأفضل طريقة لتمويلها، وأين تتعارض مع دخلك والتزاماتك. لا يتحرك أي مال إلا بعملية تؤكدها أنت.')}</p>;
  if (access.loading) return <SkeletonCards count={3} cardClassName="h-48" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" />;
  if (access.error) return <ErrorState message={t('تعذر التحقق من اشتراكك')} onRetry={() => access.refetch()} />;
  if (!access.pro)
    return (
      <div className="flex flex-col gap-5">
        {intro}
        <ProGate />
      </div>
    );

  const events = q.data?.events ?? [];
  const shown = events.filter((e) => (filter === 'all' ? true : filter === 'open' ? e.status === 'active' || e.status === 'paused' : e.status === filter));
  const add = (
    <Button icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
      {t('مناسبة جديدة')}
    </Button>
  );

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {intro}
        {events.length > 0 && add}
      </div>

      {q.isLoading ? (
        <SkeletonCards count={3} cardClassName="h-48" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" />
      ) : q.isError ? (
        q.error instanceof ApiError && q.error.rule === 'PLAN_LIMIT' ? (
          <ProGate />
        ) : (
          <ErrorState message={t('تعذر تحميل المناسبات')} onRetry={() => q.refetch()} />
        )
      ) : events.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Sparkles />}
            title={t('خطط لأول مناسبة كبرى')}
            description={t('اختر نوعها — زواج، شقة، سيارة، سفر، مشروع — وحدد تكلفتها وموعدها وما لديك لها. ابدأ ببساطة بمبلغ واحد، أو قسّمها إلى بنود وقارن خطط التمويل.')}
            action={add}
          />
        </Card>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <BasisBadge basis="actual" />
            <span>{t('من سجلاتك')}</span>
            <BasisBadge basis="assumption" />
            <span>{t('مما أدخلته')}</span>
            <BasisBadge basis="projection" />
            <span>{t('محسوب منهما — ليس ضماناً')}</span>
          </div>
          <Overview o={q.data!} onOpen={setDetailsId} />
          <Card>
            <CardHeader
              title={t('المناسبات')}
              actions={
                <Segmented
                  label={t('عرض')}
                  value={filter}
                  onChange={setFilter}
                  options={[
                    { value: 'open', label: t('الجارية') },
                    { value: 'completed', label: t('المكتملة') },
                    { value: 'cancelled', label: t('الملغاة') },
                    { value: 'all', label: t('الكل') },
                  ]}
                />
              }
            />
            <div className="p-4">
              {shown.length === 0 ? (
                <EmptyState compact icon={<Sparkles />} title={t('لا مناسبات هنا')} description={t('غيّر العرض لترى مناسباتك الأخرى.')} />
              ) : (
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  {shown.map((e) => (
                    <EventCard key={e.id} e={e} onOpen={() => setDetailsId(e.id)} onEntry={(kind) => setEntry({ id: e.id, kind })} />
                  ))}
                </div>
              )}
            </div>
          </Card>
        </>
      )}

      {creating && <EventFormModal onClose={() => setCreating(false)} />}
      {entry && entryEvent.data && <EntryFormModal event={entryEvent.data} kind={entry.kind} onClose={() => setEntry(null)} />}
      {detailsId !== null && !creating && !entry && <EventDetailsModal id={detailsId} onClose={() => setDetailsId(null)} />}
    </div>
  );
}
