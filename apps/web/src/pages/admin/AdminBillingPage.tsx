import { formatPercent } from '@pfm/shared';
import {
  type AdminPaymentRequest,
  BILLING_PERIOD_LABELS,
  BILLING_PERIODS,
  type BillingPeriod,
  type BillingSettings,
  type Coupon,
  FEE_TYPE_LABELS,
  FEE_TYPES,
  type PeriodFee,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  PAYMENT_REQUEST_STATUS_LABELS,
  PLAN_LIMIT_KEYS,
  PLAN_LIMIT_LABELS,
  type PaymentRequestStatus,
  type Subscriber,
  billingSettingsSchema,
  couponSchema,
  formatMoney,
  payableAmount,
  periodFee,
  t,
} from '@pfm/shared';
import { Check, Crown, Eye, Pencil, Search, Tag, X } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { Pager } from '../../components/ui/Pager';
import { Button } from '../../components/ui/Button';
import { Badge, type BadgeTone, Card, CardHeader } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { segment, segmented } from '../../components/ui/Filters';
import { Modal } from '../../components/ui/Modal';
import { EmptyState, ErrorState, Skeleton, SkeletonForm } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { AdminReferrals } from '../../features/referrals/admin';
import {
  openProof,
  useBillingAdmin,
  useBillingSettings,
  useBillingStats,
  useCouponUsage,
  useCoupons,
  usePaymentRequests,
  useSubscriberPeriods,
  useSubscribers,
} from '../../features/billing/hooks';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatTimestamp } from '../../lib/format';

const egp = (v: string) => formatMoney(v, { currency: 'EGP' });
const STATUS_TONE: Record<PaymentRequestStatus, BadgeTone> = { pending: 'warning', approved: 'success', rejected: 'danger', cancelled: 'neutral' };
const TABS = ['requests', 'coupons', 'subscribers', 'referrals', 'settings'] as const;
type Tab = (typeof TABS)[number];
const TAB_LABELS: Record<Tab, string> = { requests: t('طلبات الدفع'), coupons: t('الكوبونات'), subscribers: t('المشتركون'), referrals: t('الإحالات'), settings: t('الخطط والإعدادات') };

function useFail() {
  const toast = useToast();
  return (err: unknown) => toast.error(err instanceof ApiError ? err.message : t('تعذر تنفيذ العملية'));
}
const List = <T,>({ q, empty, children }: { q: { isError: boolean; isPending: boolean; data?: T[]; refetch: () => unknown }; empty: string; children: (rows: T[]) => React.ReactNode }) =>
  q.isError ? (
    <ErrorState message={t('تعذر التحميل')} onRetry={() => q.refetch()} />
  ) : q.isPending ? (
    <div className="flex flex-col gap-2 p-5">
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-14" />
      ))}
    </div>
  ) : !q.data?.length ? (
    <EmptyState compact icon={<Crown />} title={empty} />
  ) : (
    <>{children(q.data)}</>
  );

/**
 * /admin/billing — Free / Pro: the numbers, payment requests to review
 * (open the proof, approve or reject with a reason), coupons, subscribers
 * (give, cancel or revoke Pro) and the plan settings. The server checks and
 * logs every action; approving twice never adds time twice.
 */
export function AdminBillingPage() {
  const [tab, setTab] = useState<Tab>('requests');
  return (
    <div className="flex flex-col gap-5">
      <Stats />
      <div className={cn(segmented, 'w-fit max-w-full flex-wrap')} role="tablist" aria-label={t('الاشتراكات')}>
        {TABS.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={cn(segment(tab === k), 'whitespace-nowrap')}>
            {TAB_LABELS[k]}
          </button>
        ))}
      </div>
      {tab === 'requests' && <Requests />}
      {tab === 'coupons' && <Coupons />}
      {tab === 'subscribers' && <Subscribers />}
      {tab === 'referrals' && <AdminReferrals />}
      {tab === 'settings' && <Settings />}
    </div>
  );
}

function Stats() {
  const s = useBillingStats().data;
  const m = useBillingAdmin();
  const fail = useFail();
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const items = [
    [t('حسابات Pro'), s?.proAccounts],
    [t('في التجربة'), s?.trialAccounts],
    [t('طلبات قيد المراجعة'), s?.pendingRequests],
    [t('مقبول هذا الشهر'), s?.approvedThisMonth],
    [t('إيراد هذا الشهر'), s && egp(s.revenueThisMonth)],
    [t('إجمالي الإيراد'), s && egp(s.revenueTotal)],
  ] as const;
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {items.map(([label, value]) => (
          <Card key={label} className="p-4">
            <p className="text-xs text-slate-500">{label}</p>
            <p className="num mt-1 text-lg font-bold text-slate-900 dark:text-white">{value ?? '—'}</p>
          </Card>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 text-xs text-slate-500">
        {s?.revenueSince && <span data-revenue-since>{t('الإيرادات محسوبة منذ {0}', [formatTimestamp(s.revenueSince)])}</span>}
        <Button type="button" variant="ghost" size="sm" onClick={() => setConfirm(true)} disabled={!s}>
          {t('تصفير الإيرادات')}
        </Button>
      </div>
      <ConfirmDialog
        open={confirm}
        title={t('تصفير الإيرادات؟')}
        message={t('يبدأ «إيراد هذا الشهر» و«إجمالي الإيراد» من الصفر من الآن، وتُحتسب المدفوعات المقبولة بعد ذلك كالمعتاد. تصفير الإحصاءات فقط: لا يتغير أي حساب أو اشتراك Pro فعّال أو طلب دفع أو سجل مدفوعات سابق، ولا تتغير بقية الأرقام.')}
        confirmLabel={t('تصفير الإيرادات')}
        tone="danger"
        busy={m.resetRevenue.isPending}
        onConfirm={() => m.resetRevenue.mutateAsync(undefined).then(() => (setConfirm(false), toast.success(t('صُفّرت الإيرادات'))), fail)}
        onCancel={() => setConfirm(false)}
      />
    </div>
  );
}

// ---------------------------------------------------------------- requests

function Requests() {
  const [status, setStatus] = useState<PaymentRequestStatus | 'all'>('pending');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  useEffect(() => setPage(1), [status, pageSize]);
  const paged = usePaymentRequests(status, page, pageSize);
  const q = { ...paged, data: paged.data?.items };
  const m = useBillingAdmin();
  const fail = useFail();
  const toast = useToast();
  const [approve, setApprove] = useState<AdminPaymentRequest | null>(null);
  const [reject, setReject] = useState<AdminPaymentRequest | null>(null);
  const [reason, setReason] = useState('');
  return (
    <Card>
      <CardHeader
        title={t('طلبات الدفع')}
        subtitle={t('افتح الإثبات وتأكد من وصول المبلغ قبل القبول.')}
        actions={
          <div className={cn(segmented, 'max-w-full flex-wrap')} role="radiogroup" aria-label={t('الحالة')}>
            {(['pending', 'approved', 'rejected', 'cancelled', 'all'] as const).map((s) => (
              <button key={s} type="button" role="radio" aria-checked={status === s} onClick={() => setStatus(s)} className={cn(segment(status === s), 'whitespace-nowrap')}>
                {s === 'all' ? t('الكل') : PAYMENT_REQUEST_STATUS_LABELS[s]}
              </button>
            ))}
          </div>
        }
      />
      <List q={q} empty={t('لا توجد طلبات دفع')}>
        {(rows) => (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-col gap-1.5 px-5 py-3 text-sm" data-request={r.reference}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="num font-semibold" dir="ltr">
                    {r.reference}
                  </span>
                  <Badge tone={STATUS_TONE[r.status]}>{PAYMENT_REQUEST_STATUS_LABELS[r.status]}</Badge>
                  <span className="min-w-0 truncate text-slate-600 dark:text-slate-300" dir="ltr">
                    {r.email}
                  </span>
                  <span className="num ms-auto font-semibold">{egp(r.amount)}</span>
                </div>
                <p className="text-xs text-slate-500">
                  {BILLING_PERIOD_LABELS[r.billingPeriod]} · {PAYMENT_METHOD_LABELS[r.method]} · {t('السعر {0}', [egp(r.listPrice)])}
                  {r.couponCode && ` · ${t('كوبون {0} (−{1})', [r.couponCode, egp(r.discount)])}`}
                  {r.fee && ` · ${t('رسوم {0} ({1})', [egp(r.feeAmount), r.fee.type === 'percentage' ? formatPercent(r.fee.value, { maximumFractionDigits: 4 }) : t('ثابتة')])}`}
                  {r.payerReference && ` · ${t('مرجع الدافع: {0}', [r.payerReference])}`} · {t('أُرسل {0}', [formatTimestamp(r.createdAt)])}
                </p>
                {r.rejectionReason && <p className="text-xs text-rose-600">{t('سبب الرفض: {0}', [r.rejectionReason])}</p>}
                {r.reviewedBy && <p className="text-xs text-slate-500">{t('راجعه {0} في {1}', [r.reviewedBy, formatTimestamp(r.reviewedAt!)])}</p>}
                <div className="flex flex-wrap gap-1">
                  {r.hasProof && (
                    <Button size="sm" variant="ghost" icon={<Eye className="size-4" />} onClick={() => openProof(`/admin/billing/requests/${r.id}/proof`).catch(fail)}>
                      {t('الإثبات')}
                    </Button>
                  )}
                  {r.status === 'pending' && (
                    <>
                      <Button size="sm" variant="success" icon={<Check className="size-4" />} onClick={() => setApprove(r)}>
                        {t('قبول')}
                      </Button>
                      <Button size="sm" variant="ghost" icon={<X className="size-4" />} onClick={() => (setReason(''), setReject(r))}>
                        {t('رفض')}
                      </Button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </List>
      {paged.data && <Pager total={paged.data.total} page={page} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize} />}
      <ConfirmDialog
        open={approve !== null}
        title={t('قبول الطلب؟')}
        message={t('يحصل {0} على Pro {1} يبدأ الآن أو عند انتهاء Pro الحالي.', [approve?.email ?? '', approve ? BILLING_PERIOD_LABELS[approve.billingPeriod] : ''])}
        confirmLabel={t('قبول')}
        tone="primary"
        busy={m.approve.isPending}
        onConfirm={() => approve && m.approve.mutateAsync(approve.id).then(() => (setApprove(null), toast.success(t('قُبل الطلب وتفعّل Pro'))), fail)}
        onCancel={() => setApprove(null)}
      />
      <Modal
        open={reject !== null}
        onClose={() => setReject(null)}
        title={t('رفض الطلب')}
        description={reject?.reference}
        busy={m.reject.isPending}
        footer={
          <Button variant="danger" loading={m.reject.isPending} disabled={!reason.trim()} onClick={() => reject && m.reject.mutateAsync({ id: reject.id, reason }).then(() => (setReject(null), toast.success(t('رُفض الطلب'))), fail)}>
            {t('رفض')}
          </Button>
        }
      >
        <TextAreaField label={t('سبب الرفض (يراه صاحب الطلب)')} required rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Modal>
    </Card>
  );
}

// ---------------------------------------------------------------- coupons

const EMPTY_COUPON = { code: '', kind: 'percent' as 'percent' | 'fixed', value: '', startsAt: '', endsAt: '', maxRedemptions: '', perUserLimit: '1', periods: ['monthly', 'annual'] as BillingPeriod[], minAmount: '', active: true };
const toLocal = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date(iso).getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : '');
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : null);

function Coupons() {
  const q = useCoupons();
  const m = useBillingAdmin();
  const fail = useFail();
  const toast = useToast();
  const [form, setForm] = useState(EMPTY_COUPON);
  const [editing, setEditing] = useState<Coupon | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [usageOf, setUsageOf] = useState<Coupon | null>(null);
  const usage = useCouponUsage(usageOf?.id ?? null);
  const set = <K extends keyof typeof EMPTY_COUPON>(k: K, v: (typeof EMPTY_COUPON)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const reset = () => (setForm(EMPTY_COUPON), setEditing(null), setErrors({}));

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const input = {
      code: form.code,
      kind: form.kind,
      value: form.value,
      startsAt: fromLocal(form.startsAt),
      endsAt: fromLocal(form.endsAt),
      maxRedemptions: form.maxRedemptions ? Number(form.maxRedemptions) : null,
      perUserLimit: Number(form.perUserLimit || 1),
      periods: form.periods,
      minAmount: form.minAmount || null,
      active: form.active,
    };
    const parsed = couponSchema.safeParse(input);
    if (!parsed.success) return setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
    setErrors({});
    const done = (msg: string) => () => (reset(), toast.success(msg));
    (editing ? m.editCoupon.mutateAsync({ id: editing.id, patch: input }) : m.createCoupon.mutateAsync(input)).then(done(editing ? t('حُفظ الكوبون') : t('أُنشئ الكوبون')), (err) => {
      if (err instanceof ApiError && Object.keys(err.fields).length) setErrors(err.fields);
      fail(err);
    });
  };
  const edit = (c: Coupon) => {
    setEditing(c);
    setErrors({});
    setForm({ code: c.code, kind: c.kind, value: c.value, startsAt: toLocal(c.startsAt), endsAt: toLocal(c.endsAt), maxRedemptions: c.maxRedemptions ? String(c.maxRedemptions) : '', perUserLimit: String(c.perUserLimit), periods: c.periods, minAmount: c.minAmount ?? '', active: c.active });
  };

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <Card className="self-start">
        <CardHeader title={editing ? t('تعديل كوبون') : t('كوبون جديد')} icon={<Tag className="size-4" />} />
        <form noValidate onSubmit={onSubmit} className="flex flex-col gap-3 p-5">
          <TextField label={t('الكود')} dir="ltr" required maxLength={32} value={form.code} onChange={(e) => set('code', e.target.value.toUpperCase())} error={errors.code} />
          <div className="grid grid-cols-2 gap-3">
            <SelectField label={t('النوع')} value={form.kind} onChange={(e) => set('kind', e.target.value as 'percent' | 'fixed')}>
              <option value="percent">{t('نسبة مئوية')}</option>
              <option value="fixed">{t('مبلغ ثابت')}</option>
            </SelectField>
            <TextField grouped={form.kind !== 'percent'} label={form.kind === 'percent' ? t('نسبة الخصم %') : t('المبلغ (ج.م)')} inputMode="decimal" dir="ltr" required value={form.value} onChange={(e) => set('value', e.target.value)} error={errors.value} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <TextField label={t('يبدأ (اختياري)')} type="datetime-local" value={form.startsAt} onChange={(e) => set('startsAt', e.target.value)} error={errors.startsAt} />
            <TextField label={t('ينتهي (اختياري)')} type="datetime-local" value={form.endsAt} onChange={(e) => set('endsAt', e.target.value)} error={errors.endsAt} />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <TextField grouped label={t('الحد الكلي')} inputMode="numeric" dir="ltr" placeholder={t('بلا حد')} value={form.maxRedemptions} onChange={(e) => set('maxRedemptions', e.target.value.replace(/\D/g, ''))} error={errors.maxRedemptions} />
            <TextField label={t('لكل حساب')} inputMode="numeric" dir="ltr" value={form.perUserLimit} onChange={(e) => set('perUserLimit', e.target.value.replace(/\D/g, ''))} error={errors.perUserLimit} />
            <TextField grouped label={t('حد أدنى للسعر')} inputMode="decimal" dir="ltr" placeholder={t('بلا')} value={form.minAmount} onChange={(e) => set('minAmount', e.target.value)} error={errors.minAmount} />
          </div>
          <fieldset className="flex flex-wrap gap-4 text-sm">
            <legend className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">{t('ينطبق على')}</legend>
            {BILLING_PERIODS.map((p) => (
              <label key={p} className="flex items-center gap-2">
                <input type="checkbox" className="size-4 accent-brand-600" checked={form.periods.includes(p)} onChange={(e) => set('periods', e.target.checked ? [...form.periods, p] : form.periods.filter((x) => x !== p))} />
                {BILLING_PERIOD_LABELS[p]}
              </label>
            ))}
            <label className="flex items-center gap-2">
              <input type="checkbox" className="size-4 accent-brand-600" checked={form.active} onChange={(e) => set('active', e.target.checked)} />
              {t('مفعّل')}
            </label>
          </fieldset>
          {errors.periods && <p className="text-xs text-rose-600">{errors.periods}</p>}
          <div className="flex gap-2">
            <Button type="submit" loading={m.createCoupon.isPending || m.editCoupon.isPending}>
              {editing ? t('حفظ') : t('إنشاء')}
            </Button>
            {editing && (
              <Button variant="secondary" onClick={reset}>
                {t('إلغاء')}
              </Button>
            )}
          </div>
        </form>
      </Card>
      <Card>
        <CardHeader title={t('الكوبونات')} subtitle={t('الاستخدام = طلبات قيد المراجعة أو مقبولة')} />
        <List q={q} empty={t('لا توجد كوبونات')}>
          {(rows) => (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {rows.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2 px-5 py-3 text-sm" data-coupon={c.code}>
                  <span className="num font-semibold" dir="ltr">
                    {c.code}
                  </span>
                  <Badge tone={c.active ? 'success' : 'neutral'} dot={false}>
                    {c.active ? t('مفعّل') : t('معطّل')}
                  </Badge>
                  <span className="text-slate-600 dark:text-slate-300">{c.kind === 'percent' ? formatPercent(c.value, { maximumFractionDigits: 4 }) : egp(c.value)}</span>
                  <span className="num text-xs text-slate-500">{t('استُخدم {0} من {1}', [c.redeemed, c.maxRedemptions ?? '∞'])}</span>
                  <span className="ms-auto flex gap-0.5">
                    <Button size="sm" variant="ghost" onClick={() => setUsageOf(c)}>
                      {t('الاستخدام')}
                    </Button>
                    <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} aria-label={t('تعديل {0}', [c.code])} onClick={() => edit(c)} />
                    <Button size="sm" variant="ghost" onClick={() => m.editCoupon.mutateAsync({ id: c.id, patch: { active: !c.active } }).catch(fail)}>
                      {c.active ? t('تعطيل') : t('تفعيل')}
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </List>
      </Card>
      <Modal open={usageOf !== null} onClose={() => setUsageOf(null)} title={t('استخدام {0}', [usageOf?.code ?? ''])} size="lg">
        <List q={usage} empty={t('لم يُستخدم بعد')}>
          {(rows) => (
            <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
              {rows.map((u) => (
                <li key={u.id} className="flex flex-wrap items-center gap-2 py-2">
                  <span dir="ltr">{u.email}</span>
                  <span className="num text-slate-500" dir="ltr">
                    {u.reference}
                  </span>
                  <Badge tone={STATUS_TONE[u.status]}>{PAYMENT_REQUEST_STATUS_LABELS[u.status]}</Badge>
                  <span className="num ms-auto">−{egp(u.amountOff)}</span>
                  <span className="w-full text-xs text-slate-500">
                    {formatTimestamp(u.createdAt)}
                    {u.releasedAt && ` · ${t('أُعيد {0}', [formatTimestamp(u.releasedAt)])}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </List>
      </Modal>
    </div>
  );
}

// ---------------------------------------------------------------- subscribers

function Subscribers() {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  useEffect(() => setPage(1), [query, pageSize]);
  const paged = useSubscribers(query, page, pageSize);
  const q = { ...paged, data: paged.data?.items };
  const m = useBillingAdmin();
  const fail = useFail();
  const toast = useToast();
  const [grant, setGrant] = useState<Subscriber | null>(null);
  const [days, setDays] = useState('30');
  const [note, setNote] = useState('');
  const [end, setEnd] = useState<{ s: Subscriber; action: 'cancel' | 'revoke' } | null>(null);
  const [history, setHistory] = useState<Subscriber | null>(null);
  const periods = useSubscriberPeriods(history?.userId ?? null);
  return (
    <Card>
      <CardHeader
        title={t('المشتركون')}
        subtitle={t('الحسابات التي لديها أو كان لديها Pro، أو ابحث بالبريد عن أي حساب.')}
        actions={
          <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), setQuery(search.trim()))}>
            <input className="h-8 w-48 rounded-lg border border-slate-200 bg-white px-2 text-sm dark:border-slate-700 dark:bg-slate-900" dir="ltr" placeholder="email@…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label={t('بحث بالبريد')} />
            <Button size="sm" type="submit" variant="secondary" icon={<Search className="size-4" />}>
              {t('بحث')}
            </Button>
          </form>
        }
      />
      <List q={q} empty={t('لا يوجد مشتركون')}>
        {(rows) => (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {rows.map((s) => (
              <li key={s.userId} className="flex flex-wrap items-center gap-2 px-5 py-3 text-sm">
                <span className="min-w-0 truncate font-medium" dir="ltr">
                  {s.email}
                </span>
                <Badge tone={s.plan === 'pro' ? 'brand' : 'neutral'}>{s.plan === 'pro' ? (s.source === 'trial' ? t('Pro (تجربة)') : 'Pro') : t('مجانية')}</Badge>
                {s.proUntil && <span className="text-xs text-slate-500">{t('حتى {0}', [formatTimestamp(s.proUntil)])}</span>}
                <span className="ms-auto flex flex-wrap gap-0.5">
                  <Button size="sm" variant="ghost" onClick={() => setHistory(s)}>
                    {t('السجل')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => (setDays('30'), setNote(''), setGrant(s))}>
                    {s.plan === 'pro' ? t('تمديد') : t('تفعيل Pro')}
                  </Button>
                  {s.plan === 'pro' && (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => setEnd({ s, action: 'cancel' })}>
                        {t('إلغاء')}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setEnd({ s, action: 'revoke' })}>
                        {t('سحب Pro')}
                      </Button>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </List>
      {paged.data && <Pager total={paged.data.total} page={page} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize} />}
      <Modal
        open={grant !== null}
        onClose={() => setGrant(null)}
        title={grant?.plan === 'pro' ? t('تمديد Pro') : t('تفعيل Pro')}
        description={grant?.email}
        busy={m.grant.isPending}
        footer={
          <Button
            loading={m.grant.isPending}
            disabled={!(Number(days) >= 1)}
            onClick={() => grant && m.grant.mutateAsync({ userId: grant.userId, days: Number(days), note: note || undefined }).then(() => (setGrant(null), toast.success(t('تم'))), fail)}
          >
            {t('حفظ')}
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          <TextField label={t('عدد الأيام')} inputMode="numeric" dir="ltr" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} hint={t('تُضاف بعد نهاية Pro الحالي، أو من الآن.')} />
          <TextField label={t('ملاحظة (اختياري)')} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </Modal>
      <ConfirmDialog
        open={end !== null}
        title={end?.action === 'revoke' ? t('سحب Pro؟') : t('إلغاء Pro؟')}
        message={t('ينتهي Pro لـ {0} الآن ويعود للخطة المجانية؛ بياناته وسجل اشتراكه يبقيان.', [end?.s.email ?? ''])}
        confirmLabel={end?.action === 'revoke' ? t('سحب Pro') : t('إلغاء Pro')}
        tone="danger"
        busy={m.end.isPending}
        onConfirm={() => end && m.end.mutateAsync({ userId: end.s.userId, action: end.action }).then(() => (setEnd(null), toast.success(t('تم'))), fail)}
        onCancel={() => setEnd(null)}
      />
      <Modal open={history !== null} onClose={() => setHistory(null)} title={t('سجل الاشتراك')} description={history?.email} size="lg">
        <List q={periods} empty={t('لا يوجد')}>
          {(rows) => (
            <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
              {rows.map((p) => (
                <li key={p.id} className="flex flex-wrap gap-2 py-2">
                  <Badge tone={p.status === 'active' ? 'success' : 'neutral'} dot={false}>
                    {p.status === 'active' ? t('نشط') : p.status === 'cancelled' ? t('ملغى') : t('مسحوب')}
                  </Badge>
                  <span>{p.source === 'payment' ? t('دفع') : p.source === 'trial' ? t('تجربة') : p.source === 'referral' ? t('مكافأة إحالة') : t('من الإدارة')}</span>
                  {p.reference && (
                    <span className="num text-slate-500" dir="ltr">
                      {p.reference}
                    </span>
                  )}
                  <span className="w-full text-xs text-slate-500">
                    {formatTimestamp(p.startsAt)} ← {formatTimestamp(p.endsAt)}
                    {p.note && ` · ${p.note}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </List>
      </Modal>
    </Card>
  );
}

// ---------------------------------------------------------------- settings

/** The form of one period's fee (the value as typed). */
type FeeForm = { enabled: boolean; type: PeriodFee['type']; value: string };
const NO_FEE: FeeForm = { enabled: false, type: 'fixed_amount', value: '' };

/** One billing period's additional fee: on/off, percentage or fixed amount, and its value — independent of the other period. */
function FeeEditor({ period, fee, onChange, errors, price }: { period: BillingPeriod; fee: FeeForm; onChange: (patch: Partial<FeeForm>) => void; errors: Record<string, string>; price: string }) {
  let example: string | null = null;
  try {
    const applied = fee.enabled && fee.value ? periodFee({ [period]: fee }, period, price) : null;
    example = applied ? t('على سعر {0}: رسوم {1} — المطلوب قبل أي خصم {2}', [egp(price), egp(applied.amount), egp(payableAmount(price, '0', applied.amount))]) : null;
  } catch {
    example = null; // a value still being typed
  }
  const path = `periodFees.${period}`;
  return (
    <fieldset className="flex flex-col gap-2 rounded-xl border border-slate-200 p-3 dark:border-slate-800" data-fee-editor={period}>
      <label className="flex items-center gap-2 text-sm font-semibold">
        <input type="checkbox" className="size-4 accent-brand-600" checked={fee.enabled} onChange={(e) => onChange({ enabled: e.target.checked })} />
        {period === 'monthly' ? t('رسوم الاشتراك الشهري') : t('رسوم الاشتراك السنوي')}
      </label>
      {fee.enabled && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <SelectField label={t('نوع الرسوم')} value={fee.type} onChange={(e) => onChange({ type: e.target.value as FeeForm['type'] })}>
              {FEE_TYPES.map((ft) => (
                <option key={ft} value={ft}>
                  {FEE_TYPE_LABELS[ft]}
                </option>
              ))}
            </SelectField>
            <TextField
              label={fee.type === 'percentage' ? t('نسبة الرسوم %') : t('المبلغ (ج.م)')}
              inputMode="decimal"
              dir="ltr"
              value={fee.value}
              onChange={(e) => onChange({ value: e.target.value })}
              error={errors[`${path}.value`] ?? errors[`${path}.type`]}
            />
          </div>
          {example && <p className="num text-xs text-slate-600 dark:text-slate-300">{example}</p>}
        </>
      )}
    </fieldset>
  );
}

type SettingsForm = Omit<BillingSettings, 'updatedAt' | 'freeLimits' | 'proFeatures' | 'periodFees'> & {
  freeLimits: Record<string, string>;
  proFeatures: string;
  periodFees: Record<BillingPeriod, FeeForm>;
};
const toForm = (s: BillingSettings): SettingsForm => ({
  ...s,
  paymentMethods: Object.fromEntries(PAYMENT_METHODS.map((k) => [k, { ...s.paymentMethods[k], link: s.paymentMethods[k].link ?? '' }])) as SettingsForm['paymentMethods'],
  periodFees: Object.fromEntries(BILLING_PERIODS.map((p) => [p, s.periodFees[p] ?? NO_FEE])) as SettingsForm['periodFees'],
  freeLimits: Object.fromEntries(PLAN_LIMIT_KEYS.map((k) => [k, s.freeLimits[k] === null ? '' : String(s.freeLimits[k])])),
  proFeatures: s.proFeatures.join('\n'),
});

function Settings() {
  const q = useBillingSettings();
  if (q.isError) return <ErrorState message={t('تعذر التحميل')} onRetry={() => q.refetch()} />;
  if (q.isPending) return <SkeletonForm fields={6} toggles={2} />;
  return <SettingsEditor key={q.data.updatedAt} initial={toForm(q.data)} />;
}

function SettingsEditor({ initial }: { initial: SettingsForm }) {
  const m = useBillingAdmin();
  const fail = useFail();
  const toast = useToast();
  const [f, setF] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const input = {
      proMonthlyPrice: f.proMonthlyPrice,
      proAnnualPrice: f.proAnnualPrice,
      trialEnabled: f.trialEnabled,
      trialDays: Number(f.trialDays),
      graceDays: Number(f.graceDays),
      freeLimits: Object.fromEntries(PLAN_LIMIT_KEYS.map((k) => [k, f.freeLimits[k] === '' ? null : Number(f.freeLimits[k])])),
      proFeatures: f.proFeatures.split('\n').map((x) => x.trim()).filter(Boolean),
      telegramUrl: f.telegramUrl,
      paymentMethods: f.paymentMethods,
      // Each period on its own. A fee that is off and was never filled in is no fee at all; one that is off keeps its rule for later.
      periodFees: Object.fromEntries(BILLING_PERIODS.map((p) => [p, !f.periodFees[p].enabled && !f.periodFees[p].value.trim() ? null : f.periodFees[p]])),
    };
    const parsed = billingSettingsSchema.safeParse(input);
    if (!parsed.success) return setErrors(Object.fromEntries(parsed.error.issues.map((i) => [i.path.join('.'), i.message])));
    setErrors({});
    m.saveSettings.mutateAsync(parsed.data).then(() => toast.success(t('حُفظت الإعدادات')), fail);
  };
  const setMethod = (k: (typeof PAYMENT_METHODS)[number], patch: Partial<SettingsForm['paymentMethods']['instapay']>) =>
    setF((x) => ({ ...x, paymentMethods: { ...x.paymentMethods, [k]: { ...x.paymentMethods[k], ...patch } } }));
  const setFee = (p: BillingPeriod, patch: Partial<FeeForm>) => setF((x) => ({ ...x, periodFees: { ...x.periodFees, [p]: { ...x.periodFees[p], ...patch } } }));
  return (
    <form noValidate onSubmit={onSubmit} className="grid gap-5 lg:grid-cols-2">
      <Card>
        <CardHeader title={t('الأسعار والتجربة')} subtitle={t('بالجنيه المصري. لا يتجدد أي اشتراك تلقائياً.')} />
        <div className="flex flex-col gap-3 p-5">
          <div className="grid grid-cols-2 gap-3">
            <TextField grouped label={t('Pro شهري')} inputMode="decimal" dir="ltr" value={f.proMonthlyPrice} onChange={(e) => setF({ ...f, proMonthlyPrice: e.target.value })} error={errors.proMonthlyPrice} />
            <TextField grouped label={t('Pro سنوي')} inputMode="decimal" dir="ltr" value={f.proAnnualPrice} onChange={(e) => setF({ ...f, proAnnualPrice: e.target.value })} error={errors.proAnnualPrice} />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-brand-600" checked={f.trialEnabled} onChange={(e) => setF({ ...f, trialEnabled: e.target.checked })} />
            {t('تجربة Pro مجانية (مرة لكل حساب)')}
          </label>
          <div className="grid grid-cols-2 gap-3">
            <TextField label={t('أيام التجربة')} inputMode="numeric" dir="ltr" value={String(f.trialDays)} onChange={(e) => setF({ ...f, trialDays: Number(e.target.value.replace(/\D/g, '')) })} error={errors.trialDays} />
            <TextField label={t('أيام السماح بعد الانتهاء')} inputMode="numeric" dir="ltr" value={String(f.graceDays)} onChange={(e) => setF({ ...f, graceDays: Number(e.target.value.replace(/\D/g, '')) })} error={errors.graceDays} hint={t('0 = بلا فترة سماح')} />
          </div>
          <TextAreaField label={t('مزايا Pro الإضافية (سطر لكل ميزة)')} rows={4} value={f.proFeatures} onChange={(e) => setF({ ...f, proFeatures: e.target.value })} error={errors.proFeatures} />
          <TextField
            label={t('رابط جروب التليجرام')}
            dir="ltr"
            inputMode="url"
            maxLength={300}
            placeholder="https://t.me/…"
            value={f.telegramUrl}
            onChange={(e) => setF({ ...f, telegramUrl: e.target.value })}
            error={errors.telegramUrl}
            hint={t('اختياري. يظهر في صفحة الاشتراك بطاقة «انضم لجروب التليجرام» تحت خانة الكوبون؛ بدونه لا تظهر.')}
          />
        </div>
      </Card>
      <Card>
        <CardHeader title={t('حدود الخطة المجانية')} subtitle={t('اتركه فارغاً لبلا حد، واكتب 0 لتكون الميزة لمشتركي Pro فقط. تُطبَّق على الخادم؛ لا يُحذف شيء عند تخفيضها.')} />
        <div className="grid grid-cols-2 gap-3 p-5">
          {PLAN_LIMIT_KEYS.map((k) => (
            <TextField
              key={k}
              label={PLAN_LIMIT_LABELS[k]}
              inputMode="numeric"
              dir="ltr"
              placeholder={t('بلا حد')}
              value={f.freeLimits[k]}
              onChange={(e) => setF({ ...f, freeLimits: { ...f.freeLimits, [k]: e.target.value.replace(/\D/g, '') } })}
              error={errors[`freeLimits.${k}`]}
            />
          ))}
        </div>
      </Card>
      <Card className="lg:col-span-2">
        <CardHeader title={t('رسوم إضافية')} subtitle={t('لكل مدة رسومها؛ يُطبَّق على كل طلب رسوم مدته فقط. النسبة من سعر الاشتراك قبل أي خصم، مقرّبة لأقرب قرش، وتظهر للمستخدم سطراً منفصلاً قبل الدفع.')} />
        <div className="grid gap-4 p-5 md:grid-cols-2">
          {BILLING_PERIODS.map((p) => (
            <FeeEditor key={p} period={p} fee={f.periodFees[p]} onChange={(patch) => setFee(p, patch)} errors={errors} price={p === 'monthly' ? f.proMonthlyPrice : f.proAnnualPrice} />
          ))}
        </div>
      </Card>
      <Card className="lg:col-span-2">
        <CardHeader title={t('طرق الدفع')} subtitle={t('ما يظهر للمستخدم عند الدفع.')} />
        <div className="grid gap-4 p-5 md:grid-cols-3">
          {PAYMENT_METHODS.map((k) => (
            <fieldset key={k} className="flex flex-col gap-2 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
              <label className="flex items-center gap-2 text-sm font-semibold">
                <input type="checkbox" className="size-4 accent-brand-600" checked={f.paymentMethods[k].enabled} onChange={(e) => setMethod(k, { enabled: e.target.checked })} />
                {PAYMENT_METHOD_LABELS[k]}
              </label>
              <TextField label={t('الرقم أو الحساب')} dir="ltr" maxLength={120} value={f.paymentMethods[k].account} onChange={(e) => setMethod(k, { account: e.target.value })} />
              <TextAreaField label={t('التعليمات')} rows={3} maxLength={1000} value={f.paymentMethods[k].instructions} onChange={(e) => setMethod(k, { instructions: e.target.value })} />
              {k === 'instapay' && (
                <TextField
                  label={t('رابط الدفع عبر إنستاباي')}
                  dir="ltr"
                  inputMode="url"
                  maxLength={500}
                  placeholder="https://"
                  value={f.paymentMethods.instapay.link ?? ''}
                  onChange={(e) => setMethod('instapay', { link: e.target.value })}
                  error={errors['paymentMethods.instapay.link']}
                  hint={t('اختياري. يظهر للمستخدم زر «افتح إنستاباي» بجانب الرقم.')}
                />
              )}
            </fieldset>
          ))}
        </div>
        {errors.paymentMethods && <p className="px-5 pb-3 text-xs text-rose-600">{errors.paymentMethods}</p>}
      </Card>
      <div>
        <Button type="submit" loading={m.saveSettings.isPending}>
          {t('حفظ الإعدادات')}
        </Button>
      </div>
    </form>
  );
}
