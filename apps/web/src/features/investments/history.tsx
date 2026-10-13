/**
 * The edit history (audit log) of one investment record — a transaction, a
 * manual price or a manual valuation. Every insert, update and delete is
 * stored by the database itself; this shows each change newest first with
 * the fields that changed (old → new). Read only.
 */
import { useQuery } from '@tanstack/react-query';
import { History } from 'lucide-react';
import { Modal } from '../../components/ui/Modal';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { api, ApiError } from '../../lib/api';
import { formatTimestamp } from '../../lib/format';
import { INVESTMENTS_KEY } from './hooks';

export type HistoryTarget = { kind: 'transactions' | 'prices' | 'valuations'; id: number; title: string };

interface Change {
  action: string;
  oldData: Record<string, unknown> | null;
  newData: Record<string, unknown> | null;
  changedAt: string;
}

const ACTIONS: Record<string, string> = { INSERT: 'إنشاء', UPDATE: 'تعديل', DELETE: 'حذف' };
const FIELDS: Record<string, string> = {
  type: 'النوع',
  trade_date: 'التاريخ',
  quantity: 'الكمية',
  unit_price: 'سعر الوحدة',
  gross_amount: 'القيمة',
  amount: 'المبلغ',
  net_amount: 'الصافي',
  fees: 'الرسوم',
  taxes: 'الضرائب',
  wallet_id: 'المحفظة النقدية',
  notes: 'الملاحظات',
  reversed_at: 'وقت الحذف',
  reverse_reason: 'سبب الحذف',
  corrects_id: 'تصحيح للعملية',
  price: 'السعر',
  price_date: 'تاريخ السعر',
  note: 'الملاحظة',
  value: 'القيمة',
  valuation_date: 'تاريخ التقييم',
  asset_id: 'السهم',
};
/** Bookkeeping columns that change with every write. */
const SKIP = new Set(['id', 'user_id', 'portfolio_id', 'created_at', 'updated_at', 'request_id']);

/** A value as stored; references to other records (…_id) are shown as their number. */
const show = (v: unknown, field = '') => (v === null || v === undefined || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : field.endsWith('_id') ? `#${String(v)}` : String(v));

/** Changed fields (an insert or delete lists the record's own fields). */
export function changedFields(c: Change): { field: string; from: unknown; to: unknown }[] {
  const keys = new Set([...Object.keys(c.oldData ?? {}), ...Object.keys(c.newData ?? {})]);
  return [...keys]
    .filter((k) => !SKIP.has(k))
    .map((k) => ({ field: k, from: c.oldData?.[k] ?? null, to: c.newData?.[k] ?? null }))
    .filter((d) => c.action !== 'UPDATE' || JSON.stringify(d.from) !== JSON.stringify(d.to))
    .filter((d) => c.action === 'UPDATE' || (c.action === 'INSERT' ? d.to !== null : d.from !== null));
}

export function HistoryModal({ target, onClose }: { target: HistoryTarget; onClose: () => void }) {
  const q = useQuery({
    queryKey: [INVESTMENTS_KEY, 'history', target.kind, target.id],
    queryFn: () => api.get<Change[]>(`/investments/${target.kind}/${target.id}/history`),
  });
  return (
    <Modal open onClose={onClose} title="سجل التعديلات" description={target.title} size="lg">
      {q.isPending ? (
        <div className="flex flex-col gap-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-16" />
          ))}
        </div>
      ) : q.isError ? (
        <ErrorState message={q.error instanceof ApiError ? q.error.message : 'تعذر تحميل السجل'} onRetry={() => q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState compact icon={<History />} title="لا توجد تغييرات مسجلة" />
      ) : (
        <ol className="flex flex-col gap-3">
          {q.data.map((c, i) => {
            const fields = changedFields(c);
            return (
              <li key={i} className="rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-700">
                <p className="mb-2 flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-800 dark:text-slate-100">{ACTIONS[c.action] ?? c.action}</span>
                  <span className="text-xs text-slate-500">{formatTimestamp(c.changedAt)}</span>
                </p>
                {fields.length === 0 ? (
                  <p className="text-xs text-slate-500">لا تغيير في الحقول الظاهرة</p>
                ) : (
                  <dl className="grid gap-1 text-xs">
                    {fields.map((d) => (
                      <div key={d.field} className="flex flex-wrap items-baseline gap-x-2">
                        <dt className="text-slate-500">{FIELDS[d.field] ?? d.field}:</dt>
                        <dd className="min-w-0 break-words">
                          {c.action === 'UPDATE' ? (
                            <>
                              <span className="text-slate-500 line-through">{show(d.from, d.field)}</span> ← <span className="font-semibold text-slate-800 dark:text-slate-100">{show(d.to, d.field)}</span>
                            </>
                          ) : (
                            <span className="text-slate-700 dark:text-slate-200">{show(c.action === 'INSERT' ? d.to : d.from, d.field)}</span>
                          )}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </Modal>
  );
}
