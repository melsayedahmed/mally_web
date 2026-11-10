/**
 * Small, dependency-free charts for the income/expense screens.
 * Data job → form: magnitude over the days of one month → a single-series
 * bar chart (one hue, no legend, title names it); shares of a total → ranked
 * horizontal bars. Colours come from validated theme tokens; text stays in
 * text colours. Every bar has a hover/focus tooltip and a table view exists.
 */
import { type DailyTotal, Money, toPercentString } from '@pfm/shared';
import { BarChart3, Table2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/States';
import { PrivacyBlur } from '../../components/ui/PrivateChart';
import { cn } from '../../lib/cn';
import { useFormatMoney } from '../../lib/currency';
import { usePrivacy } from '../../lib/privacy';
import { segment, segmented } from '../../components/ui/Filters';
import { formatDate, formatShortDate, formatWeekday } from '../../lib/format';
import { t } from '@pfm/shared';

/** Percentage (0–100) of value against max, as an exact 2-dp string for CSS. */
export const pct = (value: string, max: Money) => (max.isZero() ? '0' : (toPercentString(Money.of(value).ratioTo(max)) ?? '0'));

export function DailyChart({ title, subtitle, days, barClass }: { title: string; subtitle?: string; days: DailyTotal[]; barClass: string }) {
  const formatMoney = useFormatMoney();
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const [active, setActive] = useState<number | null>(null);
  const max = days.reduce((m, d) => Money.max(m, d.total), Money.zero());
  const n = days.length;
  // Every 5th day plus first/last, skipping a 5th-day tick too close to the last one (labels would collide).
  const ticks = days.map((d, i) => ({ d, i })).filter(({ i }) => i === 0 || i === n - 1 || ((i + 1) % 5 === 0 && i < n - 3));
  const activeDay = active === null ? null : days[active];
  const hasData = !max.isZero();
  // Privacy mode: the bars' heights are the daily amounts — the plot is blurred and inert (the table view blurs each amount).
  const hidden = usePrivacy();

  return (
    <Card>
      <CardHeader
        title={title}
        subtitle={subtitle}
        actions={
          <div role="radiogroup" aria-label={t('طريقة العرض')} className={segmented}>
            {(
              [
                ['chart', t('رسم'), <BarChart3 key="c" className="size-3.5" />],
                ['table', t('جدول'), <Table2 key="t" className="size-3.5" />],
              ] as const
            ).map(([v, label, icon]) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={view === v}
                onClick={() => setView(v)}
                className={segment(view === v)}
              >
                {icon}
                {label}
              </button>
            ))}
          </div>
        }
      />
      {!hasData ? (
        <EmptyState title={t('لا توجد عمليات في هذا الشهر')} />
      ) : view === 'chart' ? (
        <PrivacyBlur active={hidden}>
          <div className="px-5 pb-4 pt-6">
            <div className="relative h-44">
              {/* Recessive scale: top gridline labelled with the maximum, solid baseline. */}
              <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-slate-200 dark:border-slate-700" />
              <span className="pointer-events-none absolute -top-5 start-0 text-[11px] text-slate-400">
                <MoneyText value={max} />
              </span>
              <div className="absolute inset-0 flex items-end gap-[2px] border-b border-slate-300 dark:border-slate-600" onMouseLeave={() => setActive(null)}>
                {days.map((d, i) => (
                  <button
                    key={d.date}
                    type="button"
                    className="group flex h-full min-w-0 flex-1 items-end focus:outline-none"
                    onMouseEnter={() => setActive(i)}
                    onFocus={() => setActive(i)}
                    onBlur={() => setActive(null)}
                    aria-label={t('{0}: {1}، {2} عملية', [formatDate(d.date), formatMoney(d.total), d.count])}
                  >
                    <span
                      className={cn(
                        'block w-full rounded-t-[4px] transition-opacity',
                        barClass,
                        active !== null && active !== i && 'opacity-40',
                        Money.of(d.total).isPositive() ? 'min-h-[2px]' : 'h-0',
                      )}
                      style={{ height: `${pct(d.total, max)}%` }}
                    />
                  </button>
                ))}
              </div>
              {activeDay && active !== null && (
                <div
                  role="tooltip"
                  className={cn(
                    'pointer-events-none absolute -top-2 z-10 w-max -translate-y-full rounded-lg bg-slate-900 px-3 py-2 text-xs text-white shadow-pop dark:bg-slate-700',
                    // Keep the tooltip inside the card near either edge (RTL: day 1 is on the right).
                    active < 3 ? 'translate-x-0' : active > n - 4 ? 'translate-x-full' : 'translate-x-1/2',
                  )}
                  style={{ right: `${((active + 0.5) / n) * 100}%` }}
                >
                  <p className="text-slate-300">
                    {formatWeekday(activeDay.date)} · {formatShortDate(activeDay.date)}
                  </p>
                  <p className="mt-0.5 text-sm font-semibold">
                    <MoneyText value={activeDay.total} />
                  </p>
                  <p className="text-slate-300">
                    <span className="num">{activeDay.count}</span>{' '}{t('عملية')}
                  </p>
                </div>
              )}
            </div>
            <div className="relative mt-1.5 h-4 text-[11px] text-slate-400">
              {ticks.map(({ d, i }) => (
                <span key={d.date} className="num absolute translate-x-1/2" style={{ right: `${((i + 0.5) / n) * 100}%` }}>
                  {Number(d.date.slice(8))}
                </span>
              ))}
            </div>
          </div>
        </PrivacyBlur>
      ) : (
        <div className="max-h-72 overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-slate-50 text-xs text-slate-500 dark:bg-slate-800">
              <tr>
                <th className="px-5 py-2 text-start font-medium">{t('اليوم')}</th>
                <th className="px-5 py-2 text-center font-medium">{t('العمليات')}</th>
                <th className="px-5 py-2 text-end font-medium">{t('الإجمالي')}</th>
              </tr>
            </thead>
            <tbody>
              {days
                .filter((d) => d.count > 0)
                .map((d) => (
                  <tr key={d.date} className="border-t border-slate-100 dark:border-slate-800">
                    <td className="px-5 py-2">
                      {formatWeekday(d.date)} <span className="num text-slate-500">{formatShortDate(d.date)}</span>
                    </td>
                    <td className="num px-5 py-2 text-center">{d.count}</td>
                    <td className="px-5 py-2 text-end">
                      <MoneyText value={d.total} className="font-medium" />
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export interface BarItem {
  id: number;
  name: string;
  amount: string;
  count: number;
  sharePercent: string | null;
  color?: string;
}

/** Ranked horizontal bars: name + amount on one line, share bar beneath, optional extra row. */
export function BreakdownBars<T extends BarItem>({
  items,
  barClass,
  extra,
  empty,
}: {
  items: T[];
  barClass: string;
  extra?: (item: T) => ReactNode;
  empty: string;
}) {
  if (!items.length) return <EmptyState title={empty} />;
  return (
    <ul className="flex flex-col gap-4 p-5">
      {items.map((item) => (
        <li key={item.id}>
          <div className="mb-1.5 flex items-center justify-between gap-3 text-sm">
            <span className="flex min-w-0 items-center gap-2 text-slate-700 dark:text-slate-200">
              {item.color && <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: item.color }} aria-hidden />}
              <span className="truncate">{item.name}</span>
              {item.count > 0 && <span className="num shrink-0 text-xs text-slate-400">({item.count})</span>}
            </span>
            <span className="flex shrink-0 items-center gap-3">
              <span className="num text-xs text-slate-400">{item.sharePercent ?? '0.00'}%</span>
              <MoneyText value={item.amount} className="font-semibold text-slate-900 dark:text-white" />
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
            <div
              className={cn('h-full rounded-full', !item.color && barClass)}
              style={{ width: `${item.sharePercent ?? 0}%`, ...(item.color ? { backgroundColor: item.color } : {}) }}
            />
          </div>
          {extra?.(item)}
        </li>
      ))}
    </ul>
  );
}

export function StatTile({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <Card className="px-4 py-3.5 sm:px-5 sm:py-4">
      <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">{label}</p>
      <div className="mt-1.5 text-lg font-extrabold tracking-tight text-slate-900 sm:text-xl dark:text-white [&>span]:flex-wrap">{children}</div>
      {hint && <div className="mt-1 text-[11px] leading-4 text-slate-500">{hint}</div>}
    </Card>
  );
}
