import { formatPercent } from '@pfm/shared';
import {
  BILLING_PERIOD_LABELS,
  type BillingPeriod,
  MAX_PROOF_BYTES,
  type MyBilling,
  PAYMENT_METHOD_LABELS,
  PAYMENT_REQUEST_STATUS_LABELS,
  PLAN_LIMIT_KEYS,
  PLAN_LIMIT_LABELS,
  PROOF_TYPES,
  type PaymentMethod,
  type PaymentRequest,
  type ProofType,
  type Quote,
  formatMoney,
  payableAmount,
  periodFee,
  t,
} from '@pfm/shared';
import { Check, Crown, FileUp, Gift, Minus, Sparkles } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Button } from '../components/ui/Button';
import { Badge, type BadgeTone, Card, CardHeader } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { TextField } from '../components/ui/Field';
import { segment, segmented } from '../components/ui/Filters';
import { EmptyState, ErrorState, SkeletonCard } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { CopyNumber, InstapayLink, TelegramPromo } from '../features/billing/checkout';
import { fileToBase64, openProof, submitPaymentRequest, useBillingActions, useMyBilling } from '../features/billing/hooks';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatTimestamp } from '../lib/format';
import { newRequestId } from '../lib/request-id';
import { useQueryClient } from '@tanstack/react-query';

const egp = (v: string) => formatMoney(v, { currency: 'EGP' });
/** A fee's rule as configured: "5%" or "EGP 20.00". */
const feeRule = (f: { type: string; value: string }) => (f.type === 'percentage' ? formatPercent(f.value, { maximumFractionDigits: 4 }) : egp(f.value));
const STATUS_TONE: Record<PaymentRequest['status'], BadgeTone> = { pending: 'warning', approved: 'success', rejected: 'danger', cancelled: 'neutral' };
const fail = (toast: ReturnType<typeof useToast>) => (err: unknown) => toast.error(err instanceof ApiError ? err.message : t('تعذر تنفيذ العملية'));

/**
 * /subscription — the account's plan: Free or Pro, what each allows and how
 * much is used, the one-time trial, and paying for Pro by InstaPay, Vodafone
 * Cash or Fawry (a request with proof that an administrator reviews). Prices,
 * discounts and limits shown here come from the server, which also enforces
 * them.
 */
export function SubscriptionPage() {
  const q = useMyBilling();
  if (q.isError) return <ErrorState message={t('تعذر تحميل الاشتراك')} onRetry={() => q.refetch()} />;
  if (q.isPending) {
    return (
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        {[0, 1, 2].map((i) => (
          <SkeletonCard key={i} lines={3} />
        ))}
      </div>
    );
  }
  const b = q.data;
  const pending = b.requests.find((r) => r.status === 'pending') ?? null;
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-5">
      <p className="text-sm leading-6 text-slate-500">{t('خطتك وما تتيحه، والاشتراك في Pro بالدفع اليدوي. بياناتك تبقى كما هي في الخطتين.')}</p>
      <PlanCard b={b} />
      <Comparison b={b} />
      {b.plan === 'free' && b.trialAvailable && <TrialCard days={b.trialDays} />}
      <PayCard b={b} pending={pending} />
      <RequestsCard requests={b.requests} />
    </div>
  );
}

/** The limits to show: the assistant's only while it is on (nothing is promised for a service that is off). */
const shownLimits = (b: MyBilling) => PLAN_LIMIT_KEYS.filter((k) => k !== 'aiPerDay' || b.proLimits.aiPerDay !== null);

function PlanCard({ b }: { b: MyBilling }) {
  const pro = b.plan === 'pro';
  return (
    <Card>
      <CardHeader
        title={pro ? t('خطتك: Pro') : t('خطتك: المجانية')}
        subtitle={
          pro
            ? b.onTrial
              ? t('تجربة مجانية حتى {0}', [formatTimestamp(b.proUntil!)])
              : b.inGrace
                ? t('انتهى Pro في {0}؛ أنت في فترة السماح', [formatTimestamp(b.proUntil!)])
                : t('Pro حتى {0} — بلا تجديد تلقائي', [formatTimestamp(b.proUntil!)])
            : t('عند انتهاء Pro تعود الخطة المجانية؛ لا يُحذف شيء، ويُمنع فقط ما يتجاوز حدودها.')
        }
        icon={<Crown className="size-4" />}
        actions={<Badge tone={pro ? 'brand' : 'neutral'}>{pro ? 'Pro' : t('مجانية')}</Badge>}
      />
      <ul className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-4">
        {shownLimits(b).map((k) => {
          const limit = b.limits[k];
          const used = b.usage[k];
          const ratio = limit === null || limit === 0 ? 0 : Math.min(1, used / limit);
          return (
            <li key={k} className="rounded-xl border border-slate-200 p-3 dark:border-slate-800" data-limit={k}>
              <p className="text-xs text-slate-500">{PLAN_LIMIT_LABELS[k]}</p>
              {/* Not a `num` (left-to-right) box: «2 من 3» must keep its order in Arabic. */}
              <p className="mt-1 text-sm font-semibold tabular-nums text-slate-900 dark:text-white">
                {limit === null ? t('{0} · بلا حد', [used]) : limit === 0 ? t('لمشتركي Pro') : t('{0} من {1}', [used, limit])}
              </p>
              {limit !== null && limit > 0 && (
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" aria-hidden>
                  <div className={cn('h-full rounded-full', ratio >= 1 ? 'bg-rose-500' : ratio >= 0.8 ? 'bg-amber-500' : 'bg-brand-500')} style={{ width: `${ratio * 100}%` }} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function Comparison({ b }: { b: MyBilling }) {
  return (
    <Card>
      <CardHeader
        title={t('المجانية و Pro')}
        subtitle={
          b.proLimits.aiPerDay !== null && b.freeLimits.aiPerDay === 0
            ? t('Pro يرفع حدود الخطة المجانية، ويضيف المساعد الذكي وربط عملاء الذكاء الاصطناعي.')
            : t('Pro يرفع حدود الخطة المجانية، ويضيف ربط عملاء الذكاء الاصطناعي.')
        }
        icon={<Sparkles className="size-4" />}
      />
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs text-slate-500">
              <th className="px-5 py-2 text-start font-medium">{t('الميزة')}</th>
              <th className="px-3 py-2 text-center font-medium">{t('مجانية')}</th>
              <th className="px-5 py-2 text-center font-medium text-brand-600 dark:text-brand-400">Pro</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {shownLimits(b).map((k) => (
              <tr key={k}>
                <td className="px-5 py-2 text-slate-700 dark:text-slate-200">{PLAN_LIMIT_LABELS[k]}</td>
                <td className="num px-3 py-2 text-center text-slate-600 dark:text-slate-300">
                  {b.freeLimits[k] === 0 ? <Minus className="mx-auto size-4 text-slate-400" aria-label={t('غير متاح')} /> : (b.freeLimits[k] ?? t('بلا حد'))}
                </td>
                <td className="num whitespace-nowrap px-5 py-2 text-center font-medium text-slate-900 dark:text-white">{b.proLimits[k] ?? t('بلا حد')}</td>
              </tr>
            ))}
            {/* Pro-only by the server (not a limit): connecting AI clients through the MCP server. Then the administrator's own list. */}
            {[t('ربط عملاء الذكاء الاصطناعي (MCP)'), ...b.proFeatures].map((f) => (
              <tr key={f}>
                <td className="px-5 py-2 text-slate-700 dark:text-slate-200">{f}</td>
                <td className="px-3 py-2 text-center text-slate-400">
                  <Minus className="mx-auto size-4" aria-label={t('غير متاح')} />
                </td>
                <td className="px-5 py-2 text-center text-brand-600 dark:text-brand-400">
                  <Check className="mx-auto size-4" aria-label={t('متاح')} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function TrialCard({ days }: { days: number }) {
  const { trial } = useBillingActions();
  const toast = useToast();
  return (
    <Card className="flex flex-wrap items-center justify-between gap-3 p-5">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600 dark:bg-brand-500/10 dark:text-brand-400" aria-hidden>
          <Gift className="size-5" />
        </span>
        <div>
          <p className="font-semibold text-slate-900 dark:text-white">{t('جرّب Pro مجاناً لمدة {0} أيام', [days])}</p>
          <p className="text-sm text-slate-500">{t('مرة واحدة لكل حساب، بلا دفع ولا تجديد تلقائي.')}</p>
        </div>
      </div>
      <Button loading={trial.isPending} onClick={() => trial.mutateAsync().then(() => toast.success(t('بدأت تجربة Pro')), fail(toast))}>
        {t('ابدأ التجربة')}
      </Button>
    </Card>
  );
}

const ACCEPT = PROOF_TYPES.join(',');

function PayCard({ b, pending }: { b: MyBilling; pending: PaymentRequest | null }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { quote: quoteM } = useBillingActions();
  const [period, setPeriod] = useState<BillingPeriod>('monthly');
  const [method, setMethod] = useState<PaymentMethod | null>(b.methods[0]?.method ?? null);
  const [coupon, setCoupon] = useState('');
  const [quote, setQuote] = useState<Quote | null>(null);
  const [payerReference, setPayerReference] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [progress, setProgress] = useState<number | null>(null);
  const [requestId, setRequestId] = useState(newRequestId);

  // A quote's discount belongs to its period and code; anything else has none.
  const applied = quote && quote.billingPeriod === period && quote.couponCode === coupon.trim().toUpperCase() ? quote : null;
  const discount = applied?.discount ?? '0.00';
  // The selected period's fee only, by the same rule the server charges (shared periodFee): on the price, never discounted.
  const fee = periodFee(b.fees, period, b.prices[period]);
  const amount = payableAmount(b.prices[period], discount, fee?.amount ?? '0');
  const free = Number(amount) === 0;

  if (!b.methods.length) {
    return (
      <Card>
        <EmptyState compact icon={<Crown />} title={t('الدفع غير متاح حالياً')} description={t('سيظهر هنا عندما تُفعَّل طرق الدفع.')} />
      </Card>
    );
  }

  const apply = (forPeriod: BillingPeriod = period) => {
    if (!coupon.trim()) return setQuote(null);
    quoteM.mutateAsync({ billingPeriod: forPeriod, couponCode: coupon.trim() }).then(
      (q) => {
        setQuote(q);
        setErrors({});
      },
      (err) => {
        setQuote(null);
        setErrors({ couponCode: err instanceof ApiError ? err.message : t('تعذر تطبيق الكوبون') });
      },
    );
  };

  const onFile = (f: File | null) => {
    setErrors((e) => ({ ...e, proof: '' }));
    if (f && !PROOF_TYPES.includes(f.type as ProofType)) return setErrors((e) => ({ ...e, proof: t('الإثبات صورة (PNG أو JPG أو WEBP) أو PDF') }));
    if (f && f.size > MAX_PROOF_BYTES) return setErrors((e) => ({ ...e, proof: t('حجم الإثبات 3 ميجابايت على الأكثر') }));
    setFile(f);
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!method) return setErrors({ method: t('اختر طريقة الدفع') });
    if (!free && !file) return setErrors({ proof: t('أرفق إثبات الدفع') });
    setErrors({});
    setProgress(0);
    try {
      const proof = file ? { type: file.type as ProofType, data: await fileToBase64(file) } : null;
      const r = await submitPaymentRequest({ billingPeriod: period, method, couponCode: coupon.trim() || null, payerReference, requestId, proof }, setProgress);
      toast.success(t('أُرسل طلبك {0}', [r.reference]));
      setFile(null);
      setCoupon('');
      setQuote(null);
      setPayerReference('');
      setRequestId(newRequestId());
      await qc.invalidateQueries({ queryKey: ['billing'] });
    } catch (err) {
      if (err instanceof ApiError && Object.keys(err.fields).length) setErrors(err.fields);
      fail(toast)(err);
    } finally {
      setProgress(null);
    }
  };

  const chosen = b.methods.find((m) => m.method === method);
  return (
    <Card>
      <CardHeader title={b.plan === 'pro' ? t('تمديد Pro') : t('الاشتراك في Pro')} subtitle={t('ادفع بإحدى الطرق ثم ارفع الإثبات؛ يبدأ Pro عند قبول الطلب.')} icon={<Crown className="size-4" />} />
      {pending ? (
        <div className="p-5 text-sm text-slate-600 dark:text-slate-300">
          {t('لديك طلب قيد المراجعة ({0}). تتم المراجعة عادة خلال 5 إلى 60 دقيقة، وقد تطول أحياناً.', [pending.reference])}
        </div>
      ) : (
        <form noValidate onSubmit={onSubmit} className="flex flex-col gap-5 p-5">
          <div className={cn(segmented, 'w-fit max-w-full')} role="radiogroup" aria-label={t('مدة الاشتراك')}>
            {(['monthly', 'annual'] as const).map((p) => (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={period === p}
                onClick={() => {
                  setPeriod(p);
                  // An applied coupon is checked again for the new period (its discount and eligibility depend on it).
                  if (quote && p !== period) apply(p);
                }}
                className={cn(segment(period === p), 'whitespace-nowrap')}
              >
                {BILLING_PERIOD_LABELS[p]} · <span className="num">{egp(b.prices[p])}</span>
              </button>
            ))}
          </div>

          <fieldset>
            <legend className="mb-2 text-sm font-medium text-slate-700 dark:text-slate-200">{t('طريقة الدفع')}</legend>
            <div className="grid gap-2 sm:grid-cols-3" role="radiogroup">
              {b.methods.map((m) => (
                // The card selects its method; the copy button beside the number only copies.
                <div
                  key={m.method}
                  data-method={m.method}
                  onClick={() => setMethod(m.method)}
                  className={cn(
                    'flex cursor-pointer flex-col rounded-xl border p-3 text-sm transition-colors',
                    method === m.method ? 'border-brand-500 bg-brand-50/60 ring-1 ring-brand-500 dark:bg-brand-500/10' : 'border-slate-200 hover:border-slate-300 dark:border-slate-700',
                  )}
                >
                  <button type="button" role="radio" aria-checked={method === m.method} onClick={() => setMethod(m.method)} className="text-start font-semibold text-slate-900 focus-visible:outline-none focus-visible:underline dark:text-white">
                    {PAYMENT_METHOD_LABELS[m.method]}
                  </button>
                  {m.account && (
                    <div className="mt-0.5 flex items-center gap-1">
                      <span className="num min-w-0 break-all text-xs text-slate-500" dir="ltr">
                        {m.account}
                      </span>
                      <CopyNumber value={m.account} label={PAYMENT_METHOD_LABELS[m.method]} />
                    </div>
                  )}
                </div>
              ))}
            </div>
            {errors.method && <p className="mt-1 text-xs text-rose-600">{errors.method}</p>}
            {chosen?.instructions && <p className="mt-2 whitespace-pre-line rounded-xl bg-slate-50 p-3 text-sm leading-6 text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">{chosen.instructions}</p>}
            {chosen?.method === 'instapay' && (
              <div className="mt-2">
                <InstapayLink url={chosen.link} />
              </div>
            )}
          </fieldset>

          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-48 flex-1">
              <TextField label={t('كوبون الخصم (اختياري)')} dir="ltr" value={coupon} maxLength={32} onChange={(e) => setCoupon(e.target.value)} error={errors.couponCode} />
            </div>
            <Button type="button" variant="secondary" loading={quoteM.isPending} onClick={() => apply()} disabled={!coupon.trim()}>
              {t('تطبيق')}
            </Button>
            {applied && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setCoupon('');
                  setQuote(null);
                }}
              >
                {t('إزالة الكوبون')}
              </Button>
            )}
          </div>

          <TelegramPromo url={b.telegramUrl} />

          <dl className="grid gap-1 rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-800">
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">{t('السعر')}</dt>
              <dd className="num">{egp(b.prices[period])}</dd>
            </div>
            {fee && (
              <div className="flex justify-between gap-3" data-fee>
                <dt className="text-slate-500">{t('الرسوم ({0} · {1})', [BILLING_PERIOD_LABELS[fee.billingPeriod], feeRule(fee)])}</dt>
                <dd className="num">+{egp(fee.amount)}</dd>
              </div>
            )}
            {applied && Number(applied.discount) > 0 && (
              <div className="flex justify-between gap-3 text-emerald-600 dark:text-emerald-400">
                <dt>{t('الخصم ({0})', [applied.couponCode])}</dt>
                <dd className="num">−{egp(applied.discount)}</dd>
              </div>
            )}
            <div className="flex justify-between gap-3 border-t border-slate-100 pt-1 font-semibold text-slate-900 dark:border-slate-800 dark:text-white">
              <dt>{t('المطلوب دفعه')}</dt>
              <dd className="num" data-amount>
                {egp(amount)}
              </dd>
            </div>
            {fee?.type === 'percentage' && <p className="pt-1 text-xs text-slate-500">{t('نسبة الرسوم من سعر الاشتراك قبل أي خصم.')}</p>}
          </dl>

          <TextField label={t('رقم العملية أو اسم المحوِّل (اختياري)')} value={payerReference} maxLength={80} onChange={(e) => setPayerReference(e.target.value)} error={errors.payerReference} />

          {!free && (
            <div>
              <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-slate-300 p-4 text-sm hover:border-brand-400 dark:border-slate-700">
                <FileUp className="size-5 shrink-0 text-slate-400" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-slate-800 dark:text-slate-100">{file ? file.name : t('ارفع إثبات الدفع')}</span>
                  <span className="block text-xs text-slate-500">{t('صورة (PNG أو JPG أو WEBP) أو PDF، حتى 3 ميجابايت. يراه أنت والمسؤولون فقط.')}</span>
                </span>
                <input type="file" accept={ACCEPT} className="sr-only" onChange={(e) => onFile(e.target.files?.[0] ?? null)} />
              </label>
              {errors.proof && <p className="mt-1 text-xs text-rose-600">{errors.proof}</p>}
            </div>
          )}

          {progress !== null && (
            <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} aria-label={t('جارٍ الرفع')} className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
              <div className="h-full rounded-full bg-brand-500 transition-[width]" style={{ width: `${Math.round(progress * 100)}%` }} />
            </div>
          )}

          <p className="text-xs leading-5 text-slate-500">{t('تتم المراجعة عادة خلال 5 إلى 60 دقيقة، وقد تطول أحياناً. لا يتجدد الاشتراك تلقائياً.')}</p>
          <div>
            <Button type="submit" loading={progress !== null} icon={<Crown className="size-4" />}>
              {t('إرسال طلب الدفع')}
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

function RequestsCard({ requests }: { requests: PaymentRequest[] }) {
  const toast = useToast();
  const { cancel } = useBillingActions();
  const [confirm, setConfirm] = useState<PaymentRequest | null>(null);
  return (
    <Card>
      <CardHeader title={t('طلبات الدفع')} subtitle={t('الأحدث أولاً')} />
      {requests.length === 0 ? (
        <EmptyState compact icon={<Crown />} title={t('لا توجد طلبات بعد')} />
      ) : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {requests.map((r) => (
            <li key={r.id} className="flex flex-col gap-1.5 px-5 py-3 text-sm" data-request={r.reference}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="num font-semibold text-slate-900 dark:text-white" dir="ltr">
                  {r.reference}
                </span>
                <Badge tone={STATUS_TONE[r.status]}>{PAYMENT_REQUEST_STATUS_LABELS[r.status]}</Badge>
                <span className="text-slate-500">
                  {BILLING_PERIOD_LABELS[r.billingPeriod]} · {PAYMENT_METHOD_LABELS[r.method]}
                </span>
                <span className="num ms-auto font-semibold">{egp(r.amount)}</span>
              </div>
              <p className="text-xs text-slate-500">
                {t('أُرسل {0}', [formatTimestamp(r.createdAt)])}
                {r.fee && ` · ${t('رسوم {0}', [egp(r.feeAmount)])}`}
                {r.reviewedAt && ` · ${t('رُوجع {0}', [formatTimestamp(r.reviewedAt)])}`}
                {r.couponCode && ` · ${t('كوبون {0}', [r.couponCode])}`}
              </p>
              {r.rejectionReason && <p className="text-xs text-rose-600 dark:text-rose-400">{t('سبب الرفض: {0}', [r.rejectionReason])}</p>}
              <div className="flex gap-1">
                {r.hasProof && (
                  <Button size="sm" variant="ghost" onClick={() => openProof(`/billing/requests/${r.id}/proof`).catch(fail(toast))}>
                    {t('عرض الإثبات')}
                  </Button>
                )}
                {r.status === 'pending' && (
                  <Button size="sm" variant="ghost" onClick={() => setConfirm(r)}>
                    {t('إلغاء طلب الدفع')}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={confirm !== null}
        title={t('إلغاء الطلب؟')}
        message={t('يُلغى الطلب {0} ولا يُراجع.', [confirm?.reference ?? ''])}
        confirmLabel={t('إلغاء طلب الدفع')}
        tone="danger"
        busy={cancel.isPending}
        onConfirm={() => confirm && cancel.mutateAsync(confirm.id).then(() => setConfirm(null), fail(toast))}
        onCancel={() => setConfirm(null)}
      />
    </Card>
  );
}
