/**
 * Settings → اللغة والعملات → أسعار الصرف (#exchange-rates): the automatic exchange rates (0143).
 *
 * The server fetches them at 9:00 and 21:00 (Cairo time) from free public rate services and keeps the first good
 * answer: the market's mid rate, so buying and selling show the same figure. Nothing is typed here any more — every
 * operation between two currencies (a transfer, a card payment, a purchase in another currency) starts from the
 * rate in effect and asks to confirm or change it, and keeps the rate it applied. One row per currency against the
 * account's: the rate in effect today, its source and when it was fetched. Rates typed before stay in the history
 * (and in what used them).
 */
import { type CurrencyPair, type ExchangeRateEntry, applicableRate, pairLabel, ratePair, t, today, walletCurrencies } from '@pfm/shared';
import { ArrowLeftRight, RefreshCw } from 'lucide-react';
import { Card, CardHeader } from '../../components/ui/Card';
import { ErrorState, Skeleton } from '../../components/ui/States';
import { ApiError } from '../../lib/api';
import { formatDate, formatTimestamp } from '../../lib/format';
import { pageCurrency } from '../../lib/locale';
import { useExchangeRates } from './hooks';

/** Each other currency against the account's, written the market's way (USD/EGP). */
function accountPairs(): CurrencyPair[] {
  const account = pageCurrency();
  return walletCurrencies(account)
    .filter((c) => c !== account)
    .map((c) => ratePair(c, account, account));
}

/** Where a rate came from: «تلقائي — open.er-api.com» → «open.er-api.com». */
const sourceOf = (e: ExchangeRateEntry) => (e.auto ? (e.notes ?? '').replace(/^تلقائي\s*—\s*/, '') : t('سعر أدخلته'));

export function ExchangeRatesSection() {
  const q = useExchangeRates();
  const pairs = accountPairs();
  const latest = q.data?.filter((e) => e.auto).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))[0];
  return (
    <section id="exchange-rates" aria-labelledby="exchange-rates-title" className="flex scroll-mt-24 flex-col gap-4">
      <div>
        <h2 id="exchange-rates-title" className="text-lg font-bold text-slate-900 dark:text-white">{t('أسعار الصرف')}</h2>
        <p className="mt-1 text-sm leading-6 text-slate-500">
          {t('بتتحدّث تلقائياً كل يوم الساعة 9 الصبح و9 بالليل من خدمات أسعار عامة. ده سعر السوق، فممكن يفرق شوية عن سعر بنكك — وفي كل عملية بعملة تانية بيظهرلك السعر تأكده أو تغيّره، والعملية بتحتفظ بالسعر اللي اتطبق عليها.')}
        </p>
      </div>
      {q.isPending ? (
        <Skeleton className="h-64 rounded-2xl" />
      ) : q.isError ? (
        <Card>
          <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل أسعار الصرف')} onRetry={() => q.refetch()} />
        </Card>
      ) : (
        <Card>
          <CardHeader
            title={t('الأسعار التلقائية')}
            subtitle={latest ? t('آخر تحديث: {0}', [formatTimestamp(latest.updatedAt)]) : t('لسه ما اتجابتش أسعار — هتظهر بعد أول تحديث.')}
            icon={<RefreshCw className="size-4" />}
          />
          <ul className="divide-y divide-slate-100 border-t border-slate-100 dark:divide-slate-800 dark:border-slate-800">
            {pairs.map((pair) => {
              const current = applicableRate(
                q.data!.filter((e) => e.baseCurrency === pair.base && e.quoteCurrency === pair.quote),
                pair,
                today(),
              );
              return (
                <li key={pairLabel(pair)} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-sm">
                  <span className="inline-flex min-w-0 flex-1 basis-40 items-center gap-2 font-semibold text-slate-800 dark:text-slate-100">
                    <ArrowLeftRight className="size-4 text-slate-400" aria-hidden />
                    <span dir="ltr">{t('1 {0} = كم {1}', [pair.base, pair.quote])}</span>
                  </span>
                  {current ? (
                    <>
                      <span dir="ltr" className="num text-base font-bold text-slate-900 dark:text-white">
                        {current.midRate ?? current.sellRate}
                      </span>
                      <span className="w-full text-[11px] text-slate-400 sm:w-auto">
                        {sourceOf(current)} · {formatDate(current.effectiveDate)}
                      </span>
                    </>
                  ) : (
                    <span className="text-xs text-slate-400">—</span>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </section>
  );
}
