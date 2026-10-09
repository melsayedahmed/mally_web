import { type Period, isInPeriod, periodRange, today } from '@pfm/shared';
import { Button } from '../../components/ui/Button';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { useMasterList } from '../settings/hooks';
import { type PickerOption, optionLabel, selectableOptions } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { TX_CONFIG, type TxKind, type TxRow, refOf } from './config';
import { useTxMutations } from './hooks';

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
  });
  const busy = create.isPending || update.isPending;

  const prepare = (f: typeof form) => ({
    date: f.date,
    amount: f.amount,
    walletId: f.walletId ? Number(f.walletId) : undefined,
    [cfg.refField]: f.refId ? Number(f.refId) : undefined,
    notes: f.notes,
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
          onChange={(e) => set('walletId', e.target.value)}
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
