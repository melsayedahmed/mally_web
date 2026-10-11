import { Money, type Period, WALLET_MOVEMENT_LABELS, type WalletStatementResponse } from '@pfm/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { api, ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate } from '../../lib/format';

export function useWalletStatement(walletId: number, period: Period) {
  return useQuery({
    // Under the 'wallets' key so every balance-changing mutation refreshes it.
    queryKey: ['wallets', 'statement', walletId, period.year, period.month],
    queryFn: () => api.get<WalletStatementResponse>(`/wallets/${walletId}/statement`, { year: period.year, month: period.month }),
    placeholderData: keepPreviousData,
  });
}

/** Monthly statement (كشف حساب): carried-forward balance, movements with running balance, closing balance. */
export function WalletStatement({ walletId, period }: { walletId: number; period: Period }) {
  const q = useWalletStatement(walletId, period);

  if (q.isPending) {
    return (
      <Card className="p-5">
        <Skeleton className="h-64" />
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

  const { statement: s, label } = q.data;
  return (
    <Card className={cn('transition-opacity', q.isPlaceholderData && 'opacity-60')}>
      <CardHeader title={`كشف حساب ${label}`} subtitle="كل حركة على المحفظة مع الرصيد بعدها" />
      <div className="grid grid-cols-3 gap-px border-b border-slate-100 bg-slate-100 text-center text-xs dark:border-slate-800 dark:bg-slate-800">
        {[
          { l: 'رصيد أول الشهر', v: s.carriedForward },
          { l: 'داخل', v: s.inflow },
          { l: 'خارج', v: s.outflow },
        ].map((x) => (
          <div key={x.l} className="bg-white px-3 py-2.5 dark:bg-slate-900">
            <p className="text-slate-500">{x.l}</p>
            <MoneyText value={x.v} className="text-sm font-semibold text-slate-800 dark:text-slate-100" />
          </div>
        ))}
      </div>
      {s.entries.length === 0 ? (
        <EmptyState title={`لا توجد حركات في ${label}`} description="الرصيد لم يتغير خلال هذا الشهر." />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[540px] text-sm">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/70 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-800/40">
                <th className="px-4 py-2 text-start font-medium">التاريخ</th>
                <th className="px-4 py-2 text-start font-medium">الحركة</th>
                <th className="px-4 py-2 text-end font-medium">المبلغ</th>
                <th className="px-4 py-2 text-end font-medium">الرصيد</th>
              </tr>
            </thead>
            <tbody>
              {s.entries.map((e) => (
                <tr key={`${e.kind}-${e.sourceId}`} className="border-b border-slate-50 last:border-0 dark:border-slate-800/60">
                  <td className="num whitespace-nowrap px-4 py-2.5 text-slate-500">{formatShortDate(e.date)}</td>
                  <td className="px-4 py-2.5">
                    <p className="font-medium text-slate-800 dark:text-slate-100">
                      {WALLET_MOVEMENT_LABELS[e.kind]}
                      {e.counterpart && <span className="font-normal text-slate-500"> · {e.counterpart}</span>}
                    </p>
                    {e.notes && <p className="line-clamp-1 text-xs text-slate-400">{e.notes}</p>}
                    {e.transferFee && e.kind === 'transfer_out' && e.transferFeePayer === 'source' && (
                      <p className="text-xs text-amber-700 dark:text-amber-400">
                        + رسوم <MoneyText value={e.transferFee} /> (مصروف منفصل) · إجمالي الخارج <MoneyText value={Money.of(e.amount).plus(e.transferFee).toString()} className="font-semibold" />
                      </p>
                    )}
                    {e.expenseFee && e.kind === 'expense' && (
                      <p className="text-xs text-amber-700 dark:text-amber-400">
                        + رسوم <MoneyText value={e.expenseFee} /> (مصروف منفصل) · إجمالي الخصم <MoneyText value={Money.of(e.amount).plus(e.expenseFee).toString()} className="font-semibold" />
                      </p>
                    )}
                    {e.transferFee && e.kind === 'transfer_in' && e.transferFeePayer === 'destination' && (
                      <p className="text-xs text-amber-700 dark:text-amber-400">
                        − رسوم <MoneyText value={e.transferFee} /> (مصروف منفصل) · صافي الوارد <MoneyText value={Money.of(e.amount).minus(e.transferFee).toString()} className="font-semibold" />
                      </p>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-end">
                    <MoneyText value={e.signedAmount} signed colored className="font-medium" />
                  </td>
                  <td className="px-4 py-2.5 text-end">
                    <MoneyText value={e.balanceAfter} className="text-slate-600 dark:text-slate-300" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex items-center justify-between border-t border-slate-200 px-5 py-3 text-sm font-semibold dark:border-slate-700">
        <span>رصيد آخر الشهر</span>
        <MoneyText value={s.closingBalance} colored />
      </div>
    </Card>
  );
}
