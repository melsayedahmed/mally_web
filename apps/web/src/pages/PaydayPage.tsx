import {
  type Period,
  SALARY_ASSOCIATION_TIMING_LABELS,
  SALARY_DEDUCTION_ACTION_LABELS,
  SALARY_DEDUCTION_TIMING_LABELS,
  SALARY_FREQUENCY_LABELS,
  SALARY_WEEKEND_RULE_LABELS,
  type SalaryDeductionItem,
  type SalaryPaymentPlan,
  type SalaryPaymentStatus,
  type SalaryPlanLine,
  type SalaryPlanResponse,
  type SalaryRecurringItem,
  addDays,
  deductionAmountLabel,
  nextPeriod,
  periodLabel,
  periodOf,
  previousPeriod,
  today,
} from '@pfm/shared';
import { formatMoney } from '../lib/money';
import {
  AlertTriangle,
  ArrowLeftRight,
  CalendarClock,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  CreditCard,
  Info,
  Link2,
  Pencil,
  Plus,
  Power,
  Repeat,
  Settings2,
  Trash2,
  Undo2,
  Users,
  Wallet,
} from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Button } from '../components/ui/Button';
import { Badge, type BadgeTone, Card, CardHeader, MoneyText } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { AdjustPaymentModal, PayDeductionModal, ReceiveSalaryModal, VariableAmountModal } from '../features/payday/actions';
import { DeductionFormModal, ScheduleFormModal } from '../features/payday/forms';
import { useSalaryMutations, useSalaryPlan } from '../features/payday/hooks';
import { useRecurringMutations } from '../features/recurring/hooks';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatDate, formatShortDate, formatWeekday } from '../lib/format';

const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'حدث خطأ غير متوقع');
const unknown = <span className="text-sm font-medium text-slate-400">—</span>;
const money = (v: string | null, className?: string) => (v === null ? unknown : <MoneyText value={v} className={className} />);

const PAYMENT_STATUS: Record<SalaryPaymentStatus, { label: string; tone: BadgeTone }> = {
  received: { label: 'تم الاستلام', tone: 'success' },
  partial: { label: 'استلام جزئي', tone: 'warning' },
  overdue: { label: 'لم يُسجَّل', tone: 'danger' },
  today: { label: 'اليوم', tone: 'brand' },
  upcoming: { label: 'متوقع', tone: 'neutral' },
};
const LINE_STATUS: Record<SalaryPlanLine['status'], { label: string; tone: BadgeTone }> = {
  planned: { label: 'مخطط', tone: 'neutral' },
  paid: { label: 'مدفوع', tone: 'success' },
  awaiting_confirmation: { label: 'ينتظر التأكيد', tone: 'warning' },
  skipped: { label: 'تم تخطيه', tone: 'neutral' },
  failed: { label: 'تعذر تسجيله', tone: 'danger' },
  needs_amount: { label: 'حدد المبلغ', tone: 'warning' },
};
const daysUntilText = (n: number) => (n === 0 ? 'اليوم' : n === 1 ? 'غداً' : n === 2 ? 'بعد يومين' : `بعد ${n} ${n <= 10 ? 'أيام' : 'يوماً'}`);

// ---------------------------------------------------------------- overview

function Stat({ label, children, hint, tone }: { label: string; children: ReactNode; hint?: ReactNode; tone?: 'brand' }) {
  return (
    <div className={cn('min-w-0 rounded-xl px-3.5 py-3', tone === 'brand' ? 'bg-brand-700 text-white dark:bg-brand-600' : 'bg-white/80 ring-1 ring-inset ring-slate-200/70 dark:bg-slate-900/60 dark:ring-slate-700/60')}>
      <p className={cn('truncate text-xs', tone === 'brand' ? 'text-brand-100' : 'text-slate-500')}>{label}</p>
      <div className={cn('mt-1 truncate text-lg font-bold sm:text-xl', tone !== 'brand' && 'text-slate-900 dark:text-white')}>{children}</div>
      {hint && <p className={cn('mt-0.5 truncate text-[11px]', tone === 'brand' ? 'text-brand-100' : 'text-slate-400')}>{hint}</p>}
    </div>
  );
}

function Overview({ data, onReceive }: { data: SalaryPlanResponse; onReceive: (p: SalaryPaymentPlan) => void }) {
  const { next, totals } = data;
  const shortfall = next?.totals.remainingPlanned?.startsWith('-');
  return (
    <Card className="overflow-hidden bg-gradient-to-br from-brand-50 via-white to-white p-5 sm:p-6 dark:from-brand-900/25 dark:via-slate-900 dark:to-slate-900">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-brand-700 text-white shadow-raised dark:bg-brand-600">
            <CalendarClock className="size-6" aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="text-sm text-slate-500">القبض القادم</p>
            {next ? (
              <>
                <h2 className="text-xl font-bold text-slate-900 sm:text-2xl dark:text-white">
                  {formatWeekday(next.expectedDate)} <span className="num">{formatDate(next.expectedDate)}</span>
                </h2>
                <p className="mt-0.5 text-sm text-slate-500">
                  {daysUntilText(next.daysUntil)} · {data.schedule.label}
                  {next.dateOverridden && ' · موعد معدَّل'}
                </p>
              </>
            ) : (
              <h2 className="text-xl font-bold text-slate-900 dark:text-white">لا يوجد قبض متوقع قريباً</h2>
            )}
          </div>
        </div>
        {next && next.status !== 'received' && (
          <Button variant="success" icon={<Check className="size-4" />} onClick={() => onReceive(next)}>
            {next.status === 'partial' ? 'تسجيل باقي المرتب' : 'تأكيد الاستلام'}
          </Button>
        )}
      </div>

      {next && (
        <div className="mt-5 grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
          <Stat label="المرتب المتوقع" hint={next.amountOverridden ? 'مبلغ معدَّل لهذا القبض' : undefined}>
            {money(next.expectedAmount)}
          </Stat>
          <Stat label="الخصومات المخططة" hint={`${next.deductions.length} خصم`}>
            <MoneyText value={next.totals.deductions} />
          </Stat>
          <Stat label="التزامات قبل القبض التالي" hint={`${next.obligations.length} التزام`}>
            <MoneyText value={next.totals.obligations} />
          </Stat>
          <Stat label="المتبقي المتوقع" tone="brand" hint={next.totals.hasUnknown ? 'تقديري — بعض المبالغ غير محددة' : 'تقديري، قبل أي مصروفات أخرى'}>
            {money(next.totals.remainingPlanned)}
          </Stat>
        </div>
      )}
      {shortfall && (
        <p className="mt-3 flex items-center gap-2 rounded-xl bg-rose-50 px-3 py-2 text-[13px] text-rose-700 dark:bg-rose-500/10 dark:text-rose-300" role="status">
          <AlertTriangle className="size-4 shrink-0" aria-hidden /> الخصومات والالتزامات المخططة أكبر من المرتب المتوقع لهذا القبض.
        </p>
      )}
      {next && next.expectedAmount === null && (
        <p className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-[13px] text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
          <AlertTriangle className="size-4 shrink-0" aria-hidden />
          لا يوجد مبلغ متوقع لهذا القبض.
          {data.schedule.amountSource === 'income_plan' && (
            <Link to="/income-planning" className="font-semibold underline">
              حدد الدخل المتوقع للشهر
            </Link>
          )}
        </p>
      )}

      <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-slate-200/70 pt-4 text-sm sm:grid-cols-4 dark:border-slate-700/60">
        {[
          [`مرتب ${totals.label}`, money(totals.expected)],
          ['المستلم هذا الشهر', <MoneyText key="r" value={totals.received} />],
          ['مخطط خصمه هذا الشهر', <MoneyText key="p" value={totals.planned} />],
          ['المتبقي المتوقع للشهر', money(totals.remainingPlanned)],
        ].map(([label, value]) => (
          <div key={label as string} className="min-w-0">
            <dt className="truncate text-xs text-slate-500">{label}</dt>
            <dd className="font-semibold text-slate-800 dark:text-slate-100">{value}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

// ---------------------------------------------------------------- timeline

function PaymentTab({ p, selected, onSelect }: { p: SalaryPaymentPlan; selected: boolean; onSelect: () => void }) {
  const s = PAYMENT_STATUS[p.status];
  const used = p.expectedAmount && Number(p.expectedAmount) > 0 ? Math.min(100, (Number(p.totals.planned) / Number(p.expectedAmount)) * 100) : 0;
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={onSelect}
      className={cn(
        'flex w-40 shrink-0 snap-start flex-col gap-1.5 rounded-2xl border p-3 text-start transition-[border-color,box-shadow,background-color] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50',
        selected ? 'border-brand-500 bg-brand-50/60 ring-2 ring-brand-500/15 dark:bg-brand-500/10' : 'border-slate-200 hover:border-slate-300 dark:border-slate-700 dark:hover:border-slate-600',
      )}
    >
      <span className="flex items-center justify-between gap-2 text-xs text-slate-500">
        {formatWeekday(p.expectedDate)}
        <Badge tone={s.tone}>{s.label}</Badge>
      </span>
      <span className="num text-[15px] font-bold text-slate-900 dark:text-white">{formatShortDate(p.expectedDate)}</span>
      <span className="text-sm text-slate-700 dark:text-slate-200">{money(p.expectedAmount, 'font-semibold')}</span>
      <span className="h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" aria-hidden>
        <span className={cn('block h-full rounded-full', used >= 100 ? 'bg-rose-500' : 'bg-brand-500')} style={{ width: `${used}%` }} />
      </span>
      <span className="truncate text-[11px] text-slate-500">
        متبقٍ {p.totals.remainingPlanned === null ? '—' : formatMoney(p.totals.remainingPlanned)}
      </span>
    </button>
  );
}

function LineRow({ line, actions }: { line: SalaryPlanLine; actions?: ReactNode }) {
  const s = LINE_STATUS[line.status];
  const Icon = line.source === 'credit_card' ? CreditCard : line.source === 'association' ? Users : line.recurringKind === 'transfer' ? ArrowLeftRight : line.recurringId !== null ? Repeat : CircleDollarSign;
  return (
    <li className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:flex-nowrap', line.status === 'skipped' && 'opacity-60')}>
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
        <Icon className="size-4" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100">
          {line.name}
          <Badge tone={line.overdue ? 'danger' : s.tone}>{line.overdue && line.status === 'planned' ? 'متأخر' : s.label}</Badge>
          {line.recurringId !== null && line.source === 'deduction' && (
            <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-brand-700 dark:text-brand-300">
              <Link2 className="size-3" aria-hidden /> متكررة
            </span>
          )}
        </p>
        <p className="truncate text-xs text-slate-500">
          {line.onPaymentDate ? 'يوم القبض' : <>مستحق <span className="num">{formatShortDate(line.dueDate)}</span></>}
          {line.detail && <> · {line.detail}</>}
          {line.percent && line.deductionKind !== 'fixed' && <> · {Number(line.percent)}%</>}
        </p>
        {line.duplicateOf && (
          <p className="mt-1 flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-300">
            <AlertTriangle className="size-3 shrink-0" aria-hidden /> قد يكون مكرراً مع خصم «{line.duplicateOf}» — اربطهما حتى لا يُحسب مرتين.
          </p>
        )}
      </div>
      <div className="flex items-center gap-2 ms-11 sm:ms-0">
        <span className="text-end text-sm font-bold text-slate-800 dark:text-slate-100">
          {line.paidAmount !== null && line.amount !== null && line.paidAmount !== line.amount ? (
            <>
              <MoneyText value={line.paidAmount} />
              <span className="block text-[11px] font-normal text-slate-400 line-through">{formatMoney(line.amount)}</span>
            </>
          ) : (
            money(line.paidAmount ?? line.amount)
          )}
        </span>
        {actions}
      </div>
    </li>
  );
}

function PaymentDetail({
  payment,
  data,
  onReceive,
  onAdjust,
  onPay,
  onAmount,
}: {
  payment: SalaryPaymentPlan;
  data: SalaryPlanResponse;
  onReceive: () => void;
  onAdjust: () => void;
  onPay: (line: SalaryPlanLine, d: SalaryDeductionItem) => void;
  onAmount: (line: SalaryPlanLine) => void;
}) {
  const toast = useToast();
  const { undoDeduction, unlinkReceipt } = useSalaryMutations();
  const { occurrence } = useRecurringMutations();
  const [undo, setUndo] = useState<SalaryPlanLine | null>(null);
  const byId = new Map(data.deductions.map((d) => [d.id, d]));
  const s = PAYMENT_STATUS[payment.status];
  const periodLast = payment.periodEnd ? addDays(payment.periodEnd, -1) : null;

  const lineActions = (line: SalaryPlanLine) => {
    const d = line.deductionId !== null ? byId.get(line.deductionId) : undefined;
    if (line.recurringId !== null) {
      if (line.occurrenceId !== null && (line.status === 'awaiting_confirmation' || line.status === 'failed')) {
        return (
          <Button
            size="sm"
            icon={<Check className="size-4" />}
            loading={occurrence.isPending && occurrence.variables?.id === line.occurrenceId}
            disabled={occurrence.isPending}
            onClick={() =>
              occurrence.mutate(
                { id: line.occurrenceId!, action: 'confirm' },
                { onSuccess: () => toast.success('تم تسجيل العملية'), onError: (err) => toast.error(errorText(err)) },
              )
            }
          >
            تسجيل
          </Button>
        );
      }
      return (
        <Link to={`/recurring-transactions?id=${line.recurringId}`} className="whitespace-nowrap text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300">
          المعاملة المتكررة
        </Link>
      );
    }
    if (line.source === 'credit_card') {
      return (
        <Link to={`/credit-cards/${line.cardId}`} className="whitespace-nowrap text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300">
          البطاقة
        </Link>
      );
    }
    if (line.source === 'association') {
      return (
        <Link to="/associations" className="whitespace-nowrap text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300">
          الجمعيات
        </Link>
      );
    }
    if (!d) return null;
    if (line.status === 'paid') {
      return <Button size="icon-sm" variant="ghost" aria-label={`إلغاء دفع ${line.name}`} icon={<Undo2 className="size-4" />} onClick={() => setUndo(line)} />;
    }
    return (
      <span className="flex items-center gap-1">
        {d.kind === 'variable' && <Button size="icon-sm" variant="ghost" aria-label={`تحديد مبلغ ${line.name}`} icon={<Pencil className="size-4" />} onClick={() => onAmount(line)} />}
        {d.active && (
          <Button size="sm" variant="secondary" onClick={() => onPay(line, d)}>
            دفع
          </Button>
        )}
      </span>
    );
  };

  return (
    <div className="flex flex-col gap-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-base font-bold text-slate-900 dark:text-white">
            قبض {formatWeekday(payment.expectedDate)} <span className="num">{formatDate(payment.expectedDate)}</span>
            <Badge tone={s.tone}>{s.label}</Badge>
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            {payment.dateOverridden || payment.scheduledDate !== payment.expectedDate ? <>موعده في الجدول <span className="num">{formatShortDate(payment.scheduledDate)}</span> · </> : null}
            {periodLast ? (
              <>
                يغطي حتى <span className="num">{formatShortDate(periodLast)}</span> (قبل القبض التالي)
              </>
            ) : (
              'آخر قبض في الخطة'
            )}
            {payment.fromEarlierSchedule && ' · من جدول سابق'}
            {payment.note && <> · {payment.note}</>}
          </p>
        </div>
        <div className="flex gap-2">
          {!payment.fromEarlierSchedule && (
            <Button size="sm" variant="secondary" icon={<CalendarDays className="size-4" />} onClick={onAdjust}>
              تعديل الموعد/المبلغ
            </Button>
          )}
          {payment.status !== 'received' && (
            <Button size="sm" variant="success" icon={<Check className="size-4" />} onClick={onReceive}>
              {payment.status === 'partial' ? 'تسجيل الباقي' : 'تأكيد الاستلام'}
            </Button>
          )}
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <dl className="rounded-xl bg-slate-50 p-3.5 text-sm dark:bg-slate-800/50">
          <p className="mb-2 text-xs font-semibold text-slate-500">الخطة (تقديرية)</p>
          {[
            ['المرتب المتوقع', money(payment.expectedAmount)],
            ['− الخصومات', <MoneyText key="d" value={payment.totals.deductions} />],
            ['− الالتزامات', <MoneyText key="o" value={payment.totals.obligations} />],
          ].map(([label, value]) => (
            <div key={label as string} className="flex justify-between py-0.5">
              <dt className="text-slate-500">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
          <div className="mt-1.5 flex justify-between border-t border-slate-200 pt-1.5 font-bold dark:border-slate-700">
            <dt>= المتبقي المتوقع</dt>
            <dd>{payment.totals.remainingPlanned === null ? unknown : <MoneyText value={payment.totals.remainingPlanned} colored={payment.totals.remainingPlanned.startsWith('-')} />}</dd>
          </div>
        </dl>
        <dl className="rounded-xl bg-emerald-50/60 p-3.5 text-sm dark:bg-emerald-500/5">
          <p className="mb-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400">الفعلي (عمليات مسجلة)</p>
          {[
            ['المستلم', <MoneyText key="r" value={payment.received} />],
            ['− المدفوع', <MoneyText key="p" value={payment.totals.paid} />],
          ].map(([label, value]) => (
            <div key={label as string} className="flex justify-between py-0.5">
              <dt className="text-slate-500">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
          <div className="mt-1.5 flex justify-between border-t border-emerald-200/70 pt-1.5 font-bold dark:border-emerald-500/20">
            <dt>= المتبقي من المستلم</dt>
            <dd>
              <MoneyText value={payment.totals.remainingActual} />
            </dd>
          </div>
          <p className="mt-1.5 text-[11px] leading-4 text-slate-400">من هذا القبض فقط — ليس إجمالي رصيد محافظك.</p>
        </dl>
      </div>

      {payment.receipts.length > 0 && (
        <ul className="flex flex-col gap-1.5" aria-label="المرتب المستلم">
          {payment.receipts.map((r) => (
            <li key={r.incomeTransactionId} className="flex items-center gap-2 rounded-xl border border-emerald-200/70 px-3 py-2 text-sm dark:border-emerald-500/20">
              <Wallet className="size-4 shrink-0 text-emerald-600" aria-hidden />
              <span className="min-w-0 flex-1 truncate">
                استلام <span className="num">{formatShortDate(r.date)}</span> في {r.walletName}
              </span>
              <MoneyText value={r.amount} className="font-semibold" />
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="فك ربط هذا الدخل"
                title="فك الربط (يبقى الدخل مسجلاً)"
                icon={<Link2 className="size-4" />}
                disabled={unlinkReceipt.isPending}
                onClick={() =>
                  unlinkReceipt.mutate(
                    { date: payment.scheduledDate, incomeId: r.incomeTransactionId },
                    { onSuccess: () => toast.success('تم فك الربط — الدخل ما زال مسجلاً'), onError: (err) => toast.error(errorText(err)) },
                  )
                }
              />
            </li>
          ))}
        </ul>
      )}

      <section aria-label="الخصومات">
        <h3 className="mb-1.5 text-[13px] font-bold text-slate-700 dark:text-slate-200">خصومات القبض</h3>
        {payment.deductions.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-200 px-4 py-3 text-sm text-slate-500 dark:border-slate-700">لا توجد خصومات على هذا القبض.</p>
        ) : (
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-700/80">
            {payment.deductions.map((l) => (
              <LineRow key={l.key} line={l} actions={lineActions(l)} />
            ))}
          </ul>
        )}
      </section>

      <section aria-label="الالتزامات">
        <h3 className="mb-1.5 text-[13px] font-bold text-slate-700 dark:text-slate-200">التزامات مستحقة قبل القبض التالي</h3>
        {payment.obligations.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-200 px-4 py-3 text-sm text-slate-500 dark:border-slate-700">لا توجد معاملات متكررة أو أقساط مستحقة في هذه الفترة.</p>
        ) : (
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-700/80">
            {payment.obligations.map((l) => (
              <LineRow key={l.key} line={l} actions={lineActions(l)} />
            ))}
          </ul>
        )}
        {payment.excluded.length > 0 && (
          <p className="mt-2 text-xs text-slate-500">
            غير محسوبة في الخطة: {payment.excluded.map((l) => `${l.name} (${formatShortDate(l.dueDate)})`).join('، ')}
          </p>
        )}
      </section>

      <ConfirmDialog
        open={undo !== null}
        title="إلغاء الدفع"
        message={undo?.transaction ? 'ستُحذف العملية المسجلة لهذا الخصم ويعود رصيد المحفظة كما كان.' : 'سيعود الخصم غير مدفوع.'}
        confirmLabel="إلغاء الدفع"
        busy={undoDeduction.isPending}
        onCancel={() => setUndo(null)}
        onConfirm={() =>
          undo &&
          undoDeduction.mutate(
            { id: undo.deductionId!, dueDate: undo.dueDate },
            { onSuccess: () => toast.success('تم إلغاء الدفع'), onError: (err) => toast.error(errorText(err)), onSettled: () => setUndo(null) },
          )
        }
      />
    </div>
  );
}

function Timeline({
  data,
  period,
  onPeriod,
  onReceive,
  onAdjust,
  onPay,
  onAmount,
  loading,
}: {
  data: SalaryPlanResponse;
  period: Period;
  onPeriod: (p: Period) => void;
  onReceive: (p: SalaryPaymentPlan) => void;
  onAdjust: (p: SalaryPaymentPlan) => void;
  onPay: (line: SalaryPlanLine, d: SalaryDeductionItem) => void;
  onAmount: (line: SalaryPlanLine) => void;
  loading: boolean;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const payments = data.payments;
  // Default: the next payment when it is in this month, else the first.
  const preferred = payments.find((p) => p.scheduledDate === data.next?.scheduledDate) ?? payments.find((p) => p.expectedDate >= data.today) ?? payments[0];
  const current = payments.find((p) => p.scheduledDate === selected) ?? preferred;
  useEffect(() => setSelected(null), [period.year, period.month]);

  return (
    <Card>
      <CardHeader
        title="خطة القبض"
        subtitle="كل قبض وما يُخصم منه حتى القبض التالي"
        icon={<CalendarDays className="size-4" />}
        actions={
          <div className="flex items-center gap-1" aria-label="التنقل بين الشهور">
            <Button size="icon-sm" variant="ghost" aria-label="الشهر السابق" icon={<ChevronRight className="size-4" />} onClick={() => onPeriod(previousPeriod(period))} />
            <span className={cn('min-w-24 text-center text-sm font-semibold text-slate-700 dark:text-slate-200', loading && 'opacity-60')} aria-live="polite">
              {periodLabel(period)}
            </span>
            <Button size="icon-sm" variant="ghost" aria-label="الشهر التالي" icon={<ChevronLeft className="size-4" />} onClick={() => onPeriod(nextPeriod(period))} />
          </div>
        }
      />
      {payments.length === 0 ? (
        <EmptyState compact icon={<CalendarDays />} title="لا يوجد قبض متوقع في هذا الشهر" description="تحقق من جدول المرتب وأول موعد قبض متوقع." />
      ) : (
        <>
          <div role="tablist" aria-label={`مواعيد القبض في ${periodLabel(period)}`} className="flex snap-x gap-2.5 overflow-x-auto border-b border-slate-100 p-4 dark:border-slate-800">
            {payments.map((p) => (
              <PaymentTab key={p.scheduledDate} p={p} selected={p === current} onSelect={() => setSelected(p.scheduledDate)} />
            ))}
          </div>
          {current && (
            <div role="tabpanel" className="animate-fade-in" key={current.scheduledDate}>
              <PaymentDetail payment={current} data={data} onReceive={() => onReceive(current)} onAdjust={() => onAdjust(current)} onPay={onPay} onAmount={onAmount} />
            </div>
          )}
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- settings cards

function ScheduleCard({ data, onEdit }: { data: SalaryPlanResponse; onEdit: () => void }) {
  const s = data.schedule;
  const rows: [string, ReactNode][] = [
    ['التكرار', SALARY_FREQUENCY_LABELS[s.frequency]],
    ['المواعيد', s.label],
    [
      'المبلغ',
      s.amountSource === 'income_plan' ? (
        'من تخطيط الدخل الشهري'
      ) : (
        <span className="flex flex-wrap justify-end gap-x-2">
          {s.slots.map((x, i) => (
            <span key={i}>
              {x.day ? <>يوم {x.day}: </> : null}
              {x.amount ? formatMoney(x.amount) : '—'}
            </span>
          ))}
        </span>
      ),
    ],
    ['في العطلات', SALARY_WEEKEND_RULE_LABELS[s.weekendRule]],
    ['الجمعيات', SALARY_ASSOCIATION_TIMING_LABELS[s.associationTiming]],
    ['يصل إلى', s.walletName ?? 'تُحدد عند الاستلام'],
  ];
  return (
    <Card>
      <CardHeader
        title="جدول المرتب"
        icon={<Settings2 className="size-4" />}
        actions={
          <Button size="sm" variant="secondary" icon={<Pencil className="size-4" />} onClick={onEdit}>
            {s.isDefault ? 'ضبط الجدول' : 'تعديل'}
          </Button>
        }
      />
      <dl className="divide-y divide-slate-100 px-5 text-sm dark:divide-slate-800">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-start justify-between gap-3 py-2.5">
            <dt className="shrink-0 text-slate-500">{label}</dt>
            <dd className="text-end font-medium text-slate-800 dark:text-slate-100">{value}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

function DeductionsCard({ data, onAdd, onEdit }: { data: SalaryPlanResponse; onAdd: () => void; onEdit: (d: SalaryDeductionItem) => void }) {
  const toast = useToast();
  const { setDeductionActive, deleteDeduction } = useSalaryMutations();
  const [toDelete, setToDelete] = useState<SalaryDeductionItem | null>(null);
  const timing = (d: SalaryDeductionItem) => {
    if (d.recurringId !== null) return 'حسب المعاملة المتكررة';
    if (d.timing === 'day_of_month') return `يوم ${d.dayOfMonth} ${d.intervalMonths === 1 ? 'من كل شهر' : `كل ${d.intervalMonths} أشهر`}`;
    if (d.timing === 'once') return `مرة واحدة · ${formatShortDate(d.startDate)}`;
    return SALARY_DEDUCTION_TIMING_LABELS[d.timing];
  };
  return (
    <Card>
      <CardHeader
        title="خصومات القبض"
        subtitle="ما تخطط لخصمه من المرتب، ومتى"
        icon={<CircleDollarSign className="size-4" />}
        actions={
          <Button size="sm" icon={<Plus className="size-4" />} onClick={onAdd}>
            خصم جديد
          </Button>
        }
      />
      {data.deductions.length === 0 ? (
        <EmptyState
          compact
          icon={<CircleDollarSign />}
          title="لا توجد خصومات بعد"
          description="أضف الإيجار، الادخار، أقساط القروض… وحدد من أي قبض تُخصم. لا يتغير أي رصيد حتى تؤكد الدفع."
          action={
            <Button size="sm" icon={<Plus className="size-4" />} onClick={onAdd}>
              إضافة خصم
            </Button>
          }
        />
      ) : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {data.deductions.map((d) => (
            <li key={d.id} className={cn('flex items-center gap-3 px-4 py-3', !d.active && 'opacity-60')}>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100">
                  {d.name}
                  {!d.active && <Badge tone="neutral">موقوف</Badge>}
                  {d.recurringId !== null && (
                    <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-brand-700 dark:text-brand-300">
                      <Link2 className="size-3" aria-hidden /> {d.recurringName}
                    </span>
                  )}
                </p>
                <p className="truncate text-xs text-slate-500">
                  {timing(d)}
                  {d.recurringId === null && <> · {SALARY_DEDUCTION_ACTION_LABELS[d.action]}</>}
                </p>
              </div>
              <span className="shrink-0 text-sm font-bold text-slate-800 dark:text-slate-100">{deductionAmountLabel(d, (v) => formatMoney(v))}</span>
              <span className="flex shrink-0 items-center">
                <Button size="icon-sm" variant="ghost" aria-label={`تعديل ${d.name}`} icon={<Pencil className="size-4" />} onClick={() => onEdit(d)} />
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={d.active ? `إيقاف ${d.name}` : `تفعيل ${d.name}`}
                  aria-pressed={d.active}
                  icon={<Power className="size-4" />}
                  disabled={setDeductionActive.isPending}
                  onClick={() =>
                    setDeductionActive.mutate(
                      { id: d.id, active: !d.active },
                      { onSuccess: () => toast.success(d.active ? 'تم إيقاف الخصم' : 'تم تفعيل الخصم'), onError: (err) => toast.error(errorText(err)) },
                    )
                  }
                />
                <Button size="icon-sm" variant="ghost" aria-label={`حذف ${d.name}`} icon={<Trash2 className="size-4" />} onClick={() => setToDelete(d)} />
              </span>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={toDelete !== null}
        title="حذف الخصم"
        message={`سيُحذف «${toDelete?.name ?? ''}» من الخطة. المصروفات والتحويلات التي سُجلت له تبقى كما هي.`}
        confirmLabel="حذف"
        busy={deleteDeduction.isPending}
        onCancel={() => setToDelete(null)}
        onConfirm={() =>
          toDelete &&
          deleteDeduction.mutate(toDelete.id, {
            onSuccess: () => toast.success('تم حذف الخصم'),
            onError: (err) => toast.error(errorText(err)),
            onSettled: () => setToDelete(null),
          })
        }
      />
    </Card>
  );
}

function RecurringCard({ items }: { items: SalaryRecurringItem[] }) {
  const toast = useToast();
  const { setRecurringIncluded } = useSalaryMutations();
  const active = items.filter((r) => r.status !== 'ended');
  return (
    <Card>
      <CardHeader
        title="المعاملات المتكررة في الخطة"
        subtitle="تُحسب في فترة القبض التي يقع فيها موعدها"
        icon={<Repeat className="size-4" />}
        actions={
          <Link to="/recurring-transactions" className="text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300">
            إدارتها
          </Link>
        }
      />
      {active.length === 0 ? (
        <EmptyState compact icon={<Repeat />} title="لا توجد مصروفات أو تحويلات متكررة" description="الإيجار والاشتراكات والادخار الشهري تظهر هنا تلقائياً عند إضافتها كمعاملات متكررة." />
      ) : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {active.map((r) => (
            <li key={r.id} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{r.name}</p>
                <p className="truncate text-xs text-slate-500">
                  {formatMoney(r.amount)} · {r.frequencyLabel}
                  {r.nextDate && <> · القادم <span className="num">{formatShortDate(r.nextDate)}</span></>}
                  {r.status === 'paused' && ' · متوقفة'}
                </p>
                {r.deductionName && (
                  <p className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-brand-700 dark:text-brand-300">
                    <Link2 className="size-3" aria-hidden /> مرتبطة بخصم «{r.deductionName}» — تُحسب مرة واحدة
                  </p>
                )}
              </div>
              <label className="flex shrink-0 cursor-pointer items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                <span className="sr-only sm:not-sr-only">في الخطة</span>
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={`حساب ${r.name} في خطة القبض`}
                  className="peer sr-only"
                  checked={r.included}
                  disabled={setRecurringIncluded.isPending || r.deductionId !== null}
                  onChange={(e) =>
                    setRecurringIncluded.mutate(
                      { id: r.id, included: e.target.checked },
                      { onSuccess: () => toast.success(e.target.checked ? 'أصبحت ضمن الخطة' : 'لن تُحسب في الخطة'), onError: (err) => toast.error(errorText(err)) },
                    )
                  }
                />
                <span
                  aria-hidden
                  className="relative h-5 w-9 rounded-full bg-slate-300 transition-colors peer-checked:bg-brand-600 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500/50 peer-disabled:opacity-50 after:absolute after:top-0.5 after:start-0.5 after:size-4 after:rounded-full after:bg-white after:shadow-xs after:transition-transform peer-checked:after:-translate-x-4 dark:bg-slate-600 rtl:peer-checked:after:-translate-x-4 ltr:peer-checked:after:translate-x-4"
                />
              </label>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function UpcomingCard({ data }: { data: SalaryPlanResponse }) {
  if (data.upcoming.length === 0) return null;
  return (
    <Card>
      <CardHeader title="القبض بعد ذلك" subtitle="نظرة سريعة على المواعيد القادمة" icon={<CalendarClock className="size-4" />} />
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">
        {data.upcoming.map((u) => (
          <li key={u.scheduledDate} className="flex items-center gap-3 px-4 py-2.5 text-sm">
            <span className="w-24 shrink-0">
              <span className="block text-xs text-slate-500">{formatWeekday(u.expectedDate)}</span>
              <span className="num font-semibold text-slate-800 dark:text-slate-100">{formatShortDate(u.expectedDate)}</span>
            </span>
            <span className="min-w-0 flex-1 truncate text-xs text-slate-500">
              {u.items ? `${u.items} خصم/التزام · ${formatMoney(u.planned)}` : 'لا خصومات'}
            </span>
            <span className="text-end">
              {money(u.expectedAmount, 'font-semibold')}
              <span className="block text-[11px] text-slate-400">متبقٍ {u.remainingPlanned === null ? '—' : formatMoney(u.remainingPlanned)}</span>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ---------------------------------------------------------------- page

type Dialog =
  | { type: 'schedule' }
  | { type: 'deduction'; item?: SalaryDeductionItem }
  | { type: 'receive'; payment: SalaryPaymentPlan }
  | { type: 'adjust'; payment: SalaryPaymentPlan }
  | { type: 'pay'; line: SalaryPlanLine; deduction: SalaryDeductionItem }
  | { type: 'amount'; line: SalaryPlanLine };

/** /payday — the salary planner: schedule, deductions, obligations, and each payment planned vs actual. */
export function PaydayPage() {
  const [period, setPeriod] = useState<Period>(() => periodOf(today()));
  const q = useSalaryPlan(period);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const close = () => setDialog(null);

  if (q.isPending) {
    return (
      <div className="flex flex-col gap-6">
        <Card className="p-6">
          <Skeleton className="h-7 w-56" />
          <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-20" />
            ))}
          </div>
        </Card>
        <Skeleton className="h-72" />
      </div>
    );
  }
  if (q.isError) {
    return (
      <Card>
        <ErrorState message={errorText(q.error)} onRetry={() => q.refetch()} />
      </Card>
    );
  }
  const data = q.data;

  return (
    <div className="flex flex-col gap-6">
      {data.schedule.isDefault && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-brand-200 bg-brand-50/70 p-4 dark:border-brand-500/25 dark:bg-brand-500/10">
          <p className="flex min-w-0 items-start gap-2 text-sm leading-6 text-brand-900 dark:text-brand-100">
            <Info className="mt-1 size-4 shrink-0" aria-hidden />
            الخطة الحالية تفترض قبضاً يومي 1 و 16 بنصف الدخل المتوقع لكل منهما. اضبط جدول مرتبك الفعلي — شهري، أسبوعي، كل أسبوعين أو مواعيد مخصصة.
          </p>
          <Button size="sm" icon={<Settings2 className="size-4" />} onClick={() => setDialog({ type: 'schedule' })}>
            ضبط جدول المرتب
          </Button>
        </div>
      )}

      <Overview data={data} onReceive={(payment) => setDialog({ type: 'receive', payment })} />

      <Timeline
        data={data}
        period={period}
        onPeriod={setPeriod}
        loading={q.isFetching}
        onReceive={(payment) => setDialog({ type: 'receive', payment })}
        onAdjust={(payment) => setDialog({ type: 'adjust', payment })}
        onPay={(line, deduction) => setDialog({ type: 'pay', line, deduction })}
        onAmount={(line) => setDialog({ type: 'amount', line })}
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          <DeductionsCard data={data} onAdd={() => setDialog({ type: 'deduction' })} onEdit={(item) => setDialog({ type: 'deduction', item })} />
          <RecurringCard items={data.recurring} />
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <ScheduleCard data={data} onEdit={() => setDialog({ type: 'schedule' })} />
          <UpcomingCard data={data} />
        </div>
      </div>

      <p className="flex items-start gap-2 text-xs leading-5 text-slate-400">
        <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        كل الأرقام المخططة تقديرية ولا تغيّر أي رصيد. المرتب يُحسب مستلماً فقط عند تسجيله أو ربطه بدخل، والخصم يُحسب مدفوعاً فقط عند تسجيل عمليته. المعاملة المتكررة المرتبطة بخصم تُحسب مرة واحدة.
      </p>

      {dialog?.type === 'schedule' && <ScheduleFormModal schedule={data.schedule} onClose={close} />}
      {dialog?.type === 'deduction' && <DeductionFormModal item={dialog.item} recurring={data.recurring} onClose={close} />}
      {dialog?.type === 'receive' && <ReceiveSalaryModal payment={dialog.payment} schedule={data.schedule} candidates={data.incomeCandidates} onClose={close} />}
      {dialog?.type === 'adjust' && <AdjustPaymentModal payment={dialog.payment} onClose={close} />}
      {dialog?.type === 'pay' && <PayDeductionModal line={dialog.line} deduction={dialog.deduction} onClose={close} />}
      {dialog?.type === 'amount' && <VariableAmountModal line={dialog.line} onClose={close} />}
    </div>
  );
}
