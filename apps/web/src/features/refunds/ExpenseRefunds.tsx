/**
 * An expense's refunds in the web app (P1·S11): what came back and what is left, «تسجيل استرداد», removing one. A
 * refund is never income: it lowers the spending of the month the money came back in, in the expense's category.
 * The server checks every rule again (never more than the expense, never before it, never into a credit card or
 * another currency, only ordinary spending).
 */
import { type ExpenseRefund, type ExpenseRefunds, Money, refundCreateSchema, t, today } from '@pfm/shared';
import { Trash2, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { formatShortDate } from '../../lib/format';
import { newRequestId } from '../../lib/request-id';
import { useMasterList } from '../settings/hooks';
import { useEntityForm } from '../settings/useEntityForm';
import { useRefundMutations, useRefunds } from './hooks';

interface ExpenseRef {
  id: number;
  date: string;
  currency: string;
  walletId: number;
  categoryName?: string;
}

export function ExpenseRefundsSection({ expense }: { expense: ExpenseRef }) {
  const refunds = useRefunds(expense.id);
  const { remove } = useRefundMutations(expense.id);
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [toRemove, setToRemove] = useState<ExpenseRefund | null>(null);
  // An older server has no refunds: nothing is shown.
  if (!refunds.data) return null;
  const confirmRemove = () => {
    const r = toRemove;
    if (!r) return;
    remove.mutate(r.id, {
      onSuccess: () => toast.success(t('تم حذف الاسترداد')),
      onError: (e) => toast.error(e instanceof ApiError ? e.message : t('تعذر الحذف')),
      onSettled: () => setToRemove(null),
    });
  };
  return (
    <>
      <RefundsCard data={refunds.data} currency={expense.currency} busy={remove.isPending} onAdd={() => setAdding(true)} onRemove={setToRemove} />
      {adding && <RefundFormModal expense={expense} data={refunds.data} onClose={() => setAdding(false)} />}
      <ConfirmDialog
        open={!!toRemove}
        title={t('حذف الاسترداد')}
        message={toRemove ? t('سيُخصم {0} من رصيد «{1}» ويرجع إنفاق الشهر كما كان.', [Money.of(toRemove.amount).toString(), toRemove.walletName]) : ''}
        confirmLabel={t('حذف')}
        busy={remove.isPending}
        onConfirm={confirmRemove}
        onCancel={() => setToRemove(null)}
      />
    </>
  );
}

/** The section's content (no data fetching). */
export function RefundsCard({ data, currency, busy = false, onAdd, onRemove }: { data: ExpenseRefunds; currency: string; busy?: boolean; onAdd: () => void; onRemove: (r: ExpenseRefund) => void }) {
  const canRefund = data.notRefundable === null && Money.of(data.remaining).isPositive();
  return (
    <section aria-label={t('الاستردادات')} className="mt-3 rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-700">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold text-slate-800 dark:text-slate-100">{t('الاستردادات')}</h3>
        {canRefund && (
          <Button size="sm" variant="secondary" icon={<Undo2 className="size-4" />} onClick={onAdd} disabled={busy}>
            {t('تسجيل استرداد')}
          </Button>
        )}
      </div>
      {data.notRefundable !== null ? (
        <p className="mt-1 text-xs text-slate-500">{t(data.notRefundable)}</p>
      ) : data.refunds.length === 0 ? (
        <p className="mt-1 text-xs leading-5 text-slate-500">{t('لو رجعت لك فلوس من المصروف ده (مرتجع أو إلغاء)، سجّلها كاسترداد: بتقلل مصروف الشهر اللي رجعت فيه، ومش بتتحسب دخل.')}</p>
      ) : (
        <>
          <p className="mt-1 text-xs text-slate-500">
            {t('المسترد:')} <MoneyText value={data.refunded} currency={currency} className="font-semibold text-emerald-700 dark:text-emerald-400" /> · {t('المتبقي:')}{' '}
            <MoneyText value={data.remaining} currency={currency} className="font-semibold" />
          </p>
          <ul className="mt-2 flex flex-col divide-y divide-slate-100 dark:divide-slate-800">
            {data.refunds.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-2 py-1.5">
                <span className="min-w-0 truncate text-xs text-slate-600 dark:text-slate-300">
                  <span className="num">{formatShortDate(r.date)}</span> · {r.walletName}
                  {r.instrumentName && <span> · {r.instrumentName}</span>}
                </span>
                <span className="flex items-center gap-1">
                  <MoneyText value={r.amount} currency={r.currency} signed colored />
                  <Button size="sm" variant="ghost" aria-label={t('حذف الاسترداد')} title={t('حذف الاسترداد')} icon={<Trash2 className="size-4" />} onClick={() => onRemove(r)} disabled={busy} />
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** Record a refund: the amount (at most what is left), the day (not before the expense), the wallet it came into. */
export function RefundFormModal({ expense, data, onClose }: { expense: ExpenseRef; data: ExpenseRefunds; onClose: () => void }) {
  const wallets = useMasterList('wallets');
  const { create } = useRefundMutations(expense.id);
  const [requestId] = useState(() => newRequestId());
  const start = today() < expense.date ? expense.date : today();
  const { form, set, errors, submit } = useEntityForm({ amount: data.remaining, date: start, walletId: String(expense.walletId), notes: '' });
  // Where it can come into: an active wallet in the expense's currency, never a credit card.
  const targets = (wallets.data ?? []).filter((w) => w.status === 'active' && !w.isCreditCard && w.currency === expense.currency);
  const onSubmit = submit(
    refundCreateSchema,
    (body) => create.mutateAsync(body),
    t('تم تسجيل الاسترداد'),
    onClose,
    (f) => ({ amount: f.amount, date: f.date, walletId: Number(f.walletId), notes: f.notes, requestId }),
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={create.isPending}
      title={t('تسجيل استرداد')}
      description={t('بيقلل مصروف «{0}» في شهر الاسترداد، ومش بيتحسب دخل.', [expense.categoryName ?? ''])}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={create.isPending}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="refund-form" loading={create.isPending}>
            {t('حفظ')}
          </Button>
        </>
      }
    >
      <form id="refund-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <MoneyField label={t('المبلغ')} required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} currency={expense.currency} hint={t('المتبقي من المصروف: {0}', [data.remaining])} />
        <TextField label={t('التاريخ')} type="date" required value={form.date} min={expense.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        <SelectField label={t('رجعت في محفظة')} required value={form.walletId} onChange={(e) => set('walletId', e.target.value)} error={errors.walletId}>
          {targets.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </SelectField>
        <TextAreaField label={t('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}
