import { Money, type Period, WALLET_MOVEMENT_LABELS, type WalletStatementResponse, formatCount } from '@pfm/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { SearchBox, segment, segmented } from '../../components/ui/Filters';
import { EmptyState, ErrorState, SkeletonTable } from '../../components/ui/States';
import { api, ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate, formatWeekday } from '../../lib/format';
import { DESKTOP_QUERY, useMediaQuery } from '../../lib/media';
import { t } from '@pfm/shared';
import { InstrumentName } from '../instruments/ui';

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
 * The total of the movements a search or filter leaves visible: money in and
 * money out kept apart, and their net (in − out). All in the wallet's own
 * currency, from the same rows the table shows.
 */
export function visibleTotals(rows: readonly { signedAmount: string }[]): { inflow: string; outflow: string; net: string } {
  let inflow = Money.zero();
  let outflow = Money.zero();
  for (const r of rows) {
    const m = Money.of(r.signedAmount);
    if (m.isNegative()) outflow = outflow.plus(m.abs());
    else inflow = inflow.plus(m);
  }
  return { inflow: inflow.toString(), outflow: outflow.toString(), net: inflow.minus(outflow).toString() };
}

/**
 * Monthly statement (كشف حساب): carried-forward balance, movements with
 * running balance, closing balance. Search and the in / out filter only hide
 * rows; each row keeps the balance after it computed over every movement.
 */
export function WalletStatement({ walletId, period }: { walletId: number; period: Period }) {
  const q = useWalletStatement(walletId, period);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const [query, setQuery] = useState('');
  const [direction, setDirection] = useState<Direction>('all');

  if (q.isPending) {
    return (
      <SkeletonTable rows={6} columns={4} />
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
    return !term || normalize(`${WALLET_MOVEMENT_LABELS[e.kind]} ${e.counterpart ?? ''} ${e.notes ?? ''} ${e.instrumentName ?? ''} ${e.amount}`).includes(term);
  });
  const filtered = term !== '' || direction !== 'all';
  const visible = visibleTotals(rows);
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
            <div className="flex w-full flex-col gap-0.5 text-[11px] text-slate-500" aria-live="polite">
              <p>{t('{0} من {1} حركة · الرصيد بعد كل حركة محسوب على كل حركات الشهر', [formatCount(rows.length), formatCount(s.entries.length)])}</p>
              {rows.length > 0 && (
                <p className="flex flex-wrap items-baseline gap-x-1.5">
                  <span>{t('إجمالي النتائج (ليس رصيد المحفظة):')}</span>
                  <span>{t('داخل')} <MoneyText value={visible.inflow} className="font-semibold text-slate-700 dark:text-slate-200" /></span>
                  <span>· {t('خارج')} <MoneyText value={visible.outflow} className="font-semibold text-slate-700 dark:text-slate-200" /></span>
                  <span>· {t('الصافي')} <MoneyText value={visible.net} signed colored className="font-semibold" /></span>
                </p>
              )}
            </div>
          )}
        </div>
      )}
      {s.entries.length === 0 ? (
        <EmptyState title={t('لا توجد حركات في {0}', [label])} description={t('الرصيد لم يتغير خلال هذا الشهر.')} />
      ) : rows.length === 0 ? (
        <EmptyState compact title={t('لا توجد حركات مطابقة')} description={t('غيّر البحث أو الاتجاه.')} />
      ) : !desktop ? (
        <EntryCards rows={rows} />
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
                    <EntryLines e={e} />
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

type Entry = WalletStatementResponse['statement']['entries'][number];

/** The payment instrument of this wallet's side, notes, a conversion's other side and fees under a movement (table and phone cards alike). */
export function EntryLines({ e }: { e: Pick<Entry, 'kind' | 'amount' | 'notes' | 'conversion' | 'transferFee' | 'transferFeePayer' | 'expenseFee' | 'instrumentName'> }) {
  return (
    <>
          {e.instrumentName && <InstrumentName name={e.instrumentName} className="flex text-xs" />}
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
    </>
  );
}

/** Phones and tablets: the movements as cards, in the statement's own order, grouped by day. */
function EntryCards({ rows }: { rows: Entry[] }) {
  const days: { date: string; items: Entry[] }[] = [];
  for (const e of rows) {
    const last = days[days.length - 1];
    if (last && last.date === e.date) last.items.push(e);
    else days.push({ date: e.date, items: [e] });
  }
  return (
    <div className="flex flex-col gap-3 px-3 py-3">
      {days.map((d) => (
        <section key={d.date} aria-label={`${formatWeekday(d.date)} · ${formatShortDate(d.date)}`}>
          <h3 className="mb-1.5 px-1 text-xs font-bold text-slate-500 dark:text-slate-400">
            {formatWeekday(d.date)} · <span className="num">{formatShortDate(d.date)}</span>
          </h3>
          <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-100 dark:divide-slate-800/70 dark:border-slate-800">
            {d.items.map((e) => (
              <li key={`${e.kind}-${e.sourceId}`} className="flex items-start gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-semibold text-slate-800 dark:text-slate-100">
                    {WALLET_MOVEMENT_LABELS[e.kind]}
                    {e.counterpart && <span className="font-normal text-slate-500"> · {e.counterpart}</span>}
                  </p>
                  <EntryLines e={e} />
                </div>
                <div className="flex shrink-0 flex-col items-end gap-0.5">
                  <MoneyText value={e.signedAmount} signed colored className="text-sm font-bold" />
                  <span className="text-[11px] text-slate-500">
                    {t('الرصيد بعدها')} <MoneyText value={e.balanceAfter} className="text-slate-600 dark:text-slate-300" />
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
