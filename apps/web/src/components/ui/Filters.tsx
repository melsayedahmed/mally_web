/** Filter controls shared by every list screen (one row above the table). */
import { type Period, periodLabel } from '@pfm/shared';
import { Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cn } from '../../lib/cn';
import { t as tl } from '@pfm/shared';

// max-w-full: a select is as wide as its longest option — never wider than its row on a phone.
export const filterControl =
  'h-10 max-w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-700 shadow-xs transition-[border-color,box-shadow] placeholder:text-slate-400 hover:border-slate-300 focus:border-brand-500 focus:outline-none focus:ring-4 focus:ring-brand-500/15 sm:h-9 dark:border-slate-700/80 dark:bg-slate-950/60 dark:text-slate-200 dark:placeholder:text-slate-500 dark:hover:border-slate-600 dark:focus:border-brand-400';

/** Segmented control container + option, shared by every mode / view switch. */
export const segmented = 'flex rounded-lg bg-slate-100 p-0.5 ring-1 ring-inset ring-slate-200/70 dark:bg-slate-950/60 dark:ring-slate-800';
export const segment = (active: boolean) =>
  cn(
    'flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold transition',
    active ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white' : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200',
  );

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

export type DateMode = 'month' | 'year' | 'range' | 'all';

export interface DateFilterState {
  mode: DateMode;
  from: string;
  to: string;
}

export const initialDateFilter: DateFilterState = { mode: 'month', from: '', to: '' };

/** Query params for the API from the shared month/year and the chosen mode. */
export function dateFilterQuery(f: DateFilterState, period: Period): Record<string, string | number | undefined> {
  if (f.mode === 'month') return { year: period.year, month: period.month };
  if (f.mode === 'year') return { year: period.year };
  if (f.mode === 'range') return { from: f.from || undefined, to: f.from && f.to && f.from > f.to ? undefined : f.to || undefined };
  return {};
}

export function DateModeFilter({
  value,
  onChange,
  period,
  idPrefix,
  allowAll = false,
}: {
  value: DateFilterState;
  onChange: (v: DateFilterState) => void;
  period: Period;
  idPrefix: string;
  allowAll?: boolean;
}) {
  const modes: [DateMode, string][] = [
    ['month', periodLabel(period)],
    ['year', tl('سنة {0}', [period.year])],
    ['range', tl('نطاق تاريخ')],
    ...(allowAll ? ([['all', tl('الكل')]] as [DateMode, string][]) : []),
  ];
  const invalid = value.mode === 'range' && !!value.from && !!value.to && value.from > value.to;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div role="radiogroup" aria-label={tl('الفترة')} className={segmented}>
        {modes.map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={value.mode === mode}
            onClick={() => onChange({ ...value, mode })}
            className={segment(value.mode === mode)}
          >
            {label}
          </button>
        ))}
      </div>
      {value.mode === 'range' && (
        <div className="flex items-center gap-1.5 text-xs text-slate-500">
          <label className="sr-only" htmlFor={`${idPrefix}-from`}>
            {tl('من تاريخ')}
          </label>
          <input id={`${idPrefix}-from`} type="date" value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} className={filterControl} />
          <span>{tl('إلى')}</span>
          <label className="sr-only" htmlFor={`${idPrefix}-to`}>
            {tl('إلى تاريخ')}
          </label>
          <input
            id={`${idPrefix}-to`}
            type="date"
            value={value.to}
            onChange={(e) => onChange({ ...value, to: e.target.value })}
            className={cn(filterControl, invalid && 'border-rose-400')}
            aria-invalid={invalid}
          />
          {invalid && <span className="text-rose-600">{tl('تاريخ النهاية قبل البداية')}</span>}
        </div>
      )}
    </div>
  );
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <label className="relative block">
      <span className="sr-only">{tl('بحث')}</span>
      <Search className="pointer-events-none absolute inset-y-0 start-3 my-auto size-4 text-slate-400" />
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className={cn(filterControl, 'w-full ps-9')} />
    </label>
  );
}
