import { Money, type TransferListItem, balancesAfterTransfer, today, transferCreateSchema, transferUpdateSchema } from '@pfm/shared';
import { ArrowLeft } from 'lucide-react';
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

  const prepare = (f: typeof form) => ({
    date: f.date,
    amount: f.amount,
    fromWalletId: f.fromWalletId ? Number(f.fromWalletId) : undefined,
    toWalletId: f.toWalletId ? Number(f.toWalletId) : undefined,
    notes: f.notes,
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

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={transfer ? 'تعديل التحويل' : 'تحويل بين المحافظ'}
      description="التحويل ينقل المال بين محافظك فقط: لا يُحتسب دخلاً ولا مصروفاً، وإجمالي أموالك لا يتغير."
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

        {preview && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm dark:border-slate-700 dark:bg-slate-800/50">
            <p className="mb-2 text-xs font-medium text-slate-500">الأرصدة بعد التحويل</p>
            {((after) => [
              { w: from, after: after.from },
              { w: to, after: after.to },
            ])(balancesAfterTransfer(from.balance.balance, to.balance.balance, form.amount)).map(({ w, after }) => (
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
