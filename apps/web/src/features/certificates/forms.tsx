import {
  type CertificateListItem,
  type CertificateReturnItem,
  PAYOUT_FREQUENCIES,
  PAYOUT_FREQUENCY_LABELS,
  type PayoutFrequency,
  certificateCreateSchema,
  certificateFigures,
  certificateReturnLabel,
  certificateReturnSchedule,
  certificateRedeemSchema,
  certificateReturnReceiveSchema,
  certificateUpdateSchema,
  formatMoney,
  today,
} from '@pfm/shared';
import { Button } from '../../components/ui/Button';
import { ExactAmountText } from '../../components/ui/Card';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { formatDate, trimDecimal } from '../../lib/format';
import { useMasterList } from '../settings/hooks';
import { optionLabel, selectableOptions } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { useCertificateMutations } from './hooks';

const footer = (formId: string, busy: boolean, onClose: () => void, label = 'حفظ') => (
  <>
    <Button variant="secondary" onClick={onClose} disabled={busy}>
      إلغاء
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
      <option value="">{allowNone ?? 'اختر المحفظة…'}</option>
      {selectableOptions(wallets.data, keepId).map((o) => (
        <option key={o.id} value={o.id}>
          {optionLabel(o)}
        </option>
      ))}
    </SelectField>
  );
}

/** How often a payout comes, by months between payouts. */
const EVERY: Record<number, string> = { 1: 'كل شهر', 3: 'كل 3 أشهر', 6: 'كل 6 أشهر', 12: 'كل سنة' };

export function CertificateFormModal({ certificate, onClose }: { certificate?: CertificateListItem; onClose: () => void }) {
  const { create, update } = useCertificateMutations();
  const { form, set, errors, submit } = useEntityForm({
    certificateNumber: certificate?.certificateNumber ?? '',
    bankName: certificate?.bankName ?? '',
    principal: certificate?.principal ?? '',
    annualRatePercent: certificate ? trimDecimal(certificate.annualRatePercent) : '',
    maturityDate: certificate?.maturityDate ?? '',
    durationYears: String(certificate?.durationYears ?? 3),
    payoutFrequency: (certificate?.payoutFrequency ?? 'quarterly') as PayoutFrequency,
    walletId: certificate?.walletId ? String(certificate.walletId) : '',
    notes: certificate?.notes ?? '',
  });
  const busy = create.isPending || update.isPending;
  const prepare = (f: typeof form) => ({
    ...f,
    durationYears: f.durationYears.trim() === '' ? undefined : Number(f.durationYears),
    walletId: f.walletId ? Number(f.walletId) : null,
  });
  const onSubmit = certificate
    ? submit(certificateUpdateSchema, (data) => update.mutateAsync({ id: certificate.id, patch: data }), 'تم حفظ الشهادة', onClose, prepare)
    : submit(certificateCreateSchema, (data) => create.mutateAsync(data), 'تمت إضافة الشهادة', onClose, prepare);

  const termsLocked = !!certificate && certificate.receivedCount > 0;
  let preview: ReturnType<typeof certificateFigures> | null = null;
  let firstPayout: string | null = null;
  try {
    if (form.principal && form.annualRatePercent && form.maturityDate) {
      preview = certificateFigures({
        principal: form.principal,
        annualRatePercent: form.annualRatePercent,
        maturityDate: form.maturityDate,
        durationYears: Number(form.durationYears),
        payoutFrequency: form.payoutFrequency,
      });
      firstPayout =
        certificateReturnSchedule({
          principal: form.principal,
          annualRatePercent: form.annualRatePercent,
          maturityDate: form.maturityDate,
          durationYears: Number(form.durationYears),
          payoutFrequency: form.payoutFrequency,
        })[0]?.dueDate ?? null;
    }
  } catch {
    preview = null;
  }

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={certificate ? 'تعديل الشهادة' : 'شهادة جديدة'}
      description="عائد كل صرفة = الأصل × العائد السنوي × عدد أشهر الصرفة ÷ 12. تاريخ الإصدار = تاريخ الاستحقاق − المدة."
      footer={footer('certificate-form', busy, onClose)}
    >
      <form id="certificate-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label="رقم الشهادة" required maxLength={60} value={form.certificateNumber} onChange={(e) => set('certificateNumber', e.target.value)} error={errors.certificateNumber} />
          <TextField label="البنك" maxLength={80} value={form.bankName} onChange={(e) => set('bankName', e.target.value)} error={errors.bankName} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label="الأصل" required value={form.principal} onChange={(e) => set('principal', e.target.value)} error={errors.principal} />
          <TextField
            label="العائد السنوي (%)"
            required
            dir="ltr"
            inputMode="decimal"
            placeholder="27"
            value={form.annualRatePercent}
            onChange={(e) => set('annualRatePercent', e.target.value)}
            error={errors.annualRatePercent}
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label="تاريخ الاستحقاق" type="date" required value={form.maturityDate} onChange={(e) => set('maturityDate', e.target.value)} error={errors.maturityDate} />
          <TextField
            label="المدة (سنوات)"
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
          label="دورية صرف العائد"
          required
          value={form.payoutFrequency}
          onChange={(e) => set('payoutFrequency', e.target.value as PayoutFrequency)}
          error={errors.payoutFrequency}
          disabled={termsLocked}
          hint={termsLocked ? 'لا تتغير بعد استلام عوائد من الشهادة' : 'كما في عقد الشهادة: شهري، ربع سنوي، نصف سنوي، سنوي، أو مرة واحدة في نهاية المدة'}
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
              <dt className="text-slate-500">تاريخ الإصدار</dt>
              <dd className="text-sm font-semibold">{formatDate(preview.issueDate)}</dd>
            </div>
            {[
              { l: certificateReturnLabel(preview.payoutFrequency), v: preview.periodicReturn },
              { l: 'إجمالي العائد', v: preview.totalReturn },
              { l: 'الإجمالي عند الاستحقاق', v: preview.totalReceived },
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
                <>يُصرف العائد مرة واحدة مع الأصل في {formatDate(form.maturityDate)}.</>
              ) : (
                <>
                  <span className="num">{preview.payoutsCount}</span> صرفة، {EVERY[preview.payoutMonths]}، أولها {firstPayout ? formatDate(firstPayout) : '—'} وآخرها مع
                  الاستحقاق.
                </>
              )}
            </p>
          </div>
        )}
        <WalletSelect
          label="دفع الأصل من محفظة (اختياري)"
          allowNone="بدون — لا يؤثر على أي رصيد"
          value={form.walletId}
          onChange={(v) => set('walletId', v)}
          error={errors.walletId}
          keepId={certificate?.walletId ?? undefined}
        />
        <TextAreaField label="ملاحظات" value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

/** Record a scheduled return as received — it becomes income under "عائد شهادات". */
export function ReceiveReturnModal({
  certificate,
  ret,
  onClose,
}: {
  certificate: { id: number; certificateNumber: string; walletId: number | null };
  ret: Pick<CertificateReturnItem, 'id' | 'sequence' | 'dueDate' | 'amount'>;
  onClose: () => void;
}) {
  const { receive } = useCertificateMutations();
  const { form, set, errors, submit } = useEntityForm({
    receivedDate: today(),
    walletId: certificate.walletId ? String(certificate.walletId) : '',
    actualAmount: ret.amount,
    notes: '',
  });
  const onSubmit = submit(
    certificateReturnReceiveSchema,
    (data) => receive.mutateAsync({ id: certificate.id, returnId: ret.id, body: data }),
    'تم تسجيل العائد كدخل',
    onClose,
    (f) => ({ ...f, walletId: f.walletId ? Number(f.walletId) : undefined }),
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={receive.isPending}
      size="sm"
      title={`استلام العائد ${ret.sequence} — شهادة ${certificate.certificateNumber}`}
      description={`المتوقع ${formatMoney(ret.amount)} بتاريخ ${formatDate(ret.dueDate)}. يُسجل دخلاً تحت «عائد شهادات».`}
      footer={footer('receive-form', receive.isPending, onClose, 'تسجيل الاستلام')}
    >
      <form id="receive-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label="المبلغ الفعلي" required value={form.actualAmount} onChange={(e) => set('actualAmount', e.target.value)} error={errors.actualAmount} />
          <TextField label="تاريخ الاستلام" type="date" required value={form.receivedDate} onChange={(e) => set('receivedDate', e.target.value)} error={errors.receivedDate} />
        </div>
        <WalletSelect label="المحفظة المستلم فيها" value={form.walletId} onChange={(v) => set('walletId', v)} error={errors.walletId} />
        <TextAreaField label="ملاحظات" value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

/** Principal returned to a wallet (at maturity or early). */
export function RedeemModal({ certificate, onClose }: { certificate: CertificateListItem; onClose: () => void }) {
  const { redeem } = useCertificateMutations();
  const { form, set, errors, submit } = useEntityForm({
    date: certificate.maturityDate,
    walletId: certificate.walletId ? String(certificate.walletId) : '',
  });
  const onSubmit = submit(
    certificateRedeemSchema,
    (data) => redeem.mutateAsync({ id: certificate.id, body: data }),
    'تم تسجيل استرداد الأصل',
    onClose,
    (f) => ({ ...f, walletId: f.walletId ? Number(f.walletId) : undefined }),
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={redeem.isPending}
      size="sm"
      title={`استرداد أصل الشهادة ${certificate.certificateNumber}`}
      description={`يعود الأصل (${formatMoney(certificate.principal)}) إلى المحفظة — لا يُحتسب دخلاً.`}
      footer={footer('redeem-form', redeem.isPending, onClose, 'استرداد')}
    >
      <form id="redeem-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <TextField label="تاريخ الاسترداد" type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        <WalletSelect label="المحفظة" value={form.walletId} onChange={(v) => set('walletId', v)} error={errors.walletId} />
      </form>
    </Modal>
  );
}
