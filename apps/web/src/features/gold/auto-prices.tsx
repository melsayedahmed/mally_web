/**
 * «أسعار اليوم» (0144): the latest automatic price of every gold karat or silver fineness — buy (what a shop sells a
 * gram for) and sell (what it pays for one) — with the site it came from and when. Prices are fetched every 6 hours;
 * nothing here is typed. A price typed before prices became automatic is marked as such until the first fetch.
 */
import { METAL_PURITIES, type GoldPrice, type Metal, purityLabel, t } from '@pfm/shared';
import { RefreshCw } from 'lucide-react';
import { Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { formatTimestamp } from '../../lib/format';

/** The newest of the prices' save times (the last fetch that reached this account), or null. */
export function lastUpdate(latest: readonly GoldPrice[]): string | null {
  return latest.reduce<string | null>((max, p) => (max === null || p.updatedAt > max ? p.updatedAt : max), null);
}

export function AutoPricesCard({ metal, latest }: { metal: Metal; latest: readonly GoldPrice[] }) {
  const silver = metal === 'silver';
  const updated = lastUpdate(latest);
  const sources = [...new Set(latest.map((p) => p.autoSource ?? null))];
  return (
    <Card>
      <CardHeader
        icon={<RefreshCw className="size-4 text-brand-600" aria-hidden />}
        title={silver ? t('أسعار الفضة اليوم') : t('أسعار الذهب اليوم')}
        subtitle={t('بتتحدّث تلقائياً كل 6 ساعات من مواقع أسعار الذهب في مصر — مفيش إدخال يدوي.')}
      />
      {latest.length === 0 ? (
        <p className="px-5 py-4 text-sm text-slate-500">{t('لسه ما اتجابتش أسعار الذهب والفضة — هتظهر بعد أول تحديث.')}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-start text-xs text-slate-500">
                <th className="px-5 py-2 text-start font-medium">{t('العيار')}</th>
                <th className="px-5 py-2 text-start font-medium" title={t('السعر اللي بتشتري بيه الجرام')}>
                  {t('سعر الشراء للجرام')}
                </th>
                <th className="px-5 py-2 text-start font-medium" title={t('السعر اللي بتبيع بيه الجرام')}>
                  {t('سعر البيع للجرام')}
                </th>
              </tr>
            </thead>
            <tbody>
              {METAL_PURITIES[metal].map((k) => {
                const p = latest.find((x) => x.karat === k);
                return (
                  <tr key={k} className="border-t border-slate-100 dark:border-slate-800">
                    <td className="px-5 py-2 font-medium">{purityLabel(metal, k)}</td>
                    <td className="px-5 py-2">{p ? <MoneyText value={p.buyPricePerGram} /> : '—'}</td>
                    <td className="px-5 py-2">{p ? <MoneyText value={p.sellPricePerGram} /> : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {updated && (
        <p className="border-t border-slate-100 px-5 py-2.5 text-xs text-slate-500 dark:border-slate-800">
          {t('آخر تحديث: {0}', [formatTimestamp(updated)])}
          {' · '}
          {sources.map((s) => (s === null ? t('سعر كتبته بإيدك') : s)).join('، ')}
        </p>
      )}
    </Card>
  );
}
