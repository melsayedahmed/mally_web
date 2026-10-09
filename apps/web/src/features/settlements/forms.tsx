import { type RepaymentItem, type SettlementDetail, type SettlementListItem, repaymentCreateSchema, repaymentUpdateSchema, today } from '@pfm/shared';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { cn } from '../../lib/cn';
import { useMasterList } from '../settings/hooks';
import { optionLabel, selectableOptions } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { SETTLEMENT_CONFIG, type SettlementKind } from './config';
import { useSettlementMutations } from './hooks';

const formFooter = (formId: string, busy: boolean, onClose: () => void, label: string) => (
  <>
    <Button variant="secondary" onClick={onClose} disabled={busy}>
      إلغاء
    </Button>
    <Button type="submit" form={formId} loading={busy}>
      {label}
    </Button>
  </>
);

/** Create / edit a loan or debt. `defaultWalletId` preselects the wallet (e.g. from the wallet being viewed). */
export function SettlementFormModal({
  kind,
  record,
  defaultWalletId,
  onClose,
}: {
  kind: SettlementKind;
  record?: SettlementListItem;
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
  });
  const busy = create.isPending || update.isPending;
  const prepare = (f: typeof form) => ({
    [cfg.personField]: f.personName,
    principal: f.principal,
    date: f.date,
    ...(record ? {} : { affectsWallet: f.affectsWallet }),
    walletId: f.affectsWallet && f.walletId ? Number(f.walletId) : undefined,
    dueDate: f.dueDate || null,
    notes: f.notes,
  });
  const onSubmit = record
    ? submit(cfg.updateSchema, (data) => update.mutateAsync({ id: record.id, patch: data }), `تم حفظ ${cfg.noun}`, onClose, prepare)
    : submit(cfg.createSchema, (data) => create.mutateAsync(data), kind === 'loan' ? 'تم تسجيل السلفة' : 'تم تسجيل الدين', onClose, prepare);
  const err = (k: string) => errors[k] ?? (k === 'personName' ? errors[cfg.personField] : undefined);

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={record ? `تعديل ${cfg.noun}` : cfg.addLabel}
      description={cfg.explanation}
      footer={formFooter('settlement-form', busy, onClose, record ? 'حفظ التعديلات' : 'حفظ')}
    >
      <form id="settlement-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <TextField label={cfg.personLabel} required maxLength={80} value={form.personName} onChange={(e) => set('personName', e.target.value)} error={err('personName')} />
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label="المبلغ" required value={form.principal} onChange={(e) => set('principal', e.target.value)} error={errors.principal} />
          <TextField label={cfg.dateLabel} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        </div>
        {record ? (
          !record.affectsWallet && (
            <p className="rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-600 dark:bg-slate-800/50 dark:text-slate-400">
              مسجل بدون التأثير على المحافظ: لم تُنشأ له حركة في أي محفظة، ولا يتغير ذلك بالتعديل. {cfg.repaymentNoun} يؤثر على المحفظة التي تختارها.
            </p>
          )
        ) : (
          <fieldset className="flex flex-col gap-2" role="radiogroup" aria-label="التأثير على المحافظ">
            <legend className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">التأثير على المحافظ</legend>
            {[
              { value: true, title: 'تسجيل مع التأثير على المحفظة', hint: cfg.withWalletHint },
              { value: false, title: 'تسجيل فقط — بدون التأثير على المحافظ', hint: cfg.recordOnlyHint },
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
            <option value="">اختر المحفظة…</option>
            {selectableOptions(wallets.data, record?.walletId ?? undefined).map((o) => (
              <option key={o.id} value={o.id}>
                {optionLabel(o)}
              </option>
            ))}
          </SelectField>
        )}
        <TextField label={cfg.dueLabel} type="date" value={form.dueDate} onChange={(e) => set('dueDate', e.target.value)} error={errors.dueDate} hint="اختياري" />
        <TextAreaField label="ملاحظات" value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

/** Record or edit a repayment (loan returned to me / debt paid back by me). */
export function RepaymentFormModal({
  kind,
  record,
  repayment,
  onClose,
}: {
  kind: SettlementKind;
  record: SettlementDetail;
  repayment?: RepaymentItem;
  onClose: () => void;
}) {
  const cfg = SETTLEMENT_CONFIG[kind];
  const wallets = useMasterList('wallets');
  const { addRepayment, updateRepayment } = useSettlementMutations(kind);
  const todayDate = today();
  const { form, set, errors, submit } = useEntityForm({
    // Default: the full remaining amount, today, back into the original wallet.
    amount: repayment?.amount ?? record.remaining,
    date: repayment?.date ?? (todayDate < record.date ? record.date : todayDate),
    walletId: String(repayment?.walletId ?? record.walletId ?? ''),
    notes: repayment?.notes ?? '',
  });
  const busy = addRepayment.isPending || updateRepayment.isPending;
  const prepare = (f: typeof form) => ({ ...f, walletId: f.walletId ? Number(f.walletId) : undefined });
  const onSubmit = repayment
    ? submit(
        repaymentUpdateSchema,
        (data) => updateRepayment.mutateAsync({ id: record.id, repaymentId: repayment.id, patch: data }),
        `تم حفظ ${cfg.repaymentNoun}`,
        onClose,
        prepare,
      )
    : submit(repaymentCreateSchema, (data) => addRepayment.mutateAsync({ id: record.id, body: data }), `تم تسجيل ${cfg.repaymentNoun}`, onClose, prepare);

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="sm"
      title={repayment ? `تعديل ${cfg.repaymentNoun}` : `${cfg.repayAction} — ${record.personName}`}
      footer={formFooter('repayment-form', busy, onClose, 'حفظ')}
    >
      <form id="repayment-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {!repayment && (
          <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-slate-800/50 dark:text-slate-300">
            المتبقي: <MoneyText value={record.remaining} className="font-semibold" /> من <MoneyText value={record.principal} />. سجّل المبلغ كاملاً لإغلاق{' '}
            {cfg.noun}، أو جزءاً منه.
          </p>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label="المبلغ" required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} />
          <TextField label="التاريخ" type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        </div>
        <SelectField label={cfg.repaymentWalletLabel} required value={form.walletId} onChange={(e) => set('walletId', e.target.value)} error={errors.walletId}>
          <option value="">اختر المحفظة…</option>
          {selectableOptions(wallets.data, repayment?.walletId).map((o) => (
            <option key={o.id} value={o.id}>
              {optionLabel(o)}
            </option>
          ))}
        </SelectField>
        <TextAreaField label="ملاحظات" value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}
