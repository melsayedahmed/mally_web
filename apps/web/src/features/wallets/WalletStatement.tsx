import { Money, type Period, WALLET_MOVEMENT_LABELS, type WalletStatementResponse } from '@pfm/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { SearchBox, segment, segmented } from '../../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { api, ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate } from '../../lib/format';
import { t } from '@pfm/shared';

export function useWalletStatement(walletId: number, period: Period) {
  return useQuery({
    // Under the 'wallets' key so every balance-changing mutation refreshes it.
    queryKey: ['wallets', 'statement', walletId, period.year, period.month],
    queryFn: () => api.get<WalletStatementResponse>(`/wallets/${walletId}/statement`, { year: period.year, month: period.month }),
    placeholderData: keepPreviousData,
  });
}

type Direction = 'all' | 'in' | 'out';
const DIRECTIONS: { key: Direction; label: string }[] = [
  { key: 'all', label: t('الكل') },
  { key: 'in', label: t('داخل') },
  { key: 'out', label: t('خارج') },
];
const normalize = (s: string) => s.toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').trim();

/**
 * Monthly statement (كشف حساب): carried-forward balance, movements with
 * running balance, closing balance. Search and the in / out filter only hide
 * rows; each row keeps the balance after it computed over every movement.
 */
export function WalletStatement({ walletId, period }: { walletId: number; period: Period }) {
  const q = useWalletStatement(walletId, period);
  const [query, setQuery] = useState('');
  const [direction, setDirection] = useState<Direction>('all');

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
        <ErrorState message={q.error instanceof ApiError ? q.error.message : t('حدث خطأ غير متوقع')} onRetry={() => q.refetch()} />
      </Card>
    );
  }

  const { statement: s, label } = q.data;
  const term = normalize(query);
  const rows = s.entries.filter((e) => {
    if (direction === 'in' && Money.of(e.signedAmount).isNegative()) return false;
    if (direction === 'out' && !Money.of(e.signedAmount).isNegative()) return false;
    return !term || normalize(`${WALLET_MOVEMENT_LABELS[e.kind]} ${e.counterpart ?? ''} ${e.notes ?? ''} ${e.amount}`).includes(term);
  });
  const filtered = term !== '' || direction !== 'all';
  return (
    <Card className={cn('transition-opacity', q.isPlaceholderData && 'opacity-60')}>
      <CardHeader title={t('كشف حساب {0}', [label])} subtitle={t('كل حركة على المحفظة مع الرصيد بعدها')} />
      <div className="grid grid-cols-3 gap-px border-b border-slate-100 bg-slate-100 text-center text-xs dark:border-slate-800 dark:bg-slate-800">
        {[
          { l: t('رصيد أول الشهر'), v: s.carriedForward },
          { l: t('داخل'), v: s.inflow },
          { l: t('خارج'), v: s.outflow },
        ].map((x) => (
          <div key={x.l} className="bg-white px-3 py-2.5 dark:bg-slate-900">
            <p className="text-slate-500">{x.l}</p>
            <MoneyText value={x.v} className="text-sm font-semibold text-slate-800 dark:text-slate-100" />
          </div>
        ))}
      </div>
      {s.entries.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-2.5 dark:border-slate-800">
          <div className="min-w-0 flex-1 basis-48">
            <SearchBox value={query} onChange={setQuery} placeholder={t('ابحث في الحركات أو الملاحظات')} />
          </div>
          <div role="group" aria-label={t('اتجاه الحركة')} className={segmented}>
            {DIRECTIONS.map((d) => (
              <button key={d.key} type="button" aria-pressed={direction === d.key} onClick={() => setDirection(d.key)} className={cn(segment(direction === d.key), 'px-3 py-1')}>
                {d.label}
              </button>
            ))}
          </div>
          {filtered && (
            <p className="w-full text-[11px] text-slate-500" aria-live="polite">
              {t('{0} من {1} حركة · الرصيد بعد كل حركة محسوب على كل حركات الشهر', [rows.length, s.entries.length])}
            </p>
          )}
        </div>
      )}
      {s.entries.length === 0 ? (
        <EmptyState title={t('لا توجد حركات في {0}', [label])} description={t('الرصيد لم يتغير خلال هذا الشهر.')} />
      ) : rows.length === 0 ? (
        <EmptyState compact title={t('لا توجد حركات مطابقة')} description={t('غيّر البحث أو الاتجاه.')} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[540px] text-sm">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/70 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-800/40">
                <th className="px-4 py-2 text-start font-medium">{t('التاريخ')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('الحركة')}</th>
                <th className="px-4 py-2 text-end font-medium">{t('المبلغ')}</th>
                <th className="px-4 py-2 text-end font-medium">{t('الرصيد')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={`${e.kind}-${e.sourceId}`} className="border-b border-slate-50 last:border-0 dark:border-slate-800/60">
                  <td className="num whitespace-nowrap px-4 py-2.5 text-slate-500">{formatShortDate(e.date)}</td>
                  <td className="px-4 py-2.5">
                    <p className="font-medium text-slate-800 dark:text-slate-100">
                      {WALLET_MOVEMENT_LABELS[e.kind]}
                      {e.counterpart && <span className="font-normal text-slate-500"> · {e.counterpart}</span>}
                    </p>
                    {e.notes && <p className="line-clamp-1 text-xs text-slate-400">{e.notes}</p>}
                    {e.conversion && (
                      <p className="text-xs text-sky-700 dark:text-sky-300">
                        {e.kind === 'transfer_out' ? t('وصل') : t('خرج')}{' '}<MoneyText value={e.conversion.amount} currency={e.conversion.currency} />{' '}
                        <span className="num">{t('· بسعر 1 {0} = {1} {2}', [e.conversion.rateBase, e.conversion.rate, e.conversion.rateQuote])}</span>
                      </p>
                    )}
                    {e.transferFee && e.kind === 'transfer_out' && e.transferFeePayer === 'source' && (
                      <p className="text-xs text-amber-700 dark:text-amber-400">
                        {t('+ رسوم')}{' '}<MoneyText value={e.transferFee} />{' '}{t('(مصروف منفصل) · إجمالي الخارج')}{' '}<MoneyText value={Money.of(e.amount).plus(e.transferFee).toString()} className="font-semibold" />
                      </p>
                    )}
                    {e.expenseFee && e.kind === 'expense' && (
                      <p className="text-xs text-amber-700 dark:text-amber-400">
                        {t('+ رسوم')}{' '}<MoneyText value={e.expenseFee} />{' '}{t('(مصروف منفصل) · إجمالي الخصم')}{' '}<MoneyText value={Money.of(e.amount).plus(e.expenseFee).toString()} className="font-semibold" />
                      </p>
                    )}
                    {e.transferFee && e.kind === 'transfer_in' && e.transferFeePayer === 'destination' && (
                      <p className="text-xs text-amber-700 dark:text-amber-400">
                        {t('− رسوم')}{' '}<MoneyText value={e.transferFee} />{' '}{t('(مصروف منفصل) · صافي الوارد')}{' '}<MoneyText value={Money.of(e.amount).minus(e.transferFee).toString()} className="font-semibold" />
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
        <span>{t('رصيد آخر الشهر')}</span>
        <MoneyText value={s.closingBalance} colored />
      </div>
    </Card>
  );
}
