/**
 * A wallet's payment instruments (P1·S6), beside its balance and statement: the cards, InstaPay and apps that reach
 * its money. They hold no balance (the wallet's is the only one) and the server applies every rule: never on a credit
 * card, never added to an archived wallet, a name once per wallet, and one records were made with is archived when
 * removed, never deleted. Relinking one to another wallet changes only the records made after.
 */
import {
  INSTRUMENT_KINDS,
  INSTRUMENT_KIND_LABELS,
  MASTER_STATUSES,
  MASTER_STATUS_LABELS,
  type PaymentInstrument,
  formatCount,
  instrumentCreateSchema,
  instrumentUpdateSchema,
  t,
} from '@pfm/shared';
import { Archive, CreditCard, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Card, CardHeader } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { StatusBadge } from '../settings/components';
import { useMasterList } from '../settings/hooks';
import { useEntityForm } from '../settings/useEntityForm';
import { TransferFeeSection, transferFeeForm, transferFeePayload, transferFeeSummary } from '../wallets/TransferFeeSection';
import { useInstrumentMutations, useInstruments } from './hooks';
import { type InstrumentWallet, instrumentKindLabel, instrumentsOf, removalMessage, takesInstruments } from './logic';

/** The card on a wallet's screen (desktop detail and the phone's wallet screen). Not shown for a credit card. */
export function WalletInstruments({ wallet }: { wallet: InstrumentWallet }) {
  const instruments = useInstruments();
  const { update, remove } = useInstrumentMutations();
  const toast = useToast();
  const [form, setForm] = useState<{ instrument?: PaymentInstrument } | null>(null);
  const [toRemove, setToRemove] = useState<PaymentInstrument | null>(null);
  if (wallet.isCreditCard) return null;

  const fail = (e: unknown, fallback: string) => toast.error(e instanceof ApiError ? e.message : fallback);
  const archive = (i: PaymentInstrument) =>
    update.mutate({ id: i.id, patch: { status: 'archived' } }, { onSuccess: () => toast.success(t('أُرشفت «{0}»', [i.name])), onError: (e) => fail(e, t('تعذرت الأرشفة')) });
  const confirmRemove = () => {
    const i = toRemove;
    if (!i) return;
    remove.mutate(i.id, {
      onSuccess: (r) => toast.success(r.deleted ? t('حُذفت «{0}»', [i.name]) : t('«{0}» مستخدمة في عمليات، فأُرشفت بدلاً من حذفها', [i.name])),
      onError: (e) => fail(e, t('تعذر الحذف')),
      onSettled: () => setToRemove(null),
    });
  };

  return (
    <>
      <WalletInstrumentsCard
        wallet={wallet}
        instruments={instruments.data ? instrumentsOf(instruments.data, wallet.id) : undefined}
        failed={instruments.isError}
        busy={update.isPending || remove.isPending}
        onAdd={() => setForm({})}
        onEdit={(i) => setForm({ instrument: i })}
        onArchive={archive}
        onRemove={setToRemove}
      />
      {form && <InstrumentFormModal key={form.instrument?.id ?? 'new'} instrument={form.instrument} walletId={wallet.id} onClose={() => setForm(null)} />}
      <ConfirmDialog
        open={!!toRemove}
        title={toRemove && toRemove.usageCount > 0 ? t('أرشفة وسيلة الدفع') : t('حذف وسيلة الدفع')}
        message={toRemove ? removalMessage(toRemove) : ''}
        confirmLabel={toRemove && toRemove.usageCount > 0 ? t('أرشفة') : t('حذف')}
        busy={remove.isPending}
        onConfirm={confirmRemove}
        onCancel={() => setToRemove(null)}
      />
    </>
  );
}

/** The card's content, from the wallet's instruments (undefined while loading). */
export function WalletInstrumentsCard({
  wallet,
  instruments,
  failed = false,
  busy = false,
  onAdd,
  onEdit,
  onArchive,
  onRemove,
}: {
  wallet: InstrumentWallet;
  instruments: PaymentInstrument[] | undefined;
  failed?: boolean;
  busy?: boolean;
  onAdd: () => void;
  onEdit: (i: PaymentInstrument) => void;
  onArchive: (i: PaymentInstrument) => void;
  onRemove: (i: PaymentInstrument) => void;
}) {
  const [showArchived, setShowArchived] = useState(false);
  const canAdd = takesInstruments(wallet);
  const archived = (instruments ?? []).filter((i) => i.status === 'archived');
  const shown = (instruments ?? []).filter((i) => showArchived || i.status !== 'archived');
  return (
    <Card>
      <CardHeader
        title={t('وسائل الدفع')}
        subtitle={t('الكروت والتطبيقات التي تصل لأموال «{0}» — بدون رصيد خاص بها', [wallet.name])}
        icon={<CreditCard className="size-4" />}
        actions={
          canAdd ? (
            <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={onAdd}>
              {t('إضافة')}
            </Button>
          ) : undefined
        }
      />
      <div className="flex flex-col gap-2 px-5 py-3 text-sm">
        {!canAdd && <p className="rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-500 dark:bg-slate-800/50">{t('المحفظة مؤرشفة — لا تُضاف لها وسائل دفع جديدة.')}</p>}
        {failed ? (
          <p className="text-xs text-rose-600 dark:text-rose-400">{t('تعذر تحميل وسائل الدفع')}</p>
        ) : !instruments ? (
          <Skeleton className="h-10 rounded-xl" />
        ) : instruments.length === 0 ? (
          <p className="text-xs leading-5 text-slate-500">
            {canAdd ? t('لا توجد وسائل دفع بعد. أضف كارت الخصم أو إنستاباي أو تطبيق البنك لتختارها عند تسجيل العمليات.') : t('لا توجد وسائل دفع.')}
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-slate-100 dark:divide-slate-800">
            {shown.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-1.5 font-medium text-slate-800 dark:text-slate-100">
                    <span className="truncate">{i.name}</span>
                    {i.lastFour && <span className="num text-xs text-slate-500">•••• {i.lastFour}</span>}
                    {i.status !== 'active' && <StatusBadge domain="master" value={i.status} />}
                  </p>
                  <p className="text-xs text-slate-500">
                    {instrumentKindLabel(i)}
                    {i.provider && <span> · {i.provider}</span>}
                    {i.transferFeeEnabled && <span> · {t('رسوم: {0}', [transferFeeSummary(i) ?? ''])}</span>}
                    <span> · {i.usageCount > 0 ? t('{0} عملية', [formatCount(i.usageCount)]) : t('غير مستخدمة')}</span>
                  </p>
                </div>
                <div className="flex gap-0.5">
                  <Button size="sm" variant="ghost" aria-label={t('تعديل {0}', [i.name])} title={t('تعديل')} icon={<Pencil className="size-4" />} onClick={() => onEdit(i)} disabled={busy} />
                  {i.status !== 'archived' && (
                    <Button size="sm" variant="ghost" aria-label={t('أرشفة {0}', [i.name])} title={t('أرشفة')} icon={<Archive className="size-4" />} onClick={() => onArchive(i)} disabled={busy} />
                  )}
                  <Button size="sm" variant="ghost" aria-label={t('حذف {0}', [i.name])} title={t('حذف')} icon={<Trash2 className="size-4" />} onClick={() => onRemove(i)} disabled={busy} />
                </div>
              </li>
            ))}
          </ul>
        )}
        {archived.length > 0 && (
          <label className="flex items-center gap-2 self-start text-xs text-slate-500">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} className="size-4 accent-brand-700" />
            {t('عرض المؤرشفة ({0})', [archived.length])}
          </label>
        )}
      </div>
    </Card>
  );
}

/**
 * Add or edit an instrument. Editing can relink it to another of the account's wallets (not a credit card, not
 * archived): records already made keep their own wallet. Only the last four digits of a card are kept.
 */
export function InstrumentFormModal({ instrument, walletId, onClose }: { instrument?: PaymentInstrument; walletId: number; onClose: () => void }) {
  const wallets = useMasterList('wallets');
  const { create, update } = useInstrumentMutations();
  const { form, set, errors, submit } = useEntityForm({
    walletId: String(instrument?.walletId ?? walletId),
    kind: instrument?.kind ?? 'debit_card',
    name: instrument?.name ?? '',
    provider: instrument?.provider ?? '',
    lastFour: instrument?.lastFour ?? '',
    status: instrument?.status ?? 'active',
    notes: instrument?.notes ?? '',
    // Its own fee (InstaPay's): replaces the wallet's on what is paid with it, when turned on.
    ...transferFeeForm(instrument),
  });
  const busy = create.isPending || update.isPending;
  // Where it can be (re)linked: the account's wallets that take instruments, and the one it is on now.
  const targets = (wallets.data ?? []).filter((w) => takesInstruments(w) || w.id === instrument?.walletId);
  const relinked = !!instrument && form.walletId !== String(instrument.walletId);
  const prepare = (f: typeof form) => ({
    walletId: Number(f.walletId),
    kind: f.kind,
    name: f.name,
    provider: f.provider,
    lastFour: f.lastFour,
    notes: f.notes,
    status: f.status,
    ...transferFeePayload(f),
  });
  const onSubmit = instrument
    ? submit(instrumentUpdateSchema, (data) => update.mutateAsync({ id: instrument.id, patch: data }), t('تم حفظ وسيلة الدفع'), onClose, prepare)
    : submit(instrumentCreateSchema, (data) => create.mutateAsync(data), t('تمت إضافة وسيلة الدفع'), onClose, prepare);

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      title={instrument ? t('تعديل وسيلة الدفع') : t('إضافة وسيلة دفع')}
      description={t('وسيلة الدفع توضّح كيف تصل لأموال المحفظة، وليس لها رصيد خاص بها: كل عملية بها تغيّر رصيد المحفظة وحدها.')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="instrument-form" loading={busy}>
            {instrument ? t('حفظ التعديلات') : t('إضافة')}
          </Button>
        </>
      }
    >
      <form id="instrument-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label={t('النوع')} required value={form.kind} onChange={(e) => set('kind', e.target.value as typeof form.kind)} error={errors.kind}>
            {INSTRUMENT_KINDS.map((k) => (
              <option key={k} value={k}>
                {INSTRUMENT_KIND_LABELS[k]}
              </option>
            ))}
          </SelectField>
          <TextField label={t('الاسم')} required value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name} placeholder={t('مثال: كارت الأهلي')} maxLength={60} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label={t('الجهة')} value={form.provider} onChange={(e) => set('provider', e.target.value)} error={errors.provider} placeholder={t('مثال: البنك الأهلي')} maxLength={60} />
          <TextField
            label={t('آخر 4 أرقام')}
            value={form.lastFour}
            onChange={(e) => set('lastFour', e.target.value.replace(/\D/g, '').slice(0, 4))}
            error={errors.lastFour}
            hint={t('اختياري — لا تكتب رقم الكارت كاملاً أو الرقم السري أبداً')}
            inputMode="numeric"
            dir="ltr"
            maxLength={4}
          />
        </div>
        <SelectField
          label={t('المحفظة')}
          required
          value={form.walletId}
          onChange={(e) => set('walletId', e.target.value)}
          error={errors.walletId}
          disabled={!instrument || wallets.isPending}
          hint={relinked ? t('العمليات المسجلة بها تبقى على محفظتها كما هي؛ النقل يخص العمليات الجديدة فقط.') : undefined}
        >
          {targets.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </SelectField>
        {instrument && (
          <SelectField label={t('الحالة')} value={form.status} onChange={(e) => set('status', e.target.value as typeof form.status)} error={errors.status}>
            {MASTER_STATUSES.map((s) => (
              <option key={s} value={s}>
                {MASTER_STATUS_LABELS[s]}
              </option>
            ))}
          </SelectField>
        )}
        <TransferFeeSection forInstrument form={form} set={(k, v) => set(k, v as never)} errors={errors} />
        <TextAreaField label={t('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}
