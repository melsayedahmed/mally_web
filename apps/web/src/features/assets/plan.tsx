/**
 * An asset's payment plan: the dashboard (total, paid, left, progress, overdue, next), the schedule
 * (any line added, edited, moved or removed on its own; repeating payments written as lines), the
 * payments (from a wallet or outside the wallets — chosen per payment; reversed or corrected, never
 * deleted), documents and updates. Every figure comes from the API (packages/shared/src/asset-plans.ts).
 */
import {
  ASSET_LINE_STATUS_LABELS,
  ASSET_PAYMENT_COMPONENT_LABELS,
  ASSET_PAYMENT_FREQUENCIES,
  ASSET_PAYMENT_FREQUENCY_LABELS,
  ASSET_PAYMENT_KIND_KEYS,
  ASSET_PAYMENT_KINDS,
  ASSET_PLAN_LIMITS,
  type AssetLineStatus,
  type AssetPaymentComponent,
  type AssetPaymentKind,
  type AssetPlanLine,
  type AssetPlanPaymentRecord,
  type AssetPlanView,
  Money,
  assetLineRescheduleSchema,
  assetPaymentLineSchema,
  assetPaymentReverseSchema,
  assetPaymentSchema,
  assetPaymentSeriesSchema,
  assetPaymentKindLabel,
  seriesDueDates,
  t,
  today,
} from '@pfm/shared';
import { isCardWallet } from '@pfm/shared';
import { AlertTriangle, CalendarClock, CalendarPlus, FileText, Image as ImageIcon, Pencil, Plus, Repeat, Trash2, Undo2, Upload, Wallet } from 'lucide-react';
import { type ReactNode, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, type BadgeTone, Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { Pager, usePaged } from '../../components/ui/Pager';
import { EmptyState } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { formatMoney } from '../../lib/money';
import { cn } from '../../lib/cn';
import { formatDate, formatShortDate } from '../../lib/format';
import { newRequestId } from '../../lib/request-id';
import { fileToBase64 } from '../billing/hooks';
import { ActionsMenu, type MenuAction } from '../investments/ui';
import { Segmented } from '../payday/forms';
import { useMasterList } from '../settings/hooks';
import { inCurrency, optionLabel, selectableOptions } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { usePlanMutations } from './hooks';

export const LINE_STATUS_TONE: Record<AssetLineStatus, BadgeTone> = { paid: 'success', partial: 'info', overdue: 'danger', due: 'warning', upcoming: 'neutral', unscheduled: 'neutral' };
const COMPONENT_TONE: Record<AssetPaymentComponent, BadgeTone> = { principal: 'brand', maintenance: 'info', fee: 'warning' };
const errorText = (e: unknown) => (e instanceof ApiError ? e.message : t('تعذر الحفظ'));

const footer = (formId: string, busy: boolean, onClose: () => void, label = t('حفظ')) => (
  <>
    <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
      {t('إلغاء')}
    </Button>
    <Button type="submit" form={formId} loading={busy}>
      {label}
    </Button>
  </>
);

/** When a line is due, in words: its date, or "n months after delivery" while the delivery isn't dated. */
export function lineWhen(l: AssetPlanLine): ReactNode {
  if (l.resolvedDate) return <span className="num">{formatShortDate(l.resolvedDate)}</span>;
  const parts = [l.relativeMonths ? t('{0} شهر', [l.relativeMonths]) : '', l.relativeDays ? t('{0} يوم', [l.relativeDays]) : ''].filter(Boolean).join(' ');
  return parts ? t('بعد الاستلام بـ {0}', [parts]) : t('عند الاستلام');
}

// ---------------------------------------------------------------- dashboard

function Tile({ label, children, hint, tone }: { label: string; children: ReactNode; hint?: ReactNode; tone?: 'danger' | 'good' }) {
  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <p className="text-xs text-slate-500">{label}</p>
      <p className={cn('mt-1 text-lg font-extrabold text-slate-900 dark:text-white', tone === 'danger' && 'text-rose-700 dark:text-rose-400', tone === 'good' && 'text-emerald-700 dark:text-emerald-400')}>{children}</p>
      {hint && <p className="mt-0.5 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

export function ProgressLine({ percent, className }: { percent: string | null; className?: string }) {
  const p = Math.min(100, Math.max(0, Number(percent ?? 0)));
  return (
    <div className={cn('h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800', className)} role="progressbar" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100} aria-label={t('نسبة السداد')}>
      <div className={cn('h-full rounded-full', p >= 100 ? 'bg-emerald-500' : 'bg-brand-600')} style={{ width: `${p}%` }} />
    </div>
  );
}

export function PlanOverview({ view, onPay, onOpenSchedule }: { view: AssetPlanView; onPay: (line: AssetPlanLine) => void; onOpenSchedule: () => void }) {
  const { totals, lines } = view.plan;
  const c = totals.byComponent;
  const upcoming = lines.filter((l) => Money.of(l.remaining).isPositive() && l.status !== 'overdue').slice(0, 5);
  const overdue = lines.filter((l) => l.status === 'overdue');
  if (!lines.length) {
    return (
      <Card>
        <EmptyState
          icon={<CalendarPlus />}
          title={t('لا يوجد جدول سداد')}
          description={t('لو اشتريت الأصل بالتقسيط أضف جدول السداد كما في العقد: مقدم، أقساط بأي دورية، دفعات مراحل، دفعة استلام، صيانة ورسوم.')}
          action={<Button onClick={onOpenSchedule}>{t('إنشاء جدول السداد')}</Button>}
        />
      </Card>
    );
  }
  return (
    <div className="flex flex-col gap-4" data-plan-overview>
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label={t('إجمالي المستحق')} hint={t('{0} دفعة', [totals.lines])}>
          <MoneyText value={totals.total} />
        </Tile>
        <Tile label={t('المدفوع')} tone="good">
          <MoneyText value={totals.paid} />
        </Tile>
        <Tile label={t('المتبقي')}>
          <MoneyText value={totals.remaining} />
        </Tile>
        <Tile label={t('متأخر')} tone={totals.overdue.count ? 'danger' : undefined} hint={t('{0} دفعة', [totals.overdue.count])}>
          <MoneyText value={totals.overdue.amount} />
        </Tile>
      </section>

      <Card className="p-4 sm:p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="font-semibold text-slate-800 dark:text-slate-100">{t('نسبة سداد ثمن الأصل')}</p>
          <p className="num text-lg font-extrabold text-slate-900 dark:text-white">{totals.progressPercent === null ? '—' : `${Number(totals.progressPercent)}%`}</p>
        </div>
        <ProgressLine percent={totals.progressPercent} className="mt-2" />
        <dl className="mt-3 grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-3">
          {(['principal', 'maintenance', 'fee'] as const).map((k) =>
            Money.of(c[k].total).isZero() ? null : (
              <div key={k} className="flex flex-col">
                <dt className="text-xs text-slate-500">{t(ASSET_PAYMENT_COMPONENT_LABELS[k])}</dt>
                <dd className="text-[13px]">
                  <MoneyText value={c[k].paid} className="font-semibold" /> <span className="text-slate-400">/</span> <MoneyText value={c[k].total} />
                  <span className="block text-xs text-slate-500">
                    {t('متبقٍ')} <MoneyText value={c[k].remaining} />
                  </span>
                </dd>
              </div>
            ),
          )}
        </dl>
        {totals.unscheduled > 0 && (
          <p className="mt-3 flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400">
            <CalendarClock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            {t('{0} دفعة مرتبطة بالاستلام بلا موعد بعد — حدّد تاريخ الاستلام المتوقع في بيانات الأصل.', [totals.unscheduled])}
          </p>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title={t('الدفعات المتأخرة')} subtitle={overdue.length ? t('مستحقة ولم تُسدد بالكامل') : undefined} icon={<AlertTriangle className="size-4" />} />
          {overdue.length === 0 ? (
            <p className="px-5 pb-5 text-sm text-slate-500">{t('لا توجد دفعات متأخرة.')}</p>
          ) : (
            <LineList lines={overdue.slice(0, 5)} onPay={onPay} />
          )}
        </Card>
        <Card>
          <CardHeader title={t('الدفعات القادمة')} subtitle={totals.next ? t('التالية: {0}', [formatDate(totals.next.date)]) : undefined} icon={<CalendarClock className="size-4" />} />
          {upcoming.length === 0 ? <p className="px-5 pb-5 text-sm text-slate-500">{t('لا توجد دفعات قادمة.')}</p> : <LineList lines={upcoming} onPay={onPay} />}
        </Card>
      </div>
    </div>
  );
}

function LineList({ lines, onPay }: { lines: AssetPlanLine[]; onPay: (l: AssetPlanLine) => void }) {
  return (
    <ul className="divide-y divide-slate-100 dark:divide-slate-800">
      {lines.map((l) => (
        <li key={l.id} className="flex items-center gap-3 px-4 py-2.5 text-sm sm:px-5">
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium text-slate-800 dark:text-slate-100">{l.label}</span>
            <span className="text-xs text-slate-500">{lineWhen(l)}</span>
          </span>
          <MoneyText value={l.remaining} className="font-semibold" />
          <Button size="sm" variant="secondary" onClick={() => onPay(l)}>
            {t('سداد')}
          </Button>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- schedule

type ScheduleFilter = 'all' | 'open' | 'overdue' | 'paid';

export function ScheduleTab({ assetId, view, editable, onPay }: { assetId: number; view: AssetPlanView; editable: boolean; onPay: (l: AssetPlanLine) => void }) {
  const m = usePlanMutations(assetId);
  const toast = useToast();
  const [filter, setFilter] = useState<ScheduleFilter>('all');
  const [dialog, setDialog] = useState<{ kind: 'line'; line?: AssetPlanLine } | { kind: 'series' } | { kind: 'reschedule'; line: AssetPlanLine } | { kind: 'delete'; line: AssetPlanLine } | { kind: 'delete-series'; line: AssetPlanLine } | null>(null);
  const close = () => setDialog(null);
  const rows = view.plan.lines.filter((l) =>
    filter === 'all' ? true : filter === 'paid' ? l.status === 'paid' : filter === 'overdue' ? l.status === 'overdue' : l.status !== 'paid',
  );
  const { visible, pager } = usePaged(rows, { initialSize: 25, resetKey: filter });
  const menu = (l: AssetPlanLine): MenuAction[] => [
    ...(l.status !== 'paid' ? [{ key: 'pay', label: t('سداد'), icon: <Wallet />, onSelect: () => onPay(l) }] : []),
    ...(editable
      ? [
          { key: 'edit', label: t('تعديل'), icon: <Pencil />, onSelect: () => setDialog({ kind: 'line', line: l }) },
          ...(l.status !== 'paid' ? [{ key: 'move', label: t('إعادة جدولة'), icon: <CalendarClock />, onSelect: () => setDialog({ kind: 'reschedule', line: l }) }] : []),
          ...(Money.of(l.paid).isZero() ? [{ key: 'delete', label: t('حذف'), icon: <Trash2 />, danger: true, onSelect: () => setDialog({ kind: 'delete', line: l }) }] : []),
          ...(l.seriesId !== null ? [{ key: 'series', label: t('حذف غير المدفوع من هذه الدفعات المتكررة'), icon: <Repeat />, danger: true, onSelect: () => setDialog({ kind: 'delete-series', line: l }) }] : []),
        ]
      : []),
  ];

  return (
    <Card data-plan-schedule>
      <CardHeader
        title={t('جدول السداد')}
        subtitle={t('كل دفعة مستقلة: عدّل أي دفعة أو انقلها أو احذفها دون أن تتأثر الباقية.')}
        actions={
          editable ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setDialog({ kind: 'line' })} data-add-line>
                {t('دفعة')}
              </Button>
              <Button size="sm" variant="secondary" icon={<Repeat className="size-4" />} onClick={() => setDialog({ kind: 'series' })} data-add-series>
                {t('دفعات متكررة')}
              </Button>
            </div>
          ) : undefined
        }
      />
      <div className="px-4 pb-3 sm:px-5">
        <Segmented
          label={t('عرض')}
          className="w-fit max-w-full"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: t('الكل') },
            { value: 'open', label: t('غير المدفوعة') },
            { value: 'overdue', label: t('المتأخرة') },
            { value: 'paid', label: t('المدفوعة') },
          ]}
        />
      </div>
      {rows.length === 0 ? (
        <EmptyState compact icon={<CalendarPlus />} title={view.plan.lines.length ? t('لا توجد دفعات هنا') : t('لا توجد دفعات بعد')} />
      ) : (
        <>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="bg-slate-50/80 text-xs text-slate-500 dark:bg-slate-800/40">
                <tr>
                  {[t('الموعد'), t('الدفعة'), t('القيمة'), t('المدفوع'), t('المتبقي'), t('الحالة')].map((h, i) => (
                    <th key={h} scope="col" className={cn('px-3 py-2.5 font-medium first:ps-5', i >= 2 && i <= 4 ? 'text-end' : 'text-start')}>
                      {h}
                    </th>
                  ))}
                  <th className="w-10 px-3">
                    <span className="sr-only">{t('إجراءات')}</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {visible.map((l) => (
                  <tr key={l.id} data-line={l.id}>
                    <td className="whitespace-nowrap px-3 py-2.5 ps-5">
                      {lineWhen(l)}
                      {l.rescheduledFrom && <span className="block text-[11px] text-slate-500">{t('كان {0}', [formatShortDate(l.rescheduledFrom)])}</span>}
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="font-semibold text-slate-800 dark:text-slate-100">{l.label}</span>
                      <span className="mt-0.5 flex flex-wrap gap-1">
                        {l.label !== assetPaymentKindLabel(l.kind) && <Badge dot={false}>{t(assetPaymentKindLabel(l.kind))}</Badge>}
                        {l.component !== 'principal' && <Badge tone={COMPONENT_TONE[l.component]} dot={false}>{t(ASSET_PAYMENT_COMPONENT_LABELS[l.component])}</Badge>}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-end">
                      <MoneyText value={l.net} />
                      {!Money.of(l.discount).isZero() && <span className="block text-[11px] text-slate-500">{t('بعد خصم {0}', [formatMoney(l.discount)])}</span>}
                    </td>
                    <td className="px-3 py-2.5 text-end">{Money.of(l.paid).isZero() ? '—' : <MoneyText value={l.paid} />}</td>
                    <td className="px-3 py-2.5 text-end font-semibold">{Money.of(l.remaining).isZero() ? '—' : <MoneyText value={l.remaining} />}</td>
                    <td className="px-3 py-2.5">
                      <Badge tone={LINE_STATUS_TONE[l.status]}>{t(ASSET_LINE_STATUS_LABELS[l.status])}</Badge>
                    </td>
                    <td className="px-3 py-2.5 pe-4 text-end">{menu(l).length > 0 && <ActionsMenu label={t('إجراءات {0}', [l.label])} actions={menu(l)} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="divide-y divide-slate-100 border-t border-slate-100 md:hidden dark:divide-slate-800 dark:border-slate-800">
            {visible.map((l) => (
              <li key={l.id} className="flex items-start gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-semibold text-slate-900 dark:text-white">{l.label}</span>
                    <MoneyText value={Money.of(l.remaining).isZero() ? l.net : l.remaining} className="shrink-0 font-bold" />
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                    {lineWhen(l)}
                    <Badge tone={LINE_STATUS_TONE[l.status]}>{t(ASSET_LINE_STATUS_LABELS[l.status])}</Badge>
                    {l.component !== 'principal' && <Badge tone={COMPONENT_TONE[l.component]} dot={false}>{t(ASSET_PAYMENT_COMPONENT_LABELS[l.component])}</Badge>}
                  </p>
                  {Money.of(l.paid).isPositive() && Money.of(l.remaining).isPositive() && (
                    <p className="text-xs text-slate-500">
                      {t('مدفوع {0} من {1}', [formatMoney(l.paid), formatMoney(l.net)])}
                    </p>
                  )}
                </div>
                {menu(l).length > 0 && <ActionsMenu label={t('إجراءات {0}', [l.label])} actions={menu(l)} />}
              </li>
            ))}
          </ul>
          <Pager {...pager} />
        </>
      )}

      {dialog?.kind === 'line' && <LineModal assetId={assetId} line={dialog.line} onClose={close} />}
      {dialog?.kind === 'series' && <SeriesModal assetId={assetId} onClose={close} />}
      {dialog?.kind === 'reschedule' && <RescheduleModal assetId={assetId} line={dialog.line} onClose={close} />}
      <ConfirmDialog
        open={dialog?.kind === 'delete'}
        title={t('حذف الدفعة')}
        message={dialog?.kind === 'delete' ? t('تُحذف «{0}» من جدول السداد. لا تتأثر باقي الدفعات.', [dialog.line.label]) : ''}
        confirmLabel={t('حذف')}
        busy={m.deleteLine.isPending}
        onCancel={close}
        onConfirm={() => dialog?.kind === 'delete' && m.deleteLine.mutate(dialog.line.id, { onSuccess: () => (toast.success(t('تم حذف الدفعة')), close()), onError: (e) => toast.error(errorText(e)) })}
      />
      <ConfirmDialog
        open={dialog?.kind === 'delete-series'}
        title={t('حذف الدفعات المتكررة')}
        message={t('تُحذف كل دفعات هذه السلسلة التي لم يُسجَّل عليها سداد. المدفوع منها يبقى كما هو.')}
        confirmLabel={t('حذف غير المدفوع')}
        busy={m.deleteSeries.isPending}
        onCancel={close}
        onConfirm={() =>
          dialog?.kind === 'delete-series' && dialog.line.seriesId !== null && m.deleteSeries.mutate(dialog.line.seriesId, { onSuccess: () => (toast.success(t('تم الحذف')), close()), onError: (e) => toast.error(errorText(e)) })
        }
      />
    </Card>
  );
}

const KIND_OPTIONS = ASSET_PAYMENT_KIND_KEYS.map((k) => ({ value: k, label: t(ASSET_PAYMENT_KINDS[k].label) }));

function KindAndComponent({ kind, component, onKind, onComponent, errors }: { kind: string; component: string; onKind: (k: AssetPaymentKind) => void; onComponent: (c: AssetPaymentComponent) => void; errors: Record<string, string> }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <SelectField label={t('نوع الدفعة')} value={kind} onChange={(e) => onKind(e.target.value as AssetPaymentKind)} error={errors.kind || undefined}>
        {KIND_OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </SelectField>
      <SelectField label={t('تُحسب من')} hint={t('الصيانة والرسوم تُعرض منفصلة عن ثمن الأصل، ومن المحفظة تُسجَّل مصروفاً.')} value={component} onChange={(e) => onComponent(e.target.value as AssetPaymentComponent)} error={errors.component || undefined}>
        {(['principal', 'maintenance', 'fee'] as const).map((c) => (
          <option key={c} value={c}>
            {t(ASSET_PAYMENT_COMPONENT_LABELS[c])}
          </option>
        ))}
      </SelectField>
    </div>
  );
}

function LineModal({ assetId, line, onClose }: { assetId: number; line?: AssetPlanLine; onClose: () => void }) {
  const { addLine, updateLine } = usePlanMutations(assetId);
  const { form, set, errors, submit } = useEntityForm({
    kind: line?.kind ?? 'installment',
    component: line?.component ?? 'principal',
    label: line?.label ?? '',
    amount: line?.amount ?? '',
    discount: line && !Money.of(line.discount).isZero() ? line.discount : '',
    mode: (line?.relativeTo === 'delivery' ? 'delivery' : 'date') as 'date' | 'delivery',
    dueDate: line?.dueDate ?? line?.resolvedDate ?? today(),
    relativeMonths: String(line?.relativeMonths ?? 0),
    relativeDays: String(line?.relativeDays ?? 0),
    notes: line?.notes ?? '',
  });
  const prepare = (f: typeof form) => ({
    kind: f.kind,
    component: f.component,
    label: f.label,
    amount: f.amount,
    discount: f.discount || null,
    timing: f.mode === 'date' ? { mode: 'date', dueDate: f.dueDate } : { mode: 'delivery', relativeMonths: f.relativeMonths || '0', relativeDays: f.relativeDays || '0' },
    notes: f.notes,
  });
  const busy = addLine.isPending || updateLine.isPending;
  const onSubmit = line
    ? submit(assetPaymentLineSchema, (d) => updateLine.mutateAsync({ ...d, lineId: line.id }), t('تم حفظ الدفعة'), onClose, prepare)
    : submit(assetPaymentLineSchema, (d) => addLine.mutateAsync(d), t('تمت إضافة الدفعة'), onClose, prepare);
  return (
    <Modal open onClose={onClose} busy={busy} title={line ? t('تعديل دفعة') : t('إضافة دفعة')} footer={footer('asset-line', busy, onClose)}>
      <form id="asset-line" onSubmit={onSubmit} noValidate className="flex flex-col gap-4" data-line-form>
        <KindAndComponent
          kind={form.kind}
          component={form.component}
          onKind={(k) => (set('kind', k), set('component', ASSET_PAYMENT_KINDS[k].component))}
          onComponent={(c) => set('component', c)}
          errors={errors}
        />
        <TextField label={t('اسم الدفعة (اختياري)')} placeholder={t(assetPaymentKindLabel(form.kind))} value={form.label} onChange={(e) => set('label', e.target.value)} error={errors.label || undefined} maxLength={120} />
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label={t('القيمة')} value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount || undefined} required />
          <MoneyField label={t('خصم أو تعديل (اختياري)')} hint={t('يُطرح من قيمة هذه الدفعة فقط')} value={form.discount} onChange={(e) => set('discount', e.target.value)} error={errors.discount || undefined} />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-slate-700 dark:text-slate-300">{t('الموعد')}</span>
          <Segmented
            label={t('الموعد')}
            value={form.mode}
            onChange={(v) => set('mode', v)}
            options={[
              { value: 'date', label: t('تاريخ محدد') },
              { value: 'delivery', label: t('مرتبط بالاستلام') },
            ]}
          />
        </div>
        {form.mode === 'date' ? (
          <TextField type="date" label={t('تاريخ الاستحقاق')} value={form.dueDate} onChange={(e) => set('dueDate', e.target.value)} error={errors['timing.dueDate'] || undefined} required />
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField label={t('بعد الاستلام بـ (شهور)')} inputMode="numeric" value={form.relativeMonths} onChange={(e) => set('relativeMonths', e.target.value)} error={errors['timing.relativeMonths'] || undefined} />
            <TextField label={t('و (أيام)')} inputMode="numeric" value={form.relativeDays} onChange={(e) => set('relativeDays', e.target.value)} error={errors['timing.relativeDays'] || undefined} />
            <p className="text-xs text-slate-500 sm:col-span-2">{t('يُحسب تاريخها من تاريخ الاستلام الفعلي، أو المتوقع إن لم يتم الاستلام بعد (من بيانات الأصل). 0 = يوم الاستلام.')}</p>
          </div>
        )}
        <TextAreaField label={t('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes || undefined} maxLength={500} rows={2} />
      </form>
    </Modal>
  );
}

type FrequencyKey = keyof typeof ASSET_PAYMENT_FREQUENCIES | 'custom';

function SeriesModal({ assetId, onClose }: { assetId: number; onClose: () => void }) {
  const { addSeries } = usePlanMutations(assetId);
  const { form, set, errors, submit } = useEntityForm({
    kind: 'installment' as string,
    component: 'principal' as AssetPaymentComponent,
    label: '',
    amount: '',
    frequency: 'monthly' as FrequencyKey,
    customMonths: '2',
    count: '12',
    startDate: today(),
    dayOfMonth: '',
    notes: '',
  });
  const months = form.frequency === 'custom' ? Number(form.customMonths) : ASSET_PAYMENT_FREQUENCIES[form.frequency];
  const count = Number(form.count);
  const preview = useMemo(() => {
    if (!Number.isInteger(months) || months < 1 || months > 120 || !Number.isInteger(count) || count < 1 || count > ASSET_PLAN_LIMITS.seriesCount || !form.startDate) return null;
    const dates = seriesDueDates({ startDate: form.startDate, intervalMonths: months, count, dayOfMonth: form.dayOfMonth ? Number(form.dayOfMonth) : null });
    const total = Money.isValid(form.amount) ? Money.of(form.amount).times(count).toString() : null;
    return { first: dates[0]!, last: dates.at(-1)!, total };
  }, [months, count, form.startDate, form.dayOfMonth, form.amount]);
  const onSubmit = submit(
    assetPaymentSeriesSchema,
    (d) => addSeries.mutateAsync(d),
    t('تمت إضافة الدفعات'),
    onClose,
    (f) => ({ kind: f.kind, component: f.component, label: f.label, amount: f.amount, intervalMonths: months, count: f.count, startDate: f.startDate, dayOfMonth: f.dayOfMonth || null, notes: f.notes }),
  );
  return (
    <Modal open onClose={onClose} busy={addSeries.isPending} title={t('دفعات متكررة')} description={t('تُكتب كدفعات منفصلة في الجدول، وتقدر تعدّل أي واحدة منها بعد ذلك.')} footer={footer('asset-series', addSeries.isPending, onClose, t('إضافة الدفعات'))}>
      <form id="asset-series" onSubmit={onSubmit} noValidate className="flex flex-col gap-4" data-series-form>
        <KindAndComponent
          kind={form.kind}
          component={form.component}
          onKind={(k) => (set('kind', k), set('component', ASSET_PAYMENT_KINDS[k].component))}
          onComponent={(c) => set('component', c)}
          errors={errors}
        />
        <TextField label={t('اسم الدفعات (اختياري)')} hint={t('يُضاف رقم لكل دفعة: «قسط 1»، «قسط 2»…')} placeholder={t(assetPaymentKindLabel(form.kind))} value={form.label} onChange={(e) => set('label', e.target.value)} error={errors.label || undefined} maxLength={110} />
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label={t('قيمة كل دفعة')} value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount || undefined} required />
          <TextField label={t('عدد الدفعات')} inputMode="numeric" value={form.count} onChange={(e) => set('count', e.target.value)} error={errors.count || undefined} required />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-slate-700 dark:text-slate-300">{t('الدورية')}</span>
          <Segmented
            label={t('الدورية')}
            value={form.frequency}
            onChange={(v) => set('frequency', v)}
            options={(['monthly', 'quarterly', 'semiannual', 'annual', 'custom'] as const).map((k) => ({ value: k, label: t(ASSET_PAYMENT_FREQUENCY_LABELS[k]) }))}
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          {form.frequency === 'custom' && <TextField label={t('كل كم شهر')} inputMode="numeric" value={form.customMonths} onChange={(e) => set('customMonths', e.target.value)} error={errors.intervalMonths || undefined} />}
          <TextField type="date" label={t('تاريخ أول دفعة')} value={form.startDate} onChange={(e) => set('startDate', e.target.value)} error={errors.startDate || undefined} required />
          <TextField label={t('يوم الاستحقاق (اختياري)')} hint={t('1–31؛ الشهر الأقصر يأخذ آخر يوم فيه')} inputMode="numeric" value={form.dayOfMonth} onChange={(e) => set('dayOfMonth', e.target.value)} error={errors.dayOfMonth || undefined} />
        </div>
        {preview && (
          <p className="rounded-xl bg-slate-50 p-3 text-[13px] leading-6 text-slate-600 dark:bg-slate-800/50 dark:text-slate-300" data-series-preview>
            {t('{0} دفعة من {1} إلى {2}', [count, formatDate(preview.first), formatDate(preview.last)])}
            {preview.total && (
              <>
                {' · '}
                {t('الإجمالي')} <MoneyText value={preview.total} className="font-semibold" />
              </>
            )}
          </p>
        )}
        <TextAreaField label={t('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes || undefined} maxLength={500} rows={2} />
      </form>
    </Modal>
  );
}

function RescheduleModal({ assetId, line, onClose }: { assetId: number; line: AssetPlanLine; onClose: () => void }) {
  const { reschedule } = usePlanMutations(assetId);
  const { form, set, errors, submit } = useEntityForm({ dueDate: line.resolvedDate ?? today(), notes: '' });
  const onSubmit = submit(assetLineRescheduleSchema, (d) => reschedule.mutateAsync({ ...d, lineId: line.id }), t('تمت إعادة الجدولة'), onClose);
  return (
    <Modal open onClose={onClose} busy={reschedule.isPending} title={t('إعادة جدولة دفعة')} description={line.label} footer={footer('asset-reschedule', reschedule.isPending, onClose)}>
      <form id="asset-reschedule" onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <p className="text-sm text-slate-600 dark:text-slate-300">
          {t('موعدها الحالي')}: {lineWhen(line)} · {t('المتبقي')} <MoneyText value={line.remaining} />
        </p>
        <TextField type="date" label={t('الموعد الجديد')} value={form.dueDate} onChange={(e) => set('dueDate', e.target.value)} error={errors.dueDate || undefined} required />
        <TextField label={t('سبب أو ملاحظة (اختياري)')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes || undefined} maxLength={500} />
        <p className="text-xs text-slate-500">{t('يُحفظ الموعد القديم بجانب الدفعة. باقي الدفعات لا تتغير.')}</p>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- paying

function WalletChoice({ value, onChange, error }: { value: string; onChange: (v: string) => void; error?: string }) {
  const wallets = useMasterList('wallets');
  // Every wallet but a credit card's ledger (its card link, never the wallet type): a credit card isn't used to pay an asset here.
  const options = selectableOptions((inCurrency(wallets.data) ?? []).filter((w) => !isCardWallet(w)));
  return (
    <SelectField label={t('المحفظة')} value={value} onChange={(e) => onChange(e.target.value)} error={error} required>
      <option value="">{t('اختر المحفظة…')}</option>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {optionLabel(o)}
        </option>
      ))}
    </SelectField>
  );
}

/**
 * Pay one line (its remainder by default) or any amount over the plan (earliest unpaid first). The request
 * id is fixed for this window: a double click or a retry records one payment.
 */
export function PayModal({ assetId, view, line, correcting, onClose }: { assetId: number; view: AssetPlanView; line?: AssetPlanLine | null; correcting?: AssetPlanPaymentRecord; onClose: () => void }) {
  const { pay, correct } = usePlanMutations(assetId);
  const [requestId] = useState(newRequestId);
  const { form, set, errors, submit } = useEntityForm({
    target: line ? String(line.id) : 'auto',
    date: correcting?.date ?? today(),
    amount: correcting?.amount ?? line?.remaining ?? '',
    method: (correcting?.method ?? 'wallet') as 'wallet' | 'external',
    walletId: correcting?.walletId ? String(correcting.walletId) : '',
    notes: correcting?.notes ?? '',
    reason: '',
  });
  const open = view.plan.lines.filter((l) => Money.of(l.remaining).isPositive() || (correcting && correcting.allocations.some((a) => a.lineId === l.id)));
  const target = form.target === 'auto' ? null : open.find((l) => String(l.id) === form.target) ?? null;
  const left = target ? target.remaining : view.plan.totals.remaining;
  const prepare = (f: typeof form) => ({
    date: f.date,
    amount: f.amount,
    method: f.method,
    walletId: f.method === 'wallet' && f.walletId ? Number(f.walletId) : null,
    lineId: f.target === 'auto' ? null : Number(f.target),
    notes: f.notes,
    requestId,
  });
  const busy = pay.isPending || correct.isPending;
  const onSubmit = correcting
    ? submit(
        assetPaymentSchema,
        (d) => {
          if (!form.reason.trim()) throw new ApiError(t('اكتب سبب التصحيح'), 422, 'INVALID_INPUT', { reason: t('اكتب سبب التصحيح') });
          return correct.mutateAsync({ paymentId: correcting.id, reason: form.reason.trim(), payment: d });
        },
        t('تم تصحيح السداد'),
        onClose,
        prepare,
      )
    : submit(assetPaymentSchema, (d) => pay.mutateAsync(d), t('تم تسجيل السداد'), onClose, prepare);
  return (
    <Modal open onClose={onClose} busy={busy} title={correcting ? t('تصحيح سداد') : t('تسجيل سداد')} footer={footer('asset-pay', busy, onClose, correcting ? t('حفظ التصحيح') : t('تسجيل السداد'))}>
      <form id="asset-pay" onSubmit={onSubmit} noValidate className="flex flex-col gap-4" data-pay-form>
        {correcting && <p className="rounded-xl bg-amber-50 p-3 text-[13px] leading-6 text-amber-900 ring-1 ring-inset ring-amber-200 dark:bg-amber-950/40 dark:text-amber-100 dark:ring-amber-900">{t('يُلغى السداد الأصلي ويبقى في السجل بسببه، ويُسجَّل السداد المصحح مكانه — في خطوة واحدة.')}</p>}
        <SelectField label={t('على')} value={form.target} onChange={(e) => (set('target', e.target.value), !correcting && set('amount', e.target.value === 'auto' ? '' : (open.find((l) => String(l.id) === e.target.value)?.remaining ?? '')))}>
          <option value="auto">{t('أقدم الدفعات غير المدفوعة أولاً')}</option>
          {open.map((l) => (
            <option key={l.id} value={l.id}>
              {`${l.label} — ${l.resolvedDate ? formatShortDate(l.resolvedDate) : t('بلا موعد')} — ${formatMoney(l.remaining)}`}
            </option>
          ))}
        </SelectField>
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label={t('المبلغ')} hint={t('المتبقي: {0}', [formatMoney(left)])} value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount || undefined} required />
          <TextField type="date" label={t('تاريخ الدفع')} value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date || undefined} max={today()} required />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-slate-700 dark:text-slate-300">{t('طريقة الدفع')}</span>
          <Segmented
            label={t('طريقة الدفع')}
            value={form.method}
            onChange={(v) => set('method', v)}
            options={[
              { value: 'wallet', label: t('خصم من محفظة') },
              { value: 'external', label: t('بدون تأثير على المحافظ') },
            ]}
          />
          <p className="text-xs leading-5 text-slate-500">
            {form.method === 'wallet'
              ? t('يُخصم المبلغ من المحفظة: ثمن الأصل حركة «قسط أصل» (ليس مصروفاً)، والصيانة والرسوم مصروف في «صيانة ورسوم الأصول».')
              : t('يُسجَّل في سجل الأصل فقط: لا تتغير أي محفظة ولا يُنشأ دخل أو مصروف.')}
          </p>
        </div>
        {form.method === 'wallet' && <WalletChoice value={form.walletId} onChange={(v) => set('walletId', v)} error={errors.walletId || undefined} />}
        <TextField label={t('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes || undefined} maxLength={500} />
        {correcting && <TextField label={t('سبب التصحيح')} value={form.reason} onChange={(e) => set('reason', e.target.value)} error={errors.reason || undefined} maxLength={300} required />}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- payments history

export function PaymentsTab({ assetId, view, onCorrect }: { assetId: number; view: AssetPlanView; onCorrect: (p: AssetPlanPaymentRecord) => void }) {
  const m = usePlanMutations(assetId);
  const [reversing, setReversing] = useState<AssetPlanPaymentRecord | null>(null);
  const [showReversed, setShowReversed] = useState(false);
  const rows = view.payments.filter((p) => showReversed || !p.reversedAt);
  const { visible, pager } = usePaged(rows, { initialSize: 25, resetKey: String(showReversed) });
  const labels = new Map(view.plan.lines.map((l) => [l.id, l.label]));
  const reversedCount = view.payments.filter((p) => p.reversedAt).length;
  const { form, set, errors, submit } = useEntityForm({ reason: '' });
  const onReverse = submit(assetPaymentReverseSchema, (d) => m.reverse.mutateAsync({ paymentId: reversing!.id, reason: d.reason }), t('تم إلغاء السداد'), () => setReversing(null));
  return (
    <Card data-plan-payments>
      <CardHeader
        title={t('سجل المدفوعات')}
        subtitle={t('السداد لا يُحذف: يُلغى ويبقى في السجل بسببه، أو يُصحَّح بسداد جديد مكانه.')}
        actions={
          reversedCount > 0 ? (
            <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <input type="checkbox" className="size-4 accent-brand-600" checked={showReversed} onChange={(e) => setShowReversed(e.target.checked)} />
              {t('إظهار الملغاة ({0})', [reversedCount])}
            </label>
          ) : undefined
        }
      />
      {rows.length === 0 ? (
        <EmptyState compact icon={<Wallet />} title={t('لا توجد مدفوعات بعد')} />
      ) : (
        <>
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {visible.map((p) => (
              <li key={p.id} className={cn('flex flex-wrap items-start gap-3 px-4 py-3 sm:px-5', p.reversedAt && 'bg-slate-50/70 dark:bg-slate-800/30')} data-payment={p.id}>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2">
                    <MoneyText value={p.amount} className={cn('font-bold', p.reversedAt && 'text-slate-400 line-through')} />
                    <span className="num text-xs text-slate-500">{formatDate(p.date)}</span>
                    <Badge tone={p.method === 'wallet' ? 'brand' : 'neutral'} dot={false}>
                      {p.method === 'wallet' ? t('من {0}', [p.walletName ?? t('محفظة')]) : t('بدون تأثير على المحافظ')}
                    </Badge>
                    {p.reversedAt && <Badge tone="neutral">{t('ملغى')}</Badge>}
                    {p.replacesId !== null && <Badge tone="info">{t('تصحيح')}</Badge>}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {!Money.of(p.costAmount).isZero() && (
                      <>
                        {t('ثمن')} <MoneyText value={p.principalAmount} /> · {t('صيانة ورسوم')} <MoneyText value={p.costAmount} />
                        {' · '}
                      </>
                    )}
                    {p.allocations.map((a) => labels.get(a.lineId) ?? t('دفعة محذوفة')).join(t('، '))}
                  </p>
                  {p.notes && <p className="text-xs text-slate-500">{p.notes}</p>}
                  {p.reversedAt && p.reversalReason && <p className="text-xs text-slate-500">{t('السبب: {0}', [p.reversalReason])}</p>}
                </div>
                {!p.reversedAt && (
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => onCorrect(p)}>
                      {t('تصحيح')}
                    </Button>
                    <Button size="sm" variant="ghost" icon={<Undo2 className="size-4" />} onClick={() => (set('reason', ''), setReversing(p))}>
                      {t('إلغاء')}
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          <Pager {...pager} />
        </>
      )}
      <Modal
        open={reversing !== null}
        onClose={() => setReversing(null)}
        busy={m.reverse.isPending}
        title={t('إلغاء السداد')}
        footer={footer('asset-reverse', m.reverse.isPending, () => setReversing(null), t('إلغاء السداد'))}
      >
        <form id="asset-reverse" onSubmit={onReverse} noValidate className="flex flex-col gap-4">
          <p className="text-sm leading-6 text-slate-600 dark:text-slate-300">
            {reversing?.method === 'wallet'
              ? t('يرجع المبلغ للمحفظة ويُحذف مصروف الصيانة والرسوم إن وُجد. يبقى السداد في السجل مع سببه.')
              : t('تعود الدفعات غير مدفوعة. يبقى السداد في السجل مع سببه.')}
          </p>
          <TextField label={t('السبب')} value={form.reason} onChange={(e) => set('reason', e.target.value)} error={errors.reason || undefined} maxLength={300} required />
        </form>
      </Modal>
    </Card>
  );
}

// ---------------------------------------------------------------- documents and updates

/** A photo shrunk to at most 1600 px on a canvas (which also drops its EXIF / location data); a PDF as it is. */
async function prepareDocument(file: File): Promise<{ type: string; data: string; size: number }> {
  if (file.type === 'application/pdf') return { type: file.type, data: await fileToBase64(file), size: file.size };
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error(t('الملف بصيغة PDF أو PNG أو JPG أو WEBP'));
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.85, 0.7, 0.5]) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (blob && blob.size <= ASSET_PLAN_LIMITS.documentBytes) return { type: 'image/jpeg', data: await fileToBase64(new File([blob], file.name, { type: 'image/jpeg' })), size: blob.size };
  }
  throw new Error(t('الملف كبير — 2 ميجابايت على الأكثر'));
}

export function DocumentsTab({ assetId, view }: { assetId: number; view: AssetPlanView }) {
  const m = usePlanMutations(assetId);
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<number | null>(null);
  const full = view.documents.length >= ASSET_PLAN_LIMITS.documentsPerAsset;
  const upload = async (file: File) => {
    setBusy(true);
    try {
      if (file.type === 'application/pdf' && file.size > ASSET_PLAN_LIMITS.documentBytes) throw new Error(t('الملف كبير — 2 ميجابايت على الأكثر'));
      const doc = await prepareDocument(file);
      await m.addDocument.mutateAsync({ name: file.name.slice(0, 120), type: doc.type, data: doc.data });
      toast.success(t('تم رفع المستند'));
    } catch (e) {
      toast.error(e instanceof Error && !(e instanceof ApiError) ? e.message : errorText(e));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  return (
    <Card data-plan-documents>
      <CardHeader
        title={t('المستندات والعقد')}
        subtitle={t('PDF أو صور، حتى 2 ميجابايت للملف و{0} ملفاً للأصل. الصور تُصغَّر وتُحذف منها بيانات الموقع.', [ASSET_PLAN_LIMITS.documentsPerAsset])}
        actions={
          <>
            <input ref={input} type="file" accept="application/pdf,image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} aria-label={t('رفع مستند')} />
            <Button size="sm" icon={<Upload className="size-4" />} loading={busy} disabled={full} onClick={() => input.current?.click()}>
              {t('رفع مستند')}
            </Button>
          </>
        }
      />
      {view.documents.length === 0 ? (
        <EmptyState compact icon={<FileText />} title={t('لا توجد مستندات')} description={t('ارفع العقد وإيصالات السداد وصور الوحدة.')} />
      ) : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {view.documents.map((d) => (
            <li key={d.id} className="flex items-center gap-3 px-4 py-2.5 text-sm sm:px-5">
              {d.contentType === 'application/pdf' ? <FileText className="size-4 shrink-0 text-slate-500" aria-hidden /> : <ImageIcon className="size-4 shrink-0 text-slate-500" aria-hidden />}
              <a href={`/api/assets/${assetId}/documents/${d.id}`} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-medium text-brand-700 hover:underline dark:text-brand-300" dir="auto">
                {d.name}
              </a>
              <span className="num shrink-0 text-xs text-slate-500">{Math.max(1, Math.round(d.size / 1024))} KB</span>
              <Button size="icon-sm" variant="ghost" aria-label={t('حذف {0}', [d.name])} icon={<Trash2 className="size-4" />} onClick={() => setRemoving(d.id)} />
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={removing !== null}
        title={t('حذف المستند')}
        message={t('يُحذف الملف نهائياً.')}
        confirmLabel={t('حذف')}
        busy={m.deleteDocument.isPending}
        onCancel={() => setRemoving(null)}
        onConfirm={() => removing !== null && m.deleteDocument.mutate(removing, { onSuccess: () => (toast.success(t('تم الحذف')), setRemoving(null)), onError: (e) => toast.error(errorText(e)) })}
      />
    </Card>
  );
}

export function UpdatesTab({ assetId, view }: { assetId: number; view: AssetPlanView }) {
  const m = usePlanMutations(assetId);
  const toast = useToast();
  const [date, setDate] = useState(today());
  const [text, setText] = useState('');
  const { visible, pager } = usePaged(view.updates);
  const add = () => {
    if (!text.trim()) return;
    m.addUpdate.mutate({ date, text: text.trim() }, { onSuccess: () => (setText(''), toast.success(t('تمت الإضافة'))), onError: (e) => toast.error(errorText(e)) });
  };
  return (
    <Card data-plan-updates>
      <CardHeader title={t('ملاحظات وتحديثات')} subtitle={t('مراحل الإنشاء، مواعيد الاستلام، التواصل مع المطور…')} />
      <div className="flex flex-col gap-3 px-4 pb-4 sm:flex-row sm:items-end sm:px-5">
        <TextField type="date" label={t('التاريخ')} value={date} onChange={(e) => setDate(e.target.value)} className="sm:w-44" />
        <TextField label={t('التحديث')} value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} className="flex-1" />
        <Button onClick={add} loading={m.addUpdate.isPending} disabled={!text.trim()}>
          {t('إضافة')}
        </Button>
      </div>
      {view.updates.length > 0 && (
        <>
          <ol className="divide-y divide-slate-100 border-t border-slate-100 dark:divide-slate-800 dark:border-slate-800">
            {visible.map((u) => (
              <li key={u.id} className="flex items-start gap-3 px-4 py-2.5 text-sm sm:px-5">
                <span className="num w-24 shrink-0 text-xs text-slate-500">{formatShortDate(u.date)}</span>
                <span className="min-w-0 flex-1 whitespace-pre-line break-words text-slate-700 dark:text-slate-200">{u.text}</span>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('حذف')}
                  icon={<Trash2 className="size-4" />}
                  onClick={() => m.deleteUpdate.mutate(u.id, { onSuccess: () => toast.success(t('تم الحذف')), onError: (e) => toast.error(errorText(e)) })}
                />
              </li>
            ))}
          </ol>
          <Pager {...pager} />
        </>
      )}
    </Card>
  );
}
