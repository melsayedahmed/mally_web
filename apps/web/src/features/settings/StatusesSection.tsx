import { STATUS_CATALOG, type StatusCount, type StatusDefinition } from '@pfm/shared';
import { HandCoins, Landmark, Layers, Users } from 'lucide-react';
import type { ReactNode } from 'react';
import { Card, CardHeader } from '../../components/ui/Card';
import { ErrorState, Skeleton } from '../../components/ui/States';
import { ApiError } from '../../lib/api';
import { StatusBadge } from './components';
import { useStatusOverview } from './hooks';
import { DESKTOP_QUERY, useMediaQuery } from '../../lib/media';
import { t } from '@pfm/shared';

const countOf = (counts: StatusCount[], domain: StatusCount['domain'], status: string) =>
  counts.find((c) => c.domain === domain && c.status === status)?.count ?? 0;

function StatusList({
  domain,
  icon,
  title,
  statuses,
  count,
}: {
  domain: 'loan' | 'debt' | 'association';
  icon: ReactNode;
  title: string;
  statuses: readonly StatusDefinition[];
  count: (status: string) => number;
}) {
  return (
    <Card>
      <div className="flex items-center gap-3 border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        <span className="grid size-9 place-items-center rounded-xl bg-brand-50 text-brand-700 dark:bg-brand-500/10 dark:text-brand-300">{icon}</span>
        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">{title}</h3>
      </div>
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">
        {statuses.map((s) => (
          <li key={s.value} className="flex items-start justify-between gap-4 px-5 py-3.5">
            <div className="flex flex-col gap-1.5">
              <StatusBadge domain={domain} value={s.value} />
              <p className="text-xs leading-5 text-slate-500">{s.description}</p>
            </div>
            <span className="num shrink-0 text-lg font-semibold text-slate-800 dark:text-slate-100" title={t('عدد السجلات بهذه الحالة')}>
              {count(s.value)}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function StatusesSection() {
  // The labels in the interface language (the shared catalog, built in it); the server's copy is in Arabic, and only its counts are used.
  const catalog = STATUS_CATALOG;
  const { data, isPending, isError, error, refetch } = useStatusOverview();
  const desktop = useMediaQuery(DESKTOP_QUERY);

  return (
    <section className="flex flex-col gap-4" aria-label={t('الحالات المالية')}>
      <div>
        <h2 className="text-lg font-bold text-slate-900 dark:text-white">{t('الحالات المالية')}</h2>
        <p className="mt-0.5 max-w-2xl text-sm text-slate-500">
          {t('الحالات المعتمدة في التطبيق بنفس الاسم واللون في كل الشاشات. حالة السلفة أو الدين تتحدث تلقائياً عند تسجيل السداد، والسداد الجزئي يظهر كمبلغ متبقٍ وليس كحالة منفصلة.')}
        </p>
      </div>

      {isError ? (
        <Card>
          <ErrorState message={error instanceof ApiError ? error.message : t('حدث خطأ غير متوقع')} onRetry={() => refetch()} />
        </Card>
      ) : isPending ? (
        <div className="grid gap-4 lg:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Card key={i} className="h-48 p-5">
              <Skeleton className="h-full" />
            </Card>
          ))}
        </div>
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-3">
            <StatusList domain="loan" icon={<HandCoins className="size-5" />} title={catalog.loan.title} statuses={catalog.loan.statuses} count={(s) => countOf(data.counts, 'loan', s)} />
            <StatusList domain="debt" icon={<Landmark className="size-5" />} title={catalog.debt.title} statuses={catalog.debt.statuses} count={(s) => countOf(data.counts, 'debt', s)} />
            <StatusList
              domain="association"
              icon={<Users className="size-5" />}
              title={catalog.association.title}
              statuses={catalog.association.statuses}
              count={(s) => countOf(data.counts, 'association', s)}
            />
          </div>

          <Card>
            <CardHeader title={t('حالات البيانات الأساسية')} subtitle={t('تنطبق على التصنيفات والمحافظ ومصادر الدخل')} />
            {!desktop ? (
              // Phones and tablets: a card per status — its meaning and the three counts.
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {catalog.master.statuses.map((s) => (
                  <li key={s.value} className="flex flex-col gap-1.5 px-4 py-3">
                    <StatusBadge domain="master" value={s.value} />
                    <p className="text-xs leading-5 text-slate-500">{s.description}</p>
                    <p className="flex flex-wrap gap-x-4 text-xs text-slate-500">
                      {(
                        [
                          ['category', t('التصنيفات')],
                          ['wallet', t('المحافظ')],
                          ['incomeSource', t('مصادر الدخل')],
                        ] as const
                      ).map(([d, label]) => (
                        <span key={d}>
                          {label}: <span className="num font-semibold text-slate-800 dark:text-slate-100">{countOf(data.counts, d, s.value)}</span>
                        </span>
                      ))}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-sm">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/70 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-800/40">
                    <th className="px-5 py-2.5 text-start font-medium">{t('الحالة')}</th>
                    <th className="px-5 py-2.5 text-start font-medium">{t('المعنى')}</th>
                    <th className="px-3 py-2.5 text-center font-medium">{t('التصنيفات')}</th>
                    <th className="px-3 py-2.5 text-center font-medium">{t('المحافظ')}</th>
                    <th className="px-3 py-2.5 text-center font-medium">{t('مصادر الدخل')}</th>
                  </tr>
                </thead>
                <tbody>
                  {catalog.master.statuses.map((s) => (
                    <tr key={s.value} className="border-b border-slate-50 last:border-0 dark:border-slate-800/60">
                      <td className="px-5 py-3">
                        <StatusBadge domain="master" value={s.value} />
                      </td>
                      <td className="px-5 py-3 text-xs leading-5 text-slate-500">{s.description}</td>
                      {(['category', 'wallet', 'incomeSource'] as const).map((d) => (
                        <td key={d} className="num px-3 py-3 text-center font-medium">
                          {countOf(data.counts, d, s.value)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            )}
            <p className="flex items-center gap-2 border-t border-slate-100 px-5 py-3 text-xs text-slate-500 dark:border-slate-800">
              <Layers className="size-3.5" />
              {t('العناصر المرتبطة بعمليات مالية لا تُحذف نهائياً أبداً — يمكن أرشفتها فقط حفاظاً على السجل التاريخي.')}
            </p>
          </Card>
        </>
      )}
    </section>
  );
}
