import {
  GOLD_KARATS,
  ZAKAT_CERTIFICATE_SCENARIOS,
  ZAKAT_NISAB_MODES,
  ZAKAT_NISAB_MODE_LABELS,
  ZAKAT_PRICE_SIDES,
  ZAKAT_PRICE_SIDE_LABELS,
  ZAKAT_SCENARIOS,
  type ZakatCalculationItem,
  type ZakatPaymentItem,
  type ZakatResult,
  type ZakatSettings,
  today,
  zakatCalculationCreateSchema,
  zakatPaymentCreateSchema,
  zakatSettingsUpdateSchema,
} from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import type { ReactNode } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, MoneyText } from '../../components/ui/Card';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { formatDate, formatShortDate, trimDecimal } from '../../lib/format';
import { useEntityForm } from '../settings/useEntityForm';
import { useRecentExpenses, useZakatMutations } from './hooks';
import { STATUS_TONE } from './ResultView';
import { t } from '@pfm/shared';

export function Check({ checked, onChange, children, hint }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 rounded-lg px-1 py-1 text-sm text-slate-700 dark:text-slate-200">
      <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-brand-600" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {children}
        {hint && <span className="block text-xs leading-5 text-slate-500">{hint}</span>}
      </span>
    </label>
  );
}

// ---------------------------------------------------------------- settings

export function ZakatSettingsModal({ settings, onClose }: { settings: ZakatSettings; onClose: () => void }) {
  const { saveSettings } = useZakatMutations();
  const { form, set, errors, submit } = useEntityForm({
    nisabGrams: trimDecimal(settings.nisabGrams),
    nisabKarat: String(settings.nisabKarat),
    ratePercent: settings.ratePercent,
    returnsTenthRatePercent: settings.returnsTenthRatePercent,
    certificateScenario: settings.certificateScenario as string,
    priceSide: settings.priceSide as string,
    nisabMode: settings.nisabMode as string,
    includeGold: settings.includeGold,
    includeCertificates: settings.includeCertificates,
    stalePriceDays: String(settings.stalePriceDays),
    hawlStartDate: settings.hawlStartDate ?? '',
    rulesReviewed: settings.rulesReviewedAt !== null,
    rulesReviewNote: settings.rulesReviewNote ?? '',
  });
  const busy = saveSettings.isPending;
  const scenario = ZAKAT_SCENARIOS[form.certificateScenario as keyof typeof ZAKAT_SCENARIOS];
  const onSubmit = submit(zakatSettingsUpdateSchema, (data) => saveSettings.mutateAsync(data), t('تم حفظ إعدادات الزكاة'), onClose, (f) => ({
    ...f,
    hawlStartDate: f.hawlStartDate || null,
    stalePriceDays: f.stalePriceDays === '' ? undefined : Number(f.stalePriceDays),
    // Keep an existing review unless the box is unticked; a changed rule withdraws it on the server.
    rulesReviewed: f.rulesReviewed ? (settings.rulesReviewedAt ? undefined : true) : false,
  }));
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="lg"
      title={t('إعدادات حساب الزكاة')}
      description={t('كل قيمة هنا اختيار منك؛ القيم الافتراضية مأخوذة من فتاوى دار الإفتاء المصرية المذكورة في الصفحة.')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="zakat-settings-form" loading={busy}>
            {t('حفظ الإعدادات')}
          </Button>
        </>
      }
    >
      <form id="zakat-settings-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-5">
        <fieldset className="grid gap-3 sm:grid-cols-3">
          <legend className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t('النصاب والنسبة')}</legend>
          <TextField label={t('وزن النصاب (جم)')} inputMode="decimal" value={form.nisabGrams} onChange={(e) => set('nisabGrams', e.target.value)} error={errors.nisabGrams} />
          <SelectField label={t('عيار النصاب')} value={form.nisabKarat} onChange={(e) => set('nisabKarat', e.target.value)} error={errors.nisabKarat}>
            {GOLD_KARATS.map((k) => (
              <option key={k} value={k}>
                {t('عيار {0}', [k])}
              </option>
            ))}
          </SelectField>
          <TextField label={t('النسبة %')} inputMode="decimal" value={form.ratePercent} onChange={(e) => set('ratePercent', e.target.value)} error={errors.ratePercent} hint={t('2.5 = ربع العشر')} />
          <SelectField label={t('سعر التقييم')} value={form.priceSide} onChange={(e) => set('priceSide', e.target.value)} error={errors.priceSide}>
            {ZAKAT_PRICE_SIDES.map((p) => (
              <option key={p} value={p}>
                {ZAKAT_PRICE_SIDE_LABELS[p]}
              </option>
            ))}
          </SelectField>
          <SelectField label={t('مقارنة النصاب')} value={form.nisabMode} onChange={(e) => set('nisabMode', e.target.value)} error={errors.nisabMode}>
            {ZAKAT_NISAB_MODES.map((m) => (
              <option key={m} value={m}>
                {ZAKAT_NISAB_MODE_LABELS[m]}
              </option>
            ))}
          </SelectField>
          <TextField
            label={t('السعر قديم بعد (أيام)')}
            inputMode="numeric"
            value={form.stalePriceDays}
            onChange={(e) => set('stalePriceDays', e.target.value)}
            error={errors.stalePriceDays}
          />
        </fieldset>

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t('الشهادات البنكية')}</legend>
          <SelectField label={t('طريقة حساب الشهادات')} value={form.certificateScenario} onChange={(e) => set('certificateScenario', e.target.value)} error={errors.certificateScenario}>
            {ZAKAT_CERTIFICATE_SCENARIOS.map((s) => (
              <option key={s} value={s}>
                {ZAKAT_SCENARIOS[s].label}
              </option>
            ))}
          </SelectField>
          {scenario && <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600 dark:bg-slate-800/50 dark:text-slate-300">{scenario.description}</p>}
          {form.certificateScenario === 'returns_tenth' && (
            <TextField
              label={t('نسبة العوائد %')}
              inputMode="decimal"
              value={form.returnsTenthRatePercent}
              onChange={(e) => set('returnsTenthRatePercent', e.target.value)}
              error={errors.returnsTenthRatePercent}
              hint={t('10 = العشر')}
            />
          )}
        </fieldset>

        <fieldset className="flex flex-col gap-1">
          <legend className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t('ما يدخل الحساب')}</legend>
          <Check checked={form.includeGold} onChange={(v) => set('includeGold', v)}>
            {t('الذهب الاستثماري')}
          </Check>
          <Check checked={form.includeCertificates} onChange={(v) => set('includeCertificates', v)}>
            {t('الشهادات البنكية وعوائدها')}
          </Check>
        </fieldset>

        <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t('الحول')}</legend>
          <TextField
            label={t('تاريخ بداية الحول')}
            type="date"
            max={today()}
            value={form.hawlStartDate}
            onChange={(e) => set('hawlStartDate', e.target.value)}
            error={errors.hawlStartDate}
            hint={t('اليوم الذي بلغ فيه مالك النصاب. اتركه فارغاً إن لم تكن تعرفه — لن يُفترض اكتمال الحول.')}
          />
        </fieldset>

        <fieldset className="flex flex-col gap-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
          <legend className="px-1 text-sm font-bold text-slate-800 dark:text-slate-100">{t('مراجعة الإعدادات')}</legend>
          <Check
            checked={form.rulesReviewed}
            onChange={(v) => set('rulesReviewed', v)}
            hint={t('تغيير النصاب أو النسبة أو طريقة الحساب أو ما يدخل الحساب يلغي هذا التأكيد تلقائياً.')}
          >
            {t('راجعت هذه الإعدادات مع جهة إفتاء معتمدة وأعتمدها لحسابي')}
          </Check>
          {form.rulesReviewed && (
            <TextField label={t('ملاحظة المراجعة (اختياري)')} value={form.rulesReviewNote} onChange={(e) => set('rulesReviewNote', e.target.value)} error={errors.rulesReviewNote} placeholder={t('مثال: بحسب فتوى دار الإفتاء رقم …')} />
          )}
        </fieldset>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- save a calculation

export function SaveCalculationModal({ result, request, onClose }: { result: ZakatResult; request: Record<string, unknown>; onClose: () => void }) {
  const { saveCalculation } = useZakatMutations();
  const { form, set, errors, submit } = useEntityForm({ label: '', notes: '' });
  const busy = saveCalculation.isPending;
  const onSubmit = submit(zakatCalculationCreateSchema, (data) => saveCalculation.mutateAsync(data), t('تم حفظ الحساب في السجل'), onClose, (f) => ({ ...request, ...f }));
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="sm"
      title={t('حفظ هذا الحساب')}
      description={t('يُحفظ الحساب كما هو الآن (الأصول والأسعار والإعدادات وتأكيداتك) ولا يتغير لاحقاً إذا تغيرت الأسعار أو الأصول.')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="zakat-save-form" loading={busy}>
            {t('حفظ في السجل')}
          </Button>
        </>
      }
    >
      <form id="zakat-save-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4 text-sm">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-xl bg-slate-50 px-3 py-2.5 dark:bg-slate-800/50">
          <dt className="text-slate-500">{t('التاريخ')}</dt>
          <dd className="num text-end">{formatDate(result.date)}</dd>
          <dt className="text-slate-500">{t('الحالة')}</dt>
          <dd className="text-end">
            <Badge tone={STATUS_TONE[result.status]}>{result.statusLabel}</Badge>
          </dd>
          <dt className="text-slate-500">{t('الزكاة التقديرية')}</dt>
          <dd className="text-end">
            <MoneyText value={result.estimatedZakat} className="font-bold" />
          </dd>
        </dl>
        <TextField label={t('اسم الحساب (اختياري)')} value={form.label} onChange={(e) => set('label', e.target.value)} error={errors.label} placeholder={t('مثال: زكاة 1448 هـ')} />
        <TextAreaField label={t('ملاحظات (اختياري)')} rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- payments

export function ZakatPaymentModal({
  payment,
  calculations,
  payments,
  defaultCalculationId,
  onClose,
}: {
  payment: ZakatPaymentItem | null;
  calculations: Omit<ZakatCalculationItem, 'result'>[];
  payments: ZakatPaymentItem[];
  defaultCalculationId: number | null;
  onClose: () => void;
}) {
  const { createPayment, updatePayment } = useZakatMutations();
  const { form, set, errors, submit } = useEntityForm({
    date: payment?.date ?? today(),
    amount: payment?.amount ?? '',
    notes: payment?.notes ?? '',
    calculationId: String(payment ? (payment.calculationId ?? '') : (defaultCalculationId ?? '')),
    expenseTransactionId: String(payment?.expenseTransactionId ?? ''),
  });
  const expenses = useRecentExpenses(true);
  const linkedElsewhere = new Set(payments.filter((p) => p.id !== payment?.id && p.expenseTransactionId !== null).map((p) => p.expenseTransactionId));
  const busy = createPayment.isPending || updatePayment.isPending;
  const onSubmit = submit(
    zakatPaymentCreateSchema,
    (data) => (payment ? updatePayment.mutateAsync({ id: payment.id, body: data }) : createPayment.mutateAsync(data)),
    payment ? t('تم تعديل الدفعة') : t('تم تسجيل الدفعة'),
    onClose,
    (f) => ({ ...f, calculationId: f.calculationId ? Number(f.calculationId) : null, expenseTransactionId: f.expenseTransactionId ? Number(f.expenseTransactionId) : null }),
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      title={payment ? t('تعديل دفعة زكاة') : t('تسجيل دفعة زكاة')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="zakat-payment-form" loading={busy}>
            {payment ? t('حفظ التعديل') : t('تسجيل الدفعة')}
          </Button>
        </>
      }
    >
      <form id="zakat-payment-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <p className="rounded-lg bg-sky-50 px-3 py-2 text-xs leading-5 text-sky-800 dark:bg-sky-500/10 dark:text-sky-200">
          {t('هذا تسجيل للمتابعة فقط: لا يُخصم من أي محفظة ولا يُنشئ مصروفاً. إذا سجلت الدفع كمصروف بالفعل، اربطه به أدناه حتى لا يُحتسب مرتين.')}
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label={t('تاريخ الدفع')} type="date" max={today()} required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
          <MoneyField label={t('المبلغ')} required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} />
        </div>
        <SelectField label={t('عن حساب محفوظ (اختياري)')} value={form.calculationId} onChange={(e) => set('calculationId', e.target.value)} error={errors.calculationId}>
          <option value="">{t('بدون ربط بحساب')}</option>
          {calculations.map((c) => (
            <option key={c.id} value={c.id}>
              {t('{0}{1} — تقدير {2}', [c.label ? `${c.label} — ` : '', formatShortDate(c.date), formatMoney(c.estimatedZakat)])}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={t('مسجلة كمصروف بالفعل؟ (اختياري)')}
          value={form.expenseTransactionId}
          onChange={(e) => set('expenseTransactionId', e.target.value)}
          error={errors.expenseTransactionId}
          hint={t('الربط لا يغير المصروف؛ وحذف الدفعة لا يحذف المصروف.')}
        >
          <option value="">{t('غير مسجلة كمصروف')}</option>
          {(expenses.data?.items ?? [])
            .filter((e) => !linkedElsewhere.has(e.id))
            .map((e) => (
              <option key={e.id} value={e.id}>
                {formatShortDate(e.date)} — {formatMoney(e.amount)} — {e.categoryName}
                {e.description ? ` — ${e.description}` : ''}
              </option>
            ))}
        </SelectField>
        <TextAreaField label={t('ملاحظات (اختياري)')} rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}
