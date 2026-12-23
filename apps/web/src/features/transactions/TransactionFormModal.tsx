import { Money, TAG_COLORS, type Period, type TransferFeeQuote, addDays, isInPeriod, periodRange, quoteTransferFee, today, paymentFeeRule } from '@pfm/shared';
import { type ReactNode, useState } from 'react';
import { CreditCard } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { MoneyCurrency } from '../../lib/currency';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Skeleton } from '../../components/ui/States';
import { DESKTOP_QUERY, useMediaQuery } from '../../lib/media';
import { CurrencyTag } from '../currency/ui';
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
import { useInstruments } from '../instruments/hooks';
import { useCurrencies, useExchangeRates } from '../currency/hooks';
import { ForeignPaymentFields, savedRateFor, useForeignConfirm, walletAmountFor } from './ForeignPayment';
import { instrumentAfterWalletChange, instrumentLabel, parsePayFrom, payFromOptions, payFromValue } from '../instruments/logic';

/** Default date: today when it falls in the selected month, otherwise that month's first day. */
function defaultDate(period: Period): string {
  const todayDate = today();
  return isInPeriod(todayDate, period) ? todayDate : periodRange(period).start;
}

/** An expense paid in another currency (0142), or null. */
function foreignOf(row: TxRow | undefined) {
  return row && 'originalAmount' in row && row.originalAmount ? row : null;
}

/** What a new record keeps when its type is switched (expense ⇄ income) on the phone form. */
export interface TxCarry {
  amount: string;
  date: string;
  walletId: string;
  notes: string;
  tagIds: number[];
}

export function TransactionFormModal({
  kind,
  row,
  period,
  defaultWalletId,
  initial,
  onSwitchKind,
  onClose,
}: {
  kind: TxKind;
  row?: TxRow;
  period: Period;
  /** Preselected wallet for a new record (e.g. the wallet being viewed). */
  defaultWalletId?: number;
  /** A new record's starting values (after a switch of type). */
  initial?: TxCarry;
  /** Phones and tablets, a new record: offer expense ⇄ income at the top of the form. */
  onSwitchKind?: (kind: TxKind, carry: TxCarry) => void;
  onClose: () => void;
}) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const cfg = TX_CONFIG[kind];
  const wallets = useMasterList('wallets');
  const refs = useMasterList(cfg.refResource);
  const { create, update } = useTxMutations(kind);
  const ref = row ? refOf(row) : undefined;

  const { form, set, errors, submit } = useEntityForm({
    date: row?.date ?? initial?.date ?? defaultDate(period),
    // An edit of a purchase in another currency starts from what was paid (not the wallet's amount).
    amount: foreignOf(row)?.originalAmount ?? row?.amount ?? initial?.amount ?? '',
    walletId: row ? String(row.walletId) : initial?.walletId ? initial.walletId : defaultWalletId ? String(defaultWalletId) : '',
    refId: ref ? String(ref.id) : '',
    // Expenses: an optional subcategory of the category.
    subcategoryId: row && 'subcategoryId' in row && row.subcategoryId ? String(row.subcategoryId) : '',
    notes: row?.notes ?? initial?.notes ?? '',
    // "تطبيق رسوم العملية": on for a new expense from a wallet with fees; an edit starts from what it recorded.
    applyFee: row && 'applyFee' in row ? row.applyFee : true,
    // The payment instrument it was made with (optional; never part of any figure).
    instrumentId: row?.instrumentId ? String(row.instrumentId) : '',
    // «الشراء كان بعملة تانية» (expenses): the amount field then holds what was paid, in foreignCurrency.
    foreignOn: !!foreignOf(row),
    foreignCurrency: foreignOf(row)?.originalCurrency ?? '',
    foreignRate: foreignOf(row)?.originalRate ?? '',
  });

  const instruments = useInstruments();
  /** Another wallet: its instrument is kept only if it is one of the new wallet's active instruments. */
  const chooseWallet = (id: string) => {
    set('walletId', id);
    set('instrumentId', instrumentAfterWalletChange(instruments.data, form.instrumentId, id));
    // A new expense starts every wallet's fee checked.
    if (!row) set('applyFee', true);
  };
  /** «دفعت من»: a wallet, or one of its cards / apps — choosing the card chooses its wallet with it. */
  const choosePayFrom = (value: string) => {
    const { walletId, instrumentId } = parsePayFrom(value);
    if (walletId !== form.walletId) chooseWallet(walletId);
    set('instrumentId', instrumentId);
  };
  // Tags (organising only): saved after the record, as the record's own small change; never part of the record itself.
  const allTags = useTransactionTags();
  const setTags = useSetTransactionTags(kind);
  const { create: createTag } = useTagMutations();
  const initialTags = row?.tags.map((x) => x.id) ?? [];
  const [tagIds, setTagIds] = useState<number[]>(initialTags.length ? initialTags : (initial?.tagIds ?? []));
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
  // Another currency: what the wallet loses is the conversion of what was paid; every figure below uses it.
  const walletCurrency = wallets.data?.find((w) => String(w.id) === form.walletId)?.currency ?? row?.currency ?? '';
  const foreignOn = kind === 'expense' && form.foreignOn && !!walletCurrency && !!form.foreignCurrency && form.foreignCurrency !== walletCurrency;
  const walletAmount = foreignOn ? walletAmountFor(form.amount, form.foreignCurrency, walletCurrency, form.foreignRate) : form.amount;
  const currencies = useCurrencies();
  const rates = useExchangeRates();
  const choices = [...new Set([...(currencies.data?.inUse ?? []), ...(currencies.data?.available ?? [])])];
  /** Another currency on: its currency (one in use first) and the latest saved rate for the pair. */
  const toggleForeign = (on: boolean) => {
    set('foreignOn', on);
    if (!on) return;
    const code = form.foreignCurrency && form.foreignCurrency !== walletCurrency ? form.foreignCurrency : (choices.find((c) => c !== walletCurrency) ?? '');
    set('foreignCurrency', code);
    if (!form.foreignRate) set('foreignRate', savedRateFor(rates.data, code, walletCurrency, form.date));
  };
  const chooseForeignCurrency = (code: string) => {
    set('foreignCurrency', code);
    set('foreignRate', savedRateFor(rates.data, code, walletCurrency, form.date));
  };
  // The payment method's own fee (InstaPay's) replaces the wallet's when it has one.
  const instrument = form.instrumentId ? instruments.data?.find((i) => String(i.id) === form.instrumentId) : undefined;
  const walletHasFee = !!wallet?.transferFeeEnabled || !!instrument?.transferFeeEnabled;
  const recordedFee = !!expenseRow && Money.of(expenseRow.feeAmount).isPositive();
  const showFee = kind === 'expense' && !!wallet && (walletHasFee || recordedFee);
  const amountValid = Money.isValid(walletAmount) && Money.of(walletAmount).isPositive();
  const refigured =
    !expenseRow ||
    String(expenseRow.walletId) !== form.walletId ||
    form.applyFee !== expenseRow.applyFee ||
    form.instrumentId !== (expenseRow.instrumentId ? String(expenseRow.instrumentId) : '') ||
    (amountValid && !Money.of(walletAmount).eq(expenseRow.amount));
  let fee: TransferFeeQuote | null = null;
  let feeError: string | null = null;
  if (showFee && wallet && amountValid) {
    try {
      fee = refigured
        ? quoteTransferFee({ ...paymentFeeRule(wallet, instrument), payer: 'source' }, walletAmount, form.applyFee)
        : { ...quoteTransferFee(null, walletAmount), enabled: recordedFee, fee: expenseRow!.feeAmount };
    } catch (err) {
      feeError = err instanceof Error ? err.message : null;
    }
  }
  const feeCharged = !!fee && Money.of(fee.fee).isPositive();
  const total = fee ? Money.of(walletAmount).plus(fee.fee).toString() : walletAmount;

  const prepare = (f: typeof form) => ({
    date: f.date,
    // Another currency: the wallet's amount (the server works it out again from what was paid and the rate).
    amount: foreignOn ? walletAmount || f.amount : f.amount,
    ...(kind === 'expense'
      ? { foreign: foreignOn ? { amount: f.amount, currency: f.foreignCurrency, rate: f.foreignRate } : foreignOf(row) ? null : undefined }
      : {}),
    walletId: f.walletId ? Number(f.walletId) : undefined,
    [cfg.refField]: f.refId ? Number(f.refId) : undefined,
    // None on a new expense is left out; on an edit, none takes it off.
    ...(kind === 'expense' ? { subcategoryId: f.subcategoryId ? Number(f.subcategoryId) : row ? null : undefined } : {}),
    notes: f.notes,
    // None on a new record is left out; on an edit, none removes the one it had.
    instrumentId: f.instrumentId ? Number(f.instrumentId) : row ? null : undefined,
    // Only the choice is sent — never a fee figure. Without a fee on the wallet, no fee is asked for.
    ...(kind === 'expense' ? { applyFee: showFee ? f.applyFee : false } : {}),
    ...(row ? {} : { requestId }),
  });

  const confirmRate = useForeignConfirm({
    active: foreignOn,
    amount: form.amount,
    currency: form.foreignCurrency,
    rate: form.foreignRate,
    walletCurrency,
    walletName: wallets.data?.find((w) => String(w.id) === form.walletId)?.name ?? '',
    walletAmount,
    onRate: (v) => set('foreignRate', v),
  });
  const onSubmit = row
    ? submit(cfg.updateSchema, async (data) => withTags(await update.mutateAsync({ id: row.id, patch: data })), (saved) => txSavedMessage(kind, 'updated', saved as TxRow), onClose, prepare)
    : submit(cfg.createSchema, async (data) => withTags(await create.mutateAsync(data)), (saved) => txSavedMessage(kind, 'created', saved as TxRow), onClose, prepare);

  // A record stays in its currency: an edit can move it only to another wallet of that currency.
  const walletOptions = selectableOptions(row ? inCurrency(wallets.data, row.currency) : wallets.data, row?.walletId);
  const selected = wallets.data?.find((w) => String(w.id) === form.walletId);
  // One list: each wallet, then the cards / apps that reach its money (the record's own kept on its own wallet).
  const payFrom = payFromOptions(
    walletOptions,
    instruments.data,
    row ? { walletId: row.walletId, instrumentId: row.instrumentId ?? null } : null,
  );
  const hasInstruments = payFrom.some((o) => o.instrument);
  const payFromLabel = kind === 'expense' ? t('دفعت من') : t('استلمت في');
  const payFromHint = hasInstruments
    ? kind === 'expense'
      ? t('المحفظة، أو الكارت أو التطبيق الذي دفعت به منها — الرصيد يتغير في المحفظة وحدها.')
      : t('المحفظة، أو الكارت أو التطبيق الذي استلمت عليه — الرصيد يتغير في المحفظة وحدها.')
    : undefined;
  const payFromError = errors.walletId ?? errors.instrumentId;
  const refOptions = selectableOptions(refs.data as PickerOption[] | undefined, ref?.id);
  /** Another category: its subcategory (if any) goes with the old one. */
  const chooseRef = (id: string) => {
    if (id !== form.refId) set('subcategoryId', '');
    set('refId', id);
  };
  const subOptions =
    kind === 'expense' ? ((refs.data as { id: number; subcategories?: { id: number; name: string }[] }[] | undefined)?.find((c) => String(c.id) === form.refId)?.subcategories ?? []) : [];
  const subLabel = t('التصنيف الفرعي (اختياري)');

  const foreignBlock =
    kind === 'expense' && walletCurrency ? (
      <ForeignPaymentFields
        on={form.foreignOn}
        onToggle={toggleForeign}
        currency={form.foreignCurrency}
        onCurrency={chooseForeignCurrency}
        rate={form.foreignRate}
        onRate={(v) => set('foreignRate', v)}
        walletCurrency={walletCurrency}
        walletName={selected?.name ?? ''}
        currencies={choices}
        walletAmount={walletAmount}
        errors={errors}
      />
    ) : null;

  const feeBlock = (
    <>
      {foreignBlock}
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
                  <MoneyText value={walletAmount} />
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
    </>
  );
  const notesField = (
    <TextAreaField
      label={t('ملاحظات')}
      value={form.notes}
      onChange={(e) => set('notes', e.target.value)}
      error={errors.notes}
      placeholder={kind === 'income' ? t('مثال: قبض اليوم') : t('مثال: تفويل العربية')}
    />
  );
  const tagsBlock = (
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
  );

  return (
    <>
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
      <form id="tx-form" noValidate onSubmit={confirmRate.guard(onSubmit)} className="flex flex-col gap-4">
        {desktop ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <MoneyField label={t('المبلغ')} required currency={foreignOn ? form.foreignCurrency : (selected?.currency ?? row?.currency)} value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} />
              <TextField label={t('التاريخ')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
            </div>
            <SelectField
              label={cfg.refLabel}
              required
              value={form.refId}
              onChange={(e) => chooseRef(e.target.value)}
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
            {subOptions.length > 0 && (
              <SelectField label={subLabel} value={form.subcategoryId} onChange={(e) => set('subcategoryId', e.target.value)} error={errors.subcategoryId}>
                <option value="">{t('بدون — التصنيف الرئيسي فقط')}</option>
                {subOptions.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </SelectField>
            )}
            <SelectField
              label={hasInstruments ? payFromLabel : t('المحفظة')}
              required
              value={payFromValue(form.walletId, form.instrumentId)}
              onChange={(e) => choosePayFrom(e.target.value)}
              error={payFromError}
              hint={payFromHint}
              disabled={wallets.isPending}
            >
              <option value="">{t('اختر المحفظة…')}</option>
              {payFrom.map((p) => {
                const o = walletOptions.find((w) => w.id === p.walletId)!;
                return (
                  <option key={p.value} value={p.value}>
                    {p.instrument ? `${walletOptionLabel(o)} · ${instrumentLabel(p.instrument)}` : walletOptionLabel(o)}
                  </option>
                );
              })}
            </SelectField>
            {feeBlock}
            {notesField}
            {tagsBlock}
          </>
        ) : (
          // Phones and tablets: the amount first (the phone's own keyboard), then choices as chips.
          <>
            {onSwitchKind && !row && (
              <div role="radiogroup" aria-label={t('نوع العملية')} className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800/70">
                {(['expense', 'income'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={kind === k}
                    onClick={() => k !== kind && onSwitchKind(k, { amount: form.amount, date: form.date, walletId: form.walletId, notes: form.notes, tagIds })}
                    className={cn(
                      'h-10 rounded-lg text-sm font-bold transition-colors',
                      kind === k
                        ? cn('bg-white shadow-xs dark:bg-slate-900', k === 'expense' ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400')
                        : 'text-slate-500 dark:text-slate-400',
                    )}
                  >
                    {k === 'expense' ? t('مصروف') : t('دخل')}
                  </button>
                ))}
              </div>
            )}
            <MoneyField hero label={t('المبلغ')} required currency={foreignOn ? form.foreignCurrency : (selected?.currency ?? row?.currency)} value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} />
            <ChoiceChips label={cfg.refLabel} required error={errors[cfg.refField]} loading={refs.isPending}>
              {refOptions.map((o) => (
                <Choice key={o.id} on={form.refId === String(o.id)} onPick={() => chooseRef(String(o.id))}>
                  {'color' in o && typeof o.color === 'string' && <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: o.color }} aria-hidden />}
                  {optionLabel(o)}
                </Choice>
              ))}
            </ChoiceChips>
            {subOptions.length > 0 && (
              <ChoiceChips label={subLabel} error={errors.subcategoryId} scroll>
                <Choice on={form.subcategoryId === ''} onPick={() => set('subcategoryId', '')}>
                  {t('بدون')}
                </Choice>
                {subOptions.map((o) => (
                  <Choice key={o.id} on={form.subcategoryId === String(o.id)} onPick={() => set('subcategoryId', String(o.id))}>
                    {o.name}
                  </Choice>
                ))}
              </ChoiceChips>
            )}
            <ChoiceChips label={hasInstruments ? payFromLabel : t('المحفظة')} required error={payFromError} loading={wallets.isPending} scroll>
              {payFrom.map((p) => {
                const o = walletOptions.find((w) => w.id === p.walletId)!;
                const on = payFromValue(form.walletId, form.instrumentId) === p.value;
                return p.instrument ? (
                  // A card / app of the wallet before it: its name, and the wallet whose balance it changes.
                  <Choice key={p.value} on={on} onPick={() => choosePayFrom(p.value)} card>
                    <span className="flex items-center gap-1.5 font-bold">
                      <CreditCard className="size-3.5 shrink-0" aria-hidden /> {instrumentLabel(p.instrument)}
                    </span>
                    <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">{optionLabel(o)}</span>
                  </Choice>
                ) : (
                  <Choice key={p.value} on={on} onPick={() => choosePayFrom(p.value)} card>
                    <span className="flex items-center gap-1.5 font-bold">
                      {optionLabel(o)} <CurrencyTag currency={o.currency} />
                    </span>
                    <MoneyCurrency currency={o.currency}>
                      <MoneyText value={o.balance.balance} className="text-xs font-semibold text-slate-500 dark:text-slate-400" />
                    </MoneyCurrency>
                  </Choice>
                );
              })}
            </ChoiceChips>
            {payFromHint && <p className="-mt-2 text-xs leading-5 text-slate-500">{payFromHint}</p>}
            {feeBlock}
            <DateChoice value={form.date} onChange={(d) => set('date', d)} error={errors.date} />
            {notesField}
            {tagsBlock}
          </>
        )}
      </form>
    </Modal>
    {confirmRate.dialog}
    </>
  );
}

// ---------------------------------------------------------------- phone layout pieces

/** One required choice shown as chips (a radio group); `scroll`: one row that scrolls sideways (wallet cards). */
function ChoiceChips({ label, required, error, loading, scroll = false, children }: { label: string; required?: boolean; error?: string; loading?: boolean; scroll?: boolean; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-semibold text-slate-700 dark:text-slate-300">
          {label}
          {required && (
            <span className="ms-0.5 text-rose-500" aria-hidden>
              *
            </span>
          )}
        </span>
        {error && (
          <span role="alert" className="text-xs font-semibold text-rose-600 dark:text-rose-400">
            {error}
          </span>
        )}
      </div>
      {loading ? (
        <Skeleton className="h-11 rounded-xl" />
      ) : (
        <div role="radiogroup" aria-label={label} aria-required={required} aria-invalid={!!error} className={cn('flex gap-2', scroll ? '-mx-5 overflow-x-auto px-5 pb-1 [scrollbar-width:none]' : 'flex-wrap')}>
          {children}
        </div>
      )}
    </div>
  );
}

function Choice({ on, onPick, card = false, children }: { on: boolean; onPick: () => void; card?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onPick}
      className={cn(
        'shrink-0 border text-sm font-semibold transition-colors',
        card ? 'flex min-w-[8.5rem] flex-col items-start gap-1 rounded-xl px-3 py-2.5 text-start' : 'inline-flex h-10 items-center gap-1.5 rounded-full px-3.5',
        on ? 'border-brand-500 bg-brand-500/10 text-brand-800 ring-1 ring-brand-500 dark:text-brand-200' : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200',
      )}
    >
      {children}
    </button>
  );
}

/** The date: today, yesterday, or any other day (the phone's own date picker). */
function DateChoice({ value, onChange, error }: { value: string; onChange: (date: string) => void; error?: string }) {
  const now = today();
  const yesterday = addDays(now, -1);
  const [other, setOther] = useState(value !== now && value !== yesterday);
  const pick = (d: string) => {
    setOther(false);
    onChange(d);
  };
  return (
    <div className="flex flex-col gap-2">
      <ChoiceChips label={t('التاريخ')} required error={other ? undefined : error}>
        <Choice on={!other && value === now} onPick={() => pick(now)}>
          {t('اليوم')}
        </Choice>
        <Choice on={!other && value === yesterday} onPick={() => pick(yesterday)}>
          {t('أمس')}
        </Choice>
        <Choice on={other} onPick={() => setOther(true)}>
          {t('تاريخ آخر')}
        </Choice>
      </ChoiceChips>
      {other && <TextField label={t('اختر التاريخ')} type="date" required value={value} onChange={(e) => onChange(e.target.value)} error={error} />}
    </div>
  );
}
