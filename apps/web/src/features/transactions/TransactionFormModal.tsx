import { Money, TAG_COLORS, type Period, type TransferFeeQuote, isInPeriod, periodRange, quoteTransferFee, today, walletTransferFeeRule } from '@pfm/shared';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { MoneyCurrency } from '../../lib/currency';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { cn } from '../../lib/cn';
import { useMasterList } from '../settings/hooks';
import { type PickerOption, optionLabel, selectableOptions, inCurrency, walletOptionLabel } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { TX_CONFIG, type TxKind, type TxRow, refOf } from './config';
import { useTxMutations } from './hooks';
import { txSavedMessage } from './messages';
import { TagPicker, useSetTransactionTags, useTagMutations, useTransactionTags } from '../tags/ui';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { newRequestId } from '../../lib/request-id';
import { t } from '@pfm/shared';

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
  // Tags (organising only): saved after the record, as the record's own small change; never part of the record itself.
  const allTags = useTransactionTags();
  const setTags = useSetTransactionTags(kind);
  const { create: createTag } = useTagMutations();
  const initialTags = row?.tags.map((x) => x.id) ?? [];
  const [tagIds, setTagIds] = useState<number[]>(initialTags);
  const toast = useToast();
  const tagsChanged = tagIds.length !== initialTags.length || tagIds.some((id) => !initialTags.includes(id));
  const withTags = async <T extends { id: number }>(saved: T): Promise<T> => {
    if (!tagsChanged) return saved;
    try {
      await setTags.mutateAsync({ id: saved.id, tagIds });
    } catch (e) {
      toast.error(e instanceof ApiError ? t('حُفظت العملية لكن تعذر حفظ الوسوم: {0}', [e.message]) : t('حُفظت العملية لكن تعذر حفظ الوسوم'));
    }
    return saved;
  };
  const busy = create.isPending || update.isPending || setTags.isPending;
  // One key per record being entered: a retried or double-sent request returns the same record (and fee).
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
    ...(kind === 'expense' ? { applyFee: showFee ? f.applyFee : false } : {}),
    ...(row ? {} : { requestId }),
  });

  const onSubmit = row
    ? submit(cfg.updateSchema, async (data) => withTags(await update.mutateAsync({ id: row.id, patch: data })), (saved) => txSavedMessage(kind, 'updated', saved as TxRow), onClose, prepare)
    : submit(cfg.createSchema, async (data) => withTags(await create.mutateAsync(data)), (saved) => txSavedMessage(kind, 'created', saved as TxRow), onClose, prepare);

  // A record stays in its currency: an edit can move it only to another wallet of that currency.
  const walletOptions = selectableOptions(row ? inCurrency(wallets.data, row.currency) : wallets.data, row?.walletId);
  const selected = wallets.data?.find((w) => String(w.id) === form.walletId);
  const refOptions = selectableOptions(refs.data as PickerOption[] | undefined, ref?.id);

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={row ? t('تعديل {0}', [cfg.noun]) : cfg.addLabel}
      description={
        kind === 'income'
          ? t('الدخل يزيد رصيد المحفظة ويُحتسب في دخل الشهر والسنة والادخار.')
          : t('المصروف يقلل رصيد المحفظة ويُحتسب في مصروفات الشهر وميزانية التصنيف.')
      }
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="tx-form" loading={busy}>
            {row ? t('حفظ التعديلات') : t('حفظ')}
          </Button>
        </>
      }
    >
      <form id="tx-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label={t('المبلغ')} required currency={selected?.currency ?? row?.currency} value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} />
          <TextField label={t('التاريخ')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        </div>
        <SelectField
          label={cfg.refLabel}
          required
          value={form.refId}
          onChange={(e) => set('refId', e.target.value)}
          error={errors[cfg.refField]}
          disabled={refs.isPending}
        >
          <option value="">{t('اختر {0}…', [cfg.refLabel])}</option>
          {refOptions.map((o) => (
            <option key={o.id} value={o.id}>
              {optionLabel(o)}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={t('المحفظة')}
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
          <option value="">{t('اختر المحفظة…')}</option>
          {walletOptions.map((o) => (
            <option key={o.id} value={o.id}>
              {walletOptionLabel(o)}
            </option>
          ))}
        </SelectField>

        {showFee && (
          <MoneyCurrency currency={wallet?.currency}>
            <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-700">
              <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-brand-600" checked={form.applyFee} onChange={(e) => set('applyFee', e.target.checked)} />
              <span>
                <span className="block font-semibold text-slate-800 dark:text-slate-100">{t('تطبيق رسوم العملية')}</span>
                <span className="block text-xs leading-5 text-slate-500">{t('سيتم تطبيق الرسوم المحددة لمحفظة «{0}» على هذا المصروف. يمكنك إلغاء التحديد لتسجيله بدون رسوم.', [wallet!.name])}</span>
                {walletHasFee && !form.applyFee && <span className="mt-1 block text-xs text-slate-400">{t('لهذا المصروف فقط — إعدادات رسوم المحفظة لا تتغير.')}</span>}
                {!walletHasFee && <span className="mt-1 block text-xs text-slate-400">{t('المحفظة لم تعد تفرض رسوماً؛ الرسوم المسجلة تبقى ما لم تلغِ التحديد أو تغيّر المبلغ.')}</span>}
              </span>
            </label>
            {feeError && <p className="rounded-xl bg-rose-50 p-3 text-xs text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">{feeError}</p>}
            {!fee && !feeError && (
              <p className="rounded-xl border border-dashed border-slate-200 p-3 text-xs text-slate-500 dark:border-slate-700">{t('أدخل المبلغ لعرض الرسوم وإجمالي الخصم من المحفظة.')}</p>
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
                  {t('ملخص المصروف')}{expenseRow && !refigured ? t(' (الرسوم المسجلة)') : ''}
                </p>
                <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-[13px]">
                  <dt className="text-slate-600 dark:text-slate-400">{t('مبلغ المصروف')}</dt>
                  <dd className="text-end">
                    <MoneyText value={form.amount} />
                  </dd>
                  <dt className="text-slate-600 dark:text-slate-400">{t('رسوم العملية')}</dt>
                  <dd className="text-end">{form.applyFee ? t('مطبقة') : t('غير مطبقة')}</dd>
                  <dt className="text-slate-600 dark:text-slate-400">
                    {t('الرسوم')}
                    {refigured && fee.limit && <span className="ms-1 text-[11px]">({fee.limit === 'min' ? t('الحد الأدنى') : t('الحد الأقصى')}{t('؛ المحسوب {0})', [fee.calculatedFee])}</span>}
                  </dt>
                  <dd className="text-end font-semibold">
                    <MoneyText value={fee.fee} />
                  </dd>
                  <dt className="text-slate-600 dark:text-slate-400">{t('إجمالي الخصم من «{0}»', [wallet!.name])}</dt>
                  <dd className="text-end font-semibold">
                    <MoneyText value={total} />
                  </dd>
                </dl>
                {feeCharged && <p className="mt-2 text-[11px] text-slate-500">{t('تُسجل الرسوم مصروفاً منفصلاً تحت «رسوم التحويل»؛ المصروف نفسه يبقى بمبلغه وتصنيفه.')}</p>}
                {expenseRow && refigured && <p className="mt-1 text-[11px] text-amber-800 dark:text-amber-300">{t('تغيير المبلغ أو المحفظة أو اختيار الرسوم يعيد حساب الرسوم بإعدادات المحفظة الحالية.')}</p>}
              </div>
            )}
          </MoneyCurrency>
        )}

        <TextAreaField
          label={t('ملاحظات')}
          value={form.notes}
          onChange={(e) => set('notes', e.target.value)}
          error={errors.notes}
          placeholder={kind === 'income' ? t('مثال: قبض اليوم') : t('مثال: تفويل العربية')}
        />

        <div>
          <p className="mb-1.5 text-sm font-medium text-slate-700 dark:text-slate-300">
            {t('الوسوم')} <span className="font-normal text-slate-400">{t('(اختياري، للتنظيم فقط)')}</span>
          </p>
          {allTags.isError ? (
            <p className="text-xs text-rose-600 dark:text-rose-400">{t('تعذر تحميل الوسوم')}</p>
          ) : (
            <TagPicker
              tags={allTags.data ?? []}
              selected={tagIds}
              onChange={setTagIds}
              busy={allTags.isPending || createTag.isPending}
              onCreate={(name) =>
                createTag.mutate(
                  { name, color: TAG_COLORS[(allTags.data?.length ?? 0) % TAG_COLORS.length]! },
                  {
                    onSuccess: (list) => {
                      const made = list.find((x) => x.name.trim() === name.trim());
                      if (made) setTagIds((ids) => [...ids, made.id]);
                    },
                    onError: (e) => toast.error(e instanceof ApiError ? e.message : t('تعذر إنشاء الوسم')),
                  },
                )
              }
            />
          )}
        </div>
      </form>
    </Modal>
  );
}
