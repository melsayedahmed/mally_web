import { newRequestId } from '../../lib/request-id';
import {
  CERTIFICATE_RATE_TYPES,
  CERTIFICATE_RATE_TYPE_HINTS,
  CERTIFICATE_RATE_TYPE_LABELS,
  CERTIFICATE_RECEIPT_METHOD_LABELS,
  type CertificateReceiptMethod,
  type CertificateListItem,
  type CertificatePlanTerms,
  type CertificateRateType,
  type CertificateReturnItem,
  PAYOUT_FREQUENCIES,
  PAYOUT_FREQUENCY_LABELS,
  type PayoutFrequency,
  certificateCreateSchema,
  certificateFigures,
  certificateRateChangeCreateSchema,
  certificateReturnLabel,
  certificateReturnSchedule,
  certificateRedeemSchema,
  certificateReturnReceiveSchema,
  certificateUpdateSchema,
  decliningRateChanges,
  floatingRate,
  today,
} from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import { type FormEvent, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { ExactAmountText } from '../../components/ui/Card';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { formatDate, formatDecimal, trimDecimal } from '../../lib/format';
import { Segmented } from '../payday/forms';
import { useMasterList } from '../settings/hooks';
import { optionLabel, selectableOptions, inCurrency } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { useCertificateMutations } from './hooks';
import { t as tl } from '@pfm/shared';

const footer = (formId: string, busy: boolean, onClose: () => void, label = tl('حفظ')) => (
  <>
    <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
      {tl('إلغاء')}
    </Button>
    <Button type="submit" form={formId} loading={busy}>
      {label}
    </Button>
  </>
);

function WalletSelect({ label, value, onChange, error, keepId, allowNone }: { label: string; value: string; onChange: (v: string) => void; error?: string; keepId?: number; allowNone?: string }) {
  const wallets = useMasterList('wallets');
  return (
    <SelectField label={label} value={value} onChange={(e) => onChange(e.target.value)} error={error}>
      <option value="">{allowNone ?? tl('اختر المحفظة…')}</option>
      {selectableOptions(inCurrency(wallets.data), keepId).map((o) => (
        <option key={o.id} value={o.id}>
          {optionLabel(o)}
        </option>
      ))}
    </SelectField>
  );
}

/** How often a payout comes, by months between payouts. */
const EVERY: Record<number, string> = { 1: tl('كل شهر'), 3: tl('كل 3 أشهر'), 6: tl('كل 6 أشهر'), 12: tl('كل سنة') };

/** A percent input (LTR digits). */
function RateField(props: { label: string; value: string; onChange: (v: string) => void; error?: string; hint?: string; placeholder?: string; required?: boolean; disabled?: boolean }) {
  const { onChange, ...rest } = props;
  return <TextField dir="ltr" inputMode="decimal" {...rest} onChange={(e) => onChange(e.target.value)} />;
}

const blank = (v: string) => (v.trim() === '' ? undefined : v);

/** Years 2 … N of a declining certificate, resized to the duration. */
function laterYears(rates: string[], durationYears: number): string[] {
  const n = Number.isInteger(durationYears) && durationYears > 1 && durationYears <= 30 ? durationYears - 1 : 0;
  return Array.from({ length: n }, (_, i) => rates[i] ?? '');
}

export function CertificateFormModal({ certificate, onClose }: { certificate?: CertificateListItem; onClose: () => void }) {
  const { create, update } = useCertificateMutations();
  const { form, set, errors, submit } = useEntityForm({
    certificateNumber: certificate?.certificateNumber ?? '',
    bankName: certificate?.bankName ?? '',
    principal: certificate?.principal ?? '',
    rateType: (certificate?.rateType ?? 'fixed') as CertificateRateType,
    annualRatePercent: certificate ? trimDecimal(certificate.annualRatePercent) : '',
    referenceRatePercent: certificate?.referenceRatePercent ? trimDecimal(certificate.referenceRatePercent) : '',
    rateMarginPercent: certificate?.rateMarginPercent ? trimDecimal(certificate.rateMarginPercent) : '',
    decliningRates: certificate?.rateType === 'declining' ? certificate.rateChanges.map((c) => trimDecimal(c.ratePercent)) : ([] as string[]),
    maturityDate: certificate?.maturityDate ?? '',
    durationYears: String(certificate?.durationYears ?? 3),
    payoutFrequency: (certificate?.payoutFrequency ?? 'quarterly') as PayoutFrequency,
    walletId: certificate?.walletId ? String(certificate.walletId) : '',
    returnWalletId: certificate?.returnWalletId ? String(certificate.returnWalletId) : '',
    maturityWalletId: certificate?.maturityWalletId ? String(certificate.maturityWalletId) : '',
    sameDestination: certificate ? certificate.maturityWalletId === certificate.returnWalletId : true,
    destinationEffectiveDate: today(),
    notes: certificate?.notes ?? '',
  });
  const busy = create.isPending || update.isPending;
  const years = Number(form.durationYears);
  // Editing: a new interest wallet applies to returns due from the chosen date.
  const destinationMoved = !!certificate && String(certificate.returnWalletId ?? '') !== form.returnWalletId;
  const later = laterYears(form.decliningRates, years);
  const floating = form.rateType === 'floating';
  const declining = form.rateType === 'declining';
  // Only the rates the chosen type uses are sent.
  const prepare = (f: typeof form) => ({
    ...f,
    annualRatePercent: floating ? undefined : blank(f.annualRatePercent),
    referenceRatePercent: floating ? blank(f.referenceRatePercent) : undefined,
    rateMarginPercent: floating ? blank(f.rateMarginPercent) : undefined,
    decliningRates: declining ? later : undefined,
    durationYears: f.durationYears.trim() === '' ? undefined : Number(f.durationYears),
    walletId: f.walletId ? Number(f.walletId) : null,
    returnWalletId: f.returnWalletId ? Number(f.returnWalletId) : null,
    maturityWalletId: (f.sameDestination ? f.returnWalletId : f.maturityWalletId) ? Number(f.sameDestination ? f.returnWalletId : f.maturityWalletId) : null,
    sameDestination: undefined,
    destinationEffectiveDate: certificate && destinationMoved ? f.destinationEffectiveDate : undefined,
  });
  // One id per opened form: a resubmitted (retried) save is recorded once (SEC-05).
  const [requestId] = useState(newRequestId);
  const onSubmit = certificate
    ? submit(certificateUpdateSchema, (data) => update.mutateAsync({ id: certificate.id, patch: data }), tl('تم حفظ الشهادة'), onClose, prepare)
    : submit(certificateCreateSchema, (data) => create.mutateAsync({ ...data, requestId }), tl('تمت إضافة الشهادة'), onClose, prepare);

  const termsLocked = !!certificate && certificate.receivedCount > 0;
  let preview: ReturnType<typeof certificateFigures> | null = null;
  let firstPayout: string | null = null;
  let rateError: string | null = null;
  try {
    const rate = floating ? (form.referenceRatePercent && form.rateMarginPercent ? floatingRate(form.referenceRatePercent, form.rateMarginPercent) : '') : form.annualRatePercent;
    if (form.principal && rate && form.maturityDate) {
      // Recorded changes of a variable/floating certificate stay as they are while editing it.
      const recorded = certificate && certificate.rateType === form.rateType && !declining ? certificate.rateChanges : [];
      const terms: CertificatePlanTerms = {
        principal: form.principal,
        annualRatePercent: rate,
        maturityDate: form.maturityDate,
        durationYears: years,
        payoutFrequency: form.payoutFrequency,
        rateType: form.rateType,
        rateChanges: declining
          ? later.every((r) => r.trim())
            ? decliningRateChanges(form.maturityDate, years, later)
            : []
          : recorded.map((c) => ({ effectiveDate: c.effectiveDate, ratePercent: floating && c.referenceRatePercent ? floatingRate(c.referenceRatePercent, form.rateMarginPercent) : c.ratePercent })),
      };
      if (!declining || terms.rateChanges!.length) {
        preview = certificateFigures(terms);
        firstPayout = certificateReturnSchedule(terms)[0]?.dueDate ?? null;
      }
    }
  } catch (err) {
    preview = null;
    // Rate rules (declining order, floating sum) are shown as they are typed.
    if (err instanceof Error && (declining || floating)) rateError = err.message;
  }

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={certificate ? tl('تعديل الشهادة') : tl('شهادة جديدة')}
      description={tl('عائد كل صرفة = الأصل × العائد السنوي × عدد أشهر الصرفة ÷ 12. تاريخ الإصدار = تاريخ الاستحقاق − المدة.')}
      footer={footer('certificate-form', busy, onClose)}
    >
      <form id="certificate-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label={tl('رقم الشهادة')} required maxLength={60} value={form.certificateNumber} onChange={(e) => set('certificateNumber', e.target.value)} error={errors.certificateNumber} />
          <TextField label={tl('البنك')} maxLength={80} value={form.bankName} onChange={(e) => set('bankName', e.target.value)} error={errors.bankName} />
        </div>
        <MoneyField label={tl('الأصل')} required value={form.principal} onChange={(e) => set('principal', e.target.value)} error={errors.principal} />
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label={tl('تاريخ الاستحقاق')} type="date" required value={form.maturityDate} onChange={(e) => set('maturityDate', e.target.value)} error={errors.maturityDate} />
          <TextField
            label={tl('المدة (سنوات)')}
            type="number"
            min={1}
            max={30}
            required
            value={form.durationYears}
            onChange={(e) => set('durationYears', e.target.value)}
            error={errors.durationYears}
          />
        </div>
        <SelectField
          label={tl('نوع العائد')}
          required
          value={form.rateType}
          onChange={(e) => set('rateType', e.target.value as CertificateRateType)}
          error={errors.rateType}
          disabled={termsLocked}
          hint={termsLocked ? tl('لا يتغير بعد استلام عوائد من الشهادة') : CERTIFICATE_RATE_TYPE_HINTS[form.rateType]}
        >
          {CERTIFICATE_RATE_TYPES.map((t) => (
            <option key={t} value={t}>
              {CERTIFICATE_RATE_TYPE_LABELS[t]}
            </option>
          ))}
        </SelectField>
        {floating ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <RateField
              label={tl('السعر المرجعي عند الإصدار (%)')}
              required
              placeholder="22"
              value={form.referenceRatePercent}
              onChange={(v) => set('referenceRatePercent', v)}
              error={errors.referenceRatePercent}
              hint={tl('مثل سعر الإيداع لليلة واحدة لدى البنك المركزي')}
            />
            <RateField
              label={tl('الهامش (%)')}
              required
              placeholder="1.5"
              value={form.rateMarginPercent}
              onChange={(v) => set('rateMarginPercent', v)}
              error={errors.rateMarginPercent ?? rateError ?? undefined}
              hint={
                form.referenceRatePercent && form.rateMarginPercent && !rateError
                  ? tl('العائد = {0}%', [formatDecimal(floatingRate(form.referenceRatePercent, form.rateMarginPercent))])
                  : tl('يُضاف للسعر المرجعي، ويمكن أن يكون سالباً')
              }
            />
          </div>
        ) : (
          <RateField
            label={declining ? tl('عائد السنة الأولى (%)') : form.rateType === 'variable' ? tl('العائد السنوي عند الإصدار (%)') : tl('العائد السنوي (%)')}
            required
            placeholder="27"
            value={form.annualRatePercent}
            onChange={(v) => set('annualRatePercent', v)}
            error={errors.annualRatePercent}
            hint={form.rateType === 'variable' ? tl('تُسجل التغييرات لاحقاً من تفاصيل الشهادة') : undefined}
          />
        )}
        {declining && (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">{tl('عائد السنوات التالية (%)')}</legend>
            {later.length === 0 ? (
              <p className="text-xs text-amber-600">{tl('العائد المتناقص لشهادة مدتها سنتان على الأقل.')}</p>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {later.map((r, i) => (
                  <RateField
                    key={i}
                    label={tl('السنة {0}', [i + 2])}
                    required
                    value={r}
                    onChange={(v) => set('decliningRates', later.map((x, j) => (j === i ? v : x)))}
                    error={errors[`decliningRates.${i}`]}
                  />
                ))}
              </div>
            )}
            {(errors.decliningRates || rateError) && <p className="text-xs text-rose-600">{errors.decliningRates || rateError}</p>}
          </fieldset>
        )}
        <SelectField
          label={tl('دورية صرف العائد')}
          required
          value={form.payoutFrequency}
          onChange={(e) => set('payoutFrequency', e.target.value as PayoutFrequency)}
          error={errors.payoutFrequency}
          disabled={termsLocked}
          hint={termsLocked ? tl('لا تتغير بعد استلام عوائد من الشهادة') : tl('كما في عقد الشهادة: شهري، ربع سنوي، نصف سنوي، سنوي، أو مرة واحدة في نهاية المدة')}
        >
          {PAYOUT_FREQUENCIES.map((f) => (
            <option key={f} value={f}>
              {PAYOUT_FREQUENCY_LABELS[f]}
            </option>
          ))}
        </SelectField>
        {preview && (
          <div className="flex flex-col gap-2 rounded-xl bg-slate-50 p-3 text-xs dark:bg-slate-800/50">
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div>
              <dt className="text-slate-500">{tl('تاريخ الإصدار')}</dt>
              <dd className="text-sm font-semibold">{formatDate(preview.issueDate)}</dd>
            </div>
            {[
              { l: certificateReturnLabel(preview.payoutFrequency) + (form.rateType === 'fixed' ? '' : tl(' (أول صرفة)')), v: preview.periodicReturn },
              { l: tl('إجمالي العائد'), v: preview.totalReturn },
              { l: tl('الإجمالي عند الاستحقاق'), v: preview.totalReceived },
            ].map((x) => (
              <div key={x.l}>
                <dt className="text-slate-500">{x.l}</dt>
                <dd>
                  <ExactAmountText value={x.v} className="text-sm font-semibold" />
                </dd>
              </div>
            ))}
          </dl>
            <p className="leading-5 text-slate-600 dark:text-slate-400">
              {preview.payoutsCount === 1 ? (
                <>{tl('يُصرف العائد مرة واحدة مع الأصل في {0}.', [formatDate(form.maturityDate)])}</>
              ) : (
                <>
                  <span className="num">{preview.payoutsCount}</span>{' '}{tl('صرفة، {0}، أولها {1} وآخرها مع الاستحقاق.', [EVERY[preview.payoutMonths], firstPayout ? formatDate(firstPayout) : '—'])}
                </>
              )}
              {declining && (
                <>
                  {tl('{0}متوسط العائد على المدة', [' '])}{' '}<span className="num">{formatDecimal(preview.averageRatePercent)}%</span>.
                </>
              )}
              {(form.rateType === 'variable' || floating) && <>{' '}{tl('الإجمالي محسوب على آخر نسبة معروفة، ويُعاد حسابه مع كل تغيير.')}</>}
            </p>
          </div>
        )}
        <WalletSelect
          label={tl('دفع الأصل من محفظة (اختياري)')}
          allowNone={tl('بدون — لا يؤثر على أي رصيد')}
          value={form.walletId}
          onChange={(v) => set('walletId', v)}
          error={errors.walletId}
          keepId={certificate?.walletId ?? undefined}
        />
        <fieldset className="flex flex-col gap-3 rounded-xl border border-slate-200 p-3 sm:p-4 dark:border-slate-700">
          <legend className="px-1 text-sm font-semibold text-slate-800 dark:text-slate-100">{tl('استلام المدفوعات')}</legend>
          <WalletSelect
            label={tl('محفظة استلام العائد')}
            allowNone={tl('تُختار عند كل استلام')}
            value={form.returnWalletId}
            onChange={(v) => set('returnWalletId', v)}
            error={errors.returnWalletId}
            keepId={certificate?.returnWalletId ?? undefined}
          />
          {destinationMoved && (
            <TextField
              label={tl('تسري المحفظة الجديدة من تاريخ')}
              type="date"
              required
              value={form.destinationEffectiveDate}
              onChange={(e) => set('destinationEffectiveDate', e.target.value)}
              error={errors.destinationEffectiveDate}
              hint={tl('العوائد غير المستلمة المستحقة من هذا التاريخ تنتقل للمحفظة الجديدة؛ الأقدم منها والمستلمة تبقى كما هي، ولا تُنقل أي أموال سابقة.')}
            />
          )}
          <label className="flex items-center gap-2 text-[13px] text-slate-700 dark:text-slate-300">
            <input type="checkbox" className="size-4 accent-brand-600" checked={form.sameDestination} onChange={(e) => set('sameDestination', e.target.checked)} />
            {tl('استلام الأصل عند الاستحقاق في نفس المحفظة')}
          </label>
          {!form.sameDestination && (
            <WalletSelect
              label={tl('محفظة استلام الأصل عند الاستحقاق')}
              allowNone={tl('تُختار عند الاسترداد')}
              value={form.maturityWalletId}
              onChange={(v) => set('maturityWalletId', v)}
              error={errors.maturityWalletId}
              keepId={certificate?.maturityWalletId ?? undefined}
            />
          )}
          <p className="text-[11px] leading-5 text-slate-500">{tl('لا يُضاف أي مبلغ للمحفظة إلا بعد تأكيد الاستلام. الأصل يعود كأصل وليس دخلاً.')}</p>
        </fieldset>
        <TextAreaField label={tl('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

/** Record a rate change of a variable (new rate) or floating (new reference rate) certificate. */
export function RateChangeModal({ certificate, onClose }: { certificate: CertificateListItem; onClose: () => void }) {
  const { addRateChange } = useCertificateMutations();
  const floating = certificate.rateType === 'floating';
  const { form, set, errors, submit } = useEntityForm({ effectiveDate: today(), rate: '', notes: '' });
  const onSubmit = submit(
    certificateRateChangeCreateSchema,
    (data) => addRateChange.mutateAsync({ id: certificate.id, body: data }),
    tl('تم تسجيل النسبة الجديدة وإعادة حساب العوائد القادمة'),
    onClose,
    (f) => ({ effectiveDate: f.effectiveDate, notes: f.notes, [floating ? 'referenceRatePercent' : 'ratePercent']: blank(f.rate) }),
  );
  let applied: string | null = null;
  try {
    if (floating && form.rate) applied = floatingRate(form.rate, certificate.rateMarginPercent!);
  } catch {
    applied = null;
  }
  return (
    <Modal
      open
      onClose={onClose}
      busy={addRateChange.isPending}
      size="sm"
      title={tl('تغيير نسبة العائد — شهادة {0}', [certificate.certificateNumber])}
      description={tl('تُطبق النسبة من أول شهر عائد يبدأ في تاريخ السريان أو بعده، ويُعاد حساب العوائد التي لم تُستلم فقط.')}
      footer={footer('rate-change-form', addRateChange.isPending, onClose, tl('تسجيل'))}
    >
      <form id="rate-change-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label={tl('تاريخ السريان')}
            type="date"
            required
            min={certificate.issueDate}
            max={certificate.maturityDate}
            value={form.effectiveDate}
            onChange={(e) => set('effectiveDate', e.target.value)}
            error={errors.effectiveDate}
          />
          <RateField
            label={floating ? tl('السعر المرجعي الجديد (%)') : tl('النسبة الجديدة (%)')}
            required
            value={form.rate}
            onChange={(v) => set('rate', v)}
            error={errors.ratePercent ?? errors.referenceRatePercent}
            hint={floating ? (applied ? tl('العائد = {0}% (الهامش {1}%)', [formatDecimal(applied), formatDecimal(certificate.rateMarginPercent!)]) : tl('يُضاف الهامش {0}%', [formatDecimal(certificate.rateMarginPercent!)])) : undefined}
          />
        </div>
        <TextAreaField label={tl('ملاحظات')} maxLength={200} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

const RECEIPT_HINTS: Record<CertificateReceiptMethod, string> = {
  wallet: tl('سيتم تسجيل العائد كمستلم وإضافة قيمته إلى المحفظة التي تختارها.'),
  no_wallet: tl('سيتم تسجيل العائد كمستلم دون إضافة أي مبلغ إلى المحافظ المسجلة في التطبيق.'),
};

/**
 * Record a scheduled return as received, choosing how for this return only:
 * into a wallet (income under "عائد شهادات") or without affecting any wallet.
 * Two steps: the details, then a summary to confirm.
 */
export function ReceiveReturnModal({
  certificate,
  ret,
  exceptionalAfter,
  onClose,
}: {
  certificate: { id: number; certificateNumber: string; walletId: number | null; returnWalletId: number | null };
  ret: Pick<CertificateReturnItem, 'id' | 'sequence' | 'dueDate' | 'amount' | 'destinationWalletId'>;
  /** The redemption date, when this return falls after an early redemption (not expected): an exceptional receipt. */
  exceptionalAfter?: string;
  onClose: () => void;
}) {
  const { receive } = useCertificateMutations();
  const wallets = useMasterList('wallets');
  const destination = ret.destinationWalletId ?? certificate.returnWalletId ?? certificate.walletId;
  const [confirming, setConfirming] = useState(false);
  const { form, set, errors, submit } = useEntityForm({
    receiptMethod: 'wallet' as CertificateReceiptMethod,
    receivedDate: today(),
    walletId: destination ? String(destination) : '',
    actualAmount: ret.amount,
    notes: '',
  });
  const prepare = (f: typeof form) => ({
    receiptMethod: f.receiptMethod,
    receivedDate: f.receivedDate,
    // Only a wallet receipt names a wallet, and it must be chosen (never a silent default).
    walletId: f.receiptMethod === 'wallet' ? (f.walletId ? Number(f.walletId) : 0) : undefined,
    actualAmount: f.actualAmount,
    notes: f.notes,
  });
  const save = submit(
    certificateReturnReceiveSchema,
    (data) => receive.mutateAsync({ id: certificate.id, returnId: ret.id, body: data }),
    form.receiptMethod === 'wallet' ? tl('تم استلام العائد وإضافته إلى المحفظة') : tl('تم تسجيل استلام العائد بدون التأثير على المحفظة'),
    onClose,
    prepare,
  );
  const onSubmit = (e: FormEvent) => {
    // Step 1 checks the details (errors shown by the shared submit), step 2 records the receipt.
    if (!confirming && certificateReturnReceiveSchema.safeParse(prepare(form)).success) {
      e.preventDefault();
      setConfirming(true);
      return;
    }
    void save(e);
  };
  const walletName = wallets.data?.find((w) => String(w.id) === form.walletId)?.name;
  const toWallet = form.receiptMethod === 'wallet';
  return (
    <Modal
      open
      onClose={onClose}
      busy={receive.isPending}
      size="sm"
      title={
        exceptionalAfter
          ? tl('تسجيل استلام استثنائي — العائد {0} — شهادة {1}', [ret.sequence, certificate.certificateNumber])
          : tl('استلام العائد {0} — شهادة {1}', [ret.sequence, certificate.certificateNumber])
      }
      description={tl('المتوقع {0} بتاريخ {1}.', [formatMoney(ret.amount), formatDate(ret.dueDate)])}
      footer={
        confirming ? (
          <>
            <Button variant="secondary" onClick={() => setConfirming(false)} disabled={receive.isPending}>
              {tl('رجوع')}
            </Button>
            <Button type="submit" form="receive-form" loading={receive.isPending}>
              {tl('تأكيد الاستلام')}
            </Button>
          </>
        ) : (
          footer('receive-form', receive.isPending, onClose, tl('متابعة'))
        )
      }
    >
      <form id="receive-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {exceptionalAfter && (
          <p role="note" className="rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-800 ring-1 ring-inset ring-amber-200/70 dark:bg-amber-500/10 dark:text-amber-200 dark:ring-amber-500/20">
            {tl('استُرد أصل الشهادة في {0}، قبل موعد هذا العائد، فلا يُتوقع صرفه. سجّل استلامه فقط إن دفعه البنك فعلاً؛ يُسجَّل كأي عائد مستلم.', [formatDate(exceptionalAfter)])}
          </p>
        )}
        {confirming ? (
          <div className="flex flex-col gap-3 rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-700" role="status" aria-label={tl('مراجعة الاستلام')}>
            <p className="font-semibold text-slate-800 dark:text-slate-100">{tl('راجع قبل التأكيد')}</p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
              <dt className="text-slate-500">{tl('المبلغ المستلم')}</dt>
              <dd className="font-semibold">{formatMoney(form.actualAmount)}</dd>
              <dt className="text-slate-500">{tl('تاريخ الاستلام')}</dt>
              <dd>{formatDate(form.receivedDate)}</dd>
              <dt className="text-slate-500">{tl('طريقة الاستلام')}</dt>
              <dd>{CERTIFICATE_RECEIPT_METHOD_LABELS[form.receiptMethod]}</dd>
              {toWallet && (
                <>
                  <dt className="text-slate-500">{tl('المحفظة')}</dt>
                  <dd>{walletName ?? '—'}</dd>
                </>
              )}
            </dl>
            <p className="text-xs leading-5 text-slate-500">
              {toWallet
                ? tl('يُضاف {0} إلى «{1}» مرة واحدة ويُسجل دخلاً تحت «عائد شهادات».', [formatMoney(form.actualAmount), walletName ?? tl('المحفظة')])
                : tl('لن يُضاف أي مبلغ إلى أي محفظة ولن يُسجل دخل في التطبيق؛ يُسجل العائد كمستلم فقط.')}{tl('{0}أصل الشهادة لا يتغير.', [' '])}
            </p>
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
              <Segmented
                label={tl('طريقة الاستلام')}
                value={form.receiptMethod}
                onChange={(v) => set('receiptMethod', v)}
                options={[
                  { value: 'wallet', label: CERTIFICATE_RECEIPT_METHOD_LABELS.wallet },
                  { value: 'no_wallet', label: CERTIFICATE_RECEIPT_METHOD_LABELS.no_wallet },
                ]}
                className="[&>button]:whitespace-normal [&>button]:py-1.5"
              />
              <p className="text-xs leading-5 text-slate-500">{RECEIPT_HINTS[form.receiptMethod]}</p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <MoneyField label={tl('المبلغ الفعلي')} required value={form.actualAmount} onChange={(e) => set('actualAmount', e.target.value)} error={errors.actualAmount} />
              <TextField label={tl('تاريخ الاستلام')} type="date" required value={form.receivedDate} onChange={(e) => set('receivedDate', e.target.value)} error={errors.receivedDate} />
            </div>
            {toWallet && <WalletSelect label={tl('المحفظة المستلم فيها')} value={form.walletId} onChange={(v) => set('walletId', v)} error={errors.walletId} keepId={destination ?? undefined} />}
            <TextAreaField label={tl('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
          </>
        )}
      </form>
    </Modal>
  );
}

/**
 * Maturity payout ("تسجيل استلام أصل الشهادة"): the principal back into a
 * wallet (not income), optionally with the final return (if still expected)
 * and other proceeds — recorded together.
 */
export function RedeemModal({ certificate, onClose }: { certificate: CertificateListItem & { returns?: CertificateReturnItem[] }; onClose: () => void }) {
  const { redeem } = useCertificateMutations();
  const last = certificate.returns?.at(-1);
  const finalPending = last?.status === 'expected';
  const finalWallet = last?.destinationWalletId ?? certificate.returnWalletId ?? certificate.walletId;
  const { form, set, errors, submit } = useEntityForm({
    date: certificate.maturityDate,
    walletId: String(certificate.maturityWalletId ?? certificate.walletId ?? ''),
    withFinal: finalPending,
    finalWalletId: finalWallet ? String(finalWallet) : '',
    finalAmount: last?.amount ?? '',
    otherProceeds: '',
  });
  const onSubmit = submit(
    certificateRedeemSchema,
    (data) => redeem.mutateAsync({ id: certificate.id, body: data }),
    tl('تم تسجيل استلام أصل الشهادة'),
    onClose,
    (f) => ({
      date: f.date,
      walletId: f.walletId ? Number(f.walletId) : undefined,
      finalReturn: finalPending && f.withFinal ? { walletId: f.finalWalletId ? Number(f.finalWalletId) : undefined, actualAmount: f.finalAmount || undefined } : undefined,
      otherProceeds: f.otherProceeds.trim() || undefined,
    }),
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={redeem.isPending}
      size="sm"
      title={tl('تسجيل استلام أصل الشهادة {0}', [certificate.certificateNumber])}
      description={tl('يعود الأصل ({0}) إلى المحفظة كأصل — لا يُحتسب دخلاً.', [formatMoney(certificate.principal)])}
      footer={footer('redeem-form', redeem.isPending, onClose, tl('تسجيل الاستلام'))}
    >
      <form id="redeem-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <TextField label={tl('تاريخ الاستلام')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        <WalletSelect label={tl('محفظة استلام الأصل')} value={form.walletId} onChange={(v) => set('walletId', v)} error={errors.walletId} keepId={certificate.maturityWalletId ?? undefined} />
        {finalPending && last && (
          <div className="flex flex-col gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <label className="flex items-start gap-2 text-[13px] text-slate-700 dark:text-slate-300">
              <input type="checkbox" className="mt-1 size-4 accent-brand-600" checked={form.withFinal} onChange={(e) => set('withFinal', e.target.checked)} />
              <span>
                {tl('استلام العائد الأخير ({0}) أيضاً', [last.sequence])}
                <span className="block text-xs text-slate-500">{tl('المتوقع {0} — يُسجل دخلاً مرة واحدة فقط.', [formatMoney(last.amount)])}</span>
              </span>
            </label>
            {form.withFinal && (
              <div className="grid gap-3 sm:grid-cols-2">
                <MoneyField label={tl('المبلغ الفعلي للعائد')} value={form.finalAmount} onChange={(e) => set('finalAmount', e.target.value)} error={errors['finalReturn.actualAmount']} />
                <WalletSelect label={tl('محفظة العائد')} value={form.finalWalletId} onChange={(v) => set('finalWalletId', v)} error={errors['finalReturn.walletId'] ?? errors.finalReturn} keepId={finalWallet ?? undefined} />
              </div>
            )}
          </div>
        )}
        {last && !finalPending && <p className="text-xs text-slate-500">{tl('العائد الأخير مسجل كمستلم بالفعل، فلا يُضاف مرة أخرى.')}</p>}
        <MoneyField label={tl('متحصلات أخرى (اختياري)')} value={form.otherProceeds} onChange={(e) => set('otherProceeds', e.target.value)} error={errors.otherProceeds} hint={tl('مثل مكافأة الاستحقاق — تُسجل دخلاً تحت «عائد شهادات» في محفظة الأصل')} />
      </form>
    </Modal>
  );
}
