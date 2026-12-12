import {
  Money,
  type TransferFeeQuote,
  type TransferListItem,
  balancesAfterTransfer,
  quoteTransferFee,
  today,
  transferCreateSchema,
  transferUpdateSchema,
  paymentFeeRule,
} from '@pfm/shared';
import { ArrowLeft } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { cn } from '../../lib/cn';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { useMasterList } from '../settings/hooks';
import { selectableOptions, walletOptionLabel } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { useTransferMutations } from './hooks';
import { transferSavedMessage } from '../transactions/messages';
import { newRequestId } from '../../lib/request-id';
import { t } from '@pfm/shared';
import { useInstruments } from '../instruments/hooks';
import { instrumentAfterWalletChange, instrumentLabel, parsePayFrom, payFromOptions, payFromValue } from '../instruments/logic';

import { type ConversionValue, ConversionFields, ConversionReview, conversionOf, conversionPayload, emptyConversion, useConversion } from '../currency/ConversionFields';

export function TransferFormModal({
  transfer,
  defaultFromId,
  onClose,
}: {
  transfer?: TransferListItem;
  defaultFromId?: number;
  onClose: () => void;
}) {
  const wallets = useMasterList('wallets');
  const { create, update } = useTransferMutations();
  const { form, set, errors, submit } = useEntityForm({
    date: transfer?.date ?? today(),
    amount: transfer?.amount ?? '',
    fromWalletId: String(transfer?.fromWalletId ?? defaultFromId ?? ''),
    toWalletId: transfer ? String(transfer.toWalletId) : '',
    notes: transfer?.notes ?? '',
    // "تطبيق رسوم التحويل": on for every new transfer; an edit starts from what the transfer recorded.
    applyFee: transfer?.applyFee ?? true,
    // Each side's payment instrument (optional), each of its own wallet; neither moves any money.
    fromInstrumentId: transfer?.fromInstrumentId ? String(transfer.fromInstrumentId) : '',
    toInstrumentId: transfer?.toInstrumentId ? String(transfer.toInstrumentId) : '',
  });
  const instruments = useInstruments();
  /** Another wallet on a side: that side keeps its instrument only if it is one of the new wallet's. */
  const chooseSide = (side: 'from' | 'to', id: string) => {
    set(side === 'from' ? 'fromWalletId' : 'toWalletId', id);
    const key = side === 'from' ? 'fromInstrumentId' : 'toInstrumentId';
    set(key, instrumentAfterWalletChange(instruments.data, form[key], id));
  };
  /** A side's one list: a wallet, or one of its cards / apps (choosing the card chooses its wallet with it). */
  const choosePayFrom = (side: 'from' | 'to', value: string) => {
    const { walletId, instrumentId } = parsePayFrom(value);
    if (walletId !== form[side === 'from' ? 'fromWalletId' : 'toWalletId']) chooseSide(side, walletId);
    set(side === 'from' ? 'fromInstrumentId' : 'toInstrumentId', instrumentId);
  };
  const busy = create.isPending || update.isPending;
  // One key per transfer being entered: a retried or double-sent request returns the same transfer and fee.
  const [requestId] = useState(() => newRequestId());
  // A conversion (wallets of two currencies): the rate of the wallets' settings or the saved one, never assumed;
  // an edit keeps the recorded rate and fee unless others are chosen. Reviewed before it is confirmed.
  const [conversion, setConversion] = useState<ConversionValue>(() => (transfer?.toAmount ? conversionOf(transfer) : emptyConversion()));
  const [reviewing, setReviewing] = useState(false);

  const options = selectableOptions(wallets.data, transfer?.fromWalletId, transfer?.toWalletId);
  const from = wallets.data?.find((w) => String(w.id) === form.fromWalletId);
  // Its payment method's own fee (InstaPay's) replaces the wallet's when it has one.
  const fromInstrument = form.fromInstrumentId ? instruments.data?.find((i) => String(i.id) === form.fromInstrumentId) : undefined;
  const to = wallets.data?.find((w) => String(w.id) === form.toWalletId);
  // Each side: its wallets, then the cards / apps that reach their money (an edit's own kept on its wallet).
  const fromChoices = payFromOptions(options, instruments.data, transfer ? { walletId: transfer.fromWalletId, instrumentId: transfer.fromInstrumentId ?? null } : null);
  const toChoices = payFromOptions(
    options.filter((o) => String(o.id) !== form.fromWalletId),
    instruments.data,
    transfer ? { walletId: transfer.toWalletId, instrumentId: transfer.toInstrumentId ?? null } : null,
  );
  const sideLabel = (p: (typeof fromChoices)[number]) => {
    const w = options.find((o) => o.id === p.walletId)!;
    return p.instrument ? `${walletOptionLabel(w)} · ${instrumentLabel(p.instrument)}` : walletOptionLabel(w);
  };
  const isConversion = !!from && !!to && from.currency !== to.currency;
  const converting = useConversion({ from, to, date: form.date, amount: form.amount, value: conversion, recorded: transfer?.toAmount ? transfer : undefined });

  const prepare = (f: typeof form) => {
    const base = {
      date: f.date,
      amount: f.amount,
      fromWalletId: f.fromWalletId ? Number(f.fromWalletId) : undefined,
      toWalletId: f.toWalletId ? Number(f.toWalletId) : undefined,
      notes: f.notes,
      // None on a new transfer is left out; on an edit, none removes the one it had.
      fromInstrumentId: f.fromInstrumentId ? Number(f.fromInstrumentId) : transfer ? null : undefined,
      toInstrumentId: f.toInstrumentId ? Number(f.toInstrumentId) : transfer ? null : undefined,
      ...(transfer ? {} : { requestId }),
    };
    if (!isConversion) return { ...base, applyFee: f.applyFee };
    // The rate and fee reviewed (the server checks they still apply); an edit keeping its rate sends none.
    return { ...base, ...conversionPayload(conversion, converting, !!transfer) };
  };
  const save = transfer
    ? submit(transferUpdateSchema, (data) => update.mutateAsync({ id: transfer.id, patch: data }), (saved) => transferSavedMessage('updated', saved as TransferListItem), onClose, prepare)
    : submit(transferCreateSchema, (data) => create.mutateAsync(data), (saved) => transferSavedMessage('created', saved as TransferListItem), onClose, prepare);
  // A conversion is reviewed first (every figure), then confirmed; a refusal goes back to the form.
  const onSubmit = async (e: FormEvent) => {
    if (isConversion && !reviewing && converting.quote) {
      e.preventDefault();
      setReviewing(true);
      return;
    }
    await save(e);
    setReviewing(false);
  };

  // Live preview of both balances (new transfers only — an edit already counts the original).
  const amountValid = Money.isValid(form.amount) && Money.of(form.amount).isPositive();
  const preview = !transfer && from && to && from.id !== to.id && amountValid;
  // The fee as the server will work it out: from the source wallet's settings, unless this
  // operation skips it. An edit keeps the recorded fee unless the amount, the source wallet or
  // the fee choice changes. The server recalculates it either way.
  const refigured =
    !transfer ||
    String(transfer.fromWalletId) !== form.fromWalletId ||
    form.applyFee !== transfer.applyFee ||
    form.fromInstrumentId !== (transfer.fromInstrumentId ? String(transfer.fromInstrumentId) : '') ||
    (amountValid && !Money.of(form.amount).eq(transfer.amount));
  let fee: TransferFeeQuote | null = null;
  let feeError: string | null = null;
  if (from && amountValid) {
    try {
      fee = refigured
        ? quoteTransferFee(paymentFeeRule(from, fromInstrument), form.amount, form.applyFee)
        : { ...quoteTransferFee(null, form.amount), enabled: Money.of(transfer!.feeAmount).isPositive(), fee: transfer!.feeAmount, payer: transfer!.feePayer ?? 'source' };
    } catch (err) {
      feeError = err instanceof Error ? err.message : null;
    }
  }
  const feeCharged = !!fee && Money.of(fee.fee).isPositive();
  const debit = fee && feeCharged && fee.payer === 'source' ? Money.of(form.amount).plus(fee.fee).toString() : form.amount;
  const credit = fee && feeCharged && fee.payer === 'destination' ? Money.of(form.amount).minus(fee.fee).toString() : form.amount;
  const walletHasFee = !!from?.transferFeeEnabled || !!fromInstrument?.transferFeeEnabled;
  // A conversion: both wallets' balances after it, each in its currency (the fee from the wallet that pays it).
  const q = converting.quote;
  const conversionBalances =
    !transfer && isConversion && q
      ? [
          { name: from.name, currency: from.currency, before: from.balance.balance, after: Money.of(from.balance.balance).minus(q.sourceDebit).toString() },
          { name: to.name, currency: to.currency, before: to.balance.balance, after: Money.of(to.balance.balance).plus(q.destinationCredit).toString() },
        ]
      : undefined;
  const conversionShort = !transfer && isConversion && !!q?.fee && q.fee.payer === 'source' && Money.of(from.balance.balance).compare(q.sourceDebit) < 0;
  // A source paying a fee must cover amount + fee (the server checks it too, also on edits).
  const short = !transfer && from && fee && feeCharged && fee.payer === 'source' && Money.of(from.balance.balance).compare(debit) < 0;

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={reviewing ? t('مراجعة التحويل بين العملات') : transfer ? t('تعديل التحويل') : t('تحويل بين المحافظ')}
      description={t('التحويل ينقل المال بين محافظك فقط ولا يُحتسب دخلاً ولا مصروفاً. إن طُبقت رسوم المحفظة المحوِّلة، تُخصم مع المبلغ وتُسجل الرسوم وحدها مصروفاً تحت «رسوم التحويل».')}
      footer={
        <>
          {reviewing ? (
            <Button variant="secondary" onClick={() => setReviewing(false)} disabled={busy}>
              {t('رجوع للتعديل')}
            </Button>
          ) : (
            <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
              {t('إلغاء')}
            </Button>
          )}
          <Button type="submit" form="transfer-form" loading={busy}>
            {reviewing ? (transfer ? t('تأكيد التعديل') : t('تأكيد التحويل')) : isConversion && q ? t('مراجعة التحويل') : transfer ? t('حفظ التعديلات') : t('تحويل')}
          </Button>
        </>
      }
    >
      <form id="transfer-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {reviewing && from && to && <ConversionReview state={converting} from={from} to={to} balances={conversionBalances} />}
        <div hidden={reviewing} className="flex flex-col gap-4">
        <SelectField
          label={t('من محفظة')}
          required
          value={payFromValue(form.fromWalletId, form.fromInstrumentId)}
          onChange={(e) => choosePayFrom('from', e.target.value)}
          error={errors.fromWalletId ?? errors.fromInstrumentId}
          hint={fromChoices.some((p) => p.instrument) ? t('المحفظة، أو الكارت أو التطبيق الذي حوّلت به منها.') : undefined}
        >
          <option value="">{t('اختر المحفظة المحوَّل منها…')}</option>
          {fromChoices.map((p) => (
            <option key={p.value} value={p.value}>
              {sideLabel(p)}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={t('إلى محفظة')}
          required
          value={payFromValue(form.toWalletId, form.toInstrumentId)}
          onChange={(e) => choosePayFrom('to', e.target.value)}
          error={errors.toWalletId ?? errors.toInstrumentId}
          hint={toChoices.some((p) => p.instrument) ? t('المحفظة، أو الكارت أو التطبيق الذي استلمت عليه.') : undefined}
        >
          <option value="">{t('اختر المحفظة المحوَّل إليها…')}</option>
          {toChoices.map((p) => (
            <option key={p.value} value={p.value}>
              {sideLabel(p)}
            </option>
          ))}
        </SelectField>

        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label={t('المبلغ')} required currency={from?.currency} value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} hint={isConversion ? t('بعملة «{0}» ({1})', [from.name, from.currency]) : undefined} />
          <TextField label={t('التاريخ')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        </div>

        {isConversion && (
          <ConversionFields
            from={from}
            to={to}
            value={conversion}
            onChange={setConversion}
            state={converting}
            editing={!!transfer?.toAmount}
            recordedHasFee={!!transfer && Money.of(transfer.feeAmount).isPositive()}
            errors={errors}
          />
        )}
        {isConversion && converting.keepsRecorded && (
          <p className="text-[11px] text-slate-500">{t('السعر المسجل لهذا التحويل يبقى كما هو ما لم تختر سعراً آخر.')}</p>
        )}
        {conversionShort && (
          <p role="alert" className="rounded-xl bg-rose-50 p-3 text-xs text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
            {t('رصيد «{0}» لا يكفي لخصم المبلغ مع رسوم التحويل.', [from!.name])}
          </p>
        )}

        {!isConversion && (
          <>
            <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-700">
              <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-brand-600" checked={form.applyFee} onChange={(e) => set('applyFee', e.target.checked)} />
              <span>
                <span className="block font-semibold text-slate-800 dark:text-slate-100">{t('تطبيق رسوم التحويل')}</span>
                <span className="block text-xs leading-5 text-slate-500">{t('سيتم تطبيق الرسوم المحددة للمحفظة على هذه العملية. يمكنك إلغاء التحديد لتنفيذ العملية بدون رسوم.')}</span>
                {from && !walletHasFee && <span className="mt-1 block text-xs text-slate-400">{t('لا توجد رسوم تحويل مُعدّة لمحفظة «{0}».', [from.name])}</span>}
                {from && walletHasFee && !form.applyFee && <span className="mt-1 block text-xs text-slate-400">{t('لهذه العملية فقط — إعدادات رسوم «{0}» لا تتغير.', [from.name])}</span>}
              </span>
            </label>

            {feeError && <p className="rounded-xl bg-rose-50 p-3 text-xs text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">{feeError}</p>}
            {!fee && !feeError && (
              <p className="rounded-xl border border-dashed border-slate-200 p-3 text-xs text-slate-500 dark:border-slate-700">{t('اختر المحفظة المحوَّل منها وأدخل المبلغ لعرض الرسوم وإجمالي الخصم.')}</p>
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
                  {t('ملخص العملية')}{transfer && !refigured ? t(' (الرسوم المسجلة)') : ''}
                </p>
                <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-[13px]">
                  <dt className="text-slate-600 dark:text-slate-400">{t('مبلغ التحويل')}</dt>
                  <dd className="text-end">
                    <MoneyText value={form.amount} />
                  </dd>
                  <dt className="text-slate-600 dark:text-slate-400">{t('رسوم التحويل لهذه العملية')}</dt>
                  <dd className="text-end">{!form.applyFee ? t('غير مطبقة') : walletHasFee || feeCharged ? t('مطبقة') : t('لا توجد')}</dd>
                  <dt className="text-slate-600 dark:text-slate-400">
                    {t('الرسوم')}
                    {refigured && fee.limit && <span className="ms-1 text-[11px]">({fee.limit === 'min' ? t('الحد الأدنى') : t('الحد الأقصى')}{t('؛ المحسوب {0})', [fee.calculatedFee])}</span>}
                    {feeCharged && fee.payer === 'destination' && <span className="ms-1 text-[11px]">{t('(تتحملها «')}{to?.name ?? t('المستلمة')}»)</span>}
                  </dt>
                  <dd className="text-end font-semibold">
                    <MoneyText value={fee.fee} />
                  </dd>
                  <dt className="text-slate-600 dark:text-slate-400">{t('إجمالي الخصم من «{0}»', [from?.name])}</dt>
                  <dd className="text-end font-semibold">
                    <MoneyText value={debit} />
                  </dd>
                  <dt className="text-slate-600 dark:text-slate-400">{t('يصل إلى «{0}»', [to?.name ?? '…'])}</dt>
                  <dd className="text-end font-semibold">
                    <MoneyText value={credit} />
                  </dd>
                </dl>
                {feeCharged && <p className="mt-2 text-[11px] text-slate-500">{t('تُسجل الرسوم وحدها مصروفاً تحت «رسوم التحويل»؛ مبلغ التحويل يبقى من أموالك في المحفظة المستلمة.')}</p>}
                {transfer && refigured && <p className="mt-1 text-[11px] text-amber-800 dark:text-amber-300">{t('تغيير المبلغ أو المحفظة المحوِّلة أو اختيار الرسوم يعيد حساب الرسوم بإعدادات المحفظة الحالية.')}</p>}
              </div>
            )}
            {short && (
              <p role="alert" className="rounded-xl bg-rose-50 p-3 text-xs text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
                {t('رصيد «{0}» (', [from!.name])}<MoneyText value={from!.balance.balance} />{t(') لا يكفي لخصم')}{' '}<MoneyText value={debit} />{' '}{t('شاملة الرسوم. قلّل المبلغ أو ألغِ تحديد «تطبيق رسوم التحويل».')}
              </p>
            )}

          </>
        )}

        {preview && isConversion && conversionBalances && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm dark:border-slate-700 dark:bg-slate-800/50">
            <p className="mb-2 text-xs font-medium text-slate-500">{t('الأرصدة بعد التحويل')}</p>
            {conversionBalances.map((b) => (
              <div key={b.name} className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 py-0.5">
                <span className="min-w-0 truncate text-slate-700 dark:text-slate-200">{b.name}</span>
                <span className="flex items-center gap-2">
                  <MoneyText value={b.before} currency={b.currency} className="text-slate-400" />
                  <ArrowLeft className="size-3.5 text-slate-400" />
                  <MoneyText value={b.after} currency={b.currency} colored={b.after.startsWith('-')} className="font-semibold" />
                </span>
              </div>
            ))}
          </div>
        )}

        {preview && !isConversion && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm dark:border-slate-700 dark:bg-slate-800/50">
            <p className="mb-2 text-xs font-medium text-slate-500">{t('الأرصدة بعد التحويل')}</p>
            {((after) => [
              { w: from, after: after.from },
              { w: to, after: after.to },
            ])(balancesAfterTransfer(Money.of(from.balance.balance).minus(Money.of(debit).minus(form.amount)).toString(), Money.of(to.balance.balance).minus(Money.of(form.amount).minus(credit)).toString(), form.amount)).map(({ w, after }) => (
              <div key={w.id} className="flex items-center justify-between gap-2 py-0.5">
                <span className="text-slate-700 dark:text-slate-200">{w.name}</span>
                <span className="flex items-center gap-2">
                  <MoneyText value={w.balance.balance} className="text-slate-400" />
                  <ArrowLeft className="size-3.5 text-slate-400" />
                  <MoneyText value={after} colored={after.startsWith('-')} className="font-semibold" />
                </span>
              </div>
            ))}
          </div>
        )}

        <TextAreaField label={t('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} placeholder={t('مثال: شحن رصيد إنستاباي')} />
        </div>
      </form>
    </Modal>
  );
}
