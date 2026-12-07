/**
 * Subscription forms: offerings (yours, or the admin calendar's), applications,
 * payments, refunds, kept charges, allocation results, delivery / linking of
 * shares, reviews, and the rights actions (entitlement, eligibility, sale,
 * expiry, adjustment, trading terms). The shared schemas check the input
 * here; the server checks it again with the records (and decides).
 */
import {
  type AllocationRecord,
  type ApplicationDetail,
  ENTITLEMENT_ROUNDINGS,
  ENTITLEMENT_ROUNDING_LABELS,
  type EligibilityRow,
  FinanceDecimal,
  Money,
  OFFERING_PHASES,
  OFFERING_PHASE_LABELS,
  OFFERING_TYPES,
  OFFERING_TYPE_LABELS,
  type OfferingPhase,
  type OfferingTerms,
  PAYMENT_SOURCE_LABELS,
  type PaymentSource,
  REFUND_DESTINATION_LABELS,
  type RefundDestination,
  type RightsPositionView,
  allocationDeliverySchema,
  allocationFinalSchema,
  allocationResultSchema,
  applicationReviewSchema,
  applicationSchema,
  applicationUpdateSchema,
  catalogOfferingSchema,
  issuesToFieldErrors,
  offeringEntitlementSchema,
  offeringPhaseSchema,
  offeringSchema,
  quantityIssues,
  rightsAdjustmentSchema,
  rightsExpirySchema,
  rightsSaleSchema,
  rightsTermsSchema,
  subscriptionChargeSchema,
  subscriptionPaymentSchema,
  subscriptionRefundSchema,
  today,
} from '@pfm/shared';
import { formatMoney } from '../../../lib/money';
import { AlertTriangle } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import type { ZodType } from 'zod';
import { Button } from '../../../components/ui/Button';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../../components/ui/Field';
import { Modal } from '../../../components/ui/Modal';
import { useToast } from '../../../components/ui/Toast';
import { ApiError } from '../../../lib/api';
import { newRequestId } from '../../../lib/request-id';
import { Segmented } from '../../payday/forms';
import { useMasterList } from '../../settings/hooks';
import { optionLabel, selectableOptions, inCurrency } from '../../settings/options';
import { useInvestments, useOfferings, useRightsPositions, useSubscriptionMutations } from '../hooks';
import { dateText, q4 } from './ui';
import { t as tl } from '@pfm/shared';
import { isCardWallet } from '@pfm/shared';

// ---------------------------------------------------------------- plumbing

/** Validate with the shared schema, send, map the server's field errors back. */
function useSubmit<T>(schema: ZodType<T>, send: (data: T) => Promise<unknown>, done: string, onDone: () => void) {
  const toast = useToast();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (raw: unknown) => {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      setErrors(issuesToFieldErrors(parsed.error.issues));
      setError(parsed.error.issues[0]?.message ?? tl('بيانات غير صالحة'));
      return false;
    }
    setErrors({});
    setError('');
    setBusy(true);
    try {
      await send(parsed.data);
      toast.success(done);
      onDone();
      return true;
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(err.fields);
        setError(err.message);
      } else setError(tl('تعذر الحفظ'));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { errors, error, busy, submit, setError };
}

/** No client-side rules (the server checks everything). */
const anything = { safeParse: (v: unknown) => ({ success: true as const, data: v }) } as unknown as ZodType<unknown>;
const empty = (v: string) => (v.trim() === '' ? null : v.trim());
const tri = (v: '' | 'yes' | 'no') => (v === '' ? null : v === 'yes');
const fromTri = (v: boolean | null | undefined): '' | 'yes' | 'no' => (v === null || v === undefined ? '' : v ? 'yes' : 'no');

function FormModal({
  title,
  description,
  busy,
  error,
  onClose,
  onSubmit,
  submitLabel = tl('حفظ'),
  size = 'md',
  children,
}: {
  title: string;
  description?: string;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSubmit: () => void;
  submitLabel?: string;
  size?: 'sm' | 'md' | 'lg';
  children: ReactNode;
}) {
  return (
    <Modal
      open
      size={size}
      onClose={onClose}
      busy={busy}
      title={title}
      description={description}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {tl('إلغاء')}
          </Button>
          <Button loading={busy} onClick={onSubmit}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {children}
        {error && (
          <p role="alert" className="flex items-start gap-2 rounded-lg bg-rose-50 px-3 py-2 text-xs leading-5 text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-3 border-t border-slate-100 pt-4 first:border-0 first:pt-0 dark:border-slate-800">
      <legend className="sr-only">{title}</legend>
      <div>
        <p className="text-sm font-bold text-slate-800 dark:text-slate-100">{title}</p>
        {hint && <p className="text-xs leading-5 text-slate-500">{hint}</p>}
      </div>
      {children}
    </fieldset>
  );
}

/** Share quantities and prices of this form: left to right, grouped while typing. */
const Ltr = (props: Parameters<typeof TextField>[0]) => <TextField inputMode="decimal" dir="ltr" grouped {...props} />;

function TriSelect({ label, value, onChange, hint }: { label: string; value: '' | 'yes' | 'no'; onChange: (v: '' | 'yes' | 'no') => void; hint?: string }) {
  return (
    <SelectField label={label} value={value} onChange={(e) => onChange(e.target.value as '' | 'yes' | 'no')} hint={hint}>
      <option value="">{tl('غير محدد في الشروط')}</option>
      <option value="yes">{tl('نعم')}</option>
      <option value="no">{tl('لا')}</option>
    </SelectField>
  );
}

function WalletSelect({ value, onChange, error }: { value: string; onChange: (v: string) => void; error?: string }) {
  const wallets = useMasterList('wallets');
  return (
    <SelectField label={tl('المحفظة')} required value={value} onChange={(e) => onChange(e.target.value)} error={error}>
      <option value="">{tl('اختر المحفظة…')}</option>
      {selectableOptions(inCurrency(wallets.data))
        .filter((w) => !isCardWallet(w))
        .map((o) => (
          <option key={o.id} value={o.id}>
            {optionLabel(o)} — {formatMoney(o.balance.balance)}
          </option>
        ))}
    </SelectField>
  );
}

// ---------------------------------------------------------------- offerings

type OfferingForm = Record<
  | 'offeringType'
  | 'exchange'
  | 'companyName'
  | 'symbol'
  | 'announcementDate'
  | 'subscriptionStart'
  | 'subscriptionEnd'
  | 'recordDate'
  | 'exDate'
  | 'paymentDeadline'
  | 'expectedAllocationDate'
  | 'expectedListingDate'
  | 'offerPrice'
  | 'minQuantity'
  | 'maxQuantity'
  | 'quantityStep'
  | 'minAmount'
  | 'ratioNew'
  | 'ratioBase'
  | 'entitlementRounding'
  | 'rightsSymbol'
  | 'rightsTradingStart'
  | 'rightsTradingEnd'
  | 'prospectusUrl'
  | 'sourceName'
  | 'verifiedOn'
  | 'terms'
  | 'notes'
  | 'verification',
  string
> & { excessAllowed: '' | 'yes' | 'no'; rightsTradable: '' | 'yes' | 'no' };

const TEXT_KEYS = [
  'offeringType',
  'exchange',
  'companyName',
  'symbol',
  'announcementDate',
  'subscriptionStart',
  'subscriptionEnd',
  'recordDate',
  'exDate',
  'paymentDeadline',
  'expectedAllocationDate',
  'expectedListingDate',
  'offerPrice',
  'minQuantity',
  'maxQuantity',
  'quantityStep',
  'minAmount',
  'ratioNew',
  'ratioBase',
  'entitlementRounding',
  'rightsSymbol',
  'rightsTradingStart',
  'rightsTradingEnd',
  'prospectusUrl',
  'sourceName',
  'verifiedOn',
  'terms',
  'notes',
] as const;

function offeringForm(o?: Partial<OfferingTerms> & { verification?: string }): OfferingForm {
  const f = {} as OfferingForm;
  for (const k of TEXT_KEYS) {
    const v = o?.[k as keyof OfferingTerms];
    f[k] = v === null || v === undefined ? '' : typeof v === 'string' ? (['offerPrice', 'minQuantity', 'maxQuantity', 'quantityStep', 'ratioNew', 'ratioBase'].includes(k) ? q4(v) : v) : String(v);
  }
  f.offeringType ||= 'ipo';
  f.exchange ||= 'EGX';
  f.excessAllowed = fromTri(o?.excessAllowed);
  f.rightsTradable = fromTri(o?.rightsTradable);
  f.verification = o?.verification === 'user_verified' ? 'user_verified' : 'unverified';
  return f;
}

function offeringPayload(f: OfferingForm, admin: boolean) {
  const out: Record<string, unknown> = {};
  for (const k of TEXT_KEYS) out[k] = k === 'offeringType' || k === 'exchange' || k === 'companyName' ? f[k] : empty(f[k]);
  out.excessAllowed = tri(f.excessAllowed);
  out.rightsTradable = tri(f.rightsTradable);
  if (!admin) out.verification = f.verification;
  return out;
}

/**
 * An offering's terms: yours (when the official calendar doesn't have it —
 * "unverified" until you confirm it from the announcement) or, for admins,
 * the calendar's (source and verification date required).
 */
export function OfferingFormModal({
  editing,
  admin = false,
  exchanges = ['EGX'],
  send,
  onClose,
  onSaved,
}: {
  editing?: Partial<OfferingTerms> & { id: number; verification?: string };
  admin?: boolean;
  exchanges?: string[];
  /** Admin: the calendar endpoints (create / update). */
  send?: (body: unknown) => Promise<{ id: number }>;
  onClose: () => void;
  onSaved: (id: number) => void;
}) {
  const { createOffering, updateOffering } = useSubscriptionMutations();
  const [form, setForm] = useState(() => offeringForm(editing));
  const [requestId] = useState(newRequestId);
  const set = <K extends keyof OfferingForm>(k: K, v: OfferingForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const schema = (admin ? catalogOfferingSchema : offeringSchema) as ZodType<unknown>;
  let savedId = editing?.id ?? 0;
  const { errors, error, busy, submit } = useSubmit(
    schema,
    async (data) => {
      if (send) savedId = (await send(data)).id;
      else if (editing) await updateOffering.mutateAsync({ id: editing.id, body: data });
      else savedId = (await createOffering.mutateAsync({ ...(data as object), requestId })).offeringId;
    },
    editing ? tl('تم حفظ الطرح') : tl('تمت إضافة الطرح'),
    () => onSaved(savedId),
  );
  const rights = form.offeringType === 'rights';
  const field = (k: keyof OfferingForm, label: string, extra: Record<string, unknown> = {}) => (
    <TextField label={label} value={form[k] as string} onChange={(e) => set(k, e.target.value)} error={errors[k]} {...extra} />
  );
  const date = (k: keyof OfferingForm, label: string) => field(k, label, { type: 'date' });
  return (
    <FormModal
      size="lg"
      title={editing ? tl('تعديل الطرح') : admin ? tl('طرح جديد في التقويم الرسمي') : tl('تسجيل طرح')}
      description={
        admin
          ? tl('من الإعلان الرسمي للشركة أو البورصة فقط: الرابط أو اسم المصدر وتاريخ آخر تحقق مطلوبان. ما لا يذكره الإعلان اتركه فارغاً.')
          : tl('أدخل ما في الإعلان الرسمي فقط واترك المجهول فارغاً — لا نفترض مواعيد أو أسعاراً أو شروطاً. يظل الطرح «غير متحقق منه» حتى تؤكده.')
      }
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={() => submit(offeringPayload(form, admin))}
    >
      <Section title={tl('الشركة ونوع الطرح')}>
        <div className="grid gap-3 sm:grid-cols-2">
          {field('companyName', tl('اسم الشركة'), { required: true })}
          {field('symbol', tl('الرمز (إن خُصص)'), { dir: 'ltr', placeholder: tl('مثل TSTA') })}
          <SelectField label={tl('نوع الطرح')} required value={form.offeringType} onChange={(e) => set('offeringType', e.target.value)} error={errors.offeringType}>
            {OFFERING_TYPES.map((t) => (
              <option key={t} value={t}>
                {OFFERING_TYPE_LABELS[t]}
              </option>
            ))}
          </SelectField>
          <SelectField label={tl('البورصة')} required value={form.exchange} onChange={(e) => set('exchange', e.target.value)} error={errors.exchange}>
            {[...new Set([form.exchange, ...exchanges])].map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </SelectField>
        </div>
      </Section>
      <Section title={tl('المواعيد')} hint={tl('كما في الإعلان. فترة الاكتتاب تحدد إن كان الطرح قادماً أو مفتوحاً أو مغلقاً.')}>
        <div className="grid gap-3 sm:grid-cols-2">
          {date('announcementDate', tl('تاريخ الإعلان'))}
          {date('paymentDeadline', tl('آخر موعد للدفع'))}
          {date('subscriptionStart', tl('بداية الاكتتاب'))}
          {date('subscriptionEnd', tl('نهاية الاكتتاب'))}
          {(rights || form.exDate || form.recordDate) && (
            <>
              {date('exDate', tl('تاريخ الاستحقاق (Ex-date)'))}
              {date('recordDate', tl('تاريخ القيد (Record date)'))}
            </>
          )}
          {date('expectedAllocationDate', tl('موعد التخصيص المتوقع'))}
          {date('expectedListingDate', tl('موعد القيد / التداول المتوقع'))}
        </div>
      </Section>
      <Section title={tl('السعر والحدود')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Ltr label={tl('سعر الطرح للسهم (ج.م)')} value={form.offerPrice} onChange={(e) => set('offerPrice', e.target.value)} error={errors.offerPrice} />
          <MoneyField label={tl('الحد الأدنى لقيمة الاكتتاب')} value={form.minAmount} onChange={(e) => set('minAmount', e.target.value)} error={errors.minAmount} />
          <Ltr label={tl('الحد الأدنى للكمية (سهم)')} value={form.minQuantity} onChange={(e) => set('minQuantity', e.target.value)} error={errors.minQuantity} />
          <Ltr label={tl('الحد الأقصى للكمية (سهم)')} value={form.maxQuantity} onChange={(e) => set('maxQuantity', e.target.value)} error={errors.maxQuantity} />
          <Ltr label={tl('مضاعف الكمية (سهم)')} value={form.quantityStep} onChange={(e) => set('quantityStep', e.target.value)} error={errors.quantityStep} hint={tl('مثل 100: تُطلب الكمية من مضاعفاته.')} />
        </div>
      </Section>
      {rights && (
        <Section title={tl('شروط حقوق الاكتتاب')} hint={tl('النسبة ومعالجة الكسور والفائض والتداول كما في نشرة زيادة رأس المال. لا نفترض أن كل الحقوق قابلة للتداول.')}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Ltr label={tl('أسهم جديدة')} value={form.ratioNew} onChange={(e) => set('ratioNew', e.target.value)} error={errors.ratioNew} hint={tl('مثل 1 (سهم جديد…)')} />
            <Ltr label={tl('لكل أسهم مملوكة')} value={form.ratioBase} onChange={(e) => set('ratioBase', e.target.value)} error={errors.ratioBase} hint={tl('مثل 4 (…لكل 4 أسهم)')} />
            <SelectField label={tl('كسور الأسهم')} value={form.entitlementRounding} onChange={(e) => set('entitlementRounding', e.target.value)} error={errors.entitlementRounding}>
              <option value="">{tl('غير محددة في الشروط')}</option>
              {ENTITLEMENT_ROUNDINGS.map((r) => (
                <option key={r} value={r}>
                  {ENTITLEMENT_ROUNDING_LABELS[r]}
                </option>
              ))}
            </SelectField>
            <TriSelect label={tl('يسمح بأسهم إضافية (فائض)؟')} value={form.excessAllowed} onChange={(v) => set('excessAllowed', v)} />
            <TriSelect label={tl('الحقوق قابلة للتداول؟')} value={form.rightsTradable} onChange={(v) => set('rightsTradable', v)} />
            {field('rightsSymbol', tl('رمز تداول الحقوق'), { dir: 'ltr' })}
            {date('rightsTradingStart', tl('بداية تداول الحقوق'))}
            {date('rightsTradingEnd', tl('نهاية تداول الحقوق'))}
          </div>
        </Section>
      )}
      <Section title={tl('المصدر والتحقق')}>
        <div className="grid gap-3 sm:grid-cols-2">
          {field('prospectusUrl', tl('رابط الإعلان / نشرة الاكتتاب'), { dir: 'ltr', type: 'url', placeholder: 'https://', required: admin && !form.sourceName })}
          {field('sourceName', tl('اسم المصدر الرسمي'))}
          {field('verifiedOn', tl('تاريخ آخر تحقق'), { type: 'date', required: admin })}
          {!admin && (
            <SelectField label={tl('التحقق')} value={form.verification} onChange={(e) => set('verification', e.target.value)}>
              <option value="unverified">{tl('غير متحقق منه — إدخالي')}</option>
              <option value="user_verified">{tl('تحققت منه من الإعلان الرسمي')}</option>
            </SelectField>
          )}
        </div>
        <TextAreaField label={tl('الشروط المهمة')} rows={2} value={form.terms} onChange={(e) => set('terms', e.target.value)} error={errors.terms} />
        <TextAreaField label={tl('ملاحظات')} rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </Section>
    </FormModal>
  );
}

/** Phase after the subscription window: allocation announced, listed, or cancelled (with the reason). */
export function OfferingPhaseModal({ current, send, onClose }: { current: OfferingPhase; send: (body: { phase: OfferingPhase; reason: string | null }) => Promise<unknown>; onClose: () => void }) {
  const [phase, setPhase] = useState<OfferingPhase>(current);
  const [reason, setReason] = useState('');
  const { errors, error, busy, submit } = useSubmit(offeringPhaseSchema, send, tl('تم تحديث المرحلة'), onClose);
  return (
    <FormModal size="sm" title={tl('مرحلة الطرح')} description={tl('كما أُعلن رسمياً. «ملغى» يتطلب السبب.')} busy={busy} error={error} onClose={onClose} onSubmit={() => submit({ phase, reason })}>
      <SelectField label={tl('المرحلة')} value={phase} onChange={(e) => setPhase(e.target.value as OfferingPhase)}>
        {OFFERING_PHASES.map((p) => (
          <option key={p} value={p}>
            {OFFERING_PHASE_LABELS[p]}
          </option>
        ))}
      </SelectField>
      {phase === 'cancelled' && <TextField label={tl('سبب الإلغاء')} required value={reason} onChange={(e) => setReason(e.target.value)} error={errors.reason} />}
    </FormModal>
  );
}

// ---------------------------------------------------------------- applications

/**
 * Create or edit an application. A draft changes freely; once submitted the
 * quantity, price and date stay (fees, reference, link and notes may change).
 * Nothing is sent to a broker, and no money moves.
 */
export function ApplicationFormModal({ offeringId, editing, onClose, onSaved }: { offeringId?: number; editing?: ApplicationDetail; onClose: () => void; onSaved: (id: number) => void }) {
  const { createApplication, updateApplication } = useSubscriptionMutations();
  const offerings = useOfferings();
  const overview = useInvestments();
  const rights = useRightsPositions();
  const [requestId] = useState(newRequestId);
  const a = editing?.application;
  const [form, setForm] = useState({
    offeringId: String(a?.offeringId ?? offeringId ?? ''),
    portfolioId: String(a?.portfolioId ?? ''),
    applicationDate: a?.applicationDate ?? today(),
    requestedQuantity: a ? q4(a.requestedQuantity) : '',
    rightsActionId: String(a?.rightsActionId ?? ''),
    rightsQuantity: a?.rightsQuantity ? q4(a.rightsQuantity) : '',
    subscriptionPrice: a ? q4(a.subscriptionPrice) : '',
    expectedFees: a && a.expectedFees !== '0.00' ? a.expectedFees : '',
    referenceNumber: a?.referenceNumber ?? '',
    documentUrl: a?.documentUrl ?? '',
    notes: a?.notes ?? '',
    historical: a?.historical ?? false,
    verification: a?.verification ?? 'unverified',
  });
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const locked = Boolean(a && a.status !== 'draft');
  const followed = (offerings.data ?? []).filter((o) => o.offeringId !== null && (o.state !== 'cancelled' || String(o.offeringId) === form.offeringId));
  const offering = followed.find((o) => String(o.offeringId) === form.offeringId) ?? (editing ? { ...editing.offering, offeringId: editing.offering.id } : undefined);
  const portfolios = (overview.data?.portfolios ?? []).filter((p) => p.portfolio.status === 'active' || String(p.portfolio.id) === form.portfolioId);
  const rightsChoices = (rights.data ?? []).filter((r) => r.action.offeringId === Number(form.offeringId) && String(r.action.portfolioId) === form.portfolioId && r.action.status !== 'cancelled');
  const price = form.subscriptionPrice.trim() || offering?.offerPrice || '';
  const qtyOk = /^\d+(\.\d{1,4})?$/.test(form.requestedQuantity.trim()) && Number(form.requestedQuantity) > 0;
  const priceOk = /^\d+(\.\d{1,4})?$/.test(price) && Number(price) > 0;
  const amount = qtyOk && priceOk ? Money.fromDecimal(new FinanceDecimal(form.requestedQuantity.trim()).times(price)).toString() : null;
  const limits = offering && qtyOk && priceOk ? quantityIssues(offering, form.requestedQuantity.trim(), price) : [];
  const payload = () => ({
    ...(editing ? {} : { offeringId: Number(form.offeringId) || undefined, portfolioId: Number(form.portfolioId) || undefined, historical: form.historical, requestId }),
    applicationDate: form.applicationDate,
    requestedQuantity: form.requestedQuantity,
    rightsActionId: form.rightsActionId ? Number(form.rightsActionId) : null,
    rightsQuantity: empty(form.rightsQuantity),
    subscriptionPrice: empty(form.subscriptionPrice),
    expectedFees: form.expectedFees,
    referenceNumber: form.referenceNumber,
    documentUrl: form.documentUrl,
    notes: form.notes,
    verification: form.verification,
  });
  let savedId = a?.id ?? 0;
  const { errors, error, busy, submit } = useSubmit(
    (editing ? applicationUpdateSchema : applicationSchema) as ZodType<unknown>,
    async (data) => {
      if (editing) await updateApplication.mutateAsync({ id: editing.application.id, body: data });
      else savedId = (await createApplication.mutateAsync(data)).applicationId;
    },
    editing ? tl('تم حفظ الطلب') : tl('تم تسجيل الطلب كمسودة'),
    () => onSaved(savedId),
  );
  return (
    <FormModal
      size="lg"
      title={editing ? tl('تعديل طلب الاكتتاب') : tl('طلب اكتتاب جديد')}
      description={tl('سجل لمتابعة طلبك فقط — لا يرسل التطبيق أي طلب لشركة السمسرة أو البورصة، ولا يُخصم أي مبلغ قبل أن تسجل الدفع بنفسك.')}
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={() => submit(payload())}
      submitLabel={editing ? tl('حفظ') : tl('حفظ كمسودة')}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField label={tl('الطرح')} required disabled={Boolean(editing)} value={form.offeringId} onChange={(e) => (set('offeringId', e.target.value), set('rightsActionId', ''))} error={errors.offeringId}>
          <option value="">{tl('اختر الطرح…')}</option>
          {followed.map((o) => (
            <option key={o.key} value={o.offeringId!}>
              {o.companyName}
              {o.symbol ? ` (${o.symbol})` : ''} — {OFFERING_TYPE_LABELS[o.offeringType]}
            </option>
          ))}
        </SelectField>
        <SelectField label={tl('المحفظة الاستثمارية')} required disabled={Boolean(editing)} value={form.portfolioId} onChange={(e) => (set('portfolioId', e.target.value), set('rightsActionId', ''))} error={errors.portfolioId}>
          <option value="">{tl('اختر المحفظة…')}</option>
          {portfolios.map((p) => (
            <option key={p.portfolio.id} value={p.portfolio.id}>
              {p.portfolio.name}
            </option>
          ))}
        </SelectField>
        <TextField label={tl('تاريخ تقديم الطلب')} type="date" required disabled={locked} value={form.applicationDate} onChange={(e) => set('applicationDate', e.target.value)} error={errors.applicationDate} />
        <Ltr label={tl('الكمية المطلوبة (سهم)')} required disabled={locked} value={form.requestedQuantity} onChange={(e) => set('requestedQuantity', e.target.value)} error={errors.requestedQuantity ?? limits[0]?.message} />
        <Ltr
          label={tl('سعر الاكتتاب للسهم')}
          disabled={locked}
          value={form.subscriptionPrice}
          placeholder={offering?.offerPrice ? q4(offering.offerPrice) : ''}
          onChange={(e) => set('subscriptionPrice', e.target.value)}
          error={errors.subscriptionPrice}
          hint={offering?.offerPrice ? tl('فارغ = سعر الطرح') : tl('سعر الطرح غير محدد في الشروط: أدخله')}
        />
        <MoneyField label={tl('الرسوم المتوقعة')} value={form.expectedFees} onChange={(e) => set('expectedFees', e.target.value)} error={errors.expectedFees} hint={tl('تقدير للتمويل المطلوب فقط؛ الرسوم الفعلية تُسجَّل مع النتيجة.')} />
      </div>
      {offering?.offeringType === 'rights' && (
        <div className="grid gap-3 rounded-xl bg-slate-50 p-3 sm:grid-cols-2 dark:bg-slate-800/40">
          <SelectField label={tl('حق الاكتتاب')} disabled={locked} value={form.rightsActionId} onChange={(e) => set('rightsActionId', e.target.value)} error={errors.rightsActionId} hint={rightsChoices.length ? undefined : tl('سجّل أحقيتك من صفحة الطرح أولاً')}>
            <option value="">{tl('بدون حقوق (سجل سابق فقط)')}</option>
            {rightsChoices.map((r) => (
              <option key={r.action.id} value={r.action.id}>
                {tl('{0} — متبقٍ {1}', [r.action.assetName, r.position.remaining])}
              </option>
            ))}
          </SelectField>
          <Ltr label={tl('منها بالحقوق (سهم)')} disabled={locked} value={form.rightsQuantity} onChange={(e) => set('rightsQuantity', e.target.value)} error={errors.rightsQuantity} hint={offering.excessAllowed ? tl('الباقي أسهم إضافية (فائض)') : tl('الشروط لا تذكر الفائض: الكمية = الحقوق')} />
        </div>
      )}
      <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-slate-800/40 dark:text-slate-300">
        {tl('قيمة الطلب:')}{' '}<b className="num">{amount ? formatMoney(amount) : '—'}</b>
        {amount && form.expectedFees ? tl(' + رسوم متوقعة {0}', [form.expectedFees]) : ''}{' '}{tl('— تمويل مطلوب، لا يُخصم من أي رصيد.')}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label={tl('رقم الطلب / المرجع (إن وُجد)')} value={form.referenceNumber} onChange={(e) => set('referenceNumber', e.target.value)} error={errors.referenceNumber} />
        <TextField label={tl('رابط مستند الطلب')} dir="ltr" type="url" placeholder="https://" value={form.documentUrl} onChange={(e) => set('documentUrl', e.target.value)} error={errors.documentUrl} />
        <SelectField label={tl('التحقق')} value={form.verification} onChange={(e) => set('verification', e.target.value as 'unverified' | 'user_verified')}>
          <option value="unverified">{tl('غير متحقق منه')}</option>
          <option value="user_verified">{tl('تحققت منه من إيصال / كشف رسمي')}</option>
        </SelectField>
      </div>
      {!editing && (
        <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
          <input type="checkbox" className="mt-1 size-4 accent-brand-600" checked={form.historical} onChange={(e) => set('historical', e.target.checked)} />
          <span>
            {tl('طلب سابق (سجل تاريخي)')}
            <span className="block text-xs text-slate-500">{tl('لاكتتاب تم قبل البدء في استخدام هذا القسم: بتواريخه الفعلية، دون التقيد بفترة الطرح الحالية. إن كانت أسهمه مسجلة بالفعل كعملية شراء فاربطها بدلاً من إضافتها مرة أخرى.')}</span>
          </span>
        </label>
      )}
      <TextAreaField label={tl('ملاحظات')} rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
    </FormModal>
  );
}

/** Submitted at the broker / bank (as the user confirms; nothing is sent). */
export function SubmitModal({ d, onClose }: { d: ApplicationDetail; onClose: () => void }) {
  const { applicationStep } = useSubscriptionMutations();
  const [ref, setRef] = useState(d.application.referenceNumber ?? '');
  const { error, busy, submit } = useSubmit(
    anything,
    (body) => applicationStep.mutateAsync({ id: d.application.id, step: 'submit', body }),
    tl('تم تسجيل تقديم الطلب'),
    onClose,
  );
  return (
    <FormModal
      size="sm"
      title={tl('تأكيد تقديم الطلب')}
      description={tl('سجّل هذا فقط بعد أن قدّمت الطلب فعلاً لدى شركة السمسرة أو البنك (بتاريخ {0}).{1}', [dateText(d.application.applicationDate), d.application.rightsQuantity ? tl(' تُحتسب {0} حق كمستخدمة من الآن.', [q4(d.application.rightsQuantity)]) : ''])}
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={() => submit({ referenceNumber: ref || null })}
      submitLabel={tl('قدّمته')}
    >
      <TextField label={tl('رقم الطلب / المرجع (إن وُجد)')} value={ref} onChange={(e) => setRef(e.target.value)} />
    </FormModal>
  );
}

export function PaymentModal({ d, onClose }: { d: ApplicationDetail; onClose: () => void }) {
  const { applicationStep } = useSubscriptionMutations();
  const [requestId] = useState(newRequestId);
  const [form, setForm] = useState({ date: today(), amount: Money.of(d.financials.outstanding).isPositive() ? d.financials.outstanding : '', reference: '', source: 'portfolio_cash' as PaymentSource, walletId: '', notes: '' });
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const { errors, error, busy, submit } = useSubmit(subscriptionPaymentSchema, (body) => applicationStep.mutateAsync({ id: d.application.id, step: 'payments', body }), tl('تم تسجيل الدفع'), onClose);
  const sources = (['portfolio_cash', 'wallet', 'new_capital'] as PaymentSource[]).map((v) => ({ value: v, label: PAYMENT_SOURCE_LABELS[v].split(' (')[0]! }));
  return (
    <FormModal
      title={tl('تسجيل دفع الاكتتاب')}
      description={tl('سجّله عند تأكيد الدفع فقط. يُحجز المبلغ للطلب (لا يُعد استثماراً ولا يدخل في القيمة السوقية) حتى التخصيص والاسترداد.')}
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={() => submit({ ...form, walletId: form.source === 'wallet' && form.walletId ? Number(form.walletId) : null, requestId })}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label={tl('تاريخ الدفع')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        <MoneyField label={tl('المبلغ المدفوع')} required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} hint={tl('المتبقي من التمويل المطلوب {0}', [formatMoney(d.financials.outstanding)])} />
        <TextField label={tl('مرجع البنك / السمسار')} value={form.reference} onChange={(e) => set('reference', e.target.value)} error={errors.reference} hint={tl('يمنع تسجيل نفس الدفعة مرتين.')} />
      </div>
      <Segmented label={tl('مصدر المبلغ')} value={form.source} options={sources} onChange={(v) => set('source', v)} />
      <p className="text-xs text-slate-500">
        {tl('{0}. نقدية المحفظة الآن {1}.', [PAYMENT_SOURCE_LABELS[form.source], formatMoney(d.portfolio.cash)])}
      </p>
      {form.source === 'wallet' && <WalletSelect value={form.walletId} onChange={(v) => set('walletId', v)} error={errors.walletId} />}
      <TextField label={tl('ملاحظة')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
    </FormModal>
  );
}

export function RefundModal({ d, onClose }: { d: ApplicationDetail; onClose: () => void }) {
  const { applicationStep } = useSubscriptionMutations();
  const [requestId] = useState(newRequestId);
  const [form, setForm] = useState({ date: today(), amount: d.financials.expectedRefund && Money.of(d.financials.expectedRefund).isPositive() ? d.financials.expectedRefund : '', reference: '', destination: 'portfolio_cash' as RefundDestination, walletId: '', notes: '' });
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const { errors, error, busy, submit } = useSubmit(subscriptionRefundSchema, (body) => applicationStep.mutateAsync({ id: d.application.id, step: 'refunds', body }), tl('تم تسجيل الاسترداد'), onClose);
  return (
    <FormModal
      title={tl('تسجيل استرداد مستلم')}
      description={tl('سجّله بعد استلام المبلغ فعلاً. المستحق حسب سجلاتك {0} (المحجوز ناقص تكلفة الأسهم غير المستلمة) — إن استلمت أقل فسجّل الفرق كرسوم محتجزة.', [formatMoney(d.financials.expectedRefund ?? '0')])}
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={() => submit({ ...form, walletId: form.destination === 'wallet' && form.walletId ? Number(form.walletId) : null, requestId })}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label={tl('تاريخ الاستلام')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        <MoneyField label={tl('المبلغ المستلم')} required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} />
        <TextField label={tl('مرجع البنك / السمسار')} value={form.reference} onChange={(e) => set('reference', e.target.value)} error={errors.reference} />
      </div>
      <Segmented
        label={tl('وجهة المبلغ')}
        value={form.destination}
        options={(['portfolio_cash', 'wallet'] as RefundDestination[]).map((v) => ({ value: v, label: REFUND_DESTINATION_LABELS[v].split(' (')[0]! }))}
        onChange={(v) => set('destination', v)}
      />

      {form.destination === 'wallet' && <WalletSelect value={form.walletId} onChange={(v) => set('walletId', v)} error={errors.walletId} />}
      <TextField label={tl('ملاحظة')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
    </FormModal>
  );
}

export function ChargeModal({ d, onClose }: { d: ApplicationDetail; onClose: () => void }) {
  const { applicationStep } = useSubscriptionMutations();
  const [requestId] = useState(newRequestId);
  const [form, setForm] = useState({ date: today(), amount: '', reason: '' });
  const { errors, error, busy, submit } = useSubmit(subscriptionChargeSchema, (body) => applicationStep.mutateAsync({ id: d.application.id, step: 'charges', body }), tl('تم تسجيل الرسوم المحتجزة'), onClose);
  return (
    <FormModal
      size="sm"
      title={tl('رسوم احتُجزت ولم تُرد')}
      description={tl('ما خصمته الجهة من المبلغ المدفوع ولن يُرد (مصاريف، عمولة…). يُسجَّل كتكلفة من المبلغ المحجوز — وليس من النقدية.')}
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={() => submit({ ...form, requestId })}
    >
      <TextField label={tl('التاريخ')} type="date" required value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} error={errors.date} />
      <MoneyField label={tl('المبلغ')} required value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} error={errors.amount} />
      <TextField label={tl('السبب كما في الكشف')} required value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} error={errors.reason} />
    </FormModal>
  );
}

export function AllocationModal({ d, onClose }: { d: ApplicationDetail; onClose: () => void }) {
  const { applicationStep } = useSubscriptionMutations();
  const [requestId] = useState(newRequestId);
  const left = new FinanceDecimal(d.application.requestedQuantity).minus(d.financials.allocatedQuantity);
  const [form, setForm] = useState({ resultDate: today(), quantity: '', unitPrice: '', fees: '', taxes: '', reference: d.application.allocationReference ?? '', expectedDeliveryDate: '' });
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const { errors, error, busy, submit } = useSubmit(allocationResultSchema, (body) => applicationStep.mutateAsync({ id: d.application.id, step: 'allocations', body }), tl('تم تسجيل نتيجة التخصيص'), onClose);
  return (
    <FormModal
      title={tl('نتيجة التخصيص')}
      description={tl('الكمية المخصصة لك والسعر والرسوم كما في الإشعار الرسمي (المطلوب {0}، المتبقي حتى الآن {1}). لا تُضاف أسهم إلى المحفظة قبل تسجيل استلامها.', [q4(d.application.requestedQuantity), q4(left.toFixed(4))])}
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={() => submit({ ...form, unitPrice: empty(form.unitPrice), requestId })}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label={tl('تاريخ النتيجة')} type="date" required value={form.resultDate} onChange={(e) => set('resultDate', e.target.value)} error={errors.resultDate} />
        <Ltr label={tl('الكمية المخصصة (سهم)')} required value={form.quantity} onChange={(e) => set('quantity', e.target.value)} error={errors.quantity} />
        <Ltr label={tl('السعر المحتسب للسهم')} value={form.unitPrice} placeholder={q4(d.application.subscriptionPrice)} onChange={(e) => set('unitPrice', e.target.value)} error={errors.unitPrice} hint={tl('فارغ = سعر الاكتتاب')} />
        <MoneyField label={tl('الرسوم الفعلية')} value={form.fees} onChange={(e) => set('fees', e.target.value)} error={errors.fees} hint={tl('تُضاف إلى تكلفة الأسهم')} />
        <MoneyField label={tl('الضرائب الفعلية')} value={form.taxes} onChange={(e) => set('taxes', e.target.value)} error={errors.taxes} />
        <TextField label={tl('موعد الإيداع المتوقع')} type="date" value={form.expectedDeliveryDate} onChange={(e) => set('expectedDeliveryDate', e.target.value)} error={errors.expectedDeliveryDate} />
      </div>
      <TextField label={tl('مرجع / رابط إعلان النتيجة')} value={form.reference} onChange={(e) => set('reference', e.target.value)} error={errors.reference} />
    </FormModal>
  );
}

export function FinalModal({ d, onClose }: { d: ApplicationDetail; onClose: () => void }) {
  const { applicationStep } = useSubscriptionMutations();
  const [form, setForm] = useState({ date: today(), reference: d.application.allocationReference ?? '' });
  const { errors, error, busy, submit } = useSubmit(allocationFinalSchema, (body) => applicationStep.mutateAsync({ id: d.application.id, step: 'allocation-final', body }), tl('تم تسجيل النتيجة كنهائية'), onClose);
  const zero = new FinanceDecimal(d.financials.allocatedQuantity).isZero();
  return (
    <FormModal
      size="sm"
      title={tl('النتيجة النهائية للتخصيص')}
      description={
        zero
          ? tl('لم تُسجَّل أي كمية مخصصة: ستُسجَّل النتيجة «لا تخصيص» ويصبح كل المبلغ المحجوز مستحق الاسترداد.')
          : tl('المخصص {0} من {1} سهم. بعد ذلك يُحسب غير المخصص والاسترداد المستحق.', [d.financials.allocatedQuantity, q4(d.application.requestedQuantity)])
      }
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={() => submit(form)}
      submitLabel={tl('تأكيد النتيجة')}
    >
      <TextField label={tl('تاريخ إعلان النتيجة النهائية')} type="date" required value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} error={errors.date} />
      <TextField label={tl('مرجع / رابط الإعلان الرسمي')} value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} error={errors.reference} />
    </FormModal>
  );
}

/** The allocated shares arrived in your account: added to the portfolio once (from the held money). */
export function DeliverModal({ d, allocation, onClose }: { d: ApplicationDetail; allocation: AllocationRecord; onClose: () => void }) {
  const { allocationStep } = useSubscriptionMutations();
  const [requestId] = useState(newRequestId);
  const match = d.assets.find((x) => x.id === d.application.assetId) ?? d.assets.find((x) => d.offering.symbol && x.symbol === d.offering.symbol);
  const [form, setForm] = useState({ deliveredOn: allocation.expectedDeliveryDate && allocation.expectedDeliveryDate <= today() ? allocation.expectedDeliveryDate : today(), assetId: match ? String(match.id) : '', newAssetName: d.offering.companyName, newAssetSymbol: d.offering.symbol ?? '', confirmNotDuplicate: false });
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const { errors, error, busy, submit } = useSubmit(allocationDeliverySchema, (body) => allocationStep.mutateAsync({ id: allocation.id, step: 'deliver', body }), tl('أُضيفت الأسهم المستلمة إلى المحفظة'), onClose);
  // The server answers a likely duplicate with this field: ask before adding shares that may already be recorded.
  const duplicate = Boolean(errors.confirmNotDuplicate) || form.confirmNotDuplicate;
  const send = () => submit({ ...form, assetId: form.assetId ? Number(form.assetId) : null, newAssetName: form.assetId ? null : form.newAssetName, newAssetSymbol: form.assetId ? null : form.newAssetSymbol, requestId });
  return (
    <FormModal
      title={tl('استلام الأسهم المخصصة')}
      description={tl('تُضاف {0} سهم بتكلفة {1} (السعر × الكمية + الرسوم والضرائب الفعلية)، مدفوعة من المبلغ المحجوز للطلب — مرة واحدة فقط.', [q4(allocation.quantity), formatMoney(allocation.cost)])}
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={send}
      submitLabel={tl('إضافة إلى المحفظة')}
    >
      <TextField label={tl('تاريخ الإيداع في حسابك')} type="date" required value={form.deliveredOn} onChange={(e) => set('deliveredOn', e.target.value)} error={errors.deliveredOn} />
      <SelectField label={tl('السهم في المحفظة')} value={form.assetId} onChange={(e) => set('assetId', e.target.value)} error={errors.assetId}>
        <option value="">{tl('سهم جديد في المحفظة')}</option>
        {d.assets.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
            {x.symbol ? ` (${x.symbol})` : ''}
          </option>
        ))}
      </SelectField>
      {!form.assetId && (
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label={tl('اسم السهم')} required value={form.newAssetName} onChange={(e) => set('newAssetName', e.target.value)} error={errors.newAssetName} />
          <TextField label={tl('الرمز')} dir="ltr" value={form.newAssetSymbol} onChange={(e) => set('newAssetSymbol', e.target.value)} error={errors.newAssetSymbol} />
        </div>
      )}
      {duplicate && (
        <label className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
          <input type="checkbox" className="mt-1 size-4 accent-brand-600" checked={form.confirmNotDuplicate} onChange={(e) => set('confirmNotDuplicate', e.target.checked)} />
          <span>
            {tl('راجعت عمليات الشراء المسجلة، وهذه أسهم أخرى غير المسجلة')}
            <span className="block text-xs">{tl('إن كانت مسجلة بالفعل فاستخدم «ربط بعملية مسجلة» بدلاً من الإضافة حتى لا تتكرر الأسهم.')}</span>
          </span>
        </label>
      )}
    </FormModal>
  );
}

/** History: link a purchase already in your records as this allocation's delivery (no new shares, no new cash). */
export function LinkModal({ d, allocation, onClose }: { d: ApplicationDetail; allocation: AllocationRecord; onClose: () => void }) {
  const { allocationStep } = useSubscriptionMutations();
  const usable = d.candidates.filter((c) => !c.linked && new FinanceDecimal(c.quantity).eq(allocation.quantity));
  const [tx, setTx] = useState(usable[0] ? String(usable[0].transactionId) : '');
  const { error, busy, submit } = useSubmit(
    anything,
    (body) => allocationStep.mutateAsync({ id: allocation.id, step: 'link', body }),
    tl('تم ربط عملية الشراء المسجلة'),
    onClose,
  );
  return (
    <FormModal
      size="md"
      title={tl('ربط بعملية شراء مسجلة')}
      description={tl('لأسهم هذا الاكتتاب المسجلة من قبل كعملية شراء: يُربط بها التخصيص دون إضافة أسهم أو نقدية. متاح فقط لطلب لم يُسجَّل له دفع هنا.')}
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={() => submit({ transactionId: Number(tx) })}
      submitLabel={tl('ربط')}
    >
      {usable.length === 0 ? (
        <p className="text-sm text-slate-500">{tl('لا توجد عملية شراء غير مرتبطة بنفس الكمية ({0} سهم) في محفظة الطلب منذ تاريخ الطلب.', [q4(allocation.quantity)])}</p>
      ) : (
        <SelectField label={tl('عملية الشراء')} value={tx} onChange={(e) => setTx(e.target.value)}>
          {usable.map((c) => (
            <option key={c.transactionId} value={c.transactionId}>
              {dateText(c.tradeDate)} — {c.assetName}: {q4(c.quantity)} × {q4(c.unitPrice)} = {formatMoney(c.netAmount)}
            </option>
          ))}
        </SelectField>
      )}
    </FormModal>
  );
}

export function ReasonModal({ title, description, label = tl('السبب'), submitLabel = tl('تأكيد'), onClose, onSubmit }: { title: string; description?: string; label?: string; submitLabel?: string; onClose: () => void; onSubmit: (reason: string) => Promise<unknown> }) {
  const [reason, setReason] = useState('');
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    if (!reason.trim()) return setError(tl('اكتب السبب'));
    setBusy(true);
    try {
      await onSubmit(reason.trim());
      toast.success(tl('تم'));
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : tl('تعذر التنفيذ'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <FormModal size="sm" title={title} description={description} busy={busy} error={error} onClose={onClose} onSubmit={go} submitLabel={submitLabel}>
      <TextField label={label} required value={reason} onChange={(e) => (setReason(e.target.value), setError(''))} />
    </FormModal>
  );
}

export function ReviewModal({ d, onClose }: { d: ApplicationDetail; onClose: () => void }) {
  const { applicationStep } = useSubscriptionMutations();
  const [review, setReview] = useState(d.application.outcomeReview ?? '');
  const { errors, error, busy, submit } = useSubmit(applicationReviewSchema, (body) => applicationStep.mutateAsync({ id: d.application.id, step: 'review', body }), tl('تم حفظ المراجعة'), onClose);
  return (
    <FormModal title={tl('مراجعة نتيجة الاكتتاب')} description={tl('ماذا حدث (التخصيص، التكلفة، الاسترداد) وماذا ستفعل في المرة القادمة. 20 حرفاً على الأقل.')} busy={busy} error={error} onClose={onClose} onSubmit={() => submit({ review })}>
      <TextAreaField label={tl('المراجعة')} rows={5} required value={review} onChange={(e) => setReview(e.target.value)} error={errors.review} hint={tl('{0} حرفاً', [review.trim().length])} />
    </FormModal>
  );
}

// ---------------------------------------------------------------- rights

/** Record your entitlement from a rights offering: theoretical (your records at the entitlement date) or confirmed (your broker's statement). */
export function EntitlementModal({ offeringId, row, onClose }: { offeringId: number; row: EligibilityRow; onClose: () => void }) {
  const { recordEntitlement } = useSubscriptionMutations();
  const [requestId] = useState(newRequestId);
  const canTheory = row.status === 'theoretical' && row.result !== null;
  const [mode, setMode] = useState<'theoretical' | 'confirmed'>(canTheory ? 'theoretical' : 'confirmed');
  const [qty, setQty] = useState(canTheory ? row.result!.held : '');
  const { errors, error, busy, submit } = useSubmit(offeringEntitlementSchema, (body) => recordEntitlement.mutateAsync({ offeringId, body }), tl('تم تسجيل حق الاكتتاب'), onClose);
  return (
    <FormModal
      title={tl('أحقيتك في «{0}»', [row.assetName])}
      description={row.entitlementDate ? tl('الأسهم المستحقة هي رصيدك في نهاية {0} — وليس رصيدك الحالي.', [dateText(row.entitlementDate)]) : tl('تاريخ الاستحقاق غير محدد في الشروط.')}
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={() => submit({ assetId: row.assetId, eligibleQuantity: mode === 'theoretical' ? row.result?.held : qty, eligibility: mode, requestId })}
      submitLabel={tl('تسجيل الحق')}
    >
      <Segmented
        label={tl('مصدر عدد الأسهم المستحقة')}
        value={mode}
        options={[
          ...(canTheory ? [{ value: 'theoretical' as const, label: tl('من سجلاتي (نظري)') }] : []),
          { value: 'confirmed' as const, label: tl('من كشف السمسار (مؤكد)') },
        ]}
        onChange={(v) => (setMode(v), v === 'theoretical' && setQty(row.result?.held ?? ''))}
      />
      {mode === 'theoretical' ? (
        <p className="text-sm text-slate-700 dark:text-slate-200">
          {tl('رصيدك المسجل:')}{' '}<b className="num">{q4(row.result?.held)}</b>{' '}{tl('سهم ← حق في')}{' '}<b className="num">{q4(row.result?.entitled)}</b>{' '}{tl('سهم.')}
        </p>
      ) : (
        <Ltr label={tl('عدد الأسهم المستحقة كما في الكشف')} required value={qty} onChange={(e) => setQty(e.target.value)} error={errors.eligibleQuantity} hint={tl('لا يزيد عن رصيدك المسجل في تاريخ الاستحقاق.')} />
      )}
    </FormModal>
  );
}

export function EligibilityModal({ v, onClose }: { v: RightsPositionView; onClose: () => void }) {
  const { rightsStep } = useSubscriptionMutations();
  const [qty, setQty] = useState(q4(v.action.eligibleQuantity));
  const toast = useToast();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await rightsStep.mutateAsync({ id: v.action.id, step: 'eligibility', body: { eligibleQuantity: qty } });
      toast.success(tl('تم تأكيد الأحقية'));
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : tl('تعذر الحفظ'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <FormModal size="sm" title={tl('تأكيد الأحقية من كشف السمسار')} description={tl('عدد الأسهم المستحقة كما في كشف حسابك أو إشعار الشركة. لا يزيد عن رصيدك المسجل في تاريخ الاستحقاق ولا يقل عما استُخدم.')} busy={busy} error={error} onClose={onClose} onSubmit={go}>
      <Ltr label={tl('الأسهم المستحقة')} required value={qty} onChange={(e) => setQty(e.target.value)} />
    </FormModal>
  );
}

export function SellRightsModal({ v, onClose }: { v: RightsPositionView; onClose: () => void }) {
  const { rightsStep } = useSubscriptionMutations();
  const [requestId] = useState(newRequestId);
  const [form, setForm] = useState({ date: today(), quantity: v.position.remaining, unitPrice: '', fees: '', taxes: '', reference: '' });
  const set = <K extends keyof typeof form>(k: K, val: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: val }));
  const { errors, error, busy, submit } = useSubmit(rightsSaleSchema, (body) => rightsStep.mutateAsync({ id: v.action.id, step: 'sell', body }), tl('تم تسجيل بيع الحقوق'), onClose);
  return (
    <FormModal
      title={tl('بيع حقوق اكتتاب')}
      description={tl('المتبقي {0} حق{1}. الحقوق الممنوحة لا تكلفة لها: صافي البيع ربح محقق، ويضاف إلى نقدية المحفظة.', [v.position.remaining, v.action.rightsTradingEnd ? tl(' — التداول حتى {0}', [dateText(v.action.rightsTradingEnd)]) : ''])}
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={() => submit({ ...form, requestId })}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label={tl('تاريخ البيع')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        <Ltr label={tl('عدد الحقوق')} required value={form.quantity} onChange={(e) => set('quantity', e.target.value)} error={errors.quantity} />
        <Ltr label={tl('سعر بيع الحق')} required value={form.unitPrice} onChange={(e) => set('unitPrice', e.target.value)} error={errors.unitPrice} />
        <MoneyField label={tl('رسوم')} value={form.fees} onChange={(e) => set('fees', e.target.value)} error={errors.fees} />
        <MoneyField label={tl('ضرائب')} value={form.taxes} onChange={(e) => set('taxes', e.target.value)} error={errors.taxes} />
        <TextField label={tl('مرجع العملية')} value={form.reference} onChange={(e) => set('reference', e.target.value)} error={errors.reference} />
      </div>
    </FormModal>
  );
}

export function ExpireRightsModal({ v, onClose }: { v: RightsPositionView; onClose: () => void }) {
  const { rightsStep } = useSubscriptionMutations();
  const [requestId] = useState(newRequestId);
  const [date, setDate] = useState(today());
  const { errors, error, busy, submit } = useSubmit(rightsExpirySchema, (body) => rightsStep.mutateAsync({ id: v.action.id, step: 'expire', body }), tl('سُجلت الحقوق المتبقية منتهية'), onClose);
  return (
    <FormModal size="sm" title={tl('انتهاء الحقوق دون استخدام')} description={tl('تُسجَّل {0} حق متبقية كمنتهية (مرة واحدة، بعد نهاية فترة الاكتتاب والتداول). لا أثر نقدي.', [v.position.remaining])} busy={busy} error={error} onClose={onClose} onSubmit={() => submit({ date, requestId })}>
      <TextField label={tl('تاريخ الانتهاء')} type="date" required value={date} onChange={(e) => setDate(e.target.value)} error={errors.date} />
    </FormModal>
  );
}

export function AdjustRightsModal({ v, onClose }: { v: RightsPositionView; onClose: () => void }) {
  const { rightsStep } = useSubscriptionMutations();
  const [requestId] = useState(newRequestId);
  const [form, setForm] = useState({ date: today(), quantity: '', reason: '' });
  const { errors, error, busy, submit } = useSubmit(rightsAdjustmentSchema, (body) => rightsStep.mutateAsync({ id: v.action.id, step: 'adjust', body }), tl('تم تسجيل التعديل'), onClose);
  return (
    <FormModal size="sm" title={tl('تعديل رسمي للحقوق')} description={tl('زيادة (+) أو خفض (−) بموجب تصحيح رسمي من الشركة أو مصر للمقاصة، مع السبب. لا يقل الرصيد عما استُخدم.')} busy={busy} error={error} onClose={onClose} onSubmit={() => submit({ ...form, requestId })}>
      <TextField label={tl('التاريخ')} type="date" required value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} error={errors.date} />
      <Ltr label={tl('التعديل (+ / −)')} required value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} error={errors.quantity} />
      <TextField label={tl('السبب')} required value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} error={errors.reason} />
    </FormModal>
  );
}

export function RightsTermsModal({ v, onClose }: { v: RightsPositionView; onClose: () => void }) {
  const { rightsTerms } = useSubscriptionMutations();
  const [form, setForm] = useState({ rightsTradable: fromTri(v.action.rightsTradable), rightsSymbol: v.action.rightsSymbol ?? '', rightsTradingStart: v.action.rightsTradingStart ?? '', rightsTradingEnd: v.action.rightsTradingEnd ?? '' });
  const { errors, error, busy, submit } = useSubmit(rightsTermsSchema, (body) => rightsTerms.mutateAsync({ id: v.action.id, body }), tl('تم حفظ شروط التداول'), onClose);
  return (
    <FormModal size="sm" title={tl('شروط تداول الحقوق')} description={tl('كما في الإعلان. بدونها لا نفترض أن الحقوق قابلة للتداول أو مدة تداولها.')} busy={busy} error={error} onClose={onClose} onSubmit={() => submit({ ...form, rightsTradable: tri(form.rightsTradable) })}>
      <TriSelect label={tl('قابلة للتداول؟')} value={form.rightsTradable} onChange={(x) => setForm({ ...form, rightsTradable: x })} />
      <TextField label={tl('رمز الحق')} dir="ltr" value={form.rightsSymbol} onChange={(e) => setForm({ ...form, rightsSymbol: e.target.value })} error={errors.rightsSymbol} />
      <TextField label={tl('بداية التداول')} type="date" value={form.rightsTradingStart} onChange={(e) => setForm({ ...form, rightsTradingStart: e.target.value })} error={errors.rightsTradingStart} />
      <TextField label={tl('نهاية التداول')} type="date" value={form.rightsTradingEnd} onChange={(e) => setForm({ ...form, rightsTradingEnd: e.target.value })} error={errors.rightsTradingEnd} />
    </FormModal>
  );
}
