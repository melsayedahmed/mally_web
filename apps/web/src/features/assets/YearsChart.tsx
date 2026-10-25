import { type AssetYearValue, appLocale, t } from '@pfm/shared';
import { HiddenAmount, MoneyText } from '../../components/ui/Card';
import { cn } from '../../lib/cn';
import { formatDate } from '../../lib/format';
import { usePrivacy } from '../../lib/privacy';

/**
 * The assets' value at the end of each of the last five years (this year: today), oldest first —
 * in reading order, so right to left in Arabic. A year without any recorded estimate shows "no
 * data" (an empty dashed column), never zero; a year where some assets had no estimate yet is
 * marked as partial. The list under the chart gives each year's exact value and what it covers.
 */
export function AssetYearsChart({ years }: { years: AssetYearValue[] }) {
  const hidden = usePrivacy();
  const compact = new Intl.NumberFormat(appLocale(), { notation: 'compact', maximumFractionDigits: 1 });
  const max = Math.max(0, ...years.map((y) => (y.value === null ? 0 : Number(y.value))));
  const height = (v: number) => (max > 0 ? Math.max((v / max) * 100, v > 0 ? 3 : 0) : 0);
  return (
    <div className="flex flex-col gap-4">
      <ol className="grid h-52 grid-cols-5 items-end gap-2 sm:gap-4" aria-label={t('قيمة الأصول في نهاية كل سنة')} data-asset-years>
        {years.map((y) => {
          const unavailable = y.value === null;
          const partial = !unavailable && y.missing > 0;
          return (
            <li key={y.year} className="flex h-full min-w-0 flex-col items-center justify-end gap-1.5" data-year={y.year} data-unavailable={unavailable || undefined} data-partial={partial || undefined}>
              <span className={cn('num max-w-full text-center text-[11px] font-semibold leading-tight', unavailable ? 'text-slate-400' : 'text-slate-700 dark:text-slate-200')}>
                {unavailable ? t('لا توجد بيانات') : hidden ? <HiddenAmount shape="0.0K" /> : compact.format(Number(y.value))}
              </span>
              <div className="flex w-full max-w-14 flex-1 items-end">
                {unavailable ? (
                  <div className="h-full w-full rounded-t-[4px] border-2 border-dashed border-slate-300 dark:border-slate-700" aria-hidden />
                ) : (
                  <div className={cn('w-full rounded-t-[4px]', partial ? 'bg-brand-300 dark:bg-brand-700' : 'bg-brand-500')} style={{ height: `${height(Number(y.value))}%` }} aria-hidden />
                )}
              </div>
              <span className="num text-xs text-slate-500">
                {y.year}
                {partial && '*'}
              </span>
            </li>
          );
        })}
      </ol>
      <ul className="flex flex-col divide-y divide-slate-100 text-sm dark:divide-slate-800" data-asset-years-table>
        {years.map((y) => (
          <li key={y.year} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1.5">
            <span className="text-slate-600 dark:text-slate-300">
              <span className="num font-semibold">{y.year}</span> <span className="text-xs text-slate-400">{t('حتى {0}', [formatDate(y.asOf)])}</span>
            </span>
            {y.value === null ? (
              <span className="text-xs text-slate-500">{t('لا توجد تقييمات مسجلة لهذه السنة')}</span>
            ) : (
              <span className="flex flex-wrap items-baseline justify-end gap-x-2">
                <MoneyText value={y.value} className="font-semibold" />
                {y.missing > 0 && <span className="text-xs text-amber-700 dark:text-amber-400">{t('* جزئي: {0} بلا تقييم حتى هذا التاريخ', [y.missing])}</span>}
              </span>
            )}
          </li>
        ))}
      </ul>
      {years.some((y) => y.value === null || y.missing > 0) && (
        <p className="text-xs leading-5 text-slate-500">{t('تُحسب كل سنة من التقييمات المسجلة حتى نهايتها فقط، ولا تُنقل القيمة الحالية إلى سنوات سابقة. لإكمال سنة ناقصة أضف تقييماً بتاريخ من تلك السنة من صفحة الأصل.')}</p>
      )}
    </div>
  );
}
