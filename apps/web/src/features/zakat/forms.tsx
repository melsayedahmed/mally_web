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
  const onSubmit = submit(zakatSettingsUpdateSchema, (data) => saveSettings.mutateAsync(data), 'تم حفظ إعدادات الزكاة', onClose, (f) => ({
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
      title="إعدادات حساب الزكاة"
      description="كل قيمة هنا اختيار منك؛ القيم الافتراضية مأخوذة من فتاوى دار الإفتاء المصرية المذكورة في الصفحة."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            إلغاء
          </Button>
          <Button type="submit" form="zakat-settings-form" loading={busy}>
            حفظ الإعدادات
          </Button>
        </>
      }
    >
      <form id="zakat-settings-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-5">
        <fieldset className="grid gap-3 sm:grid-cols-3">
          <legend className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">النصاب والنسبة</legend>
          <TextField label="وزن النصاب (جم)" inputMode="decimal" value={form.nisabGrams} onChange={(e) => set('nisabGrams', e.target.value)} error={errors.nisabGrams} />
          <SelectField label="عيار النصاب" value={form.nisabKarat} onChange={(e) => set('nisabKarat', e.target.value)} error={errors.nisabKarat}>
            {GOLD_KARATS.map((k) => (
              <option key={k} value={k}>
                عيار {k}
              </option>
            ))}
          </SelectField>
          <TextField label="النسبة %" inputMode="decimal" value={form.ratePercent} onChange={(e) => set('ratePercent', e.target.value)} error={errors.ratePercent} hint="2.5 = ربع العشر" />
          <SelectField label="سعر التقييم" value={form.priceSide} onChange={(e) => set('priceSide', e.target.value)} error={errors.priceSide}>
            {ZAKAT_PRICE_SIDES.map((p) => (
              <option key={p} value={p}>
                {ZAKAT_PRICE_SIDE_LABELS[p]}
              </option>
            ))}
          </SelectField>
          <SelectField label="مقارنة النصاب" value={form.nisabMode} onChange={(e) => set('nisabMode', e.target.value)} error={errors.nisabMode}>
            {ZAKAT_NISAB_MODES.map((m) => (
              <option key={m} value={m}>
                {ZAKAT_NISAB_MODE_LABELS[m]}
              </option>
            ))}
          </SelectField>
          <TextField
            label="السعر قديم بعد (أيام)"
            inputMode="numeric"
            value={form.stalePriceDays}
            onChange={(e) => set('stalePriceDays', e.target.value)}
            error={errors.stalePriceDays}
          />
        </fieldset>

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">الشهادات البنكية</legend>
          <SelectField label="طريقة حساب الشهادات" value={form.certificateScenario} onChange={(e) => set('certificateScenario', e.target.value)} error={errors.certificateScenario}>
            {ZAKAT_CERTIFICATE_SCENARIOS.map((s) => (
              <option key={s} value={s}>
                {ZAKAT_SCENARIOS[s].label}
              </option>
            ))}
          </SelectField>
          {scenario && <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600 dark:bg-slate-800/50 dark:text-slate-300">{scenario.description}</p>}
          {form.certificateScenario === 'returns_tenth' && (
            <TextField
              label="نسبة العوائد %"
              inputMode="decimal"
              value={form.returnsTenthRatePercent}
              onChange={(e) => set('returnsTenthRatePercent', e.target.value)}
              error={errors.returnsTenthRatePercent}
              hint="10 = العشر"
            />
          )}
        </fieldset>

        <fieldset className="flex flex-col gap-1">
          <legend className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">ما يدخل الحساب</legend>
          <Check checked={form.includeGold} onChange={(v) => set('includeGold', v)}>
            الذهب الاستثماري
          </Check>
          <Check checked={form.includeCertificates} onChange={(v) => set('includeCertificates', v)}>
            الشهادات البنكية وعوائدها
          </Check>
        </fieldset>

        <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">الحول</legend>
          <TextField
            label="تاريخ بداية الحول"
            type="date"
            max={today()}
            value={form.hawlStartDate}
            onChange={(e) => set('hawlStartDate', e.target.value)}
            error={errors.hawlStartDate}
            hint="اليوم الذي بلغ فيه مالك النصاب. اتركه فارغاً إن لم تكن تعرفه — لن يُفترض اكتمال الحول."
          />
        </fieldset>

        <fieldset className="flex flex-col gap-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
          <legend className="px-1 text-sm font-bold text-slate-800 dark:text-slate-100">مراجعة الإعدادات</legend>
          <Check
            checked={form.rulesReviewed}
            onChange={(v) => set('rulesReviewed', v)}
            hint="تغيير النصاب أو النسبة أو طريقة الحساب أو ما يدخل الحساب يلغي هذا التأكيد تلقائياً."
          >
            راجعت هذه الإعدادات مع جهة إفتاء معتمدة وأعتمدها لحسابي
          </Check>
          {form.rulesReviewed && (
            <TextField label="ملاحظة المراجعة (اختياري)" value={form.rulesReviewNote} onChange={(e) => set('rulesReviewNote', e.target.value)} error={errors.rulesReviewNote} placeholder="مثال: بحسب فتوى دار الإفتاء رقم …" />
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
  const onSubmit = submit(zakatCalculationCreateSchema, (data) => saveCalculation.mutateAsync(data), 'تم حفظ الحساب في السجل', onClose, (f) => ({ ...request, ...f }));
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="sm"
      title="حفظ هذا الحساب"
      description="يُحفظ الحساب كما هو الآن (الأصول والأسعار والإعدادات وتأكيداتك) ولا يتغير لاحقاً إذا تغيرت الأسعار أو الأصول."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            إلغاء
          </Button>
          <Button type="submit" form="zakat-save-form" loading={busy}>
            حفظ في السجل
          </Button>
        </>
      }
    >
      <form id="zakat-save-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4 text-sm">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-xl bg-slate-50 px-3 py-2.5 dark:bg-slate-800/50">
          <dt className="text-slate-500">التاريخ</dt>
          <dd className="num text-end">{formatDate(result.date)}</dd>
          <dt className="text-slate-500">الحالة</dt>
          <dd className="text-end">
            <Badge tone={STATUS_TONE[result.status]}>{result.statusLabel}</Badge>
          </dd>
          <dt className="text-slate-500">الزكاة التقديرية</dt>
          <dd className="text-end">
            <MoneyText value={result.estimatedZakat} className="font-bold" />
          </dd>
        </dl>
        <TextField label="اسم الحساب (اختياري)" value={form.label} onChange={(e) => set('label', e.target.value)} error={errors.label} placeholder="مثال: زكاة 1448 هـ" />
        <TextAreaField label="ملاحظات (اختياري)" rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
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
    payment ? 'تم تعديل الدفعة' : 'تم تسجيل الدفعة',
    onClose,
    (f) => ({ ...f, calculationId: f.calculationId ? Number(f.calculationId) : null, expenseTransactionId: f.expenseTransactionId ? Number(f.expenseTransactionId) : null }),
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      title={payment ? 'تعديل دفعة زكاة' : 'تسجيل دفعة زكاة'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            إلغاء
          </Button>
          <Button type="submit" form="zakat-payment-form" loading={busy}>
            {payment ? 'حفظ التعديل' : 'تسجيل الدفعة'}
          </Button>
        </>
      }
    >
      <form id="zakat-payment-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <p className="rounded-lg bg-sky-50 px-3 py-2 text-xs leading-5 text-sky-800 dark:bg-sky-500/10 dark:text-sky-200">
          هذا تسجيل للمتابعة فقط: لا يُخصم من أي محفظة ولا يُنشئ مصروفاً. إذا سجلت الدفع كمصروف بالفعل، اربطه به أدناه حتى لا يُحتسب مرتين.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="تاريخ الدفع" type="date" max={today()} required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
          <MoneyField label="المبلغ" required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} />
        </div>
        <SelectField label="عن حساب محفوظ (اختياري)" value={form.calculationId} onChange={(e) => set('calculationId', e.target.value)} error={errors.calculationId}>
          <option value="">بدون ربط بحساب</option>
          {calculations.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label ? `${c.label} — ` : ''}
              {formatShortDate(c.date)} — تقدير {formatMoney(c.estimatedZakat)}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="مسجلة كمصروف بالفعل؟ (اختياري)"
          value={form.expenseTransactionId}
          onChange={(e) => set('expenseTransactionId', e.target.value)}
          error={errors.expenseTransactionId}
          hint="الربط لا يغير المصروف؛ وحذف الدفعة لا يحذف المصروف."
        >
          <option value="">غير مسجلة كمصروف</option>
          {(expenses.data?.items ?? [])
            .filter((e) => !linkedElsewhere.has(e.id))
            .map((e) => (
              <option key={e.id} value={e.id}>
                {formatShortDate(e.date)} — {formatMoney(e.amount)} — {e.categoryName}
                {e.description ? ` — ${e.description}` : ''}
              </option>
            ))}
        </SelectField>
        <TextAreaField label="ملاحظات (اختياري)" rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}
