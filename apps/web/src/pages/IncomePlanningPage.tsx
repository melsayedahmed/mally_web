import { type IncomePlanMonth, type IncomePlanYear, monthlyIncomePlanSetSchema } from '@pfm/shared';
import { formatMoney } from '../lib/money';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarRange, Info, Pencil } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../components/ui/Button';
import { Card, MoneyText } from '../components/ui/Card';
import { CardList, Pairs } from '../components/ui/DataTable';
import { MoneyField } from '../components/ui/Field';
import { Modal } from '../components/ui/Modal';
import { ErrorState, Skeleton } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { StatusBadge } from '../features/settings/components';
import { useEntityForm } from '../features/settings/useEntityForm';
import { StatTile } from '../features/transactions/charts';
import { ApiError, api } from '../lib/api';
import { cn } from '../lib/cn';
import { DESKTOP_QUERY, useMediaQuery } from '../lib/media';
import { usePeriod } from '../state/period';
import { t } from '@pfm/shared';

function useIncomePlanYear(year: number) {
  return useQuery({
    queryKey: ['income-plans', year],
    queryFn: () => api.get<IncomePlanYear>('/income-plans', { year }),
    placeholderData: keepPreviousData,
  });
}

/** Plans feed the Income page comparison too, so both refresh. */
function usePlanMutations(year: number) {
  const qc = useQueryClient();
  const invalidate = () => Promise.all(['income-plans', 'income', 'payday'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  return {
    setMonth: useMutation({
      mutationFn: ({ month, expectedAmount }: { month: number; expectedAmount: string | null }) =>
        api.put<IncomePlanYear>(`/income-plans/${year}/${month}`, { expectedAmount }),
      onSuccess: invalidate,
    }),
    setMany: useMutation({
      mutationFn: (months: { month: number; expectedAmount: string | null }[]) => api.put<IncomePlanYear>(`/income-plans/${year}`, { months }),
      onSuccess: invalidate,
    }),
  };
}

function MonthPlanModal({ year, month, onClose }: { year: number; month: IncomePlanMonth; onClose: () => void }) {
  const { setMonth } = usePlanMutations(year);
  const { form, set, errors, submit } = useEntityForm({ expectedAmount: month.expected ?? '' });
  const onSubmit = submit(
    monthlyIncomePlanSetSchema,
    (data) => setMonth.mutateAsync({ month: month.month, expectedAmount: data.expectedAmount }),
    t('تم حفظ الدخل المتوقع'),
    onClose,
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={setMonth.isPending}
      size="sm"
      title={t('الدخل المتوقع — {0} {1}', [month.label, year])}
      description={t('الدخل الفعلي حتى الآن: {0} (من عمليات الدخل المسجلة)', [formatMoney(month.actual)])}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={setMonth.isPending}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="plan-form" loading={setMonth.isPending}>
            {t('حفظ')}
          </Button>
        </>
      }
    >
      <form id="plan-form" noValidate onSubmit={onSubmit}>
        <MoneyField
          label={t('الدخل المتوقع')}
          value={form.expectedAmount}
          onChange={(e) => set('expectedAmount', e.target.value)}
          error={errors.expectedAmount}
          hint={t('اتركه فارغاً لإزالة الخطة (لا يوجد خطة)')}
        />
      </form>
    </Modal>
  );
}

type FillScope = 'all' | 'empty' | 'fromSelected';

function FillModal({ data, selectedMonth, onClose }: { data: IncomePlanYear; selectedMonth: number; onClose: () => void }) {
  const toast = useToast();
  const { setMany } = usePlanMutations(data.year);
  const [amount, setAmount] = useState('');
  const [scope, setScope] = useState<FillScope>('empty');
  const [error, setError] = useState('');

  const targets = data.months.filter((m) => (scope === 'all' ? true : scope === 'empty' ? m.expected === null : m.month >= selectedMonth));
  const save = async () => {
    const parsed = monthlyIncomePlanSetSchema.safeParse({ expectedAmount: amount });
    if (!parsed.success || parsed.data.expectedAmount === null) {
      setError(t('أدخل مبلغاً صحيحاً'));
      return;
    }
    if (!targets.length) {
      setError(t('لا توجد شهور مطابقة'));
      return;
    }
    try {
      await setMany.mutateAsync(targets.map((m) => ({ month: m.month, expectedAmount: parsed.data.expectedAmount })));
      toast.success(t('تم تحديد الدخل المتوقع لـ {0} شهر', [targets.length]));
      onClose();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('تعذر الحفظ'));
    }
  };

  const options: { value: FillScope; label: string }[] = [
    { value: 'empty', label: t('الشهور التي ليس لها خطة فقط') },
    { value: 'fromSelected', label: t('من {0} حتى ديسمبر', [data.months[selectedMonth - 1]!.label]) },
    { value: 'all', label: t('كل شهور السنة (استبدال الموجود)') },
  ];

  return (
    <Modal
      open
      onClose={onClose}
      busy={setMany.isPending}
      size="sm"
      title={t('تعبئة الدخل المتوقع — {0}', [data.year])}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={setMany.isPending}>
            {t('إلغاء')}
          </Button>
          <Button onClick={save} loading={setMany.isPending}>
            {t('تطبيق على {0} شهر', [targets.length])}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <MoneyField
          label={t('الدخل المتوقع لكل شهر')}
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value);
            setError('');
          }}
          error={error}
        />
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-300">{t('الشهور')}</legend>
          {options.map((o) => (
            <label key={o.value} className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
              <input type="radio" name="fill-scope" checked={scope === o.value} onChange={() => setScope(o.value)} className="accent-brand-700" />
              {o.label}
            </label>
          ))}
        </fieldset>
      </div>
    </Modal>
  );
}

export function IncomePlanningPage() {
  const { period } = usePeriod();
  const q = useIncomePlanYear(period.year);
  const [editing, setEditing] = useState<IncomePlanMonth | null>(null);
  const [filling, setFilling] = useState(false);
  // Phones and tablets: a card per month instead of the 7-column table.
  const desktop = useMediaQuery(DESKTOP_QUERY);

  if (q.isPending) {
    return (
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Card key={i} className="px-5 py-4">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="mt-3 h-7 w-28" />
            </Card>
          ))}
        </div>
        <Card className="h-96 p-5">
          <Skeleton className="h-full" />
        </Card>
      </div>
    );
  }
  if (q.isError) {
    return (
      <Card>
        <ErrorState message={q.error instanceof ApiError ? q.error.message : t('حدث خطأ غير متوقع')} onRetry={() => q.refetch()} />
      </Card>
    );
  }

  const { months, totals, year } = q.data;
  return (
    <div className={cn('flex flex-col gap-6 transition-opacity', q.isPlaceholderData && 'opacity-60')}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="flex max-w-3xl items-start gap-2 text-sm leading-6 text-slate-500">
          <Info className="mt-1 size-4 shrink-0 text-brand-600" />
          {t('حدد الدخل المتوقع لكل شهر. الدخل الفعلي يُحسب دائماً من عمليات الدخل المسجلة، والفرق = الفعلي − المتوقع.')}
        </p>
        <Button icon={<CalendarRange className="size-4" />} onClick={() => setFilling(true)}>
          {t('تعبئة عدة شهور')}
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
        <StatTile label={t('الدخل المتوقع {0}', [year])} hint={<><span className="num">{totals.plannedMonths}</span>{' '}{t('/ 12 شهر لها خطة')}</>}>
          <MoneyText value={totals.expectedTotal} />
        </StatTile>
        <StatTile label={t('الدخل الفعلي {0}', [year])}>
          <MoneyText value={totals.actualTotal} />
        </StatTile>
        <StatTile label={t('الفرق (الفعلي − المتوقع)')}>
          <MoneyText value={totals.difference} signed colored />
        </StatTile>
        <StatTile
          label={t('الحالة السنوية')}
          hint={
            totals.plannedMonths > 0 && totals.plannedMonths < 12 ? (
              <>
                {t('في الشهور المخططة فقط:')}{' '}<MoneyText value={totals.differenceInPlannedMonths} signed /> ({totals.achievedPercent ?? '—'}%)
              </>
            ) : totals.achievedPercent ? (
              <>{t('المحقق {0}%', [totals.achievedPercent])}</>
            ) : undefined
          }
        >
          <StatusBadge domain="incomePlan" value={totals.status} />
        </StatTile>
      </div>

      <Card>
        {!desktop ? (
          <>
            <CardList
              label={t('الشهور')}
              rows={months}
              rowKey={(m) => m.month}
              onRowClick={setEditing}
              rowClassName={(m) => (m.month === period.month ? 'bg-brand-50/60 dark:bg-brand-500/10' : undefined)}
              card={{
                title: (m) => (
                  <span className="flex flex-wrap items-center gap-2" aria-current={m.month === period.month ? 'date' : undefined}>
                    {m.label}
                    <StatusBadge domain="incomePlan" value={m.status} />
                  </span>
                ),
                value: (m) => <MoneyText value={m.actual} />,
                valueSub: () => t('الفعلي'),
                details: (m) => (
                  <>
                    <Pairs
                      items={[
                        [t('المتوقع'), m.expected === null ? null : <MoneyText value={m.expected} />],
                        [t('الفرق'), m.difference === null ? null : <MoneyText value={m.difference} signed colored />],
                      ]}
                    />
                    {m.achievedPercent !== null && (
                      <span className="mt-1 flex items-center gap-2">
                        <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                          <span className={cn('block h-full max-w-full rounded-full', m.status === 'below' ? 'bg-amber-500' : 'bg-emerald-500')} style={{ width: `${m.achievedPercent}%` }} />
                        </span>
                        <span className="text-xs text-slate-600 dark:text-slate-300">
                          {t('التحقق')} <span className="num">{m.achievedPercent}%</span>
                        </span>
                      </span>
                    )}
                  </>
                ),
              }}
            />
            <div className="flex flex-col gap-1.5 border-t-2 border-slate-200 px-4 py-3 dark:border-slate-700">
              <p className="flex flex-wrap items-center justify-between gap-2 font-semibold text-slate-900 dark:text-white">
                {t('إجمالي {0}', [year])}
                <StatusBadge domain="incomePlan" value={totals.status} />
              </p>
              <Pairs
                items={[
                  [t('المتوقع'), <MoneyText value={totals.expectedTotal} />],
                  [t('الفعلي'), <MoneyText value={totals.actualTotal} />],
                  [t('الفرق'), <MoneyText value={totals.difference} signed colored />],
                ]}
              />
            </div>
          </>
        ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/70 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-800/40">
                <th className="px-4 py-2.5 text-start font-medium">{t('الشهر')}</th>
                <th className="px-4 py-2.5 text-end font-medium">{t('المتوقع')}</th>
                <th className="px-4 py-2.5 text-end font-medium">{t('الفعلي')}</th>
                <th className="px-4 py-2.5 text-end font-medium">{t('الفرق')}</th>
                <th className="px-4 py-2.5 text-start font-medium">{t('التحقق')}</th>
                <th className="px-4 py-2.5 text-start font-medium">{t('الحالة')}</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {months.map((m) => {
                const selected = m.month === period.month;
                return (
                  <tr
                    key={m.month}
                    onClick={() => setEditing(m)}
                    className={cn(
                      'cursor-pointer border-b border-slate-50 transition-colors last:border-0 hover:bg-slate-50/60 dark:border-slate-800/60 dark:hover:bg-slate-800/30',
                      selected && 'bg-brand-50/60 dark:bg-brand-500/10',
                    )}
                    aria-current={selected ? 'date' : undefined}
                  >
                    <td className="px-4 py-3 font-medium text-slate-800 dark:text-slate-100">{m.label}</td>
                    <td className="px-4 py-3 text-end">
                      {m.expected === null ? <span className="text-xs text-slate-400">—</span> : <MoneyText value={m.expected} />}
                    </td>
                    <td className="px-4 py-3 text-end">
                      <MoneyText value={m.actual} className="font-semibold text-slate-900 dark:text-white" />
                    </td>
                    <td className="px-4 py-3 text-end">
                      {m.difference === null ? <span className="text-xs text-slate-400">—</span> : <MoneyText value={m.difference} signed colored />}
                    </td>
                    <td className="px-4 py-3">
                      {m.achievedPercent === null ? (
                        <span className="text-xs text-slate-400">—</span>
                      ) : (
                        <div className="flex w-28 flex-col gap-1">
                          <span className="num text-xs text-slate-600 dark:text-slate-300">{m.achievedPercent}%</span>
                          <div className="h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                            <div
                              className={cn('h-full max-w-full rounded-full', m.status === 'below' ? 'bg-amber-500' : 'bg-emerald-500')}
                              style={{ width: `${m.achievedPercent}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge domain="incomePlan" value={m.status} />
                    </td>
                    <td className="px-4 py-3 text-end">
                      <Button size="sm" variant="ghost" aria-label={t('تعديل {0}', [m.label])} title={t('تعديل المتوقع')} icon={<Pencil className="size-4" />} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-slate-200 font-semibold dark:border-slate-700">
                <td className="px-4 py-3">{t('إجمالي {0}', [year])}</td>
                <td className="px-4 py-3 text-end">
                  <MoneyText value={totals.expectedTotal} />
                </td>
                <td className="px-4 py-3 text-end">
                  <MoneyText value={totals.actualTotal} />
                </td>
                <td className="px-4 py-3 text-end">
                  <MoneyText value={totals.difference} signed colored />
                </td>
                <td className="px-4 py-3" />
                <td className="px-4 py-3">
                  <StatusBadge domain="incomePlan" value={totals.status} />
                </td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        )}
      </Card>

      {editing && <MonthPlanModal key={editing.month} year={year} month={editing} onClose={() => setEditing(null)} />}
      {filling && <FillModal data={q.data} selectedMonth={period.month} onClose={() => setFilling(false)} />}
    </div>
  );
}
