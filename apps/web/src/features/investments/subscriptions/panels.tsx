/**
 * The subscriptions area's tabs: overview (actual vs pending), opportunities
 * (the official calendar and yours), applications, allocation results,
 * rights positions, payments & refunds, and history. Every figure comes from
 * the server.
 */
import {
  APPLICATION_GROUP_LABELS,
  APPLICATION_STATE_LABELS,
  type ApplicationGroup,
  type ApplicationState,
  type ApplicationSummary,
  FinanceDecimal,
  OFFERING_STATES,
  OFFERING_STATE_LABELS,
  OFFERING_TYPES,
  OFFERING_TYPE_LABELS,
  RIGHTS_MOVEMENT_LABELS,
  type OfferingListItem,
  type RightsPositionView,
  SUBSCRIPTION_CASH_ROLE_LABELS,
  type SubscriptionCashRole,
} from '@pfm/shared';
import { formatMoney } from '../../../lib/money';
import { ArrowLeft, CalendarClock, ExternalLink, FileSearch, Plus, Ticket, Undo2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { Button, buttonClass } from '../../../components/ui/Button';
import { Badge, MoneyText } from '../../../components/ui/Card';
import { type Column, DataTable, cardFromColumns } from '../../../components/ui/DataTable';
import { SearchBox, filterControl } from '../../../components/ui/Filters';
import { Modal } from '../../../components/ui/Modal';
import { EmptyState, ErrorState, LoadingRegion, Skeleton, SkeletonCards, SkeletonTable } from '../../../components/ui/States';
import { useToast } from '../../../components/ui/Toast';
import { ApiError } from '../../../lib/api';
import { cn } from '../../../lib/cn';
import { formatTimestamp } from '../../../lib/format';
import { useCatalogOffering, useOfferings, useRightsPositions, useSubscriptionCash, useSubscriptionMutations, useSubscriptionsOverview } from '../hooks';
import { PriceText } from '../ui';
import { AdjustRightsModal, EligibilityModal, ExpireRightsModal, ReasonModal, RightsTermsModal, SellRightsModal } from './forms';
import {
  AllocationBadge,
  ApplicationStateBadge,
  EligibilityBadge,
  Figure,
  FigureLegend,
  MoneyOrDash,
  OfferingStateBadge,
  OfferingTermsView,
  OfferingTypeBadge,
  PaymentBadge,
  Qty,
  RefundBadge,
  VerificationBadge,
  dateText,
  panel,
  q4,
} from './ui';
import { t as tl } from '@pfm/shared';

const Loading = () => (
  <LoadingRegion className="flex flex-col gap-3">
    <SkeletonCards count={3} className="xl:grid-cols-3" cardClassName="h-24" />
    <SkeletonTable rows={4} columns={4} />
  </LoadingRegion>
);
const Failed = ({ error, retry }: { error: unknown; retry: () => void }) => (
  <div className={panel}>
    <ErrorState message={error instanceof ApiError ? error.message : tl('تعذر التحميل')} onRetry={retry} />
  </div>
);

function Label({ children }: { children: ReactNode }) {
  return <label className="flex min-w-32 flex-1 flex-col gap-1 text-xs text-slate-500 sm:flex-none">{children}</label>;
}

// ---------------------------------------------------------------- overview

export interface AppFilters {
  search?: string;
  type?: string;
  group?: string;
  exchange?: string;
  from?: string;
  to?: string;
}

export function FiltersBar({ f, set, exchanges }: { f: AppFilters; set: (f: AppFilters) => void; exchanges: string[] }) {
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="min-w-48 flex-1">
        <SearchBox value={f.search ?? ''} onChange={(v) => set({ ...f, search: v || undefined })} placeholder={tl('الشركة أو الرمز…')} />
      </div>
      <Label>
        {tl('النوع')}
        <select className={filterControl} value={f.type ?? ''} onChange={(e) => set({ ...f, type: e.target.value || undefined })}>
          <option value="">{tl('كل الأنواع')}</option>
          {OFFERING_TYPES.map((t) => (
            <option key={t} value={t}>
              {OFFERING_TYPE_LABELS[t]}
            </option>
          ))}
        </select>
      </Label>
      <Label>
        {tl('الحالة')}
        <select className={filterControl} value={f.group ?? ''} onChange={(e) => set({ ...f, group: e.target.value || undefined })}>
          <option value="">{tl('الكل')}</option>
          {(Object.keys(APPLICATION_GROUP_LABELS) as ApplicationGroup[]).map((g) => (
            <option key={g} value={g}>
              {APPLICATION_GROUP_LABELS[g]}
            </option>
          ))}
        </select>
      </Label>
      {exchanges.length > 1 && (
        <Label>
          {tl('السوق')}
          <select className={filterControl} value={f.exchange ?? ''} onChange={(e) => set({ ...f, exchange: e.target.value || undefined })}>
            <option value="">{tl('كل الأسواق')}</option>
            {exchanges.map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
        </Label>
      )}
      <label className="flex flex-col gap-1 text-xs text-slate-500">
        {tl('من')}
        <input type="date" className={filterControl} value={f.from ?? ''} onChange={(e) => set({ ...f, from: e.target.value || undefined })} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-slate-500">
        {tl('إلى')}
        <input type="date" className={filterControl} value={f.to ?? ''} onChange={(e) => set({ ...f, to: e.target.value || undefined })} />
      </label>
    </div>
  );
}

export function OverviewPanel({ f, setF }: { f: AppFilters; setF: (f: AppFilters) => void }) {
  const q = useSubscriptionsOverview(f);
  if (q.isPending) return <Loading />;
  if (q.isError) return <Failed error={q.error} retry={() => q.refetch()} />;
  const v = q.data;
  const states = Object.entries(v.byState) as [ApplicationState, number][];
  return (
    <div className="flex flex-col gap-4">
      <div className={cn(panel, 'p-4')}>
        <FiltersBar f={f} set={setF} exchanges={v.exchanges} />
      </div>
      <section aria-labelledby="ov-actual" className={cn(panel, 'flex flex-col gap-3 p-4')}>
        <h2 id="ov-actual" className="text-sm font-bold text-slate-900 dark:text-white">
          {tl('الفعلي — مسجل في محفظتك')}
        </h2>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          <Figure label={tl('طلبات مقدَّمة')}>
            <span className="num">{v.actual.applications}</span>
          </Figure>
          <Figure label={tl('إجمالي المطلوب')} note={tl('الكمية × سعر الاكتتاب')}>
            <MoneyText value={v.actual.requestedAmount} />
          </Figure>
          <Figure label={tl('المدفوع فعلاً')}>
            <MoneyText value={v.actual.paid} />
          </Figure>
          <Figure label={tl('الاسترداد المستلم')}>
            <MoneyText value={v.actual.refundsReceived} />
          </Figure>
          <Figure label={tl('رسوم احتُجزت')}>
            <MoneyText value={v.actual.retained} />
          </Figure>
          <Figure label={tl('أسهم مخصصة')}>
            <Qty value={v.actual.allocatedShares} />
          </Figure>
          <Figure label={tl('أسهم مستلمة في المحفظة')}>
            <Qty value={v.actual.deliveredShares} />
          </Figure>
          <Figure label={tl('تكلفة الأسهم المستلمة')} note={tl('السعر × الكمية + الرسوم والضرائب')}>
            <MoneyText value={v.actual.acquisitionCost} />
          </Figure>
          <Figure label={tl('غير مخصص (نتائج نهائية)')}>
            <Qty value={v.actual.unallocatedShares} />
          </Figure>
        </dl>
      </section>
      <section aria-labelledby="ov-pending" className={cn(panel, 'flex flex-col gap-3 p-4')}>
        <h2 id="ov-pending" className="text-sm font-bold text-slate-900 dark:text-white">
          {tl('قيد الانتظار — ليس نقداً ولا قيمة سوقية')}
        </h2>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Figure kind="pending" label={tl('محجوز للطلبات')} note={tl('مدفوع ولم يتحول لأسهم أو يُرد بعد')}>
            <MoneyText value={v.pending.held} />
          </Figure>
          <Figure kind="pending" label={tl('استرداد مستحق لم يُستلم')}>
            <MoneyText value={v.pending.refundsPending} />
          </Figure>
          <Figure kind="estimate" label={tl('دفعات متبقية (تقديرية)')} note={tl('التمويل المطلوب − المدفوع، قبل النتيجة')}>
            <MoneyText value={v.pending.outstandingPayments} />
          </Figure>
          <Figure kind="pending" label={tl('أسهم مخصصة لم تُستلم')}>
            <Qty value={v.pending.undeliveredShares} />
          </Figure>
        </dl>
        <FigureLegend />
      </section>
      <div className="grid gap-4 lg:grid-cols-2">
        <section aria-labelledby="ov-states" className={cn(panel, 'p-4')}>
          <h2 id="ov-states" className="mb-3 text-sm font-bold text-slate-900 dark:text-white">
            {tl('الطلبات حسب الحالة')}
          </h2>
          <p className="mb-3 flex flex-wrap gap-2 text-xs text-slate-600 dark:text-slate-300">
            {(Object.keys(APPLICATION_GROUP_LABELS) as ApplicationGroup[]).map((g) => (
              <span key={g} className="rounded-lg bg-slate-100 px-2 py-1 dark:bg-slate-800">
                {APPLICATION_GROUP_LABELS[g]}: <b className="num">{v.byGroup[g]}</b>
              </span>
            ))}
          </p>
          {states.length === 0 ? (
            <p className="text-xs text-slate-500">{tl('لا توجد طلبات بعد.')}</p>
          ) : (
            <ul className="flex flex-wrap gap-2">
              {states.map(([s, n]) => (
                <li key={s} className="flex items-center gap-1.5">
                  <ApplicationStateBadge state={s} />
                  <span className="num text-xs font-semibold text-slate-700 dark:text-slate-200">{n}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-labelledby="ov-rights" className={cn(panel, 'p-4')}>
          <h2 id="ov-rights" className="mb-3 text-sm font-bold text-slate-900 dark:text-white">
            {tl('حقوق الاكتتاب')}
          </h2>
          <dl className="grid grid-cols-3 gap-2">
            <Figure label={tl('مراكز نشطة')}>
              <span className="num">{v.rights.active}</span>
            </Figure>
            <Figure label={tl('الأحقية')}>
              <Qty value={v.rights.entitled} unit={tl('حق')} />
            </Figure>
            <Figure label={tl('متبقٍ')}>
              <Qty value={v.rights.remaining} unit={tl('حق')} />
            </Figure>
            <Figure label={tl('مكتتب بها')}>
              <Qty value={v.rights.exercised} unit={tl('حق')} />
            </Figure>
            <Figure label={tl('مباعة')}>
              <Qty value={v.rights.sold} unit={tl('حق')} />
            </Figure>
            <Figure label={tl('منتهية')}>
              <Qty value={v.rights.expired} unit={tl('حق')} />
            </Figure>
          </dl>
          <p className="mt-2 text-xs text-slate-500">
            {tl('حصيلة بيع الحقوق:')}{' '}<MoneyText value={v.rights.saleProceeds} />
          </p>
        </section>
      </div>
      {(v.unverified.offerings > 0 || v.unverified.applications > 0) && (
        <p className="rounded-xl bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
          {v.unverified.offerings > 0 && tl('{0} طرح أدخلته ولم تؤكده من الإعلان الرسمي. ', [v.unverified.offerings])}
          {v.unverified.applications > 0 && tl('{0} طلب لم تؤكده من إيصال أو كشف رسمي. ', [v.unverified.applications])}
          {tl('راجعها عند توفر المصدر؛ الأرقام هنا كما أدخلتها.')}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- opportunities

function CatalogModal({ id, onClose }: { id: number; onClose: () => void }) {
  const q = useCatalogOffering(id);
  const { followCatalog } = useSubscriptionMutations();
  const toast = useToast();
  const follow = () =>
    followCatalog.mutateAsync(id).then(
      (r) => (toast.success(r.created ? tl('أُضيف الطرح إلى متابعتك') : tl('تتابع هذا الطرح بالفعل')), onClose()),
      (err: unknown) => toast.error(err instanceof ApiError ? err.message : tl('تعذرت المتابعة')),
    );
  const o = q.data?.offering;
  return (
    <Modal
      open
      size="lg"
      onClose={onClose}
      title={o ? o.companyName : tl('تفاصيل الطرح')}
      description={tl('من تقويم الطروحات الرسمي (أدخله المسؤول من الإعلان الرسمي).')}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {tl('إغلاق')}
          </Button>
          {q.data && !q.data.followedId && (
            <Button loading={followCatalog.isPending} icon={<Plus className="size-4" />} onClick={follow}>
              {tl('متابعة هذا الطرح')}
            </Button>
          )}
          {q.data?.followedId && (
            <Link to={`/investments/subscriptions/offerings/${q.data.followedId}`} className={buttonClass('primary')}>
              {tl('فتح صفحة الطرح')}
            </Link>
          )}
        </>
      }
    >
      {q.isPending ? (
        <Skeleton className="h-48" />
      ) : q.isError || !o ? (
        <ErrorState message={q.error instanceof ApiError ? q.error.message : tl('تعذر التحميل')} onRetry={() => q.refetch()} />
      ) : (
        <div className="flex flex-col gap-3">
          <p className="flex flex-wrap items-center gap-1.5">
            <OfferingTypeBadge type={o.offeringType} />
            <OfferingStateBadge state={q.data.state} />
            <VerificationBadge v="official" />
          </p>
          <OfferingTermsView o={o} />
          {o.terms && <p className="whitespace-pre-line rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-700 dark:bg-slate-800/40 dark:text-slate-200">{o.terms}</p>}
        </div>
      )}
    </Modal>
  );
}

function OpportunityCard({ o, onCatalog }: { o: OfferingListItem; onCatalog: (id: number) => void }) {
  const title = (
    <span className="flex items-baseline gap-1.5">
      <span className="truncate font-bold text-slate-900 dark:text-white">{o.companyName}</span>
      {o.symbol && (
        <span className="num text-xs text-slate-500" dir="ltr">
          {o.symbol}
        </span>
      )}
    </span>
  );
  return (
    <li className={cn(panel, 'flex flex-col gap-3 p-4')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        {o.offeringId ? (
          <Link to={`/investments/subscriptions/offerings/${o.offeringId}`} className="min-w-0 rounded-md hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50">
            {title}
          </Link>
        ) : (
          <button type="button" onClick={() => onCatalog(o.catalogId!)} className="min-w-0 rounded-md text-start hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50">
            {title}
          </button>
        )}
        <OfferingStateBadge state={o.state} />
      </div>
      <p className="flex flex-wrap gap-1.5">
        <OfferingTypeBadge type={o.offeringType} />
        <VerificationBadge v={o.verification} />
        {!o.offeringId && <Badge tone="info">{tl('في التقويم — لا تتابعه بعد')}</Badge>}
        {o.catalogChanged && <Badge tone="warning">{tl('تغيّرت الشروط الرسمية')}</Badge>}
      </p>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
        <dt className="text-slate-500">{tl('فترة الاكتتاب')}</dt>
        <dd className="text-end text-slate-800 dark:text-slate-100">
          {dateText(o.subscriptionStart)} – {dateText(o.subscriptionEnd)}
        </dd>
        <dt className="text-slate-500">{tl('سعر الطرح')}</dt>
        <dd className="text-end text-slate-800 dark:text-slate-100">{o.offerPrice ? <PriceText value={o.offerPrice} /> : tl('غير محدد')}</dd>
        {o.offeringType === 'rights' && (
          <>
            <dt className="text-slate-500">{tl('النسبة')}</dt>
            <dd className="num text-end text-slate-800 dark:text-slate-100">{o.ratioNew && o.ratioBase ? tl('{0} لكل {1}', [q4(o.ratioNew), q4(o.ratioBase)]) : tl('غير محددة')}</dd>
          </>
        )}
        {o.paymentDeadline && (
          <>
            <dt className="text-slate-500">{tl('آخر موعد للدفع')}</dt>
            <dd className="text-end text-slate-800 dark:text-slate-100">{dateText(o.paymentDeadline)}</dd>
          </>
        )}
      </dl>
      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-xs text-slate-500 dark:border-slate-800">
        <span>{o.applications ? tl('{0} طلب مسجل', [o.applications]) : tl('لا طلبات')}</span>
        {o.prospectusUrl && (
          <a href={o.prospectusUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-brand-700 hover:underline dark:text-brand-300">
            {tl('الإعلان الرسمي')}{' '}<ExternalLink className="size-3" aria-hidden />
          </a>
        )}
      </div>
    </li>
  );
}

export function OpportunitiesPanel({ onNew }: { onNew: () => void }) {
  const [f, setF] = useState<{ type?: string; state?: string; search?: string }>({});
  const q = useOfferings(f);
  const [catalog, setCatalog] = useState<number | null>(null);
  return (
    <div className="flex flex-col gap-4">
      <div className={cn(panel, 'flex flex-wrap items-end gap-3 p-4')}>
        <div className="min-w-48 flex-1">
          <SearchBox value={f.search ?? ''} onChange={(v) => setF({ ...f, search: v || undefined })} placeholder={tl('الشركة أو الرمز…')} />
        </div>
        <Label>
          {tl('النوع')}
          <select className={filterControl} value={f.type ?? ''} onChange={(e) => setF({ ...f, type: e.target.value || undefined })}>
            <option value="">{tl('كل الأنواع')}</option>
            {OFFERING_TYPES.map((t) => (
              <option key={t} value={t}>
                {OFFERING_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </Label>
        <Label>
          {tl('الحالة')}
          <select className={filterControl} value={f.state ?? ''} onChange={(e) => setF({ ...f, state: e.target.value || undefined })}>
            <option value="">{tl('الكل')}</option>
            {OFFERING_STATES.map((s) => (
              <option key={s} value={s}>
                {OFFERING_STATE_LABELS[s]}
              </option>
            ))}
          </select>
        </Label>
        <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={onNew}>
          {tl('تسجيل طرح من إعلان')}
        </Button>
      </div>
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <Failed error={q.error} retry={() => q.refetch()} />
      ) : q.data.length === 0 ? (
        <div className={panel}>
          <EmptyState
            icon={<CalendarClock />}
            title={tl('لا توجد فرص اكتتاب')}
            description={tl('تظهر هنا الطروحات التي ينشرها المسؤول في تقويم الطروحات الرسمي، والطروحات التي تسجلها بنفسك من إعلان رسمي. لا نعرض طروحات غير موثقة.')}
            action={
              <Button size="sm" icon={<Plus className="size-4" />} onClick={onNew}>
                {tl('تسجيل طرح')}
              </Button>
            }
          />
        </div>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {q.data.map((o) => (
            <OpportunityCard key={o.key} o={o} onCatalog={setCatalog} />
          ))}
        </ul>
      )}
      {catalog !== null && <CatalogModal id={catalog} onClose={() => setCatalog(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------- applications

const company = (a: ApplicationSummary) => (
  <Link to={`/investments/subscriptions/applications/${a.id}`} className="flex flex-col rounded-md hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50">
    <span className="flex items-baseline gap-1.5">
      <span className="max-w-44 truncate font-semibold text-slate-900 dark:text-white">{a.companyName}</span>
      {a.symbol && (
        <span className="num text-xs text-slate-500" dir="ltr">
          {a.symbol}
        </span>
      )}
    </span>
    <span className="max-w-44 truncate text-[11px] text-slate-500">
      {OFFERING_TYPE_LABELS[a.offeringType]} · {a.portfolioName}
      {a.historical ? tl(' · سجل سابق') : ''}
    </span>
  </Link>
);

export function ApplicationsPanel({ mode, onNew }: { mode: 'active' | 'allocation' | 'history'; onNew?: () => void }) {
  const [f, setF] = useState<AppFilters>({});
  const q = useSubscriptionsOverview({ ...f, group: mode === 'active' ? (f.group ?? 'pending') : mode === 'history' ? f.group : f.group });
  if (q.isPending) return <Loading />;
  if (q.isError) return <Failed error={q.error} retry={() => q.refetch()} />;
  let rows = q.data.applications;
  if (mode === 'history') rows = rows.filter((a) => a.group !== 'pending');
  if (mode === 'allocation') rows = rows.filter((a) => a.financials.allocationStatus !== 'not_announced');
  const columns: Column<ApplicationSummary>[] = [
    { key: 'company', header: tl('الطرح'), render: company, sortValue: (a) => a.companyName },
    { key: 'date', header: tl('تاريخ الطلب'), render: (a) => dateText(a.applicationDate), sortValue: (a) => a.applicationDate, hideOnMobile: true },
    ...(mode === 'allocation'
      ? ([
          { key: 'req', header: tl('المطلوب'), render: (a) => <Qty value={a.requestedQuantity} />, align: 'end' },
          { key: 'alloc', header: tl('المخصص'), render: (a) => <Qty value={a.financials.allocatedQuantity} />, align: 'end' },
          { key: 'unalloc', header: tl('غير المخصص'), render: (a) => <Qty value={a.financials.unallocatedQuantity} />, align: 'end', hideOnMobile: true },
          { key: 'cost', header: tl('التكلفة الفعلية'), render: (a) => <MoneyText value={a.financials.allocatedCost} />, align: 'end', hideOnMobile: true },
          { key: 'delivered', header: tl('المستلم'), render: (a) => <Qty value={new FinanceDecimal(a.financials.deliveredQuantity).plus(a.financials.linkedQuantity).toFixed(4)} />, align: 'end', hideOnMobile: true },
          { key: 'astatus', header: tl('التخصيص'), render: (a) => <AllocationBadge s={a.financials.allocationStatus} /> },
          { key: 'refund', header: tl('الاسترداد'), render: (a) => <RefundBadge s={a.financials.refundStatus} />, hideOnMobile: true },
        ] satisfies Column<ApplicationSummary>[])
      : ([
          { key: 'qty', header: tl('الكمية'), render: (a) => <Qty value={a.requestedQuantity} />, align: 'end', hideOnMobile: true },
          { key: 'amount', header: tl('القيمة المطلوبة'), render: (a) => <MoneyText value={a.grossAmount} />, sortValue: (a) => Number(a.grossAmount), align: 'end' },
          { key: 'paid', header: tl('المدفوع'), render: (a) => <MoneyText value={a.financials.paid} />, align: 'end', hideOnMobile: true },
          { key: 'pay', header: tl('الدفع'), render: (a) => <PaymentBadge s={a.financials.paymentStatus} />, hideOnMobile: true },
        ] satisfies Column<ApplicationSummary>[])),
    { key: 'state', header: tl('الحالة'), render: (a) => <ApplicationStateBadge state={a.state} />, sortValue: (a) => APPLICATION_STATE_LABELS[a.state] },
  ];
  return (
    <div className="flex flex-col gap-4">
      <div className={cn(panel, 'flex flex-col gap-3 p-4')}>
        <FiltersBar f={f} set={setF} exchanges={q.data.exchanges} />
        {onNew && (
          <div>
            <Button size="sm" icon={<Plus className="size-4" />} onClick={onNew}>
              {tl('طلب اكتتاب جديد')}
            </Button>
          </div>
        )}
      </div>
      <div className={panel}>
        <DataTable
          rows={rows}
          columns={columns}
          mobile={cardFromColumns(columns, { title: 'company', subtitle: 'date', value: 'state' })}
          rowKey={(a) => a.id}
          pageSize={15}
          initialSort={{ key: 'date', dir: 'desc' }}
          empty={
            <EmptyState
              compact
              icon={<Ticket />}
              title={mode === 'allocation' ? tl('لا توجد نتائج تخصيص مسجلة') : mode === 'history' ? tl('لا توجد طلبات مكتملة أو مغلقة') : tl('لا توجد طلبات قيد التنفيذ')}
              description={mode === 'active' ? tl('سجّل طلبك بعد أن تقدمه لدى شركة السمسرة أو البنك، ثم الدفع والنتيجة والاستلام.') : undefined}
            />
          }
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- rights

type RightsDialog = 'sell' | 'expire' | 'adjust' | 'eligibility' | 'terms' | { voidId: number };

export function RightsCard({ v }: { v: RightsPositionView }) {
  const [dialog, setDialog] = useState<RightsDialog | null>(null);
  const [open, setOpen] = useState(false);
  const { voidMovement } = useSubscriptionMutations();
  const a = v.action;
  const p = v.position;
  return (
    <li className={cn(panel, 'flex flex-col gap-3 p-4')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="flex items-baseline gap-1.5">
            <span className="truncate font-bold text-slate-900 dark:text-white">{a.assetName}</span>
            {a.symbol && (
              <span className="num text-xs text-slate-500" dir="ltr">
                {a.symbol}
              </span>
            )}
          </p>
          <p className="text-[11px] text-slate-500">
            {a.portfolioName} · <span className="num">{tl('{0} لكل {1}', [a.ratioNew, a.ratioBase])}</span>{' '}{tl('بسعر')}{' '}{a.subscriptionPrice ? <PriceText value={a.subscriptionPrice} /> : '—'}{' '}{tl('· حتى {0}', [dateText(a.subscriptionEnd)])}
          </p>
        </div>
        <span className="flex flex-wrap gap-1">
          <EligibilityBadge status={a.eligibilityStatus} />
          {a.status === 'cancelled' && <Badge tone="neutral">{tl('ملغى')}</Badge>}
        </span>
      </div>
      <dl className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        <Figure label={tl('الأحقية')} note={new FinanceDecimal(p.adjustments).isZero() ? tl('عن {0} سهم', [q4(a.eligibleQuantity)]) : tl('تعديل {0}', [p.adjustments])}>
          <span className="num">{q4(new FinanceDecimal(p.entitled).plus(p.adjustments).toFixed(4))}</span>
        </Figure>
        <Figure label={tl('مكتتب بها')} note={new FinanceDecimal(p.pendingExercise).gt(0) ? tl('{0} بطلب لم يُستلم', [p.pendingExercise]) : undefined}>
          <span className="num">{p.exercised}</span>
        </Figure>
        <Figure label={tl('مباعة')}>
          <span className="num">{p.sold}</span>
        </Figure>
        <Figure label={tl('منتهية')}>
          <span className="num">{p.expired}</span>
        </Figure>
        <Figure label={tl('متبقية')}>
          <span className="num font-extrabold">{p.remaining}</span>
        </Figure>
        <Figure label={tl('حصيلة البيع')}>
          <MoneyText value={p.saleProceeds} />
        </Figure>
      </dl>
      <dl className="grid grid-cols-2 gap-2">
        <Figure kind="estimate" label={tl('تكلفة الاكتتاب بكل الحقوق')} note={tl('الأحقية × سعر الاكتتاب')}>
          <MoneyOrDash value={p.estimatedCost} />
        </Figure>
        <Figure label={tl('التكلفة المدفوعة فعلاً')} note={tl('عمليات الشراء المسجلة للاكتتاب')}>
          <MoneyText value={p.actualCost} />
        </Figure>
      </dl>
      <div className="flex flex-wrap gap-2">
        {a.offeringId && v.canExercise && (
          <Link to={`/investments/subscriptions/offerings/${a.offeringId}?apply=1`} className={buttonClass('primary', 'sm')}>
            {tl('اكتتب بالحقوق')}
          </Link>
        )}
        {v.canSell && (
          <Button size="sm" variant="secondary" onClick={() => setDialog('sell')}>
            {tl('بيع حقوق')}
          </Button>
        )}
        {v.canExpire && (
          <Button size="sm" variant="secondary" onClick={() => setDialog('expire')}>
            {tl('تسجيل الانتهاء')}
          </Button>
        )}
        {a.status !== 'cancelled' && (
          <>
            <Button size="sm" variant="ghost" onClick={() => setDialog('eligibility')}>
              {tl('تأكيد الأحقية')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDialog('adjust')}>
              {tl('تعديل رسمي')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDialog('terms')}>
              {tl('شروط التداول')}
            </Button>
          </>
        )}
        {v.movements.length > 0 && (
          <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
            {tl('الحركات ({0})', [v.movements.length])}
          </Button>
        )}
      </div>
      {open && (
        <ul className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200/80 dark:divide-slate-800 dark:ring-slate-800">
          {v.movements.map((m) => (
            <li key={m.id} className={cn('flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs', m.voidedAt && 'opacity-60')}>
              <span className={cn('font-semibold text-slate-800 dark:text-slate-100', m.voidedAt && 'line-through')}>
                {RIGHTS_MOVEMENT_LABELS[m.kind]} <span className="num">{q4(m.quantity)}</span>
              </span>
              <span className="text-slate-500">
                {dateText(m.movementDate)}
                {m.net ? ` · ${formatMoney(m.net)}` : ''}
                {m.applicationId && (
                  <Link to={`/investments/subscriptions/applications/${m.applicationId}`} className="ms-1 text-brand-700 hover:underline dark:text-brand-300">
                    {tl('الطلب')}
                  </Link>
                )}
                {m.reason ? ` · ${m.reason}` : ''}
                {m.voidedAt ? tl(' · ملغاة: {0}', [m.voidReason]) : ''}
              </span>
              {!m.voidedAt && !m.applicationId && (
                <Button size="sm" variant="ghost" icon={<Undo2 className="size-3.5" />} onClick={() => setDialog({ voidId: m.id })}>
                  {tl('تراجع')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {dialog === 'sell' && <SellRightsModal v={v} onClose={() => setDialog(null)} />}
      {dialog === 'expire' && <ExpireRightsModal v={v} onClose={() => setDialog(null)} />}
      {dialog === 'adjust' && <AdjustRightsModal v={v} onClose={() => setDialog(null)} />}
      {dialog === 'eligibility' && <EligibilityModal v={v} onClose={() => setDialog(null)} />}
      {dialog === 'terms' && <RightsTermsModal v={v} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === 'object' && (
        <ReasonModal
          title={tl('التراجع عن الحركة')}
          description={tl('بيع أو شراء: تُعكس العملية وتبقى في السجل مع السبب. انتهاء أو تعديل: يُلغى ويبقى في السجل.')}
          onClose={() => setDialog(null)}
          onSubmit={(reason) => voidMovement.mutateAsync({ id: dialog.voidId, reason })}
        />
      )}
    </li>
  );
}

export function RightsPanel() {
  const q = useRightsPositions();
  if (q.isPending) return <Loading />;
  if (q.isError) return <Failed error={q.error} retry={() => q.refetch()} />;
  const active = q.data.filter((v) => v.action.status !== 'cancelled');
  return active.length === 0 ? (
    <div className={panel}>
      <EmptyState
        icon={<FileSearch />}
        title={tl('لا توجد حقوق اكتتاب مسجلة')}
        description={tl('سجّل أحقيتك من صفحة طرح زيادة رأس المال (تُحسب من رصيدك في تاريخ الاستحقاق)، أو من «الإجراءات المؤسسية».')}
        action={
          <Link to="/investments/subscriptions?tab=opportunities" className={buttonClass('secondary', 'sm')}>
            {tl('الفرص')}
          </Link>
        }
      />
    </div>
  ) : (
    <ul className="grid gap-3 xl:grid-cols-2">
      {active.map((v) => (
        <RightsCard key={v.action.id} v={v} />
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- payments and refunds

const ROLE_EFFECT: Record<SubscriptionCashRole, string> = {
  payment: tl('نقدية المحفظة ← محجوز'),
  refund: tl('محجوز ← نقدية المحفظة'),
  charge: tl('من المحجوز (تكلفة)'),
  delivery: tl('من المحجوز ← أسهم'),
  funding: tl('محفظتك / رأس مال ← نقدية المحفظة'),
  return: tl('نقدية المحفظة ← محفظتك'),
};

export function CashPanel() {
  const q = useSubscriptionCash();
  if (q.isPending) return <Loading />;
  if (q.isError) return <Failed error={q.error} retry={() => q.refetch()} />;
  const ledgerColumns: Column<NonNullable<typeof q.data>[number]>[] = [
    { key: 'date', header: tl('التاريخ'), render: (r) => dateText(r.date), sortValue: (r) => r.date },
    {
      key: 'app',
      header: tl('الطلب'),
      render: (r) => (
        <Link to={`/investments/subscriptions/applications/${r.applicationId}`} className="flex flex-col hover:underline">
          <span className="max-w-40 truncate font-semibold text-slate-900 dark:text-white">{r.companyName}</span>
          <span className="text-[11px] text-slate-500">{r.portfolioName}</span>
        </Link>
      ),
    },
    {
      key: 'role',
      header: tl('النوع'),
      render: (r) => (
        <span className="flex flex-col gap-0.5">
          <span className={cn('font-medium', r.reversedAt && 'line-through')}>{SUBSCRIPTION_CASH_ROLE_LABELS[r.role]}</span>
          <span className="text-[11px] text-slate-500">{ROLE_EFFECT[r.role]}</span>
        </span>
      ),
    },
    { key: 'amount', header: tl('المبلغ'), render: (r) => <MoneyText value={r.amount} />, align: 'end', sortValue: (r) => Number(r.amount) },
    {
      key: 'ref',
      header: tl('المرجع / المحفظة'),
      hideOnMobile: true,
      render: (r) => (
        <span className="text-xs text-slate-600 dark:text-slate-300">
          {r.reference ?? ''}
          {r.walletName ? ` ${r.reference ? '· ' : ''}${r.walletName}` : ''}
          {r.reversedAt ? tl(' · معكوسة {0}', [formatTimestamp(r.reversedAt)]) : ''}
        </span>
      ),
    },
  ];
  return (
    <div className={panel}>
      <DataTable
        rows={q.data}
        rowKey={(r) => r.transactionId}
        pageSize={20}
        searchText={(r) => `${r.companyName} ${r.symbol ?? ''} ${r.reference ?? ''}`}
        searchPlaceholder={tl('الشركة أو المرجع…')}
        rowClassName={(r) => (r.reversedAt ? 'opacity-60' : undefined)}
        columns={ledgerColumns}
        mobile={cardFromColumns(ledgerColumns, { title: 'role', subtitle: 'date', value: 'amount' })}
        initialSort={{ key: 'date', dir: 'desc' }}
        empty={<EmptyState compact icon={<Ticket />} title={tl('لا توجد مدفوعات أو استردادات')} description={tl('تظهر هنا كل حركة نقدية لطلبات الاكتتاب بعد تسجيلها: الدفع، الاسترداد، الرسوم المحتجزة، وشراء الأسهم المستلمة.')} />}
      />
      <p className="flex items-center gap-1.5 border-t border-slate-100 px-4 py-3 text-[11px] text-slate-500 dark:border-slate-800">
        <ArrowLeft className="size-3.5" aria-hidden />
        {tl('المحجوز جزء من قيمة المحفظة ولا يدخل في النقدية المتاحة ولا في القيمة السوقية للأسهم.')}
      </p>
    </div>
  );
}
