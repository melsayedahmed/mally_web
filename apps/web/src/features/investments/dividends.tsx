/**
 * Dividends: records from expected to received, totals by stock, month and
 * year, and the dividend-reinvestment analysis. Only a received dividend is
 * money — one dividend transaction of the portfolio (recorded on
 * confirmation, or an existing one linked) — so nothing is counted twice and
 * expected / announced amounts never reach a balance.
 */
import {
  DIVIDEND_STATUSES,
  DIVIDEND_STATUS_LABELS,
  type DividendStatus,
  type InvestmentDividendRecord,
  type InvestmentDividendsView,
  type InvestmentPortfolioDetail,
  Money,
  addDays,
  dividendGross,
  investmentDividendCorrectSchema,
  investmentDividendSchema,
  investmentDividendUpdateSchema,
  replayInvestments,
  today,
} from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import { CheckCircle2, CircleDollarSign, Coins, Pencil, Plus, Trash2, Undo2 } from 'lucide-react';
import { type ReactNode, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, type BadgeTone, MoneyText } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { filterControl, segment, segmented } from '../../components/ui/Filters';
import { Modal } from '../../components/ui/Modal';
import { Pager, usePaged } from '../../components/ui/Pager';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate } from '../../lib/format';
import { useEntityForm } from '../settings/useEntityForm';
import { useDividends, useInvestmentMutations, useReinvestment } from './hooks';
import { ActionsMenu, ChangeText, Kpi, formatPrice, formatQty } from './ui';
import { newRequestId } from '../../lib/request-id';
import { t as tl } from '@pfm/shared';
import { appLocale } from '@pfm/shared';
import { StackedTable } from '../../components/ui/StackedTable';

const TONE: Record<DividendStatus, BadgeTone> = { expected: 'neutral', announced: 'info', confirmed: 'warning', received: 'success', cancelled: 'neutral' };
const MONTHS = new Intl.DateTimeFormat(appLocale(), { month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthLabel = (ym: string) => MONTHS.format(new Date(`${ym}-01T00:00:00Z`));

export function DividendStatusBadge({ status }: { status: DividendStatus }) {
  return <Badge tone={TONE[status]}>{DIVIDEND_STATUS_LABELS[status]}</Badge>;
}

/** Shares held at the end of a date, from the recorded transactions and applied corporate actions. */
function heldOn(detail: InvestmentPortfolioDetail, assetId: number, date: string): string {
  return replayInvestments(detail.transactions, { upTo: date, events: detail.corporateEvents ?? [] }).state.holdings.get(assetId)?.quantity.toFixed() ?? '0';
}

type Dialog = { type: 'new' } | { type: 'edit'; record: InvestmentDividendRecord } | { type: 'receive'; record: InvestmentDividendRecord } | { type: 'undo'; record: InvestmentDividendRecord } | { type: 'delete'; record: InvestmentDividendRecord } | { type: 'cancel'; record: InvestmentDividendRecord };

export function DividendsPanel({ detail }: { detail: InvestmentPortfolioDetail }) {
  const q = useDividends(detail.portfolio.id);
  const { removeDividend, cancelDividend } = useInvestmentMutations();
  const toast = useToast();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [status, setStatus] = useState<'all' | DividendStatus>('all');
  const [asset, setAsset] = useState('all');
  const close = () => setDialog(null);
  const active = detail.portfolio.status === 'active';
  const filtered = (q.data?.entries ?? []).filter((e) => (status === 'all' || e.status === status) && (asset === 'all' || String(e.assetId) === asset));
  const { visible, pager } = usePaged(filtered, { initialSize: 25, resetKey: `${status}|${asset}` });

  if (q.isPending)
    return (
      <div className="flex flex-col gap-3 p-4 sm:p-5" aria-busy="true">
        <Skeleton className="h-20" />
        <Skeleton className="h-40" />
      </div>
    );
  if (q.isError) return <ErrorState message={q.error instanceof ApiError ? q.error.message : tl('تعذر تحميل التوزيعات')} onRetry={() => q.refetch()} />;
  const v = q.data;
  const s = v.summary;
  const records = new Map(v.records.map((r) => [r.id, r]));
  const rows = filtered;
  const nameOf = (id: number) => detail.assets.find((a) => a.id === id)?.name ?? '';
  const reconciles = Money.of(s.received.net).eq(v.figuresDividends);

  return (
    <div className="flex flex-col gap-5 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-xs leading-5 text-slate-500">
          {tl('المستلم فقط دخل فعلي يدخل نقدية المحفظة (كعملية توزيعات). المتوقع والمعلن والمؤكد للمتابعة فقط ولا يُضاف لأي رصيد أو دخل حتى تؤكد الاستلام.')}
        </p>
        {active && (
          <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setDialog({ type: 'new' })} disabled={!detail.assets.length}>
            {tl('تسجيل توزيع')}
          </Button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <Kpi label={tl('المستلم (صافي)')} emphasis hint={tl('{0} توزيع · بعد خصم {1} رسوم وضرائب', [s.received.count, formatAmount(s.received.deductions)])}>
          <MoneyText value={s.received.net} />
        </Kpi>
        <Kpi label={tl('مؤكد لم يُستلم')} hint={tl('لا يُحتسب دخلاً بعد')}>
          <MoneyText value={s.pending.confirmed.net} />
        </Kpi>
        <Kpi label={tl('معلن من الشركة')} hint={tl('لا يُحتسب دخلاً بعد')}>
          <MoneyText value={s.pending.announced.net} />
        </Kpi>
        <Kpi label={tl('متوقع (تقديرك)')} hint={tl('تقدير وليس دخلاً')}>
          <MoneyText value={s.pending.expected.net} />
        </Kpi>
      </div>
      <p className={cn('-mt-2 flex items-center gap-1.5 text-xs', reconciles ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-300')}>
        <CheckCircle2 className="size-3.5" aria-hidden />
        {reconciles ? tl('المستلم يطابق رقم التوزيعات في ملخص المحفظة — لا يُحتسب أي توزيع مرتين.') : tl('تنبيه: المستلم هنا {0} وفي ملخص المحفظة {1}.', [formatAmount(s.received.net), formatAmount(v.figuresDividends)])}
      </p>

      {v.unassigned.length > 0 && <UnassignedDividends detail={detail} items={v.unassigned} active={active} />}

      {s.received.count > 0 && (
        <div className="grid gap-4 lg:grid-cols-3">
          <TotalsList title={tl('حسب السنة')} rows={s.byYear.map((y) => ({ key: y.year, label: <span className="num">{y.year}</span>, value: y.net, meta: tl('{0} توزيع', [y.count]) }))} />
          <TotalsList title={tl('حسب الشهر (آخر 12)')} rows={s.byMonth.slice(0, 12).map((m) => ({ key: m.month, label: monthLabel(m.month), value: m.net, meta: tl('{0} توزيع', [m.count]) }))} />
          <TotalsList
            title={tl('حسب السهم')}
            rows={s.byStock
              .filter((b) => b.received.count > 0)
              .map((b) => ({ key: String(b.assetId), label: nameOf(b.assetId), value: b.received.net, meta: Money.of(b.pendingNet).isPositive() ? tl('+ {0} غير مستلم', [formatAmount(b.pendingNet)]) : tl('{0} توزيع', [b.received.count]) }))}
          />
        </div>
      )}

      <div>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h3 className="me-auto text-sm font-bold text-slate-800 dark:text-slate-100">{tl('سجل التوزيعات')}</h3>
          <select aria-label={tl('الحالة')} className={cn(filterControl, 'w-auto')} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            <option value="all">{tl('كل الحالات')}</option>
            {DIVIDEND_STATUSES.map((st) => (
              <option key={st} value={st}>
                {DIVIDEND_STATUS_LABELS[st]}
              </option>
            ))}
          </select>
          <select aria-label={tl('السهم')} className={cn(filterControl, 'w-auto')} value={asset} onChange={(e) => setAsset(e.target.value)}>
            <option value="all">{tl('كل الأسهم')}</option>
            {detail.assets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
        {rows.length === 0 ? (
          <EmptyState compact icon={<Coins />} title={v.entries.length ? tl('لا توجد توزيعات بهذا التصفية') : tl('لا توجد توزيعات بعد')} description={v.entries.length ? undefined : tl('سجّل التوزيعات المعلنة أو المتوقعة لمتابعتها، ثم أكّد الاستلام عند صرفها.')} />
        ) : (
          <StackedTable className="relative -mx-4 overflow-x-auto sm:mx-0">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-xs text-slate-500 dark:border-slate-800">
                  <th className="px-3 py-2 text-start font-medium">{tl('تاريخ الصرف')}</th>
                  <th className="px-3 py-2 text-start font-medium">{tl('السهم')}</th>
                  <th className="px-3 py-2 text-start font-medium">{tl('الحالة')}</th>
                  <th className="px-3 py-2 text-end font-medium">{tl('للسهم × العدد')}</th>
                  <th className="px-3 py-2 text-end font-medium">{tl('الإجمالي')}</th>
                  <th className="px-3 py-2 text-end font-medium">{tl('رسوم وضرائب')}</th>
                  <th className="px-3 py-2 text-end font-medium">{tl('الصافي')}</th>
                  <th className="w-10 px-2 py-2">
                    <span className="sr-only">{tl('إجراءات')}</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {visible.map((e) => {
                  const r = e.recordId ? records.get(e.recordId) : undefined;
                  return (
                    <tr key={e.key} className="align-top">
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        {formatShortDate(e.paymentDate)}
                        {e.exDate && <p className="text-[11px] text-slate-500">{tl('الاستحقاق {0}', [formatShortDate(e.exDate)])}</p>}
                      </td>
                      <td className="px-3 py-2.5">
                        <p className={cn('font-semibold', e.assetId === null ? 'text-amber-700 dark:text-amber-300' : 'text-slate-800 dark:text-slate-100')}>{e.assetId === null ? tl('توزيعة غير محددة') : e.assetName}</p>
                        {e.notes && <p className="max-w-56 truncate text-[11px] text-slate-500">{e.notes}</p>}
                      </td>
                      <td className="px-3 py-2.5">
                        <DividendStatusBadge status={e.status} />
                        {!e.recordId && <p className="mt-0.5 text-[11px] text-slate-500">{tl('مسجل كعملية مباشرة')}</p>}
                      </td>
                      <td className="num [direction:rtl] px-3 py-2.5 text-end whitespace-nowrap text-slate-600 dark:text-slate-300">
                        {e.perShare ? (
                          <span dir="ltr">
                            {formatPrice(e.perShare)} × {formatQty(e.quantity!)}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="num [direction:rtl] px-3 py-2.5 text-end">{formatAmount(e.gross)}</td>
                      <td className="num [direction:rtl] px-3 py-2.5 text-end text-slate-500">{formatAmount(Money.of(e.fees).plus(e.taxes).toString())}</td>
                      <td className={cn('num [direction:rtl] px-3 py-2.5 text-end font-semibold', e.status === 'received' ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-500')}>{formatAmount(e.net)}</td>
                      <td className="px-2 py-2">
                        {r && active && (
                          <ActionsMenu
                            label={tl('إجراءات توزيع {0}', [e.assetName])}
                            actions={
                              r.status === 'received'
                                ? [
                                    { key: 'edit', label: tl('تعديل / تصحيح'), icon: <Pencil />, onSelect: () => setDialog({ type: 'edit', record: r }) },
                                    { key: 'undo', label: tl('إلغاء الاستلام'), icon: <Undo2 />, onSelect: () => setDialog({ type: 'undo', record: r }) },
                                  ]
                                : r.status === 'cancelled'
                                  ? [{ key: 'delete', label: tl('حذف'), icon: <Trash2 />, onSelect: () => setDialog({ type: 'delete', record: r }), danger: true }]
                                  : [
                                    { key: 'receive', label: tl('تأكيد الاستلام'), icon: <CircleDollarSign />, onSelect: () => setDialog({ type: 'receive', record: r }) },
                                    { key: 'edit', label: tl('تعديل'), icon: <Pencil />, onSelect: () => setDialog({ type: 'edit', record: r }) },
                                    { key: 'cancel', label: tl('إلغاء التوزيع'), icon: <Undo2 />, onSelect: () => setDialog({ type: 'cancel', record: r }) },
                                    { key: 'delete', label: tl('حذف'), icon: <Trash2 />, onSelect: () => setDialog({ type: 'delete', record: r }), danger: true },
                                  ]
                            }
                          />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </StackedTable>
        )}
        <Pager {...pager} />
      </div>

      <ReinvestmentSection detail={detail} />

      {(dialog?.type === 'new' || dialog?.type === 'edit') && <DividendModal detail={detail} record={dialog.type === 'edit' ? dialog.record : undefined} onClose={close} />}
      {dialog?.type === 'receive' && <ReceiveModal record={dialog.record} view={v} onClose={close} />}
      {dialog?.type === 'undo' && <UndoModal record={dialog.record} onClose={close} />}
      {dialog?.type === 'cancel' && (
        <CancelDividendModal
          record={dialog.record}
          busy={cancelDividend.isPending}
          onClose={close}
          onConfirm={(reason) =>
            cancelDividend.mutateAsync({ id: dialog.record.id, reason }).then(
              () => (close(), toast.success(tl('أُلغي التوزيع؛ لن يُحتسب'))),
              (err: unknown) => (close(), toast.error(err instanceof ApiError ? err.message : tl('تعذر الإلغاء'))),
            )
          }
        />
      )}
      <ConfirmDialog
        open={dialog?.type === 'delete'}
        title={tl('حذف سجل التوزيع؟')}
        message={tl('يُحذف السجل غير المستلم فقط؛ لا يتأثر أي رصيد.')}
        confirmLabel={tl('حذف')}
        busy={removeDividend.isPending}
        onCancel={close}
        onConfirm={() =>
          dialog?.type === 'delete' &&
          removeDividend.mutateAsync(dialog.record.id).then(
            () => (close(), toast.success(tl('تم حذف السجل'))),
            (err: unknown) => (close(), toast.error(err instanceof ApiError ? err.message : tl('تعذر الحذف'))),
          )
        }
      />
    </div>
  );
}

/** Dividends received without their stock: link each one to the stock it came from (once; the amount never changes). */
function UnassignedDividends({ detail, items, active }: { detail: InvestmentPortfolioDetail; items: InvestmentDividendsView['unassigned']; active: boolean }) {
  const { assignDividendStock } = useInvestmentMutations();
  const toast = useToast();
  const [choice, setChoice] = useState<Record<number, string>>({});
  const link = (id: number) =>
    assignDividendStock.mutateAsync({ id, assetId: Number(choice[id]) }).then(
      () => toast.success(tl('رُبطت التوزيعة بالسهم')),
      (err: unknown) => toast.error(err instanceof ApiError ? err.message : tl('تعذر الربط')),
    );
  return (
    <section className="rounded-xl bg-amber-50 p-4 ring-1 ring-amber-200 dark:bg-amber-950/30 dark:ring-amber-900" aria-labelledby="unassigned-dividends">
      <h3 id="unassigned-dividends" className="text-sm font-bold text-amber-900 dark:text-amber-100">
        {tl('توزيعات غير محددة ({0})', [items.length])}
      </h3>
      <p className="mt-1 text-xs leading-5 text-amber-900/80 dark:text-amber-100/80">
        {tl('دخلت نقدية المحفظة ودخل التوزيعات بالفعل. اربط كل توزيعة بسهمها لتظهر في توزيعات السهم وعائده؛ المبلغ والتاريخ لا يتغيران، والربط مرة واحدة.')}
      </p>
      <ul className="mt-3 flex flex-col gap-2">
        {items.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-white/70 px-3 py-2 text-sm dark:bg-slate-900/60">
            <span className="whitespace-nowrap">{formatShortDate(d.date)}</span>
            <span className="num font-semibold text-emerald-700 dark:text-emerald-400">{formatMoney(d.net)}</span>
            {d.notes && <span className="max-w-60 truncate text-xs text-slate-500">{d.notes}</span>}
            {active && (
              <span className="ms-auto flex items-center gap-2">
                <select aria-label={tl('سهم التوزيعة')} className={cn(filterControl, 'w-auto')} value={choice[d.id] ?? ''} onChange={(e) => setChoice((c) => ({ ...c, [d.id]: e.target.value }))}>
                  <option value="">{tl('اختر السهم…')}</option>
                  {detail.assets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                      {a.symbol ? ` (${a.symbol})` : ''}
                    </option>
                  ))}
                </select>
                <Button size="sm" variant="secondary" disabled={!choice[d.id]} loading={assignDividendStock.isPending && assignDividendStock.variables?.id === d.id} onClick={() => void link(d.id)}>
                  {tl('ربط')}
                </Button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function CancelDividendModal({ record, busy, onClose, onConfirm }: { record: InvestmentDividendRecord; busy: boolean; onClose: () => void; onConfirm: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  return (
    <Modal
      open
      size="sm"
      onClose={onClose}
      busy={busy}
      title={tl('إلغاء توزيع {0}؟', [record.assetName])}
      description={tl('يبقى السجل للتاريخ ولا يُحتسب في أي إجمالي. استخدمه لتوزيع ألغته الشركة أو سُجِّل بالخطأ.')}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {tl('رجوع')}
          </Button>
          <Button variant="danger" loading={busy} onClick={() => (reason.trim() ? onConfirm(reason.trim()) : setError(tl('اكتب السبب')))}>
            {tl('إلغاء التوزيع')}
          </Button>
        </>
      }
    >
      <TextField label={tl('السبب')} required maxLength={300} value={reason} onChange={(e) => (setReason(e.target.value), setError(''))} error={error} />
    </Modal>
  );
}

/** An EGP amount without the currency (the column or sentence says ج.م). */
const formatAmount = (v: string) => formatMoney(v, { withCurrency: false });

function TotalsList({ title, rows }: { title: string; rows: { key: string; label: ReactNode; value: string; meta: string }[] }) {
  return (
    <div className="rounded-xl ring-1 ring-slate-200/70 dark:ring-slate-800">
      <h4 className="border-b border-slate-100 px-3 py-2 text-xs font-bold text-slate-600 dark:border-slate-800 dark:text-slate-300">{title}</h4>
      <ul className="max-h-60 divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">
        {rows.map((r) => (
          <li key={r.key} className="flex items-center gap-2 px-3 py-2 text-sm">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium text-slate-700 dark:text-slate-200">{r.label}</span>
              <span className="text-[11px] text-slate-500">{r.meta}</span>
            </span>
            <MoneyText value={r.value} className="font-semibold" />
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DividendModal({ detail, record, assetId, onClose }: { detail: InvestmentPortfolioDetail; record?: InvestmentDividendRecord; assetId?: number; onClose: () => void }) {
  const { createDividend, updateDividend, correctDividend } = useInvestmentMutations();
  // A received record is corrected: changed money reverses its dividend transaction and records the corrected one.
  const received = record?.status === 'received';
  const requestId = useRef(newRequestId());
  const first = record?.assetId ?? assetId ?? detail.holdings.find((h) => h.open)?.asset.id ?? detail.assets[0]?.id ?? 0;
  const held = (id: number, date: string) => heldOn(detail, id, date);
  const { form, set, errors, submit } = useEntityForm({
    assetId: String(first),
    status: (record?.status ?? 'announced') as DividendStatus,
    perShare: record ? Number(record.perShare).toString() : '',
    quantity: record ? Number(record.quantity).toString() : held(first, today()) === '0' ? '' : held(first, today()),
    exDate: record?.exDate ?? '',
    recordDate: record?.recordDate ?? '',
    sourceReference: record?.sourceReference ?? '',
    verification: (record?.verification === 'user_verified' ? 'user_verified' : 'unverified') as 'unverified' | 'user_verified',
    paymentDate: record?.paymentDate ?? today(),
    fees: record ? record.fees : '',
    taxes: record ? record.taxes : '',
    notes: record?.notes ?? '',
    reason: '',
  });
  const prepare = (f: typeof form) => ({ ...f, assetId: Number(f.assetId), exDate: f.exDate || null, recordDate: f.recordDate || null, ...(record ? {} : { requestId: requestId.current }) });
  const busy = createDividend.isPending || updateDividend.isPending || correctDividend.isPending;
  const num = (a: string, b: string) => /^\d+(\.\d+)?$/.test(a) && Number(a) === Number(b);
  const money = (a: string, b: string) => /^\d+(\.\d{1,2})?$/.test(a || '0') && Money.of(a || '0').eq(b);
  const moneyChanged =
    received && record && (!num(form.perShare, record.perShare) || !num(form.quantity, record.quantity) || !money(form.fees, record.fees) || !money(form.taxes, record.taxes) || form.paymentDate !== record.paymentDate);
  const onSubmit = received
    ? submit(investmentDividendCorrectSchema, (data) => correctDividend.mutateAsync({ id: record!.id, body: data }), moneyChanged ? tl('تم تصحيح التوزيع') : tl('تم حفظ السجل'), onClose, (f) => ({ ...prepare(f), reason: moneyChanged ? f.reason : null }))
    : record
    ? submit(investmentDividendUpdateSchema, (data) => updateDividend.mutateAsync({ id: record.id, body: data }), tl('تم حفظ السجل'), onClose, prepare)
    : submit(investmentDividendSchema, (data) => createDividend.mutateAsync(data), form.status === 'received' ? tl('تم تسجيل التوزيع المستلم') : tl('تم تسجيل التوزيع'), onClose, prepare);
  const valid = /^\d+(\.\d{1,4})?$/.test(form.perShare) && /^\d+(\.\d{1,4})?$/.test(form.quantity) && Number(form.perShare) > 0 && Number(form.quantity) > 0;
  const gross = valid ? dividendGross(form.perShare, form.quantity) : null;
  const deductions = Money.of(/^\d+(\.\d{1,2})?$/.test(form.fees) ? form.fees : '0').plus(/^\d+(\.\d{1,2})?$/.test(form.taxes) ? form.taxes : '0');
  const eligibleDate = form.exDate ? addDays(form.exDate, -1) : null;
  const eligibleHeld = eligibleDate && eligibleDate < today() ? held(Number(form.assetId), eligibleDate) : null;
  const statuses = received ? (['received'] as const) : record ? DIVIDEND_STATUSES.filter((s) => s !== 'received') : DIVIDEND_STATUSES;

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      title={received ? tl('تعديل توزيع مستلم: {0}', [record!.assetName]) : record ? tl('تعديل توزيع {0}', [record.assetName]) : tl('تسجيل توزيع أرباح')}
      description={
        received
          ? tl('تغيير المبلغ أو تاريخ الاستلام أو عدد الأسهم يعكس عملية التوزيع الأصلية (تبقى في السجل مع السبب) ويسجّل المصححة بدلاً منها في خطوة واحدة، فلا يُحتسب التوزيع مرتين. المصدر والملاحظات تتغير على السجل فقط.')
          : tl('سجّل التوزيع كما أعلنته الشركة أو كما تتوقعه. لا يدخل أي مبلغ للنقدية إلا عند اختيار «مستلم فعلياً».')
      }
      footer={
        <div className="flex justify-end gap-2">
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {tl('إلغاء')}
          </Button>
          <Button type="submit" form="dividend-form" loading={busy}>
            {tl('حفظ')}
          </Button>
        </div>
      }
    >
      <form id="dividend-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField label={tl('السهم')} required value={form.assetId} disabled={Boolean(record)} onChange={(e) => set('assetId', e.target.value)} error={errors.assetId}>
            {detail.assets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
                {a.symbol ? ` (${a.symbol})` : ''}
              </option>
            ))}
          </SelectField>
          <SelectField label={tl('الحالة')} required disabled={received} value={form.status} onChange={(e) => set('status', e.target.value as DividendStatus)} error={errors.status}>
            {statuses.map((s) => (
              <option key={s} value={s}>
                {DIVIDEND_STATUS_LABELS[s]}
              </option>
            ))}
          </SelectField>
          <TextField money label={tl('التوزيع للسهم (ج.م)')} required inputMode="decimal" dir="ltr" value={form.perShare} onChange={(e) => set('perShare', e.target.value)} error={errors.perShare} placeholder="0.00" />
          <TextField
            label={tl('عدد الأسهم المستحقة')}
            required
            inputMode="decimal"
            dir="ltr"
            value={form.quantity}
            onChange={(e) => set('quantity', e.target.value)}
            error={errors.quantity}
            hint={eligibleHeld !== null ? tl('رصيدك قبل تاريخ الاستحقاق: {0} سهم', [formatQty(eligibleHeld)]) : undefined}
          />
          <TextField label={tl('تاريخ الاستحقاق (اختياري)')} type="date" value={form.exDate} onChange={(e) => set('exDate', e.target.value)} error={errors.exDate} hint={tl('آخر يوم لامتلاك السهم للاستحقاق هو اليوم السابق له')} />
          <TextField label={tl('تاريخ القيد (اختياري)')} type="date" value={form.recordDate} onChange={(e) => set('recordDate', e.target.value)} error={errors.recordDate} />
          <TextField label={form.status === 'received' ? tl('تاريخ الاستلام') : tl('تاريخ الصرف')} required type="date" value={form.paymentDate} onChange={(e) => set('paymentDate', e.target.value)} error={errors.paymentDate} />
          <MoneyField label={tl('رسوم (اختياري)')} value={form.fees} onChange={(e) => set('fees', e.target.value)} error={errors.fees} />
          <MoneyField label={tl('ضريبة محتجزة (اختياري)')} value={form.taxes} onChange={(e) => set('taxes', e.target.value)} error={errors.taxes} />
          <TextField label={tl('المصدر (رابط أو رقم الإفصاح)')} maxLength={300} value={form.sourceReference} onChange={(e) => set('sourceReference', e.target.value)} error={errors.sourceReference} />
          <SelectField label={tl('التحقق')} value={form.verification} onChange={(e) => set('verification', e.target.value as 'unverified' | 'user_verified')}>
            <option value="unverified">{tl('غير متحقق منه')}</option>
            <option value="user_verified">{tl('تحققت منه من الإفصاح الرسمي')}</option>
          </SelectField>
        </div>
        {gross && (
          <p className="rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-700 dark:bg-slate-800/60 dark:text-slate-200">
            {tl('الإجمالي')}{' '}<b className="num">{formatAmount(gross)}</b>{' '}{tl('− الخصومات')}{' '}<span className="num">{formatAmount(deductions.toString())}</span>{' '}{tl('= الصافي{0}', [' '])}
            <b className="num">{formatAmount(Money.of(gross).minus(deductions).toString())}</b>{' '}{tl('ج.م')}
            {received
              ? moneyChanged
                ? tl(' — بدلاً من {0} حالياً في نقدية المحفظة ودخل التوزيعات.', [formatAmount(record!.net)])
                : tl(' — دون تغيير في النقدية.')
              : form.status === 'received'
                ? tl(' — يُسجَّل كعملية توزيعات ويدخل نقدية المحفظة.')
                : tl(' — للمتابعة فقط، لا يدخل أي رصيد.')}
          </p>
        )}
        {moneyChanged && <TextField label={tl('سبب التصحيح')} required maxLength={300} value={form.reason} onChange={(e) => set('reason', e.target.value)} error={errors.reason} placeholder={tl('مثال: القيمة المعتمدة في إشعار البنك')} />}
        <TextAreaField label={tl('ملاحظات (اختياري)')} rows={2} maxLength={500} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

function ReceiveModal({ record, view, onClose }: { record: InvestmentDividendRecord; view: InvestmentDividendsView; onClose: () => void }) {
  const { receiveDividend } = useInvestmentMutations();
  const toast = useToast();
  const requestId = useRef(newRequestId());
  const candidates = view.unlinkedTransactions.filter((t) => t.assetId === record.assetId);
  const [mode, setMode] = useState<'new' | 'link'>(candidates.some((t) => t.date === record.paymentDate) ? 'link' : 'new');
  const [date, setDate] = useState(record.paymentDate <= today() ? record.paymentDate : today());
  const [link, setLink] = useState(String(candidates.find((t) => t.date === record.paymentDate)?.id ?? candidates[0]?.id ?? ''));
  const [error, setError] = useState('');
  const save = () =>
    receiveDividend.mutateAsync({ id: record.id, body: mode === 'link' ? { date, linkTransactionId: Number(link) } : { date, requestId: requestId.current } }).then(
      () => (toast.success(tl('تم تأكيد الاستلام')), onClose()),
      (err: unknown) => setError(err instanceof ApiError ? err.message : tl('تعذر التنفيذ')),
    );
  return (
    <Modal
      open
      onClose={onClose}
      busy={receiveDividend.isPending}
      title={tl('تأكيد استلام توزيع {0}', [record.assetName])}
      description={tl('الصافي {0} ج.م (إجمالي {1} − رسوم وضرائب {2}).', [formatAmount(record.net), formatAmount(record.gross), formatAmount(Money.of(record.fees).plus(record.taxes).toString())])}
      footer={
        <div className="flex justify-end gap-2">
          <Button data-cancel variant="secondary" onClick={onClose} disabled={receiveDividend.isPending}>
            {tl('إلغاء')}
          </Button>
          <Button onClick={save} loading={receiveDividend.isPending} disabled={mode === 'link' && !link}>
            {tl('تأكيد الاستلام')}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {candidates.length > 0 && (
          <div role="radiogroup" aria-label={tl('طريقة التأكيد')} className={cn(segmented, 'w-max')}>
            <button type="button" role="radio" aria-checked={mode === 'new'} className={cn(segment(mode === 'new'), 'px-3 py-1.5')} onClick={() => setMode('new')}>
              {tl('تسجيل عملية جديدة')}
            </button>
            <button type="button" role="radio" aria-checked={mode === 'link'} className={cn(segment(mode === 'link'), 'px-3 py-1.5')} onClick={() => setMode('link')}>
              {tl('ربط بعملية مسجلة')}
            </button>
          </div>
        )}
        {mode === 'new' ? (
          <>
            <TextField label={tl('تاريخ الاستلام')} type="date" required value={date} max={today()} onChange={(e) => setDate(e.target.value)} />
            <p className="text-xs leading-5 text-slate-500">{tl('تُسجَّل عملية «توزيعات أرباح» بالصافي في نقدية المحفظة وتظهر في العمليات. لا يتأثر أي من محافظك.')}</p>
          </>
        ) : (
          <>
            <SelectField label={tl('عملية التوزيع المسجلة')} required value={link} onChange={(e) => setLink(e.target.value)}>
              {candidates.map((t) => (
                <option key={t.id} value={t.id}>
                  {tl('{0} — صافي {1} ج.م (رقم {2})', [formatShortDate(t.date), formatAmount(t.net), t.id])}
                </option>
              ))}
            </SelectField>
            <p className="text-xs leading-5 text-slate-500">{tl('لا تُسجَّل عملية جديدة: يُربط السجل بالعملية الموجودة فلا يُحتسب التوزيع مرتين. يجب أن تتطابق المبالغ.')}</p>
          </>
        )}
        {error && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">{error}</p>}
      </div>
    </Modal>
  );
}

function UndoModal({ record, onClose }: { record: InvestmentDividendRecord; onClose: () => void }) {
  const { undoDividend } = useInvestmentMutations();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const save = () => {
    if (!reason.trim()) return setError(tl('اكتب سبب الإلغاء'));
    undoDividend.mutateAsync({ id: record.id, reason: reason.trim() }).then(
      () => (toast.success(tl('أُلغي الاستلام وعُكست العملية')), onClose()),
      (err: unknown) => setError(err instanceof ApiError ? err.message : tl('تعذر التنفيذ')),
    );
  };
  return (
    <Modal
      open
      onClose={onClose}
      busy={undoDividend.isPending}
      title={tl('إلغاء استلام التوزيع')}
      description={tl('تُعكس عملية التوزيع (وتبقى في السجل مع السبب) ويعود السجل إلى «مؤكد الاستحقاق». يُرفض الإلغاء إذا كانت عمليات لاحقة تعتمد على هذه النقدية.')}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={undoDividend.isPending}>
            {tl('رجوع')}
          </Button>
          <Button variant="danger" onClick={save} loading={undoDividend.isPending}>
            {tl('إلغاء الاستلام')}
          </Button>
        </div>
      }
    >
      <TextAreaField label={tl('السبب')} required rows={2} maxLength={300} value={reason} onChange={(e) => (setReason(e.target.value), setError(''))} error={error} />
    </Modal>
  );
}

// ---------------------------------------------------------------- reinvestment (hypothetical)

function ReinvestmentSection({ detail }: { detail: InvestmentPortfolioDetail }) {
  const [from, setFrom] = useState('');
  const [whole, setWhole] = useState(true);
  const q = useReinvestment(detail.portfolio.id, { from, wholeShares: whole });
  const r = q.data;
  const shown = useMemo(() => r?.stocks ?? [], [r]);
  return (
    <section aria-labelledby="drip-title" className="rounded-xl ring-1 ring-slate-200/70 dark:ring-slate-800">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-3 py-2.5 dark:border-slate-800">
        <h3 id="drip-title" className="me-auto text-sm font-bold text-slate-800 dark:text-slate-100">
          {tl('ماذا لو أعدت استثمار التوزيعات؟')}{' '}<Badge tone="info" dot={false}>{tl('تحليل افتراضي')}</Badge>
        </h3>
        <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
          {tl('منذ')}
          <input type="date" className={cn(filterControl, 'w-auto py-1')} value={from} max={today()} onChange={(e) => setFrom(e.target.value)} aria-label={tl('بداية الفترة')} />
        </label>
        <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
          <input type="checkbox" checked={whole} onChange={(e) => setWhole(e.target.checked)} className="size-4 rounded accent-brand-600" />
          {tl('أسهم صحيحة فقط')}
        </label>
      </div>
      <div className="p-3">
        {q.isPending ? (
          <Skeleton className="h-24" />
        ) : q.isError ? (
          <ErrorState message={q.error instanceof ApiError ? q.error.message : tl('تعذر الحساب')} onRetry={() => q.refetch()} />
        ) : shown.length === 0 ? (
          <EmptyState compact icon={<Coins />} title={tl('لا توجد توزيعات مستلمة في الفترة')} description={tl('يعتمد التحليل على التوزيعات المستلمة فعلياً والأسعار المسجلة فقط.')} />
        ) : (
          <>
            {r && r.totals.stocks > 0 && (
              <div className="mb-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <Kpi label={tl('التوزيعات كنقدية (ما حدث)')} hint={tl('الأسهم الحالية + التوزيعات المستلمة')}>
                  <MoneyText value={r.totals.retained} />
                </Kpi>
                <Kpi label={tl('لو أُعيد استثمارها (افتراضي)')} hint={tl('الأسهم الحالية + أسهم إضافية + الباقي نقداً')}>
                  <MoneyText value={r.totals.reinvested} />
                </Kpi>
                <Kpi label={tl('الفرق (افتراضي)')}>
                  <ChangeText value={r.totals.difference} />
                </Kpi>
              </div>
            )}
            <StackedTable className="relative -mx-3 overflow-x-auto sm:mx-0">
              <table className="w-full min-w-[640px] text-sm">
                <thead>
                  <tr className="border-b border-slate-100 text-xs text-slate-500 dark:border-slate-800">
                    <th className="px-3 py-2 text-start font-medium">{tl('السهم')}</th>
                    <th className="px-3 py-2 text-end font-medium">{tl('توزيعات مستلمة')}</th>
                    <th className="px-3 py-2 text-end font-medium">{tl('أسهم إضافية')}</th>
                    <th className="px-3 py-2 text-end font-medium">{tl('كنقدية')}</th>
                    <th className="px-3 py-2 text-end font-medium">{tl('مُعاد استثمارها')}</th>
                    <th className="px-3 py-2 text-end font-medium">{tl('الفرق')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {shown.map((s) => (
                    <tr key={s.assetId}>
                      <td className="px-3 py-2.5">
                        <p className="font-semibold">{s.name}</p>
                        <p className="text-[11px] text-slate-500">
                          {s.available
                            ? tl('بسعر {0} في {1}{2}', [formatPrice(s.endPrice!.price), formatShortDate(s.endPrice!.date), s.events.some((e) => e.skipped) ? tl(' · {0} توزيع بلا سعر قريب بقي نقداً', [s.events.filter((e) => e.skipped).length]) : ''])
                            : s.reason === 'no_end_price'
                              ? tl('لا يوجد سعر مسجل لتقييم النتيجة')
                              : tl('لا توجد توزيعات')}
                        </p>
                      </td>
                      <td className="num [direction:rtl] px-3 py-2.5 text-end">{formatAmount(Money.sum(s.events.map((e) => e.net)).toString())}</td>
                      <td className="num [direction:rtl] px-3 py-2.5 text-end">{s.available ? formatQty(s.reinvested.extraShares) : '—'}</td>
                      <td className="num [direction:rtl] px-3 py-2.5 text-end">{s.available ? formatAmount(s.retained.value) : '—'}</td>
                      <td className="num [direction:rtl] px-3 py-2.5 text-end">{s.available ? formatAmount(s.reinvested.value) : '—'}</td>
                      <td className="px-3 py-2.5 text-end">{s.available ? <ChangeText value={s.difference} bare /> : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </StackedTable>
          </>
        )}
        <ul className="mt-3 list-disc space-y-0.5 ps-5 text-[11px] leading-5 text-slate-500">
          <li>{tl('يستخدم التوزيعات المستلمة فعلياً (بعد الضرائب والرسوم) وسعر السهم المسجل في تاريخ الصرف أو قبله بحد أقصى 7 أيام؛ بدون سعر قريب يبقى التوزيع نقداً.')}</li>
          <li>{tl('الأسهم الإضافية تحصل على نفس صافي التوزيع للسهم في التوزيعات اللاحقة. لا تُحتسب رسوم شراء (لا توجد قواعد رسوم مسجلة).')}</li>
          <li>{tl('الأسهم التي تملكها اليوم موجودة في الحالتين، فالفرق هو أثر التوزيعات وحدها. هذه محاكاة لما كان يمكن أن يحدث، وليست توقعاً ولا تُسجّل أي عملية.')}</li>
        </ul>
      </div>
    </section>
  );
}
