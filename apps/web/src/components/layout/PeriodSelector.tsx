import { ARABIC_MONTH_NAMES, MAX_YEAR, MIN_YEAR, currentPeriod } from '@pfm/shared';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { usePeriod } from '../../state/period';
import { currentLanguage, t } from '@pfm/shared';

// English month names are much longer than the Arabic ones: the compact header shows the short form (Jan … Dec).
const SHORT_ENGLISH = Array.from({ length: 12 }, (_, i) => new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' }).format(Date.UTC(2000, i, 1)));

/**
 * Shared month/year selector used by every period-based screen.
 * `mode="year"` (annual screens) hides the month and steps by year; the
 * selected month is kept so returning to a monthly screen is unchanged.
 */
export function PeriodSelector({ mode = 'month' }: { mode?: 'month' | 'year' }) {
  const { period, setPeriod, goNext, goPrevious, goToCurrent, isCurrent } = usePeriod();
  const years = Array.from({ length: 11 }, (_, i) => period.year - 5 + i).filter((y) => y >= MIN_YEAR && y <= MAX_YEAR);
  const yearly = mode === 'year';
  const currentYear = currentPeriod().year;
  const stepYear = (delta: number) => setPeriod({ ...period, year: period.year + delta });

  const select =
    'h-8 cursor-pointer rounded-md border-0 bg-transparent px-0.5 sm:px-1.5 text-sm font-bold text-slate-800 transition-colors hover:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:bg-transparent dark:text-slate-100 dark:hover:bg-slate-800 [&>option]:bg-white dark:[&>option]:bg-slate-900';

  return (
    <div className="flex items-center gap-0.5 rounded-xl bg-white p-1 shadow-xs ring-1 ring-inset ring-slate-200 dark:bg-slate-900 dark:ring-slate-800">
      <button
        type="button"
        onClick={yearly ? () => stepYear(-1) : goPrevious}
        className="grid size-7 place-items-center rounded-lg text-slate-500 sm:size-8 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-white"
        aria-label={yearly ? t('السنة السابقة') : t('الشهر السابق')}
      >
        <ChevronRight className="size-4" />
      </button>
      {!yearly && (
        <>
          <label className="sr-only" htmlFor="period-month">
            {t('الشهر')}
          </label>
          <select
            id="period-month"
            className={select}
            value={period.month}
            onChange={(e) => setPeriod({ ...period, month: Number(e.target.value) })}
          >
            {(currentLanguage() === 'en' ? SHORT_ENGLISH : ARABIC_MONTH_NAMES).map((name, i) => (
              <option key={name} value={i + 1}>
                {name}
              </option>
            ))}
          </select>
        </>
      )}
      <label className="sr-only" htmlFor="period-year">
        {t('السنة')}
      </label>
      <select
        id="period-year"
        className={select}
        value={period.year}
        onChange={(e) => setPeriod({ ...period, year: Number(e.target.value) })}
      >
        {years.map((y) => (
          <option key={y} value={y}>
            {y}
          </option>
        ))}
      </select>
      <button
        type="button"
        onClick={yearly ? () => stepYear(1) : goNext}
        className="grid size-7 place-items-center rounded-lg text-slate-500 sm:size-8 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-white"
        aria-label={yearly ? t('السنة التالية') : t('الشهر التالي')}
      >
        <ChevronLeft className="size-4" />
      </button>
      {(yearly ? period.year !== currentYear : !isCurrent) && (
        <button
          type="button"
          onClick={yearly ? () => setPeriod({ ...period, year: currentYear }) : goToCurrent}
          className="hidden h-8 rounded-lg px-2.5 text-xs font-bold text-brand-700 transition-colors hover:bg-brand-50 sm:block dark:text-brand-300 dark:hover:bg-brand-500/10"
        >
          {yearly ? t('السنة الحالية') : t('الشهر الحالي')}
        </button>
      )}
    </div>
  );
}
