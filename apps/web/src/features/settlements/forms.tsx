import {
  DEBT_TYPE_LABELS,
  type DebtType,
  type LoanInstallmentItem,
  Money,
  type RepaymentItem,
  type SettlementDetail,
  type SettlementListItem,
  debtRepaymentCreateSchema,
  debtRepaymentUpdateSchema,
  priorInstallmentsSchema,
  repaymentCreateSchema,
  repaymentUpdateSchema,
  today,
} from '@pfm/shared';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { cn } from '../../lib/cn';
import { formatShortDate } from '../../lib/format';
import { formatMoney } from '../../lib/money';
import { newRequestId } from '../../lib/request-id';
import { useMasterList } from '../settings/hooks';
import { optionLabel, selectableOptions, inCurrency } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { SETTLEMENT_CONFIG, type SettlementKind } from './config';
import { useSettlementMutations } from './hooks';
import { type LoanTermsForm, LoanSchedulePreview, LoanTermsFields, loanTermsBody, loanTermsForm } from './loans';
import { t } from '@pfm/shared';

const formFooter = (formId: string, busy: boolean, onClose: () => void, label: string) => (
  <>
    <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
      {t('إلغاء')}
    </Button>
    <Button type="submit" form={formId} loading={busy}>
      {label}
    </Button>
  </>
);

/**
 * Create / edit a loan or debt. `defaultWalletId` preselects the wallet (e.g. from the wallet being viewed).
 * A debt is simple (the quick form, the default) or an installment loan (its contract's terms and schedule);
 * the type is chosen when it is recorded. A loan's terms can change only while nothing is paid.
 */
export function SettlementFormModal({
  kind,
  record,
  loanTerms,
  defaultWalletId,
  onClose,
}: {
  kind: SettlementKind;
  record?: SettlementListItem;
  /** Editing an installment loan: its terms as recorded. */
  loanTerms?: SettlementDetail['loanTerms'];
  defaultWalletId?: number;
  onClose: () => void;
}) {
  const cfg = SETTLEMENT_CONFIG[kind];
  const wallets = useMasterList('wallets');
  const { create, update } = useSettlementMutations(kind);
  const { form, set, errors, submit } = useEntityForm({
    personName: record?.personName ?? '',
    principal: record?.principal ?? '',
    date: record?.date ?? today(),
    // New records default to moving money now (the existing behaviour); an existing record keeps its treatment.
    affectsWallet: record?.affectsWallet ?? true,
    walletId: record?.walletId ? String(record.walletId) : defaultWalletId ? String(defaultWalletId) : '',
    dueDate: record?.dueDate ?? '',
    notes: record?.notes ?? '',
    debtType: (record?.debtType ?? 'simple') as DebtType,
    repaymentWalletId: record?.repaymentWalletId ? String(record.repaymentWalletId) : '',
  });
  const [terms, setTerms] = useState<LoanTermsForm>(() => loanTermsForm(loanTerms));
  const setTerm = <K extends keyof LoanTermsForm>(k: K, v: LoanTermsForm[K]) => setTerms((x) => ({ ...x, [k]: v }));
  const isLoan = kind === 'debt' && form.debtType === 'installment';
  // A loan's terms, principal and date shape its schedule: fixed once something is paid.
  const termsLocked = isLoan && !!record && record.repaymentsCount > 0;
  const busy = create.isPending || update.isPending;
  const prepare = (f: typeof form) => ({
    [cfg.personField]: f.personName,
    principal: termsLocked ? undefined : f.principal,
    date: termsLocked ? undefined : f.date,
    ...(record ? {} : { affectsWallet: f.affectsWallet }),
    walletId: f.affectsWallet && f.walletId ? Number(f.walletId) : undefined,
    ...(isLoan ? {} : { dueDate: f.dueDate || null }),
    notes: f.notes,
    ...(kind === 'debt' && !record ? { debtType: f.debtType } : {}),
    ...(isLoan && !termsLocked ? { loan: loanTermsBody(terms) } : {}),
    ...(isLoan ? { repaymentWalletId: f.repaymentWalletId ? Number(f.repaymentWalletId) : null } : {}),
  });
  // One id per opened form: a resubmitted (retried) save is recorded once (SEC-05).
  const [requestId] = useState(newRequestId);
  const onSubmit = record
    ? submit(cfg.updateSchema, (data) => update.mutateAsync({ id: record.id, patch: data }), t('تم حفظ {0}', [cfg.noun]), onClose, prepare)
    : submit(cfg.createSchema, (data) => create.mutateAsync({ ...data, requestId }), kind === 'loan' ? t('تم تسجيل السلفة') : t('تم تسجيل الدين'), onClose, prepare);
  const err = (k: string) => errors[k] ?? (k === 'personName' ? errors[cfg.personField] : undefined);

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={record ? t('تعديل {0}', [cfg.noun]) : cfg.addLabel}
      description={cfg.explanation}
      footer={formFooter('settlement-form', busy, onClose, record ? t('حفظ التعديلات') : t('حفظ'))}
    >
      <form id="settlement-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {kind === 'debt' &&
          (record ? (
            <p className="text-xs text-slate-500">
              {t('النوع:')} <span className="font-semibold text-slate-700 dark:text-slate-200">{DEBT_TYPE_LABELS[form.debtType]}</span>
            </p>
          ) : (
            <div role="radiogroup" aria-label={t('نوع الدين')} className="grid grid-cols-2 gap-2">
              {(['simple', 'installment'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={form.debtType === v}
                  onClick={() => set('debtType', v)}
                  className={cn(
                    'rounded-xl border px-3 py-2.5 text-start text-sm font-semibold transition-colors',
                    form.debtType === v
                      ? 'border-brand-500 bg-brand-50/70 text-brand-800 ring-1 ring-brand-500 dark:bg-brand-500/10 dark:text-brand-200'
                      : 'border-slate-200 text-slate-700 hover:border-slate-300 dark:border-slate-700 dark:text-slate-200',
                  )}
                >
                  {DEBT_TYPE_LABELS[v]}
                  <span className="block text-xs font-normal text-slate-500">{v === 'simple' ? t('مبلغ واحد، تسدده وقت ما تقدر') : t('أقساط بمواعيد، مع فوائد أو رسوم إن وجدت')}</span>
                </button>
              ))}
            </div>
          ))}
        <TextField
          label={isLoan ? t('الجهة المقرضة أو الشخص') : cfg.personLabel}
          required
          maxLength={80}
          value={form.personName}
          onChange={(e) => set('personName', e.target.value)}
          error={err('personName')}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label={isLoan ? t('أصل القرض') : t('المبلغ')} required disabled={termsLocked} value={form.principal} onChange={(e) => set('principal', e.target.value)} error={errors.principal} />
          <TextField label={cfg.dateLabel} type="date" required disabled={termsLocked} value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        </div>
        {record ? (
          !record.affectsWallet && (
            <p className="rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-600 dark:bg-slate-800/50 dark:text-slate-400">
              {t('مسجل بدون التأثير على المحافظ: لم تُنشأ له حركة في أي محفظة، ولا يتغير ذلك بالتعديل. {0} يؤثر على المحفظة التي تختارها.', [cfg.repaymentNoun])}
            </p>
          )
        ) : (
          <fieldset className="flex flex-col gap-2" role="radiogroup" aria-label={t('التأثير على المحافظ')}>
            <legend className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">{t('التأثير على المحافظ')}</legend>
            {[
              { value: true, title: t('تسجيل مع التأثير على المحفظة'), hint: cfg.withWalletHint },
              { value: false, title: t('تسجيل فقط — بدون التأثير على المحافظ'), hint: cfg.recordOnlyHint },
            ].map((o) => (
              <label
                key={String(o.value)}
                className={cn(
                  'flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition-colors',
                  form.affectsWallet === o.value
                    ? 'border-brand-500 bg-brand-50/70 ring-1 ring-brand-500 dark:bg-brand-500/10'
                    : 'border-slate-200 hover:border-slate-300 dark:border-slate-700 dark:hover:border-slate-600',
                )}
              >
                <input type="radio" name="affectsWallet" className="mt-1 size-4 accent-brand-600" checked={form.affectsWallet === o.value} onChange={() => set('affectsWallet', o.value)} />
                <span className="text-[13px] leading-6 text-slate-800 dark:text-slate-100">
                  {o.title}
                  <span className="block text-xs leading-5 text-slate-500">{o.hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {form.affectsWallet && (
          <SelectField label={cfg.walletLabel} required value={form.walletId} onChange={(e) => set('walletId', e.target.value)} error={errors.walletId}>
            <option value="">{t('اختر المحفظة…')}</option>
            {selectableOptions(inCurrency(wallets.data), record?.walletId ?? undefined).map((o) => (
              <option key={o.id} value={o.id}>
                {optionLabel(o)}
              </option>
            ))}
          </SelectField>
        )}
        {isLoan ? (
          <>
            {termsLocked ? (
              <p className="rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-600 dark:bg-slate-800/50 dark:text-slate-400">
                {t('سُجلت دفعات على هذا القرض، فلا تتغير شروطه ولا أصله ولا تاريخه. يمكنك تعديل الأقساط القادمة التي لم يُدفع منها شيء من جدول الأقساط.')}
              </p>
            ) : (
              <>
                <LoanTermsFields form={terms} set={setTerm} errors={errors} />
                <LoanSchedulePreview principal={form.principal} date={form.date} terms={terms} />
              </>
            )}
            <SelectField label={t('محفظة السداد المعتادة')} value={form.repaymentWalletId} onChange={(e) => set('repaymentWalletId', e.target.value)} error={errors.repaymentWalletId} hint={t('اختياري — تُقترح عند تسجيل كل قسط')}>
              <option value="">{t('بدون')}</option>
              {selectableOptions(inCurrency(wallets.data), record?.repaymentWalletId ?? undefined).map((o) => (
                <option key={o.id} value={o.id}>
                  {optionLabel(o)}
                </option>
              ))}
            </SelectField>
          </>
        ) : (
          <TextField label={cfg.dueLabel} type="date" value={form.dueDate} onChange={(e) => set('dueDate', e.target.value)} error={errors.dueDate} hint={t('اختياري')} />
        )}
        <TextAreaField label={t('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

/** A choice shown as a selectable card (radio). */
function ChoiceCard({ name, checked, onChange, title, hint }: { name: string; checked: boolean; onChange: () => void; title: string; hint: string }) {
  return (
    <label
      className={cn(
        'flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition-colors',
        checked ? 'border-brand-500 bg-brand-50/70 ring-1 ring-brand-500 dark:bg-brand-500/10' : 'border-slate-200 hover:border-slate-300 dark:border-slate-700 dark:hover:border-slate-600',
      )}
    >
      <input type="radio" name={name} className="mt-1 size-4 accent-brand-600" checked={checked} onChange={onChange} />
      <span className="text-[13px] leading-6 text-slate-800 dark:text-slate-100">
        {title}
        <span className="block text-xs leading-5 text-slate-500">{hint}</span>
      </span>
    </label>
  );
}

/** What a payment did to a wallet, in words (debts). */
export function walletImpactText(p: RepaymentItem): string {
  if (p.walletImpact === 'none') return t('بدون أثر على المحفظة');
  if (p.walletImpact === 'kept') return t('حركة المحفظة لم تتغير مع التعديل: {0} من "{1}"', [formatMoney(p.walletTotal ?? '0'), p.walletName ?? '']);
  return t('خُصم {0} من "{1}"', [formatMoney(p.walletTotal ?? p.total ?? p.amount), p.walletName ?? '']);
}

/**
 * Record or edit a repayment (loan returned to me / debt paid back by me).
 * Debts: an explicit wallet-impact choice — record it with the wallet (deducted once) or without (paid outside the
 * app, e.g. before the loan was entered); correcting it either lets the wallet follow ("apply") or leaves the
 * wallet transaction as it is ("keep"). Installment loans: the installment it pays (or the oldest first) and,
 * optionally, its own principal / interest / fees split.
 */
export function RepaymentFormModal({
  kind,
  record,
  repayment,
  installment,
  partial = false,
  onClose,
}: {
  kind: SettlementKind;
  record: SettlementDetail;
  repayment?: RepaymentItem;
  /** Installment loans: pay this installment (the "mark as paid" / partial payment actions). */
  installment?: LoanInstallmentItem;
  /** With `installment`: a partial payment — the amount is entered (else the whole remaining amount: "mark as paid"). */
  partial?: boolean;
  onClose: () => void;
}) {
  const cfg = SETTLEMENT_CONFIG[kind];
  const wallets = useMasterList('wallets');
  const { addRepayment, updateRepayment } = useSettlementMutations(kind);
  const todayDate = today();
  const loan = record.loan ?? null;
  const debt = kind === 'debt';
  const installments = record.installments ?? [];
  // The installment an existing payment paid, when it paid exactly one.
  const paidOne = repayment?.installmentNumbers?.length === 1 ? installments.find((i) => i.number === repayment.installmentNumbers![0]) : undefined;
  // A retried save (a lost response, a double submit) records the payment once.
  const [requestId] = useState(newRequestId);
  const { form, set, errors, submit } = useEntityForm({
    // Default: the full remaining amount (a loan: the chosen installment's, else its next one's), today, the usual wallet.
    amount: repayment
      ? (repayment.total ?? repayment.amount)
      : installment
        ? partial
          ? ''
          : installment.remaining
        : loan
          ? (loan.nextInstallment?.remaining ?? loan.contractRemaining)
          : record.remaining,
    date: repayment?.date ?? (todayDate < record.date ? record.date : todayDate),
    walletId: String(repayment?.walletId ?? record.repaymentWalletId ?? record.walletId ?? ''),
    notes: repayment?.notes ?? '',
    affectsWallet: repayment ? repayment.walletId !== null : true,
    walletImpact: 'apply' as 'apply' | 'keep',
    installmentId: String(installment?.id ?? paidOne?.id ?? ''),
    manualSplit: false,
    principal: repayment && paidOne ? repayment.amount : '',
    interest: repayment && paidOne ? (repayment.interestPaid ?? '0') : '',
    fees: repayment && paidOne ? (repayment.feesPaid ?? '0') : '',
  });
  const target = installments.find((i) => String(i.id) === form.installmentId);
  // A manual split starts from the installment's own order (fees → interest → principal) for the amount.
  const startSplit = () => {
    if (!target) return;
    let rest = Money.isValid(form.amount) ? Money.of(form.amount) : Money.zero();
    const take = (part: string) => {
      const v = Money.min(Money.of(part), rest);
      rest = rest.minus(v);
      return v.toString();
    };
    const fees = take(Money.of(target.fees).minus(target.feesPaid).toString());
    const interest = take(Money.of(target.interest).minus(target.interestPaid).toString());
    set('fees', fees);
    set('interest', interest);
    set('principal', take(Money.of(target.principal).minus(target.principalPaid).toString()));
    set('manualSplit', true);
  };
  const busy = addRepayment.isPending || updateRepayment.isPending;
  const keep = !!repayment && form.walletImpact === 'keep';
  const withWallet = debt ? !keep && form.affectsWallet : true;
  const split = form.manualSplit && target ? { principal: form.principal || '0', interest: form.interest || '0', fees: form.fees || '0' } : undefined;
  const targetChanged = form.installmentId !== String(paidOne?.id ?? '');

  const prepare = (f: typeof form) => {
    if (!debt) return { amount: f.amount, date: f.date, notes: f.notes, walletId: f.walletId ? Number(f.walletId) : undefined };
    const target = f.installmentId ? { installmentId: Number(f.installmentId) } : {};
    if (!repayment) {
      return { amount: f.amount, date: f.date, notes: f.notes, affectsWallet: f.affectsWallet, walletId: f.affectsWallet && f.walletId ? Number(f.walletId) : undefined, requestId, ...target, split };
    }
    return {
      amount: f.amount,
      date: f.date,
      notes: f.notes,
      walletImpact: f.walletImpact,
      // Only what changed: a notes-only correction leaves the wallet alone.
      ...(f.walletImpact === 'apply' && f.affectsWallet !== (repayment.walletId !== null) ? { affectsWallet: f.affectsWallet } : {}),
      ...(f.walletImpact === 'apply' && f.affectsWallet && f.walletId && Number(f.walletId) !== repayment.walletId ? { walletId: Number(f.walletId) } : {}),
      ...(targetChanged || split ? target : {}),
      split,
    };
  };
  const onSubmit = repayment
    ? submit(
        debt ? debtRepaymentUpdateSchema : repaymentUpdateSchema,
        (data) => updateRepayment.mutateAsync({ id: record.id, repaymentId: repayment.id, patch: data }),
        t('تم حفظ {0}', [cfg.repaymentNoun]),
        onClose,
        prepare,
      )
    : submit(debt ? debtRepaymentCreateSchema : repaymentCreateSchema, (data) => addRepayment.mutateAsync({ id: record.id, body: data }), t('تم تسجيل {0}', [cfg.repaymentNoun]), onClose, prepare);

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size={debt ? 'md' : 'sm'}
      title={
        repayment
          ? t('تعديل {0}', [cfg.repaymentNoun])
          : installment
            ? t('دفعة على القسط {0} — {1}', [installment.number, record.personName])
            : `${loan ? t('تسجيل دفعة') : cfg.repayAction} — ${record.personName}`
      }
      footer={formFooter('repayment-form', busy, onClose, t('حفظ'))}
    >
      <form id="repayment-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {!repayment && !loan && (
          <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-slate-800/50 dark:text-slate-300">
            {t('المتبقي:')}{' '}<MoneyText value={record.remaining} className="font-semibold" />{' '}{t('من')}{' '}<MoneyText value={record.principal} />{t('. سجّل المبلغ كاملاً لإغلاق{0}{1}، أو جزءاً منه.', [' ', cfg.noun])}
          </p>
        )}
        {repayment && debt && (
          <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600 dark:bg-slate-800/50 dark:text-slate-300">
            {t('حالياً:')} {walletImpactText(repayment)}
          </p>
        )}
        {loan && (
          <div className="flex flex-col gap-2">
            <SelectField label={t('القسط')} value={form.installmentId} onChange={(e) => { set('installmentId', e.target.value); set('manualSplit', false); }} error={errors.installmentId}>
              <option value="">{t('تلقائي — الأقساط الأقدم أولاً')}</option>
              {installments
                .filter((i) => i.status !== 'paid' || String(i.id) === form.installmentId || i.id === paidOne?.id)
                .map((i) => (
                  <option key={i.id} value={i.id}>
                    {t('القسط {0} — {1} — المتبقي {2}', [i.number, formatShortDate(i.dueDate), formatMoney(i.remaining)])}
                  </option>
                ))}
            </SelectField>
            <p className="text-xs leading-5 text-slate-500">
              {target
                ? t('الدفعة على هذا القسط فقط: الرسوم ثم الفائدة ثم الأصل، أو التوزيع الذي تكتبه. الأصل فقط يقلل الدين، والفوائد والرسوم تُسجل مصروفاً.')
                : t('الدفعة تغطي الأقساط الأقدم أولاً: الرسوم ثم الفائدة ثم الأصل. الأصل فقط يقلل الدين، والفوائد والرسوم تُسجل مصروفاً.')}
            </p>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label={loan ? t('المبلغ المدفوع') : t('المبلغ')} required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} />
          <TextField label={t('تاريخ الدفع')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        </div>
        {target &&
          (form.manualSplit ? (
            <fieldset className="flex flex-col gap-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <legend className="px-1 text-sm font-semibold text-slate-700 dark:text-slate-200">{t('توزيع الدفعة على القسط')}</legend>
              <div className="grid gap-3 sm:grid-cols-3">
                <MoneyField label={t('الأصل')} value={form.principal} onChange={(e) => set('principal', e.target.value)} />
                <MoneyField label={t('الفائدة')} value={form.interest} onChange={(e) => set('interest', e.target.value)} />
                <MoneyField label={t('الرسوم')} value={form.fees} onChange={(e) => set('fees', e.target.value)} />
              </div>
              {errors.split && <p className="text-xs text-rose-600">{errors.split}</p>}
              <button type="button" className="self-start text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300" onClick={() => set('manualSplit', false)}>
                {t('التوزيع التلقائي حسب القسط')}
              </button>
            </fieldset>
          ) : (
            <button type="button" className="self-start text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300" onClick={startSplit}>
              {t('كتابة توزيع الأصل والفائدة والرسوم يدوياً')}
            </button>
          ))}

        {debt && repayment && (
          <fieldset className="flex flex-col gap-2" role="radiogroup" aria-label={t('أثر التعديل على المحفظة')}>
            <legend className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">{t('أثر التعديل على المحفظة')}</legend>
            <ChoiceCard
              name="walletImpact"
              checked={form.walletImpact === 'apply'}
              onChange={() => set('walletImpact', 'apply')}
              title={t('تطبيق / تصحيح أثر المحفظة')}
              hint={t('تتبع المحفظة الدفعة بعد التعديل: تُعدَّل حركتها نفسها، أو تُنشأ مرة واحدة إن لم تكن موجودة، أو تُحذف إذا اخترت بدون محفظة. لا يُخصم المبلغ مرتين.')}
            />
            <ChoiceCard
              name="walletImpact"
              checked={form.walletImpact === 'keep'}
              onChange={() => set('walletImpact', 'keep')}
              title={t('تعديل القسط فقط — بدون أثر على المحفظة')}
              hint={t('تتغير الدفعة والأقساط فقط. حركة المحفظة الحالية (إن وجدت) تبقى كما هي بمبلغها وتاريخها، ولا تُنشأ حركة جديدة.')}
            />
          </fieldset>
        )}
        {debt && !keep && (
          <fieldset className="flex flex-col gap-2" role="radiogroup" aria-label={t('التأثير على المحافظ')}>
            <legend className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">{t('التأثير على المحافظ')}</legend>
            <ChoiceCard
              name="affectsWallet"
              checked={form.affectsWallet}
              onChange={() => set('affectsWallet', true)}
              title={t('تسجيل مع التأثير على المحفظة')}
              hint={t('يُخصم المبلغ من المحفظة المختارة مرة واحدة؛ الفوائد والرسوم تُسجل مصروفاً.')}
            />
            <ChoiceCard
              name="affectsWallet"
              checked={!form.affectsWallet}
              onChange={() => set('affectsWallet', false)}
              title={t('تسجيل فقط — بدون التأثير على المحافظ')}
              hint={
                repayment
                  ? t('تُحذف حركة المحفظة ومصروف الفوائد والرسوم لهذه الدفعة إن وُجدا، ويبقى القسط مدفوعاً.')
                  : t('دفعته من قبل أو من مال لا يتابعه التطبيق (مثل أقساط قبل تسجيل القرض): يُسجل على القسط ولا يتغير رصيد أي محفظة.')
              }
            />
          </fieldset>
        )}
        {withWallet && (
          <SelectField label={cfg.repaymentWalletLabel} required value={form.walletId} onChange={(e) => set('walletId', e.target.value)} error={errors.walletId}>
            <option value="">{t('اختر المحفظة…')}</option>
            {selectableOptions(inCurrency(wallets.data), repayment?.walletId ?? undefined).map((o) => (
              <option key={o.id} value={o.id}>
                {optionLabel(o)}
              </option>
            ))}
          </SelectField>
        )}
        <TextAreaField label={t('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

/** Installments paid before the loan was entered: each one up to the chosen number is recorded paid, with no wallet impact. */
export function PriorInstallmentsModal({ record, onClose }: { record: SettlementDetail; onClose: () => void }) {
  const { priorInstallments } = useSettlementMutations('debt');
  const [requestId] = useState(newRequestId);
  const open = (record.installments ?? []).filter((i) => i.status !== 'paid');
  const { form, set, errors, submit } = useEntityForm({ throughNumber: String(open[0]?.number ?? '') });
  const chosen = open.filter((i) => i.number <= Number(form.throughNumber));
  const total = Money.sum(chosen.map((i) => i.remaining)).toString();
  const onSubmit = submit(
    priorInstallmentsSchema,
    (data) => priorInstallments.mutateAsync({ id: record.id, body: data }),
    t('تم تسجيل الأقساط السابقة'),
    onClose,
    (f) => ({ throughNumber: f.throughNumber, requestId }),
  );
  return (
    <Modal open onClose={onClose} busy={priorInstallments.isPending} size="sm" title={t('أقساط مدفوعة قبل تسجيل القرض')} footer={formFooter('prior-form', priorInstallments.isPending, onClose, t('تسجيل'))}>
      <form id="prior-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
          {t('تُسجل الأقساط المختارة مدفوعة بتاريخ استحقاقها، بدون أي أثر على المحافظ: لا يُخصم شيء من رصيدك الآن، لأن هذا المال دُفع قبل تسجيل القرض.')}
        </p>
        <SelectField label={t('مدفوعة حتى القسط')} required value={form.throughNumber} onChange={(e) => set('throughNumber', e.target.value)} error={errors.throughNumber}>
          {open.map((i) => (
            <option key={i.id} value={i.number}>
              {t('القسط {0} — {1}', [i.number, formatShortDate(i.dueDate)])}
            </option>
          ))}
        </SelectField>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          {t('{0} قسط بإجمالي', [chosen.length])} <MoneyText value={total} className="font-semibold" />
        </p>
      </form>
    </Modal>
  );
}
