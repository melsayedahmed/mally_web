import type { PaydayAllocation } from '@pfm/shared';
import { AlertTriangle, CalendarClock, Info, Target } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Badge, Card, CardHeader, MoneyText } from '../components/ui/Card';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { usePayday } from '../features/payday/hooks';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatDate, formatShortDate, formatWeekday } from '../lib/format';


function Figure({ label, children, hint, emphasis }: { label: string; children: ReactNode; hint?: ReactNode; emphasis?: boolean }) {
  return (
    <div className={cn('rounded-xl p-4', emphasis ? 'bg-brand-700 text-white' : 'bg-white/70 dark:bg-slate-900/60')}>
      <p className={cn('text-xs', emphasis ? 'text-brand-100' : 'text-slate-500')}>{label}</p>
      <div className={cn('mt-1 text-xl font-bold', !emphasis && 'text-slate-900 dark:text-white')}>{children}</div>
      {hint && <p className={cn('mt-0.5 text-[11px]', emphasis ? 'text-brand-100' : 'text-slate-400')}>{hint}</p>}
    </div>
  );
}

const unknown = <span className="text-base font-medium opacity-60">—</span>;

function PaydayColumn({ p, isNext }: { p: PaydayAllocation; isNext: boolean }) {
  return (
    <div className={cn('rounded-2xl border p-4', isNext ? 'border-brand-500 ring-2 ring-brand-500/15' : 'border-slate-200 dark:border-slate-700')}>
      <div className="mb-3 flex items-center justify-between">
        <span className="font-semibold text-slate-800 dark:text-slate-100">يوم {p.day}</span>
        <span className="flex items-center gap-2 text-xs text-slate-500">
          {formatDate(p.date)}
          {isNext && <Badge tone="info">القادم</Badge>}
        </span>
      </div>
      <dl className="flex flex-col gap-2 text-sm">
        <div className="flex justify-between">
          <dt className="text-slate-500">نصف الدخل المتوقع</dt>
          <dd>{p.paydayAmount === null ? unknown : <MoneyText value={p.paydayAmount} />}</dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-slate-500">− خصم الجمعيات</dt>
          <dd>
            <MoneyText value={p.associationDeduction} className={p.day === 16 ? 'text-slate-400' : undefined} />
          </dd>
        </div>
        <div className="flex justify-between border-t border-slate-200 pt-2 font-semibold dark:border-slate-700">
          <dt>= المتاح المتوقع</dt>
          <dd>{p.available === null ? unknown : <MoneyText value={p.available} colored />}</dd>
        </div>
      </dl>
      {p.day === 16 && <p className="mt-2 text-[11px] text-slate-400">لا يُخصم قسط الجمعيات من يوم 16.</p>}
    </div>
  );
}

export function PaydayPage() {
  const q = usePayday();

  if (q.isPending) {
    return (
      <Card className="p-6">
        <Skeleton className="h-6 w-48" />
        <div className="mt-6 grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
      </Card>
    );
  }
  if (q.isError) {
    return (
      <Card>
        <ErrorState message={q.error instanceof ApiError ? q.error.message : 'حدث خطأ غير متوقع'} onRetry={() => q.refetch()} />
      </Card>
    );
  }

  const { next, month, upcoming, obligations, today } = q.data;
  const noPlan = month.expectedIncome === null;
  const shortfall = upcoming.available !== null && upcoming.available.startsWith('-');

  return (
    <div className="flex flex-col gap-6">
      <Card className="overflow-hidden bg-gradient-to-br from-brand-50 to-white p-5 sm:p-6 dark:from-brand-900/30 dark:to-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-brand-700 text-white">
              <CalendarClock className="size-6" />
            </span>
            <div>
              <p className="text-sm text-slate-500">يوم القبض القادم</p>
              <h2 className="text-2xl font-bold text-slate-900 dark:text-white">
                {formatWeekday(next.date)} {formatDate(next.date)}
              </h2>
              <p className="mt-0.5 text-sm text-slate-500">
                {next.daysUntil === 1 ? 'غداً' : <>بعد <span className="num">{next.daysUntil}</span> يوم</>} · اليوم {formatShortDate(today)}
              </p>
            </div>
          </div>
          <Badge tone="info">يوم {next.day} من الشهر</Badge>
        </div>

        <div className="mt-6 grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
          <Figure label={`الدخل المتوقع — ${month.label}`} hint={noPlan ? 'لا يوجد خطة لهذا الشهر' : 'من تخطيط الدخل'}>
            {month.expectedIncome === null ? unknown : <MoneyText value={month.expectedIncome} />}
          </Figure>
          <Figure label="مبلغ يوم القبض" hint="نصف الدخل المتوقع">
            {upcoming.paydayAmount === null ? unknown : <MoneyText value={upcoming.paydayAmount} />}
          </Figure>
          <Figure label="خصم الجمعيات" hint={next.day === 16 ? 'لا خصم في يوم 16' : 'كامل أقساط الشهر'}>
            <MoneyText value={upcoming.associationDeduction} />
          </Figure>
          <Figure label="المتاح المتوقع" emphasis hint={shortfall ? 'الأقساط أكبر من نصف الدخل' : undefined}>
            {upcoming.available === null ? unknown : <MoneyText value={upcoming.available} />}
          </Figure>
        </div>

        {noPlan && (
          <p className="mt-4 flex flex-wrap items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
            <AlertTriangle className="size-4 shrink-0" />
            لم يُحدد دخل متوقع لشهر {month.label}، لذلك لا يمكن حساب مبلغ يوم القبض.
            <Link to="/income-planning" className="font-semibold underline">
              حدد الدخل المتوقع
            </Link>
          </p>
        )}
        {shortfall && (
          <p className="mt-4 flex items-center gap-2 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">
            <AlertTriangle className="size-4 shrink-0" />
            أقساط الجمعيات هذا الشهر أكبر من نصف الدخل المتوقع.
          </p>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card>
          <CardHeader title={`يوما القبض في ${month.label}`} subtitle="الدخل المتوقع يُقسم بالتساوي بين يوم 1 ويوم 16" />
          <div className="grid gap-3 p-5 sm:grid-cols-2">
            {month.paydays.map((p) => (
              <PaydayColumn key={p.day} p={p} isNext={p.date === next.date} />
            ))}
          </div>
        </Card>

        <Card>
          <CardHeader title="أقساط الجمعيات المخصومة" subtitle={`مستحقة في ${month.label} — تُخصم من يوم 1`} />
          {obligations.items.length === 0 ? (
            <EmptyState icon={<Target className="size-7" />} title="لا توجد أقساط جمعيات هذا الشهر" />
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {obligations.items.map((o) => (
                <li key={`${o.associationId}-${o.installmentNumber}`} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                  <span>
                    <span className="block font-medium text-slate-800 dark:text-slate-100">{o.name}</span>
                    <span className="text-xs text-slate-500">القسط {o.installmentNumber}</span>
                  </span>
                  <span className="flex items-center gap-2">
                    {o.paid && <Badge tone="success">مدفوع</Badge>}
                    <MoneyText value={o.amount} className="font-semibold" />
                  </span>
                </li>
              ))}
              <li className="flex items-center justify-between px-5 py-3 text-sm font-semibold">
                <span>الإجمالي</span>
                <MoneyText value={obligations.total} />
              </li>
            </ul>
          )}
        </Card>
      </div>

      <p className="flex items-start gap-2 text-xs leading-5 text-slate-400">
        <Info className="mt-0.5 size-3.5 shrink-0" />
        يوم 1: الدخل المتوقع ÷ 2 − أقساط الجمعيات. يوم 16: الدخل المتوقع ÷ 2. عند وجود قرش زائد في القسمة يذهب ليوم 1 حتى يكون مجموع اليومين مساوياً للدخل المتوقع تماماً.
      </p>
    </div>
  );
}
