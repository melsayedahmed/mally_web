/**
 * Pending orders: the buy / sell orders you placed with your broker and that are not executed yet — with the current
 * price, its distance from your target, and a one-time "near your target" alert. Records only: the app is not
 * connected to a broker and never sends, executes or cancels an order there; you mark what happened.
 */
import {
  PENDING_ORDER_DEFAULT_ALERT_PERCENT,
  PENDING_ORDER_STATUS_LABELS,
  type PendingOrder,
  type PendingOrderStatus,
  pendingOrderSchema,
  pendingOrderUpdateSchema,
  t,
  today,
} from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, Check, CircleSlash, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, Card, CardHeader } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError, api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate } from '../../lib/format';
import { useEntityForm } from '../settings/useEntityForm';
import { INVESTMENTS_KEY } from './hooks';
import { ActionsMenu, type MenuAction, formatPrice, formatQty } from './ui';

export interface PendingOrderFilter {
  portfolioId?: number;
  assetId?: number;
}

export const usePendingOrders = (filter: PendingOrderFilter) =>
  useQuery({
    queryKey: [INVESTMENTS_KEY, 'pending-orders', filter.portfolioId ?? null, filter.assetId ?? null],
    queryFn: () => api.get<PendingOrder[]>('/investments/pending-orders', { ...(filter.portfolioId ? { portfolioId: filter.portfolioId } : {}), ...(filter.assetId ? { assetId: filter.assetId } : {}) }),
  });

function usePendingOrderMutations() {
  const qc = useQueryClient();
  const onSuccess = () => void qc.invalidateQueries({ queryKey: [INVESTMENTS_KEY] });
  return {
    create: useMutation({ mutationFn: ({ portfolioId, body }: { portfolioId: number; body: unknown }) => api.post<{ orderId: number }>(`/investments/portfolios/${portfolioId}/pending-orders`, body), onSuccess }),
    update: useMutation({ mutationFn: ({ id, body }: { id: number; body: unknown }) => api.put<PendingOrder[]>(`/investments/pending-orders/${id}`, body), onSuccess }),
    status: useMutation({
      mutationFn: ({ id, status, transactionId }: { id: number; status: PendingOrderStatus; transactionId?: number | null }) => api.post<PendingOrder[]>(`/investments/pending-orders/${id}/status`, { status, transactionId: transactionId ?? null }),
      onSuccess,
    }),
    remove: useMutation({ mutationFn: (id: number) => api.delete<PendingOrder[]>(`/investments/pending-orders/${id}`), onSuccess }),
  };
}

const errText = (e: unknown) => (e instanceof ApiError ? e.message : t('تعذر التنفيذ'));
const STATUS_TONE: Record<PendingOrderStatus, 'warning' | 'success' | 'neutral' | 'info'> = { pending: 'warning', executed: 'success', cancelled: 'neutral', expired: 'neutral' };

/** The orders of a portfolio (or of one stock), with what to do with each. */
export function PendingOrdersPanel({ portfolioId, assets, assetId, active = true }: { portfolioId: number; assets: { id: number; name: string; symbol: string | null }[]; assetId?: number; active?: boolean }) {
  const q = usePendingOrders(assetId ? { assetId } : { portfolioId });
  const m = usePendingOrderMutations();
  const toast = useToast();
  const [editing, setEditing] = useState<PendingOrder | 'new' | null>(null);
  const [deleting, setDeleting] = useState<PendingOrder | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  const setStatus = (o: PendingOrder, status: PendingOrderStatus, transactionId: number | null = null) =>
    m.status.mutate({ id: o.id, status, transactionId }, { onSuccess: () => toast.success(t('تم تحديث حالة الأمر')), onError: (e) => toast.error(errText(e)) });

  const orders = q.data ?? [];
  const pending = orders.filter((o) => o.status === 'pending');
  const closed = orders.filter((o) => o.status !== 'pending');
  const shown = showClosed ? orders : pending;
  const menu = (o: PendingOrder): MenuAction[] =>
    o.status === 'pending'
      ? [
          { key: 'edit', label: t('تعديل الأمر'), icon: <Pencil />, onSelect: () => setEditing(o), disabled: !active },
          ...(o.suggestedTransactionId
            ? [{ key: 'exec-link', label: t('تم التنفيذ — اربطه بالعملية المسجلة'), icon: <Check />, onSelect: () => setStatus(o, 'executed', o.suggestedTransactionId) }]
            : []),
          { key: 'exec', label: t('تم التنفيذ'), icon: <Check />, onSelect: () => setStatus(o, 'executed') },
          { key: 'cancel', label: t('أُلغي'), icon: <CircleSlash />, onSelect: () => setStatus(o, 'cancelled') },
          { key: 'delete', label: t('حذف'), icon: <Trash2 />, onSelect: () => setDeleting(o), danger: true },
        ]
      : [
          { key: 'reopen', label: t('إعادته معلقًا'), icon: <RotateCcw />, onSelect: () => setStatus(o, 'pending'), disabled: !active },
          { key: 'delete', label: t('حذف'), icon: <Trash2 />, onSelect: () => setDeleting(o), danger: true },
        ];

  return (
    <Card>
      <CardHeader
        title={t('الأوامر المعلقة')}
        subtitle={t('أوامر الشراء والبيع اللي حطيتها عند الوسيط ولسه ما اتنفذتش. التطبيق لا يتصل بالوسيط ولا ينفذ أو يلغي أي أمر: بتحدّث الحالة بنفسك، وبيوصلك تنبيه مرة واحدة لما سعر جديد يقرب من سعرك.')}
        actions={
          active ? (
            <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setEditing('new')} disabled={!assets.length}>
              {t('أمر جديد')}
            </Button>
          ) : undefined
        }
      />
      <div className="flex flex-col gap-3 p-4 sm:p-5">
        {q.isPending ? (
          <Skeleton className="h-24" />
        ) : q.isError ? (
          <ErrorState message={errText(q.error)} onRetry={() => void q.refetch()} />
        ) : !orders.length ? (
          <EmptyState title={t('لا توجد أوامر معلقة')} description={t('سجّل أمر الشراء أو البيع اللي حطيته عند الوسيط لتتابعه هنا مع السعر الحالي.')} />
        ) : (
          <>
            {!shown.length && <p className="text-sm text-slate-500">{t('لا توجد أوامر معلقة الآن.')}</p>}
            <ul className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200 dark:divide-slate-800 dark:ring-slate-800">
              {shown.map((o) => (
                <li key={o.id} className={cn('flex items-start gap-3 px-3 py-3', o.status !== 'pending' && 'opacity-70')}>
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-1.5 text-sm">
                      <Badge tone={o.side === 'buy' ? 'success' : 'danger'} dot={false}>
                        {o.side === 'buy' ? t('شراء') : t('بيع')}
                      </Badge>
                      <span className="font-semibold text-slate-900 dark:text-white">
                        {o.assetName}
                        {o.symbol ? ` (${o.symbol})` : ''}
                      </span>
                      <Badge tone={STATUS_TONE[o.status]}>{PENDING_ORDER_STATUS_LABELS[o.status]}</Badge>
                      {o.near && (
                        <Badge tone="info" dot={false}>
                          <BellRing className="me-1 inline size-3" aria-hidden />
                          {t('السعر قريب من سعرك')}
                        </Badge>
                      )}
                    </p>
                    <p className="mt-1 text-sm text-slate-700 dark:text-slate-300">
                      <span className="num" dir="ltr">
                        {formatQty(o.quantity)} × {formatPrice(o.targetPrice)}
                      </span>{' '}
                      <span className="text-xs text-slate-500">{t('≈ {0} ج.م قبل العمولة', [formatPrice(o.value)])}</span>
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {o.current
                        ? t('السعر الحالي {0} ({1}) — {2}% عن سعرك', [formatPrice(o.current.price), formatShortDate(o.current.date) + (o.current.time ? ` ${o.current.time}` : ''), o.distancePercent ?? '—'])
                        : t('لا يوجد سعر مسجل للسهم بعد')}
                      {o.current?.stale ? ` · ${t('سعر قديم')}` : ''}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {t('أمر بتاريخ {0}', [formatShortDate(o.orderDate)])}
                      {o.expiresOn ? ` · ${t('ينتهي {0}', [formatShortDate(o.expiresOn)])}` : ''}
                      {o.status === 'pending' ? ` · ${t('التنبيه في حدود {0}%', [o.alertPercent])}` : ''}
                      {o.statusDate ? ` · ${t('{0} في {1}', [PENDING_ORDER_STATUS_LABELS[o.status], formatShortDate(o.statusDate)])}` : ''}
                      {o.alertedAt && o.alertedPrice ? ` · ${t('نُبّهت عند {0}', [formatPrice(o.alertedPrice)])}` : ''}
                      {o.executedTransactionId ? ` · ${t('مربوط بعملية مسجلة')}` : ''}
                    </p>
                    {o.note && <p className="mt-0.5 truncate text-xs text-slate-400">{o.note}</p>}
                  </div>
                  <ActionsMenu label={t('إجراءات أمر {0}', [o.assetName])} actions={menu(o)} />
                </li>
              ))}
            </ul>
            {closed.length > 0 && (
              <button type="button" className="self-start text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300" onClick={() => setShowClosed((v) => !v)}>
                {showClosed ? t('إخفاء المنفذة والملغاة والمنتهية') : t('عرض المنفذة والملغاة والمنتهية ({0})', [closed.length])}
              </button>
            )}
          </>
        )}
      </div>
      {editing && <PendingOrderModal portfolioId={portfolioId} assets={assets} order={editing === 'new' ? undefined : editing} assetId={assetId} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={deleting !== null}
        title={t('حذف الأمر؟')}
        message={t('يُحذف الأمر من المتابعة فقط؛ لا يؤثر على أي عملية مسجلة ولا على الأمر عند الوسيط.')}
        confirmLabel={t('حذف')}
        busy={m.remove.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={() =>
          deleting &&
          m.remove.mutate(deleting.id, { onSuccess: () => (setDeleting(null), toast.success(t('تم حذف الأمر'))), onError: (e) => toast.error(errText(e)) })
        }
      />
    </Card>
  );
}

function PendingOrderModal({ portfolioId, assets, order, assetId, onClose }: { portfolioId: number; assets: { id: number; name: string; symbol: string | null }[]; order?: PendingOrder; assetId?: number; onClose: () => void }) {
  const m = usePendingOrderMutations();
  const [requestId] = useState(() => crypto.randomUUID());
  const { form, set, errors, submit } = useEntityForm({
    assetId: String(order?.assetId ?? assetId ?? assets[0]?.id ?? ''),
    side: (order?.side ?? 'buy') as string,
    quantity: order?.quantity ?? '',
    targetPrice: order?.targetPrice ?? '',
    orderDate: order?.orderDate ?? today(),
    expiresOn: order?.expiresOn ?? '',
    alertPercent: order?.alertPercent ?? PENDING_ORDER_DEFAULT_ALERT_PERCENT,
    note: order?.note ?? '',
  });
  const busy = m.create.isPending || m.update.isPending;
  const onSubmit = order
    ? submit(pendingOrderUpdateSchema, (data) => m.update.mutateAsync({ id: order.id, body: data }), t('تم حفظ الأمر'), onClose)
    : submit(pendingOrderSchema, (data) => m.create.mutateAsync({ portfolioId, body: data }), t('تم تسجيل الأمر'), onClose, (f) => ({ ...f, assetId: Number(f.assetId), requestId }));
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      title={order ? t('تعديل أمر {0}', [order.assetName]) : t('أمر معلق جديد')}
      description={t('سجّل الأمر كما حطيته عند الوسيط. تغيير السعر أو نسبة التنبيه يعيد تفعيل التنبيه.')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="pending-order-form" loading={busy}>
            {order ? t('حفظ') : t('تسجيل')}
          </Button>
        </>
      }
    >
      <form id="pending-order-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-3">
        {!order && (
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField label={t('السهم')} required value={form.assetId} onChange={(e) => set('assetId', e.target.value)} error={errors.assetId}>
              {assets.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                  {a.symbol ? ` (${a.symbol})` : ''}
                </option>
              ))}
            </SelectField>
            <SelectField label={t('نوع الأمر')} value={form.side} onChange={(e) => set('side', e.target.value)} error={errors.side}>
              <option value="buy">{t('شراء')}</option>
              <option value="sell">{t('بيع')}</option>
            </SelectField>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label={t('الكمية')} required inputMode="decimal" dir="ltr" value={form.quantity} onChange={(e) => set('quantity', e.target.value)} error={errors.quantity} />
          <TextField label={t('السعر المستهدف')} required inputMode="decimal" dir="ltr" value={form.targetPrice} onChange={(e) => set('targetPrice', e.target.value)} error={errors.targetPrice} />
          <TextField label={t('تاريخ الأمر')} type="date" required max={today()} value={form.orderDate} onChange={(e) => set('orderDate', e.target.value)} error={errors.orderDate} />
          <TextField label={t('ينتهي في (اختياري)')} type="date" value={form.expiresOn} onChange={(e) => set('expiresOn', e.target.value)} error={errors.expiresOn} hint={t('آخر يوم صلاحية للأمر عند الوسيط')} />
          <TextField
            label={t('نبّهني لما السعر يقرب في حدود (%)')}
            inputMode="decimal"
            dir="ltr"
            value={form.alertPercent}
            onChange={(e) => set('alertPercent', e.target.value)}
            error={errors.alertPercent}
            hint={form.side === 'buy' ? t('للشراء: لما السعر يبقى أعلى من سعرك بالنسبة دي أو أقل') : t('للبيع: لما السعر يبقى أقل من سعرك بالنسبة دي أو أعلى')}
          />
        </div>
        <TextAreaField label={t('ملاحظات')} rows={2} maxLength={300} value={form.note} onChange={(e) => set('note', e.target.value)} error={errors.note} />
      </form>
    </Modal>
  );
}
