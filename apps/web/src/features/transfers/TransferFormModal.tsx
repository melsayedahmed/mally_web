import {
  Money,
  type TransferFeeQuote,
  type TransferListItem,
  balancesAfterTransfer,
  quoteTransferFee,
  today,
  transferCreateSchema,
  transferUpdateSchema,
  walletTransferFeeRule,
} from '@pfm/shared';
import { ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { useMasterList } from '../settings/hooks';
import { optionLabel, selectableOptions } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { useTransferMutations } from './hooks';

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
  });
  const busy = create.isPending || update.isPending;
  // One key per transfer being entered: a retried or double-sent request returns the same transfer and fee.
  const [requestId] = useState(() => crypto.randomUUID());

  const prepare = (f: typeof form) => ({
    date: f.date,
    amount: f.amount,
    fromWalletId: f.fromWalletId ? Number(f.fromWalletId) : undefined,
    toWalletId: f.toWalletId ? Number(f.toWalletId) : undefined,
    notes: f.notes,
    ...(transfer ? {} : { requestId }),
  });
  const onSubmit = transfer
    ? submit(transferUpdateSchema, (data) => update.mutateAsync({ id: transfer.id, patch: data }), 'تم حفظ التحويل', onClose, prepare)
    : submit(transferCreateSchema, (data) => create.mutateAsync(data), 'تم تنفيذ التحويل', onClose, prepare);

  const options = selectableOptions(wallets.data, transfer?.fromWalletId, transfer?.toWalletId);
  const from = wallets.data?.find((w) => String(w.id) === form.fromWalletId);
  const to = wallets.data?.find((w) => String(w.id) === form.toWalletId);
  // Live preview of both balances (new transfers only — an edit already counts the original).
  const amountValid = Money.isValid(form.amount) && Money.of(form.amount).isPositive();
  const preview = !transfer && from && to && from.id !== to.id && amountValid;
  // The fee as the server will work it out: from the source wallet's settings. An edit keeps the
  // recorded fee unless the amount or the source wallet changes.
  const refigured = !transfer || String(transfer.fromWalletId) !== form.fromWalletId || (amountValid && !Money.of(form.amount).eq(transfer.amount));
  let fee: TransferFeeQuote | null = null;
  let feeError: string | null = null;
  if (from && amountValid) {
    try {
      fee = refigured
        ? quoteTransferFee(walletTransferFeeRule(from), form.amount)
        : { ...quoteTransferFee(null, form.amount), enabled: Money.of(transfer!.feeAmount).isPositive(), fee: transfer!.feeAmount, payer: transfer!.feePayer ?? 'source' };
    } catch (err) {
      feeError = err instanceof Error ? err.message : null;
    }
  }
  const feeCharged = fee && Money.of(fee.fee).isPositive();
  const payerName = fee?.payer === 'destination' ? to?.name : from?.name;
  const debit = fee && feeCharged && fee.payer === 'source' ? Money.of(form.amount).plus(fee.fee).toString() : form.amount;
  const credit = fee && feeCharged && fee.payer === 'destination' ? Money.of(form.amount).minus(fee.fee).toString() : form.amount;

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={transfer ? 'تعديل التحويل' : 'تحويل بين المحافظ'}
      description="التحويل ينقل المال بين محافظك فقط ولا يُحتسب دخلاً ولا مصروفاً. إن كانت للمحفظة المحوِّلة رسوم تحويل، تُسجل الرسوم مصروفاً تحت «رسوم التحويل»."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            إلغاء
          </Button>
          <Button type="submit" form="transfer-form" loading={busy}>
            {transfer ? 'حفظ التعديلات' : 'تحويل'}
          </Button>
        </>
      }
    >
      <form id="transfer-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label="المبلغ" required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} />
          <TextField label="التاريخ" type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        </div>
        <SelectField label="من محفظة" required value={form.fromWalletId} onChange={(e) => set('fromWalletId', e.target.value)} error={errors.fromWalletId}>
          <option value="">اختر المحفظة المحوَّل منها…</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {optionLabel(o)}
            </option>
          ))}
        </SelectField>
        <SelectField label="إلى محفظة" required value={form.toWalletId} onChange={(e) => set('toWalletId', e.target.value)} error={errors.toWalletId}>
          <option value="">اختر المحفظة المحوَّل إليها…</option>
          {options
            .filter((o) => String(o.id) !== form.fromWalletId)
            .map((o) => (
              <option key={o.id} value={o.id}>
                {optionLabel(o)}
              </option>
            ))}
        </SelectField>

        {feeError && <p className="rounded-xl bg-rose-50 p-3 text-xs text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">{feeError}</p>}
        {fee && feeCharged && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm dark:border-amber-900/60 dark:bg-amber-950/30">
            <p className="mb-2 text-xs font-medium text-amber-800 dark:text-amber-300">
              رسوم التحويل {transfer && !refigured ? '(المسجلة)' : ''}— تدفعها «{payerName}»
            </p>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[13px]">
              <dt className="text-slate-600 dark:text-slate-400">مبلغ التحويل</dt>
              <dd className="text-end">
                <MoneyText value={form.amount} />
              </dd>
              <dt className="text-slate-600 dark:text-slate-400">
                الرسوم
                {refigured && fee.limit && <span className="ms-1 text-[11px]">({fee.limit === 'min' ? 'الحد الأدنى' : 'الحد الأقصى'}؛ المحسوب {fee.calculatedFee})</span>}
              </dt>
              <dd className="text-end font-semibold">
                <MoneyText value={fee.fee} />
              </dd>
              <dt className="text-slate-600 dark:text-slate-400">{fee.payer === 'source' ? `يُخصم من «${from?.name}»` : `يصل إلى «${to?.name ?? '…'}»`}</dt>
              <dd className="text-end font-semibold">
                <MoneyText value={fee.payer === 'source' ? debit : credit} />
              </dd>
            </dl>
            {transfer && refigured && <p className="mt-2 text-[11px] text-amber-800 dark:text-amber-300">تغيير المبلغ أو المحفظة المحوِّلة يعيد حساب الرسوم بإعدادات المحفظة الحالية.</p>}
          </div>
        )}

        {preview && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm dark:border-slate-700 dark:bg-slate-800/50">
            <p className="mb-2 text-xs font-medium text-slate-500">الأرصدة بعد التحويل</p>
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

        <TextAreaField label="ملاحظات" value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} placeholder="مثال: شحن رصيد إنستاباي" />
      </form>
    </Modal>
  );
}
