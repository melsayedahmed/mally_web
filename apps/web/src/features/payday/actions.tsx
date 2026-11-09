import {
  Money,
  SALARY_DEDUCTION_ACTION_LABELS,
  type SalaryDeductionItem,
  type SalaryIncomeCandidate,
  type SalaryPaymentPlan,
  type SalaryPlanLine,
  type SalaryScheduleView,
  addDays,
  salaryDeductionAmountSchema,
  salaryDeductionPaySchema,
  salaryPaymentAdjustSchema,
  salaryReceiveSchema,
  today,
} from '@pfm/shared';
import { Info, Link2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { formatDate, formatShortDate } from '../../lib/format';
import { useMasterList } from '../settings/hooks';
import { optionLabel, selectableOptions, inCurrency } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { useSalaryMutations } from './hooks';
import { t } from '@pfm/shared';

const defaultDate = (expected: string) => (expected <= today() ? today() : expected);
const remainder = (expected: string | null, received: string) => {
  if (expected === null) return '';
  const left = Money.of(expected).minus(received);
  return left.isPositive() ? left.toString() : '';
};

// ---------------------------------------------------------------- salary received

export function ReceiveSalaryModal({
  payment,
  schedule,
  candidates,
  onClose,
}: {
  payment: SalaryPaymentPlan;
  schedule: SalaryScheduleView;
  candidates: SalaryIncomeCandidate[];
  onClose: () => void;
}) {
  const toast = useToast();
  const wallets = useMasterList('wallets');
  const sources = useMasterList('income-sources');
  const { receive } = useSalaryMutations();
  const [duplicate, setDuplicate] = useState(false);
  const partial = payment.receipts.length > 0;
  const { form, set, errors, submit } = useEntityForm({
    date: defaultDate(payment.expectedDate),
    amount: partial ? remainder(payment.expectedAmount, payment.received) : (payment.expectedAmount ?? ''),
    walletId: schedule.walletId ? String(schedule.walletId) : '',
    incomeSourceId: schedule.incomeSourceId ? String(schedule.incomeSourceId) : '',
    notes: '',
    allowDuplicate: false,
  });
  // Salary already recorded as income around this payment: link it instead of recording it again.
  const nearby = candidates.filter((c) => c.date >= addDays(payment.expectedDate, -10) && c.date < (payment.periodEnd ?? addDays(payment.expectedDate, 31)));

  const link = (c: SalaryIncomeCandidate) =>
    receive.mutate(
      { date: payment.scheduledDate, body: { mode: 'link', incomeTransactionId: c.id } },
      {
        onSuccess: () => {
          toast.success(t('تم ربط الدخل بموعد القبض'));
          onClose();
        },
        onError: (err) => toast.error(err instanceof ApiError ? err.message : t('تعذر الربط')),
      },
    );

  const onSubmit = submit(
    salaryReceiveSchema,
    async (data) => {
      try {
        await receive.mutateAsync({ date: payment.scheduledDate, body: data });
      } catch (err) {
        if (err instanceof ApiError && err.rule === 'DUPLICATE') setDuplicate(true);
        throw err;
      }
    },
    t('تم تسجيل استلام المرتب'),
    onClose,
    (f) => ({
      mode: 'create',
      date: f.date,
      amount: f.amount,
      walletId: f.walletId ? Number(f.walletId) : undefined,
      incomeSourceId: f.incomeSourceId ? Number(f.incomeSourceId) : null,
      notes: f.notes,
      additional: partial,
      allowDuplicate: f.allowDuplicate,
    }),
  );

  return (
    <Modal
      open
      onClose={onClose}
      busy={receive.isPending}
      title={partial ? t('تسجيل جزء آخر من المرتب') : t('تأكيد استلام المرتب')}
      description={t('قبض {0} — يُسجَّل كدخل عادي في المحفظة التي تختارها.', [formatDate(payment.expectedDate)])}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={receive.isPending}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="salary-receive-form" variant="success" loading={receive.isPending}>
            {t('تسجيل الاستلام')}
          </Button>
        </>
      }
    >
      {nearby.length > 0 && (
        <div className="mb-4 rounded-xl border border-brand-200 bg-brand-50/70 p-3 dark:border-brand-500/25 dark:bg-brand-500/10">
          <p className="flex items-start gap-1.5 text-[13px] font-semibold text-brand-800 dark:text-brand-200">
            <Link2 className="mt-0.5 size-4 shrink-0" aria-hidden />
            {t('سجلت هذا المرتب كدخل من قبل؟ اربطه بدلاً من تسجيله مرتين.')}
          </p>
          <ul className="mt-2 flex flex-col gap-1.5">
            {nearby.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-2 rounded-lg bg-white px-3 py-2 text-sm dark:bg-slate-900">
                <span className="min-w-0">
                  <MoneyText value={c.amount} className="font-semibold" />
                  <span className="block truncate text-xs text-slate-500">
                    <span className="num">{formatShortDate(c.date)}</span> · {c.walletName} · {c.sourceName}
                  </span>
                </span>
                <Button size="sm" variant="secondary" disabled={receive.isPending} onClick={() => link(c)}>
                  {t('ربط')}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <form id="salary-receive-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label={t('المبلغ المستلم')} required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} hint={payment.expectedAmount ? t('المتوقع {0}', [Money.of(payment.expectedAmount).toString()]) : undefined} />
          <TextField label={t('تاريخ الاستلام')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label={t('إلى محفظة')} required value={form.walletId} onChange={(e) => set('walletId', e.target.value)} error={errors.walletId}>
            <option value="">{t('اختر المحفظة…')}</option>
            {selectableOptions(inCurrency(wallets.data)).map((o) => (
              <option key={o.id} value={o.id}>
                {optionLabel(o)}
              </option>
            ))}
          </SelectField>
          <SelectField label={t('مصدر الدخل')} required value={form.incomeSourceId} onChange={(e) => set('incomeSourceId', e.target.value)} error={errors.incomeSourceId}>
            <option value="">{t('اختر المصدر…')}</option>
            {selectableOptions(sources.data).map((o) => (
              <option key={o.id} value={o.id}>
                {optionLabel(o)}
              </option>
            ))}
          </SelectField>
        </div>
        <TextAreaField label={t('ملاحظات')} rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
        {duplicate && (
          <label className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-[13px] leading-6 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
            <input type="checkbox" className="mt-1.5 size-4 accent-amber-600" checked={form.allowDuplicate} onChange={(e) => set('allowDuplicate', e.target.checked)} />
            {t('هذا دخل مختلف عن الدخل المسجل — سجّله على أي حال.')}
          </label>
        )}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- deduction paid

const PAY_EFFECT: Record<SalaryDeductionItem['action'], string> = {
  none: t('يُعلَّم كمدفوع فقط (مبلغ مُجنَّب) — لا تُسجَّل عملية ولا يتغير أي رصيد.'),
  expense: t('يُسجَّل مصروف من المحفظة المختارة.'),
  transfer: t('يُسجَّل تحويل بين المحفظتين (مع رسوم التحويل إن وُجدت).'),
  debt_repayment: t('يُسجَّل سداد على الدين من المحفظة المختارة.'),
};

export function PayDeductionModal({ line, deduction, onClose }: { line: SalaryPlanLine; deduction: SalaryDeductionItem; onClose: () => void }) {
  const wallets = useMasterList('wallets');
  const categories = useMasterList('categories');
  const { payDeduction } = useSalaryMutations();
  const { form, set, errors, submit } = useEntityForm({
    date: defaultDate(line.dueDate),
    amount: line.amount ?? '',
    walletId: deduction.walletId ? String(deduction.walletId) : '',
    categoryId: deduction.categoryId ? String(deduction.categoryId) : '',
    notes: '',
  });
  const needsWallet = deduction.action !== 'none';
  const onSubmit = submit(
    salaryDeductionPaySchema,
    (data) => payDeduction.mutateAsync({ id: deduction.id, body: data }),
    t('تم تسجيل الدفع'),
    onClose,
    (f) => ({
      dueDate: line.dueDate,
      date: f.date,
      amount: f.amount,
      walletId: needsWallet && f.walletId ? Number(f.walletId) : null,
      categoryId: deduction.action === 'expense' && f.categoryId ? Number(f.categoryId) : null,
      notes: f.notes,
    }),
  );

  return (
    <Modal
      open
      onClose={onClose}
      busy={payDeduction.isPending}
      title={t('دفع «{0}»', [deduction.name])}
      description={t('مستحق {0} · {1}', [formatDate(line.dueDate), SALARY_DEDUCTION_ACTION_LABELS[deduction.action]])}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={payDeduction.isPending}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="salary-pay-form" loading={payDeduction.isPending}>
            {t('تأكيد الدفع')}
          </Button>
        </>
      }
    >
      <form id="salary-pay-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <p className="flex items-start gap-2 rounded-xl bg-slate-50 p-3 text-[13px] leading-6 text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
          <Info className="mt-1 size-4 shrink-0 text-brand-600" aria-hidden />
          {PAY_EFFECT[deduction.action]}
          {deduction.action === 'transfer' && deduction.toWalletName ? t(' (إلى {0})', [deduction.toWalletName]) : ''}
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label={t('المبلغ المدفوع')} required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} />
          <TextField label={t('تاريخ الدفع')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        </div>
        {needsWallet && (
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField label={deduction.action === 'transfer' ? t('من محفظة') : t('من محفظة')} required value={form.walletId} onChange={(e) => set('walletId', e.target.value)} error={errors.walletId}>
              <option value="">{t('اختر المحفظة…')}</option>
              {selectableOptions(inCurrency(wallets.data))
                .filter((o) => o.id !== deduction.toWalletId)
                .map((o) => (
                  <option key={o.id} value={o.id}>
                    {optionLabel(o)}
                  </option>
                ))}
            </SelectField>
            {deduction.action === 'expense' && (
              <SelectField label={t('التصنيف')} required value={form.categoryId} onChange={(e) => set('categoryId', e.target.value)} error={errors.categoryId}>
                {selectableOptions(categories.data, deduction.categoryId ?? undefined).map((o) => (
                  <option key={o.id} value={o.id}>
                    {optionLabel(o)}
                  </option>
                ))}
              </SelectField>
            )}
          </div>
        )}
        <TextAreaField label={t('ملاحظات')} rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- one payment's date / amount

export function AdjustPaymentModal({ payment, onClose }: { payment: SalaryPaymentPlan; onClose: () => void }) {
  const { adjustPayment } = useSalaryMutations();
  const { form, set, errors, submit } = useEntityForm({
    expectedDate: payment.dateOverridden ? payment.expectedDate : '',
    expectedAmount: payment.amountOverridden ? (payment.expectedAmount ?? '') : '',
    note: payment.note ?? '',
  });
  const save = (values: typeof form) =>
    submit(salaryPaymentAdjustSchema, (data) => adjustPayment.mutateAsync({ date: payment.scheduledDate, body: data }), t('تم حفظ موعد القبض'), onClose, () => ({
      expectedDate: values.expectedDate || null,
      expectedAmount: values.expectedAmount || null,
      note: values.note,
    }));

  return (
    <Modal
      open
      onClose={onClose}
      busy={adjustPayment.isPending}
      title={t('تعديل هذا القبض فقط')}
      description={t('موعده في الجدول {0}. باقي المواعيد لا تتغير.', [formatDate(payment.scheduledDate)])}
      footer={
        <>
          {(payment.dateOverridden || payment.amountOverridden) && (
            <Button variant="ghost" className="me-auto" disabled={adjustPayment.isPending} onClick={(e) => void save({ expectedDate: '', expectedAmount: '', note: form.note })(e as unknown as FormEvent)}>
              {t('استعادة الجدول')}
            </Button>
          )}
          <Button data-cancel variant="secondary" onClick={onClose} disabled={adjustPayment.isPending}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="salary-adjust-form" loading={adjustPayment.isPending}>
            {t('حفظ')}
          </Button>
        </>
      }
    >
      <form id="salary-adjust-form" noValidate onSubmit={save(form)} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label={t('الموعد المتوقع')} type="date" value={form.expectedDate} onChange={(e) => set('expectedDate', e.target.value)} error={errors.expectedDate} hint={t('مثلاً لو وافق عطلة رسمية.')} />
          <MoneyField label={t('المبلغ المتوقع')} value={form.expectedAmount} onChange={(e) => set('expectedAmount', e.target.value)} error={errors.expectedAmount} placeholder={payment.amountOverridden ? undefined : (payment.expectedAmount ?? '0.00')} />
        </div>
        <TextField label={t('ملاحظة')} maxLength={300} value={form.note} onChange={(e) => set('note', e.target.value)} error={errors.note} />
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- a variable deduction's amount

export function VariableAmountModal({ line, onClose }: { line: SalaryPlanLine; onClose: () => void }) {
  const { setDeductionAmount } = useSalaryMutations();
  const { form, set, errors, submit } = useEntityForm({ amount: line.amount ?? '' });
  const onSubmit = submit(
    salaryDeductionAmountSchema,
    (data) => setDeductionAmount.mutateAsync({ id: line.deductionId!, dueDate: line.dueDate, amount: data.amount }),
    t('تم حفظ المبلغ'),
    onClose,
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={setDeductionAmount.isPending}
      size="sm"
      title={t('مبلغ «{0}»', [line.name])}
      description={t('لقبض {0} فقط.', [formatDate(line.dueDate)])}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={setDeductionAmount.isPending}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="salary-amount-form" loading={setDeductionAmount.isPending}>
            {t('حفظ')}
          </Button>
        </>
      }
    >
      <form id="salary-amount-form" noValidate onSubmit={onSubmit}>
        <MoneyField label={t('المبلغ')} required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} />
      </form>
    </Modal>
  );
}
