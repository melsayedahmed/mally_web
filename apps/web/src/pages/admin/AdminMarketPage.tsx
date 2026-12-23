import {
  type AdminCatalogOffering,
  type AdminMarketOverview,
  OFFERING_PHASE_LABELS,
  type AdminMarketSecurity,
  offeringState,
  today,
  type MarketExchange,
  type MarketRun,
  WEEKDAY_LABELS,
  marketExchangeSchema,
  marketSecuritySchema,
  marketSettingsSchema,
} from '@pfm/shared';
import { AlertTriangle, Building2, CandlestickChart, Clock, Database, FileWarning, Landmark, Pencil, Plus, RefreshCw, Archive, ArchiveRestore, Settings2, PlugZap } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, type BadgeTone, Card, CardHeader } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { type Column, DataTable, cardFromColumns } from '../../components/ui/DataTable';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { SearchBox, filterControl, segment, segmented, useDebounced } from '../../components/ui/Filters';
import { Modal } from '../../components/ui/Modal';
import { EmptyState, ErrorState, SkeletonCards } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { type SecurityFilters, useMarketExchanges, useMarketMutations, useMarketOfferings, useMarketOverview, useMarketRuns, useMarketSecurities } from '../../features/admin/market';
import { PriceSourcesAlert, PriceSourcesTab } from '../../features/admin/price-sources';
import { OfferingFormModal, OfferingPhaseModal } from '../../features/investments/subscriptions/forms';
import { OfferingStateBadge, OfferingTypeBadge, dateText } from '../../features/investments/subscriptions/ui';
import { AdminStat, count } from '../../features/admin/ui';
import { useEntityForm } from '../../features/settings/useEntityForm';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { t as tl } from '@pfm/shared';

const TABS = [
  { key: 'overview', label: tl('نظرة عامة') },
  { key: 'sources', label: tl('مصادر الأسعار') },
  { key: 'exchanges', label: tl('البورصات') },
  { key: 'securities', label: tl('الأوراق المالية') },
  { key: 'offerings', label: tl('الطروحات والاكتتابات') },
  { key: 'sync', label: tl('المزامنة والإعدادات') },
] as const;
type Tab = (typeof TABS)[number]['key'];

const STATE: Record<string, { label: string; tone: BadgeTone }> = {
  active: { label: tl('مفعّل'), tone: 'success' },
  pending_license: { label: tl('بانتظار تأكيد الترخيص'), tone: 'warning' },
  not_configured: { label: tl('غير مُعدّ'), tone: 'neutral' },
};
const DATA_TYPE: Record<string, string> = { real_time: tl('لحظي (حسب المزود)'), delayed: tl('متأخر'), end_of_day: tl('نهاية اليوم') };
const RUN_KIND: Record<string, string> = { symbols: tl('قائمة الرموز'), quotes: tl('الأسعار'), benchmarks: tl('المؤشرات'), news: tl('الأخبار') };
const RUN_STATUS: Record<string, { label: string; tone: BadgeTone }> = { ok: { label: tl('ناجحة'), tone: 'success' }, partial: { label: tl('جزئية'), tone: 'warning' }, failed: { label: tl('فشلت'), tone: 'danger' } };
const failText = (err: unknown) => (err instanceof ApiError ? err.message : tl('تعذر التنفيذ'));
const when = (v: string | null) => (v ? formatTimestamp(v) : tl('لم يحدث بعد'));

/**
 * /admin/market — البورصة: provider status and sync health, exchanges, the
 * security catalogue, the official offering calendar and the sync settings. Global reference data only:
 * counts where accounts' holdings are involved, never a user's records.
 */
export function AdminMarketPage() {
  const [tab, setTab] = useState<Tab>('overview');
  return (
    <div className="flex flex-col gap-5">
      <p className="text-xs leading-5 text-slate-500">{tl('بيانات مرجعية عامة: البورصات وقائمة الأوراق المالية ومزود الأسعار. لا تُعرض هنا محافظ المستخدمين أو عملياتهم.')}</p>
      <div className="max-w-full overflow-x-auto">
        <div role="tablist" aria-label={tl('أقسام البورصة')} className={cn(segmented, 'w-max')}>
          {TABS.map((t) => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)} className={cn(segment(tab === t.key), 'whitespace-nowrap px-3 py-1.5')}>
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div role="tabpanel" aria-label={TABS.find((t) => t.key === tab)!.label}>
        {tab === 'overview' && <OverviewTab onOpen={setTab} />}
        {tab === 'sources' && <PriceSourcesTab />}
        {tab === 'exchanges' && <ExchangesTab />}
        {tab === 'securities' && <SecuritiesTab />}
        {tab === 'offerings' && <OfferingsTab />}
        {tab === 'sync' && <SyncTab />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- overview

function ProviderCard({ compact = false }: { compact?: boolean }) {
  const q = useMarketOverview();
  const { sync } = useMarketMutations();
  const toast = useToast();
  if (!q.data) return null;
  const p = q.data.provider;
  const state = STATE[p.state] ?? STATE.not_configured!;
  return (
    <Card>
      <CardHeader
        title={tl('مزود أسعار السوق')}
        subtitle={tl('يُضبط على الخادم فقط (متغيرات البيئة). المفاتيح لا تظهر هنا أبداً.')}
        icon={<PlugZap className="size-4" />}
        actions={
          p.canSync ? (
            <Button
              size="sm"
              variant="secondary"
              icon={<RefreshCw className="size-4" />}
              loading={sync.isPending}
              onClick={() => sync.mutateAsync(undefined).then(() => toast.success(tl('تمت المزامنة؛ راجع النتيجة في سجل المزامنة')), (err: unknown) => toast.error(failText(err)))}
            >
              {tl('مزامنة الآن')}
            </Button>
          ) : undefined
        }
      />
      <div className="flex flex-col gap-3 p-5 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={state.tone}>{state.label}</Badge>
          {p.name && <span className="font-semibold">{p.name}</span>}
          {p.dataType && <Badge tone="info" dot={false}>{DATA_TYPE[p.dataType] ?? p.dataType}</Badge>}
        </div>
        {p.state === 'not_configured' && (
          <p className="leading-6 text-slate-600 dark:text-slate-300">
            {tl('لا يوجد مزود أسعار. التطبيق يعمل بالأسعار اليدوية التي يدخلها المستخدمون، ولا تُعرض أي أسعار سوق لحظية. لتفعيل مزود: اضبط')}{' '}<code dir="ltr">MARKET_DATA_PROVIDER</code>{' '}{tl('و')}<code dir="ltr">MARKET_DATA_API_KEY</code>{' '}{tl('على الخادم، ثم')}{' '}<code dir="ltr">MARKET_DATA_LICENSE_CONFIRMED=true</code>{' '}{tl('بعد التحقق من تغطية EGX وحقوق العرض والاستخدام التجاري.')}
          </p>
        )}
        {p.state === 'pending_license' && (
          <p className="leading-6 text-amber-800 dark:text-amber-200">{tl('المزود مُعدّ لكنه لا يُستدعى حتى يُؤكَّد ترخيص عرض أسعاره للمستخدمين (MARKET_DATA_LICENSE_CONFIRMED). تحقق من الترخيص وتغطية EGX أولاً.')}</p>
        )}
        {!compact && p.state !== 'not_configured' && (
          <p className="text-xs text-slate-500">
            {tl('الأخبار: {0} · المؤشرات المرجعية المُعدّة: {1}', [STATE[p.newsState]?.label ?? p.newsState, p.benchmarks])}
          </p>
        )}
        <p className="text-xs text-slate-500">{tl('الأسعار اليدوية متاحة دائماً للمستخدمين، ولا تستبدلها أسعار المزود تلقائياً (مصدر السعر يختاره المستخدم لكل سهم).')}</p>
      </div>
    </Card>
  );
}

function OverviewTab({ onOpen }: { onOpen: (t: Tab) => void }) {
  const q = useMarketOverview();
  if (q.isPending) return <SkeletonCards count={4} />;
  if (q.isError) return <ErrorState message={failText(q.error)} onRetry={() => q.refetch()} />;
  const o = q.data;
  return (
    <div className="flex flex-col gap-4">
      <PriceSourcesAlert onOpen={() => onOpen('sources')} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <AdminStat label={tl('البورصات')} icon={Landmark} hint={tl('{0} نشطة', [count(o.exchanges.active)])}>
          {count(o.exchanges.total)}
        </AdminStat>
        <AdminStat label={tl('الأوراق المالية النشطة')} icon={Building2} accent="sky" hint={tl('من المزود {0} · من الإدارة {1} · مؤرشفة {2}', [count(o.securities.provider), count(o.securities.manual), count(o.securities.archived)])}>
          {count(o.securities.active)}
        </AdminStat>
        <AdminStat label={tl('أسهم مسعّرة من المزود')} icon={CandlestickChart} accent="violet" hint={o.pricing.latestQuoteDate ? tl('أحدث سعر بتاريخ {0}', [formatShortDate(o.pricing.latestQuoteDate)]) : tl('لا توجد أسعار مزود مخزنة')}>
          {count(o.pricing.providerPricedSecurities)}
        </AdminStat>
        <AdminStat label={tl('بيانات ناقصة أو قديمة')} icon={FileWarning} accent={o.pricing.withoutQuote + o.pricing.stale + o.securities.missingArabic > 0 ? 'amber' : 'emerald'} hint={tl('بلا سعر {0} · أقدم من {1} أيام {2} · بلا اسم عربي {3}', [o.pricing.withoutQuote, o.pricing.staleAfterDays, o.pricing.stale, o.securities.missingArabic])}>
          {count(o.pricing.withoutQuote + o.pricing.stale)}
        </AdminStat>
      </div>
      <ProviderCard />
      <StockActivityCard a={o.activity} onOpen={onOpen} />
      <Card>
        <CardHeader title={tl('آخر مزامنة ناجحة')} icon={<Clock className="size-4" />} actions={<Button size="sm" variant="ghost" onClick={() => onOpen('sync')}>{tl('سجل المزامنة')}</Button>} />
        <dl className="grid grid-cols-1 gap-3 p-5 text-sm sm:grid-cols-2 lg:grid-cols-4">
          {Object.entries(o.lastSuccess).map(([kind, at]) => (
            <div key={kind}>
              <dt className="text-xs text-slate-500">{RUN_KIND[kind] ?? kind}</dt>
              <dd className="font-semibold">{when(at)}</dd>
            </div>
          ))}
        </dl>
      </Card>
      <Card>
        <CardHeader title={tl('أخطاء المزامنة الأخيرة')} icon={<AlertTriangle className="size-4" />} />
        {o.recentFailures.length === 0 ? <EmptyState compact icon={<AlertTriangle />} title={tl('لا توجد أخطاء مسجلة')} /> : <RunsList runs={o.recentFailures} />}
      </Card>
    </div>
  );
}

function RunsList({ runs }: { runs: MarketRun[] }) {
  return (
    <ul className="divide-y divide-slate-100 dark:divide-slate-800">
      {runs.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3 text-sm">
          <Badge tone={RUN_STATUS[r.status]?.tone ?? 'neutral'}>{RUN_STATUS[r.status]?.label ?? r.status}</Badge>
          <span className="font-semibold">{RUN_KIND[r.kind] ?? r.kind}</span>
          <span className="text-xs text-slate-500">
            {r.provider} · {formatTimestamp(r.finishedAt)}
          </span>
          {Object.keys(r.counts).length > 0 && (
            <span className="text-xs text-slate-500" dir="ltr">
              {Object.entries(r.counts)
                .map(([k, v]) => `${k}: ${v}`)
                .join(' · ')}
            </span>
          )}
          {r.detail && <p className="w-full text-xs text-slate-600 dark:text-slate-300">{r.detail}</p>}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- exchanges

function ExchangesTab() {
  const q = useMarketExchanges();
  const { exchangeStatus } = useMarketMutations();
  const toast = useToast();
  const [editing, setEditing] = useState<MarketExchange | 'new' | null>(null);
  const [archiving, setArchiving] = useState<MarketExchange | null>(null);
  if (q.isPending) return <SkeletonCards count={2} />;
  if (q.isError) return <ErrorState message={failText(q.error)} onRetry={() => q.refetch()} />;
  return (
    <Card>
      <CardHeader
        title={tl('البورصات')}
        subtitle={tl('أيام وساعات التداول تُدخَل يدوياً من مصدر رسمي ولا تُفترض.')}
        icon={<Landmark className="size-4" />}
        actions={
          <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
            {tl('بورصة جديدة')}
          </Button>
        }
      />
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">
        {q.data.map((e) => (
          <li key={e.code} className="flex flex-wrap items-start gap-3 px-5 py-4">
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-2 font-bold">
                <span dir="ltr" className="num">
                  {e.code}
                </span>
                {e.nameAr}
                {e.status === 'archived' && <Badge tone="neutral">{tl('مؤرشفة')}</Badge>}
              </p>
              <p className="text-xs text-slate-500">
                {tl('{0} · {1} ورقة نشطة', [[e.nameEn, e.country, e.currency, e.timezone].filter(Boolean).join(' · '), count(e.securities)])}
              </p>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                {tl('التداول:')}{' '}{e.tradingDays.length ? e.tradingDays.map((d) => WEEKDAY_LABELS[d]).join(tl('، ')) : tl('أيام غير محددة')} ·{' '}
                {e.sessionOpen && e.sessionClose ? (
                  <span dir="ltr">
                    {e.sessionOpen}–{e.sessionClose}
                  </span>
                ) : (
                  tl('ساعات غير محددة')
                )}
              </p>
              {e.notes && <p className="mt-1 text-xs text-slate-500">{e.notes}</p>}
            </div>
            <div className="flex gap-1">
              <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => setEditing(e)} aria-label={tl('تعديل {0}', [e.nameAr])}>
                {tl('تعديل')}
              </Button>
              {e.status === 'active' ? (
                <Button size="sm" variant="ghost" icon={<Archive className="size-4" />} onClick={() => setArchiving(e)} aria-label={tl('أرشفة {0}', [e.nameAr])}>
                  {tl('أرشفة')}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<ArchiveRestore className="size-4" />}
                  loading={exchangeStatus.isPending}
                  onClick={() => exchangeStatus.mutateAsync({ code: e.code, status: 'active' }).then(() => toast.success(tl('أُعيد تفعيل البورصة')), (err: unknown) => toast.error(failText(err)))}
                >
                  {tl('استعادة')}
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {editing && <ExchangeModal exchange={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={archiving !== null}
        title={archiving ? tl('أرشفة {0}؟', [archiving.nameAr]) : ''}
        message={tl('تُرفض الأرشفة إن كانت لها أوراق مالية نشطة. لا يتغير أي سجل لمستخدم.')}
        confirmLabel={tl('أرشفة')}
        busy={exchangeStatus.isPending}
        onCancel={() => setArchiving(null)}
        onConfirm={() =>
          archiving &&
          exchangeStatus.mutateAsync({ code: archiving.code, status: 'archived' }).then(
            () => (setArchiving(null), toast.success(tl('تمت الأرشفة'))),
            (err: unknown) => (setArchiving(null), toast.error(failText(err))),
          )
        }
      />
    </Card>
  );
}

function ExchangeModal({ exchange, onClose }: { exchange?: MarketExchange; onClose: () => void }) {
  const { createExchange, updateExchange } = useMarketMutations();
  const { form, set, errors, submit } = useEntityForm({
    code: exchange?.code ?? '',
    nameAr: exchange?.nameAr ?? '',
    nameEn: exchange?.nameEn ?? '',
    country: exchange?.country ?? '',
    currency: exchange?.currency ?? '',
    timezone: exchange?.timezone ?? '',
    tradingDays: exchange?.tradingDays ?? ([] as number[]),
    sessionOpen: exchange?.sessionOpen ?? '',
    sessionClose: exchange?.sessionClose ?? '',
    notes: exchange?.notes ?? '',
  });
  const busy = createExchange.isPending || updateExchange.isPending;
  const onSubmit = submit(
    marketExchangeSchema,
    (data) => (exchange ? updateExchange.mutateAsync({ code: exchange.code, body: data }) : createExchange.mutateAsync(data)),
    exchange ? tl('تم حفظ البورصة') : tl('تمت إضافة البورصة'),
    onClose,
  );
  const toggleDay = (d: number) => set('tradingDays', form.tradingDays.includes(d) ? form.tradingDays.filter((x) => x !== d) : [...form.tradingDays, d]);
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="lg"
      title={exchange ? tl('تعديل {0}', [exchange.nameAr]) : tl('بورصة جديدة')}
      description={tl('أدخل البيانات من مصدر رسمي. اترك أيام وساعات التداول فارغة إن لم تكن متأكداً.')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {tl('إلغاء')}
          </Button>
          <Button type="submit" form="exchange-form" loading={busy}>
            {tl('حفظ')}
          </Button>
        </>
      }
    >
      <form id="exchange-form" noValidate onSubmit={onSubmit} className="grid gap-3 sm:grid-cols-2">
        <TextField label={tl('الكود')} required dir="ltr" maxLength={10} disabled={Boolean(exchange)} value={form.code} onChange={(e) => set('code', e.target.value.toUpperCase())} error={errors.code} hint={exchange ? tl('لا يتغير بعد الإنشاء') : tl('مثل EGX')} />
        <TextField label={tl('العملة')} required dir="ltr" maxLength={3} value={form.currency} onChange={(e) => set('currency', e.target.value.toUpperCase())} error={errors.currency} placeholder="EGP" />
        <TextField label={tl('الاسم بالعربية')} required maxLength={120} value={form.nameAr} onChange={(e) => set('nameAr', e.target.value)} error={errors.nameAr} />
        <TextField label={tl('الاسم بالإنجليزية')} dir="ltr" maxLength={120} value={form.nameEn} onChange={(e) => set('nameEn', e.target.value)} error={errors.nameEn} />
        <TextField label={tl('الدولة (ISO)')} dir="ltr" maxLength={2} value={form.country} onChange={(e) => set('country', e.target.value.toUpperCase())} error={errors.country} placeholder="EG" />
        <TextField label={tl('المنطقة الزمنية')} dir="ltr" maxLength={60} value={form.timezone} onChange={(e) => set('timezone', e.target.value)} error={errors.timezone} placeholder="Africa/Cairo" />
        <fieldset className="sm:col-span-2">
          <legend className="mb-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">{tl('أيام التداول')}</legend>
          <div className="flex flex-wrap gap-1.5">
            {WEEKDAY_LABELS.map((label, d) => (
              <button key={label} type="button" aria-pressed={form.tradingDays.includes(d)} onClick={() => toggleDay(d)} className={cn(segment(form.tradingDays.includes(d)), 'rounded-lg px-3 py-1.5 ring-1 ring-inset ring-slate-200 dark:ring-slate-700')}>
                {label}
              </button>
            ))}
          </div>
          {errors.tradingDays && <p className="mt-1 text-xs text-rose-600">{errors.tradingDays}</p>}
        </fieldset>
        <TextField label={tl('بداية الجلسة')} type="time" value={form.sessionOpen} onChange={(e) => set('sessionOpen', e.target.value)} error={errors.sessionOpen} />
        <TextField label={tl('نهاية الجلسة')} type="time" value={form.sessionClose} onChange={(e) => set('sessionClose', e.target.value)} error={errors.sessionClose} />
        <div className="sm:col-span-2">
          <TextAreaField label={tl('ملاحظات / المصدر')} rows={2} maxLength={500} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- securities

const SORT_KEYS: Record<string, SecurityFilters['sort']> = { symbol: 'symbol', name: 'name', updated: 'updated' };

function SecuritiesTab() {
  const exchanges = useMarketExchanges();
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search);
  const [filters, setFilters] = useState<Omit<SecurityFilters, 'search'>>({ exchange: '', status: '', source: '', missingArabic: false, sort: 'symbol', page: 1 });
  const set = <K extends keyof typeof filters>(k: K, v: (typeof filters)[K]) => setFilters((f) => ({ ...f, [k]: v, page: k === 'page' ? (v as number) : 1 }));
  const [pageSize, setPageSize] = useState(25);
  const q = useMarketSecurities({ ...filters, search: debounced }, pageSize);
  const { securityStatus } = useMarketMutations();
  const toast = useToast();
  const [editing, setEditing] = useState<AdminMarketSecurity | 'new' | null>(null);
  const [archiving, setArchiving] = useState<AdminMarketSecurity | null>(null);

  const columns: Column<AdminMarketSecurity>[] = [
    {
      key: 'symbol',
      header: tl('الرمز'),
      sortValue: (s) => s.symbol,
      render: (s) => (
        <span className="num font-bold" dir="ltr">
          {s.symbol}
        </span>
      ),
    },
    {
      key: 'name',
      header: tl('الاسم'),
      sortValue: (s) => s.nameAr ?? s.nameEn ?? '',
      render: (s) => (
        <div className="min-w-0">
          <p className="truncate font-semibold">{s.nameAr ?? <span className="text-amber-700 dark:text-amber-300">{tl('بلا اسم عربي')}</span>}</p>
          {s.nameEn && (
            <p className="truncate text-xs text-slate-500" dir="ltr">
              {s.nameEn}
            </p>
          )}
        </div>
      ),
    },
    { key: 'exchange', header: tl('البورصة'), render: (s) => <span dir="ltr">{s.exchange}</span>, hideOnMobile: true },
    { key: 'source', header: tl('المصدر'), render: (s) => (s.provider === 'manual' ? <Badge tone="brand" dot={false}>{tl('الإدارة')}</Badge> : <Badge tone="info" dot={false}>{s.provider}</Badge>), hideOnMobile: true },
    { key: 'status', header: tl('الحالة'), render: (s) => (s.active ? <Badge tone="success">{tl('نشطة')}</Badge> : <Badge tone="neutral">{tl('مؤرشفة')}</Badge>) },
    { key: 'inUse', header: tl('مستخدمة'), align: 'end', render: (s) => <span className="num">{count(s.inUse)}</span>, hideOnMobile: true },
    { key: 'updated', header: tl('آخر تحديث'), sortValue: (s) => s.adminEditedAt ?? s.verifiedAt, render: (s) => <span className="text-xs text-slate-500">{formatShortDate((s.adminEditedAt ?? s.verifiedAt).slice(0, 10))}</span>, hideOnMobile: true },
    {
      key: 'actions',
      header: '',
      align: 'end',
      render: (s) => (
        <div className="flex justify-end gap-1">
          <Button size="icon-sm" variant="ghost" aria-label={tl('تعديل {0}', [s.symbol])} title={tl('تعديل')} onClick={(e) => (e.stopPropagation(), setEditing(s))}>
            <Pencil className="size-4" />
          </Button>
          {s.active ? (
            <Button size="icon-sm" variant="ghost" aria-label={tl('أرشفة {0}', [s.symbol])} title={tl('أرشفة')} onClick={(e) => (e.stopPropagation(), setArchiving(s))}>
              <Archive className="size-4" />
            </Button>
          ) : (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={tl('استعادة {0}', [s.symbol])}
              title={tl('استعادة')}
              onClick={(e) => (e.stopPropagation(), securityStatus.mutateAsync({ id: s.id, status: 'active' }).then(() => toast.success(tl('أُعيدت الورقة المالية')), (err: unknown) => toast.error(failText(err))))}
            >
              <ArchiveRestore className="size-4" />
            </Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <Card>
      <CardHeader
        title={tl('الأوراق المالية')}
        subtitle={tl('من المزود (موثقة آلياً) أو مُدخلة من الإدارة. الأرقام في «مستخدمة» عدد فقط — لا تظهر هوية أي مستخدم.')}
        icon={<Database className="size-4" />}
        actions={
          <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setEditing('new')} disabled={!exchanges.data?.some((e) => e.status === 'active')}>
            {tl('ورقة مالية جديدة')}
          </Button>
        }
      />
      {q.isError ? (
        <ErrorState message={failText(q.error)} onRetry={() => q.refetch()} />
      ) : (
        <DataTable
          rows={q.data?.items ?? []}
          columns={columns}
          mobile={cardFromColumns(columns, { title: 'symbol', subtitle: 'name' })}
          rowKey={(s) => s.id}
          loading={q.isPending}
          empty={<EmptyState icon={<Database />} title={tl('لا توجد أوراق مالية مطابقة')} description={tl('أضف ورقة مالية يدوياً أو فعّل مزود أسعار مرخصاً وقم بالمزامنة.')} />}
          toolbar={
            <div className="flex w-full flex-wrap items-center gap-2">
              <div className="min-w-[12rem] flex-1">
                <SearchBox value={search} onChange={setSearch} placeholder={tl('بحث بالرمز أو الاسم أو ISIN…')} />
              </div>
              <select aria-label={tl('البورصة')} className={filterControl} value={filters.exchange} onChange={(e) => set('exchange', e.target.value)}>
                <option value="">{tl('كل البورصات')}</option>
                {exchanges.data?.map((e) => (
                  <option key={e.code} value={e.code}>
                    {e.code}
                  </option>
                ))}
              </select>
              <select aria-label={tl('الحالة')} className={filterControl} value={filters.status} onChange={(e) => set('status', e.target.value as SecurityFilters['status'])}>
                <option value="">{tl('كل الحالات')}</option>
                <option value="active">{tl('نشطة')}</option>
                <option value="archived">{tl('مؤرشفة')}</option>
              </select>
              <select aria-label={tl('المصدر')} className={filterControl} value={filters.source} onChange={(e) => set('source', e.target.value as SecurityFilters['source'])}>
                <option value="">{tl('كل المصادر')}</option>
                <option value="provider">{tl('المزود')}</option>
                <option value="manual">{tl('الإدارة')}</option>
              </select>
              <label className="flex items-center gap-1.5 text-sm text-slate-600 dark:text-slate-300">
                <input type="checkbox" className="size-4 accent-brand-600" checked={filters.missingArabic} onChange={(e) => set('missingArabic', e.target.checked)} />
                {tl('بلا اسم عربي')}
              </label>
            </div>
          }
          server={{
            total: q.data?.total ?? 0,
            page: filters.page,
            pageSize: q.data?.pageSize ?? 25,
            sort: { key: filters.sort, dir: filters.sort === 'updated' ? 'desc' : 'asc' },
            onSortChange: (s) => set('sort', SORT_KEYS[s.key] ?? 'symbol'),
            onPageChange: (p) => set('page', p),
            onPageSizeChange: (n) => {
              setPageSize(n);
              set('page', 1);
            },
          }}
        />
      )}
      {editing && <SecurityModal security={editing === 'new' ? undefined : editing} exchanges={(exchanges.data ?? []).filter((e) => e.status === 'active' || (editing !== 'new' && e.code === editing.exchange))} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={archiving !== null}
        title={archiving ? tl('أرشفة {0}؟', [archiving.symbol]) : ''}
        message={
          archiving && archiving.inUse > 0
            ? tl('مستخدمة في {0} سهم لدى المستخدمين: تختفي من البحث وتتوقف أسعار المزود الجديدة لها، وتبقى أسهمهم وسجلاتهم كما هي (يمكنهم التسعير اليدوي).', [count(archiving.inUse)])
            : tl('تختفي من البحث. لا يتغير أي سجل لمستخدم.')
        }
        confirmLabel={tl('أرشفة')}
        tone="danger"
        busy={securityStatus.isPending}
        onCancel={() => setArchiving(null)}
        onConfirm={() =>
          archiving &&
          securityStatus.mutateAsync({ id: archiving.id, status: 'archived' }).then(
            () => (setArchiving(null), toast.success(tl('تمت الأرشفة'))),
            (err: unknown) => (setArchiving(null), toast.error(failText(err))),
          )
        }
      />
    </Card>
  );
}

function SecurityModal({ security, exchanges, onClose }: { security?: AdminMarketSecurity; exchanges: MarketExchange[]; onClose: () => void }) {
  const { createSecurity, updateSecurity } = useMarketMutations();
  const fromProvider = Boolean(security && security.provider !== 'manual');
  const locked = fromProvider || (security?.inUse ?? 0) > 0;
  const { form, set, errors, submit } = useEntityForm({
    exchange: security?.exchange ?? exchanges[0]?.code ?? '',
    symbol: security?.symbol ?? '',
    nameAr: security?.nameAr ?? '',
    nameEn: security?.nameEn ?? '',
    isin: security?.isin ?? '',
    currency: security?.currency ?? exchanges[0]?.currency ?? 'EGP',
  });
  const busy = createSecurity.isPending || updateSecurity.isPending;
  const onSubmit = submit(
    marketSecuritySchema,
    (data) => (security ? updateSecurity.mutateAsync({ id: security.id, body: data }) : createSecurity.mutateAsync(data)),
    security ? tl('تم حفظ الورقة المالية') : tl('تمت إضافة الورقة المالية'),
    onClose,
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      title={security ? tl('تعديل {0}', [security.symbol]) : tl('ورقة مالية جديدة')}
      description={
        fromProvider
          ? tl('بيانات من مزود الأسعار: يمكن تصحيح الاسمين فقط، ويُحتفظ بتصحيحك في المزامنات القادمة.')
          : tl('أدخل الرمز والاسم كما في المصدر الرسمي للبورصة. تظهر للمستخدمين في البحث وتُسعَّر يدوياً.')
      }
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {tl('إلغاء')}
          </Button>
          <Button type="submit" form="security-form" loading={busy}>
            {tl('حفظ')}
          </Button>
        </>
      }
    >
      <form id="security-form" noValidate onSubmit={onSubmit} className="grid gap-3 sm:grid-cols-2">
        <SelectField label={tl('البورصة')} required disabled={locked} value={form.exchange} onChange={(e) => set('exchange', e.target.value)} error={errors.exchange}>
          {exchanges.map((e) => (
            <option key={e.code} value={e.code}>
              {e.code} — {e.nameAr}
            </option>
          ))}
        </SelectField>
        <TextField label={tl('الرمز')} required dir="ltr" maxLength={20} disabled={locked} value={form.symbol} onChange={(e) => set('symbol', e.target.value.toUpperCase())} error={errors.symbol} hint={locked && !fromProvider ? tl('مستخدم لدى المستخدمين؛ لا يتغير') : undefined} />
        <TextField label={tl('الاسم بالعربية')} maxLength={200} value={form.nameAr} onChange={(e) => set('nameAr', e.target.value)} error={errors.nameAr} />
        <TextField label={tl('الاسم بالإنجليزية')} dir="ltr" maxLength={200} value={form.nameEn} onChange={(e) => set('nameEn', e.target.value)} error={errors.nameEn} />
        <TextField label={tl('ISIN (اختياري)')} dir="ltr" maxLength={12} disabled={fromProvider} value={form.isin} onChange={(e) => set('isin', e.target.value.toUpperCase())} error={errors.isin} />
        <TextField label={tl('العملة')} required dir="ltr" maxLength={3} disabled={fromProvider} value={form.currency} onChange={(e) => set('currency', e.target.value.toUpperCase())} error={errors.currency} />
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- sync and settings

function SyncTab() {
  const overview = useMarketOverview();
  const runs = useMarketRuns();
  return (
    <div className="flex flex-col gap-4">
      <ProviderCard compact />
      {overview.data && <SettingsCard key={overview.data.settings.updatedAt} settings={overview.data.settings} providerActive={overview.data.provider.state === 'active'} />}
      <Card>
        <CardHeader title={tl('سجل المزامنة')} subtitle={tl('آخر 30 عملية. الأخطاء تُحفظ بنوعها ورسالتها فقط — بلا مفاتيح أو روابط.')} icon={<Clock className="size-4" />} />
        {runs.isPending ? <SkeletonCards count={1} /> : runs.isError ? <ErrorState message={failText(runs.error)} onRetry={() => runs.refetch()} /> : runs.data.length === 0 ? <EmptyState compact icon={<Clock />} title={tl('لم تُسجَّل أي مزامنة')} description={tl('تبدأ المزامنة بعد تفعيل مزود مرخص.')} /> : <RunsList runs={runs.data} />}
      </Card>
    </div>
  );
}

function SettingsCard({ settings, providerActive }: { settings: { autoRefresh: boolean; symbolsRefreshDays: number }; providerActive: boolean }) {
  const { saveSettings } = useMarketMutations();
  const { form, set, errors, submit } = useEntityForm({ autoRefresh: settings.autoRefresh, symbolsRefreshDays: String(settings.symbolsRefreshDays) });
  const onSubmit = submit(marketSettingsSchema, (data) => saveSettings.mutateAsync(data), tl('تم حفظ الإعدادات'), () => undefined);
  return (
    <Card>
      <CardHeader title={tl('إعدادات المزامنة')} icon={<Settings2 className="size-4" />} />
      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4 p-5">
        <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
          <input type="checkbox" className="mt-1 size-4 accent-brand-600" checked={form.autoRefresh} onChange={(e) => set('autoRefresh', e.target.checked)} />
          <span>
            {tl('التحديث اليومي التلقائي')}
            <span className="block text-xs text-slate-500">{providerActive ? tl('يُحدّث المهمة اليومية الرموز والأسعار. عند الإيقاف تبقى «مزامنة الآن» متاحة.') : tl('يسري عند تفعيل مزود مرخص.')}</span>
          </span>
        </label>
        <div className="max-w-xs">
          <TextField label={tl('إعادة قراءة قائمة الرموز كل (يوم)')} inputMode="numeric" dir="ltr" value={form.symbolsRefreshDays} onChange={(e) => set('symbolsRefreshDays', e.target.value)} error={errors.symbolsRefreshDays} hint={tl('من 1 إلى 90')} />
        </div>
        <div>
          <Button type="submit" size="sm" loading={saveSettings.isPending}>
            {tl('حفظ الإعدادات')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

// ---------------------------------------------------------------- offering calendar

/**
 * The official offering calendar users see as opportunities: entered from
 * the issuer's / exchange's announcement with its source and the date it was
 * checked. Users follow a copy; editing here never rewrites their copy or
 * application (they see the change and may take it). Follower counts only.
 */
function OfferingsTab() {
  const q = useMarketOfferings();
  const ex = useMarketExchanges();
  const { createOffering, updateOffering, offeringPhase, offeringStatus } = useMarketMutations();
  const toast = useToast();
  const [editing, setEditing] = useState<AdminCatalogOffering | 'new' | null>(null);
  const [phase, setPhase] = useState<AdminCatalogOffering | null>(null);
  if (q.isPending) return <SkeletonCards count={2} />;
  if (q.isError) return <ErrorState message={failText(q.error)} onRetry={() => q.refetch()} />;
  const exchanges = (ex.data ?? []).filter((e) => e.status === 'active').map((e) => e.code);
  return (
    <Card>
      <CardHeader
        title={tl('الطروحات والاكتتابات')}
        subtitle={tl('من الإعلان الرسمي فقط: الرابط أو المصدر وتاريخ التحقق مطلوبان. لا تُنشر مواعيد أو أسعار تقديرية.')}
        icon={<CandlestickChart className="size-4" />}
        actions={
          <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
            {tl('طرح جديد')}
          </Button>
        }
      />
      {q.data.length === 0 ? (
        <EmptyState compact icon={<CandlestickChart />} title={tl('لا توجد طروحات في التقويم')} description={tl('أضف الطروحات العامة والثانوية وزيادات رأس المال المعلنة رسمياً ليتابعها المستخدمون.')} />
      ) : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {q.data.map((o) => (
            <li key={o.id} className="flex flex-wrap items-start gap-3 px-5 py-4">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 font-bold">
                  {o.companyName}
                  {o.symbol && (
                    <span dir="ltr" className="num text-sm font-medium text-slate-500">
                      {o.symbol}
                    </span>
                  )}
                  {o.status === 'archived' && <Badge tone="neutral">{tl('مؤرشف')}</Badge>}
                </p>
                <p className="mt-1 flex flex-wrap gap-1.5">
                  <OfferingTypeBadge type={o.offeringType} />
                  <OfferingStateBadge state={offeringState(o, today())} />
                  <Badge tone="neutral" dot={false}>
                    {OFFERING_PHASE_LABELS[o.phase]}
                  </Badge>
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  {tl('{0} · الاكتتاب {1} – {2} · تحقق {3} · يتابعه {4} مستخدم', [o.exchange, dateText(o.subscriptionStart), dateText(o.subscriptionEnd), dateText(o.verifiedOn), count(o.followers)])}
                </p>
              </div>
              <div className="flex flex-wrap gap-1">
                <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => setEditing(o)} aria-label={tl('تعديل {0}', [o.companyName])}>
                  {tl('تعديل')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setPhase(o)}>
                  {tl('المرحلة')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={o.status === 'published' ? <Archive className="size-4" /> : <ArchiveRestore className="size-4" />}
                  loading={offeringStatus.isPending}
                  onClick={() =>
                    offeringStatus.mutateAsync({ id: o.id, status: o.status === 'published' ? 'archived' : 'published' }).then(
                      () => toast.success(o.status === 'published' ? tl('أُرشف الطرح') : tl('نُشر الطرح')),
                      (err: unknown) => toast.error(failText(err)),
                    )
                  }
                >
                  {o.status === 'published' ? tl('أرشفة') : tl('نشر')}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <OfferingFormModal
          admin
          exchanges={exchanges}
          editing={editing === 'new' ? undefined : editing}
          send={(body) => (editing === 'new' ? createOffering.mutateAsync(body) : updateOffering.mutateAsync({ id: editing.id, body }))}
          onClose={() => setEditing(null)}
          onSaved={() => setEditing(null)}
        />
      )}
      {phase && <OfferingPhaseModal current={phase.phase} send={(body) => offeringPhase.mutateAsync({ id: phase.id, body })} onClose={() => setPhase(null)} />}
    </Card>
  );
}

/** How accounts use the stock market — counts over all accounts only (no account, holding or amount). */
function StockActivityCard({ a, onOpen }: { a: AdminMarketOverview['activity']; onOpen: (t: Tab) => void }) {
  const rows: [string, ReactNode][] = [
    [tl('حسابات لديها محافظ نشطة'), count(a.users)],
    [tl('محافظ نشطة / مؤرشفة'), `${count(a.portfolios.active)} / ${count(a.portfolios.archived)}`],
    [tl('محافظ مرتبطة بمحافظ نقدية'), count(a.portfolios.linkedToWallets)],
    [tl('سحابات ادخار نشطة'), count(a.clouds.active)],
    [tl('طروحات التقويم (منشورة / مؤرشفة)'), `${count(a.offerings.calendarPublished)} / ${count(a.offerings.calendarArchived)}`],
    [tl('نسخ متابَعة من التقويم'), count(a.offerings.followedCopies)],
    [tl('طروحات أدخلها المستخدمون (غير متحقق منها)'), `${count(a.offerings.userEntered)} (${count(a.offerings.unverified)})`],
    [tl('طلبات: مسودة · مقدَّمة · مكتملة'), `${count(a.applications.draft)} · ${count(a.applications.submitted)} · ${count(a.applications.completed)}`],
    [tl('طلبات مرفوضة · ملغاة'), `${count(a.applications.rejected)} · ${count(a.applications.cancelled)}`],
    [tl('بانتظار نتيجة التخصيص'), count(a.applications.awaitingResult)],
    [tl('طلبات عليها استرداد لم يُسجَّل'), count(a.applications.refundsPending)],
    [tl('مراكز حقوق اكتتاب'), count(a.rightsPositions)],
    [tl('نقاط البورصة في الرصيد الموحد'), tl('{0} نقطة · {1} مكافأة · {2} حساب', [count(a.points.points), count(a.points.awards), count(a.points.users)])],
    [tl('نقاط البورصة آخر 30 يوماً'), count(a.points.last30Days)],
  ];
  return (
    <Card>
      <CardHeader
        title={tl('نشاط البورصة')}
        subtitle={tl('أعداد على مستوى كل الحسابات فقط — لا أسماء ولا مبالغ ولا أسهم')}
        icon={<CandlestickChart className="size-4" />}
        actions={
          <Button size="sm" variant="ghost" onClick={() => onOpen('offerings')}>
            {tl('تقويم الطروحات')}
          </Button>
        }
      />
      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 p-5 text-sm sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-3 border-b border-slate-100 pb-1.5 dark:border-slate-800">
            <dt className="text-xs text-slate-500">{label}</dt>
            <dd className="num font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}
