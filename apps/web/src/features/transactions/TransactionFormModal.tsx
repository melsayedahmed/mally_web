import { Money, type Period, type TransferFeeQuote, isInPeriod, periodRange, quoteTransferFee, today, walletTransferFeeRule } from '@pfm/shared';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { cn } from '../../lib/cn';
import { useMasterList } from '../settings/hooks';
import { type PickerOption, optionLabel, selectableOptions } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { TX_CONFIG, type TxKind, type TxRow, refOf } from './config';
import { useTxMutations } from './hooks';
import { newRequestId } from '../../lib/request-id';

/** Default date: today when it falls in the selected month, otherwise that month's first day. */
function defaultDate(period: Period): string {
  const todayDate = today();
  return isInPeriod(todayDate, period) ? todayDate : periodRange(period).start;
}

export function TransactionFormModal({
  kind,
  row,
  period,
  defaultWalletId,
  onClose,
}: {
  kind: TxKind;
  row?: TxRow;
  period: Period;
  /** Preselected wallet for a new record (e.g. the wallet being viewed). */
  defaultWalletId?: number;
  onClose: () => void;
}) {
  const cfg = TX_CONFIG[kind];
  const wallets = useMasterList('wallets');
  const refs = useMasterList(cfg.refResource);
  const { create, update } = useTxMutations(kind);
  const ref = row ? refOf(row) : undefined;

  const { form, set, errors, submit } = useEntityForm({
    date: row?.date ?? defaultDate(period),
    amount: row?.amount ?? '',
    walletId: row ? String(row.walletId) : defaultWalletId ? String(defaultWalletId) : '',
    refId: ref ? String(ref.id) : '',
    notes: row?.notes ?? '',
    // "تطبيق رسوم العملية": on for a new expense from a wallet with fees; an edit starts from what it recorded.
    applyFee: row && 'applyFee' in row ? row.applyFee : true,
  });
  const busy = create.isPending || update.isPending;
  // One key per expense being entered: a retried or double-sent request returns the same expense and fee.
  const [requestId] = useState(() => newRequestId());

  // The wallet's fee (expenses only), as the server will work it out: from the wallet's saved rule,
  // paid by the wallet itself. An edit keeps the recorded fee unless the amount, the wallet or the
  // choice changes. The server recalculates it either way.
  const expenseRow = row && kind === 'expense' && 'feeAmount' in row ? row : null;
  const wallet = kind === 'expense' ? wallets.data?.find((w) => String(w.id) === form.walletId) : undefined;
  const walletHasFee = !!wallet?.transferFeeEnabled;
  const recordedFee = !!expenseRow && Money.of(expenseRow.feeAmount).isPositive();
  const showFee = kind === 'expense' && !!wallet && (walletHasFee || recordedFee);
  const amountValid = Money.isValid(form.amount) && Money.of(form.amount).isPositive();
  const refigured =
    !expenseRow ||
    String(expenseRow.walletId) !== form.walletId ||
    form.applyFee !== expenseRow.applyFee ||
    (amountValid && !Money.of(form.amount).eq(expenseRow.amount));
  let fee: TransferFeeQuote | null = null;
  let feeError: string | null = null;
  if (showFee && wallet && amountValid) {
    try {
      fee = refigured
        ? quoteTransferFee({ ...walletTransferFeeRule(wallet), payer: 'source' }, form.amount, form.applyFee)
        : { ...quoteTransferFee(null, form.amount), enabled: recordedFee, fee: expenseRow!.feeAmount };
    } catch (err) {
      feeError = err instanceof Error ? err.message : null;
    }
  }
  const feeCharged = !!fee && Money.of(fee.fee).isPositive();
  const total = fee ? Money.of(form.amount).plus(fee.fee).toString() : form.amount;

  const prepare = (f: typeof form) => ({
    date: f.date,
    amount: f.amount,
    walletId: f.walletId ? Number(f.walletId) : undefined,
    [cfg.refField]: f.refId ? Number(f.refId) : undefined,
    notes: f.notes,
    // Only the choice is sent — never a fee figure. Without a fee on the wallet, no fee is asked for.
    ...(kind === 'expense' ? { applyFee: showFee ? f.applyFee : false, ...(row ? {} : { requestId }) } : {}),
  });

  const onSubmit = row
    ? submit(cfg.updateSchema, (data) => update.mutateAsync({ id: row.id, patch: data }), `تم حفظ ${cfg.noun}`, onClose, prepare)
    : submit(cfg.createSchema, (data) => create.mutateAsync(data), kind === 'income' ? 'تم تسجيل الدخل' : 'تم تسجيل المصروف', onClose, prepare);

  const walletOptions = selectableOptions(wallets.data, row?.walletId);
  const refOptions = selectableOptions(refs.data as PickerOption[] | undefined, ref?.id);

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={row ? `تعديل ${cfg.noun}` : cfg.addLabel}
      description={
        kind === 'income'
          ? 'الدخل يزيد رصيد المحفظة ويُحتسب في دخل الشهر والسنة والادخار.'
          : 'المصروف يقلل رصيد المحفظة ويُحتسب في مصروفات الشهر وميزانية التصنيف.'
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            إلغاء
          </Button>
          <Button type="submit" form="tx-form" loading={busy}>
            {row ? 'حفظ التعديلات' : 'حفظ'}
          </Button>
        </>
      }
    >
      <form id="tx-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label="المبلغ" required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} />
          <TextField label="التاريخ" type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        </div>
        <SelectField
          label={cfg.refLabel}
          required
          value={form.refId}
          onChange={(e) => set('refId', e.target.value)}
          error={errors[cfg.refField]}
          disabled={refs.isPending}
        >
          <option value="">اختر {cfg.refLabel}…</option>
          {refOptions.map((o) => (
            <option key={o.id} value={o.id}>
              {optionLabel(o)}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="المحفظة"
          required
          value={form.walletId}
          onChange={(e) => {
            set('walletId', e.target.value);
            // A new expense starts every wallet's fee checked.
            if (!row) set('applyFee', true);
          }}
          error={errors.walletId}
          disabled={wallets.isPending}
        >
          <option value="">اختر المحفظة…</option>
          {walletOptions.map((o) => (
            <option key={o.id} value={o.id}>
              {optionLabel(o)}
            </option>
          ))}
        </SelectField>

        {showFee && (
          <>
            <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-700">
              <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-brand-600" checked={form.applyFee} onChange={(e) => set('applyFee', e.target.checked)} />
              <span>
                <span className="block font-semibold text-slate-800 dark:text-slate-100">تطبيق رسوم العملية</span>
                <span className="block text-xs leading-5 text-slate-500">سيتم تطبيق الرسوم المحددة لمحفظة «{wallet!.name}» على هذا المصروف. يمكنك إلغاء التحديد لتسجيله بدون رسوم.</span>
                {walletHasFee && !form.applyFee && <span className="mt-1 block text-xs text-slate-400">لهذا المصروف فقط — إعدادات رسوم المحفظة لا تتغير.</span>}
                {!walletHasFee && <span className="mt-1 block text-xs text-slate-400">المحفظة لم تعد تفرض رسوماً؛ الرسوم المسجلة تبقى ما لم تلغِ التحديد أو تغيّر المبلغ.</span>}
              </span>
            </label>
            {feeError && <p className="rounded-xl bg-rose-50 p-3 text-xs text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">{feeError}</p>}
            {!fee && !feeError && (
              <p className="rounded-xl border border-dashed border-slate-200 p-3 text-xs text-slate-500 dark:border-slate-700">أدخل المبلغ لعرض الرسوم وإجمالي الخصم من المحفظة.</p>
            )}
            {fee && (
              <div
                aria-live="polite"
                className={cn(
                  'rounded-xl border p-3 text-sm',
                  feeCharged ? 'border-amber-200 bg-amber-50 dark:border-amber-900/60 dark:bg-amber-950/30' : 'border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800/50',
                )}
              >
                <p className={cn('mb-2 text-xs font-medium', feeCharged ? 'text-amber-800 dark:text-amber-300' : 'text-slate-500')}>
                  ملخص المصروف{expenseRow && !refigured ? ' (الرسوم المسجلة)' : ''}
                </p>
                <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-[13px]">
                  <dt className="text-slate-600 dark:text-slate-400">مبلغ المصروف</dt>
                  <dd className="text-end">
                    <MoneyText value={form.amount} />
                  </dd>
                  <dt className="text-slate-600 dark:text-slate-400">رسوم العملية</dt>
                  <dd className="text-end">{form.applyFee ? 'مطبقة' : 'غير مطبقة'}</dd>
                  <dt className="text-slate-600 dark:text-slate-400">
                    الرسوم
                    {refigured && fee.limit && <span className="ms-1 text-[11px]">({fee.limit === 'min' ? 'الحد الأدنى' : 'الحد الأقصى'}؛ المحسوب {fee.calculatedFee})</span>}
                  </dt>
                  <dd className="text-end font-semibold">
                    <MoneyText value={fee.fee} />
                  </dd>
                  <dt className="text-slate-600 dark:text-slate-400">إجمالي الخصم من «{wallet!.name}»</dt>
                  <dd className="text-end font-semibold">
                    <MoneyText value={total} />
                  </dd>
                </dl>
                {feeCharged && <p className="mt-2 text-[11px] text-slate-500">تُسجل الرسوم مصروفاً منفصلاً تحت «رسوم التحويل»؛ المصروف نفسه يبقى بمبلغه وتصنيفه.</p>}
                {expenseRow && refigured && <p className="mt-1 text-[11px] text-amber-800 dark:text-amber-300">تغيير المبلغ أو المحفظة أو اختيار الرسوم يعيد حساب الرسوم بإعدادات المحفظة الحالية.</p>}
              </div>
            )}
          </>
        )}

        <TextAreaField
          label="ملاحظات"
          value={form.notes}
          onChange={(e) => set('notes', e.target.value)}
          error={errors.notes}
          placeholder={kind === 'income' ? 'مثال: قبض اليوم' : 'مثال: تفويل العربية'}
        />
      </form>
    </Modal>
  );
}
