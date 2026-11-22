/**
 * The technical screener (EGX upgrade, phase 4): your stocks filtered by being above their 200-session average,
 * trading more volume than usual, and doing better than EGX30 over the last three months. Each needs the data it
 * reads (200 sessions, volume, EGX30 values); a stock without it is shown as "not measured", never guessed.
 */
import { type ScannedStock, formatPercent, t } from '@pfm/shared';
import { useState } from 'react';
import { Link } from 'react-router';
import { cn } from '../../lib/cn';
import { intelligenceStockPath } from './intelligence-nav';

type Key = 'above200' | 'volume' | 'stronger';
const LABEL: Record<Key, string> = { above200: t('فوق متوسط 200'), volume: t('حجم أعلى من المعتاد'), stronger: t('أقوى من السوق (3 أشهر)') };

export function TechnicalScreener({ stocks }: { stocks: readonly ScannedStock[] }) {
  const [on, setOn] = useState<Record<Key, boolean>>({ above200: false, volume: false, stronger: false });
  const withTech = stocks.filter((s) => s.technical);
  if (!withTech.length) return null;
  const pass = (s: ScannedStock) => {
    const x = s.technical!;
    return (!on.above200 || x.aboveSma200 === true) && (!on.volume || x.highVolume === true) && (!on.stronger || (x.relativeStrength !== null && Number(x.relativeStrength.difference) > 0));
  };
  const shown = withTech.filter(pass);
  const dash = <span className="text-xs text-slate-400">{t('غير مقاس')}</span>;
  return (
    <section aria-labelledby="screener-h" className="flex flex-col gap-3 rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-200/80 sm:p-5 dark:bg-slate-900 dark:ring-slate-800">
      <h2 id="screener-h" className="text-base font-bold text-slate-900 dark:text-white">
        {t('الفرز الفني')}
      </h2>
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('شروط الفرز')}>
        {(Object.keys(LABEL) as Key[]).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={on[k]}
            onClick={() => setOn((o) => ({ ...o, [k]: !o[k] }))}
            className={cn('rounded-full px-3 py-1 text-sm ring-1 ring-inset', on[k] ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-slate-700 ring-slate-300 dark:bg-slate-950 dark:text-slate-200 dark:ring-slate-700')}
          >
            {LABEL[k]}
          </button>
        ))}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[34rem] text-sm">
          <thead className="text-xs text-slate-500">
            <tr>
              {[t('السهم'), t('متوسط 200'), t('الحجم أمام المعتاد'), t('أمام EGX30 (3 أشهر)')].map((h) => (
                <th key={h} scope="col" className="px-2 py-1.5 text-start font-semibold">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {shown.map((s) => {
              const x = s.technical!;
              return (
                <tr key={s.assetId}>
                  <th scope="row" className="px-2 py-1.5 text-start font-medium">
                    <Link to={intelligenceStockPath(s.assetId)} className="hover:underline" dir="auto">
                      {s.name}
                    </Link>
                  </th>
                  <td className="px-2 py-1.5">{x.aboveSma200 === null ? dash : x.aboveSma200 ? <span className="text-emerald-700 dark:text-emerald-400">{t('فوقه')}</span> : <span className="text-rose-600 dark:text-rose-400">{t('تحته')}</span>}</td>
                  <td className="num px-2 py-1.5">{x.volumeRatio === null ? dash : <span className={cn(x.highVolume && 'font-semibold text-emerald-700 dark:text-emerald-400')}>×{x.volumeRatio}</span>}</td>
                  <td className="num px-2 py-1.5">
                    {x.relativeStrength === null ? dash : <span className={Number(x.relativeStrength.difference) >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>{formatPercent(x.relativeStrength.difference, { signDisplay: 'always' })}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!shown.length && <p className="py-3 text-sm text-slate-500">{t('لا يوجد سهم يطابق كل الشروط المختارة')}</p>}
      </div>
      <p className="text-xs text-slate-500">{t('متوسط 200 يحتاج 200 جلسة مسجلة، والحجم يحتاج حجم التداول، والمقارنة بالسوق تحتاج قيم EGX30 — كلها من «بيانات السوق».')}</p>
    </section>
  );
}
