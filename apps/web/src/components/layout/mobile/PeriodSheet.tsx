import { ARABIC_MONTH_NAMES, MAX_YEAR, MIN_YEAR, currentLanguage, currentPeriod, t } from '@pfm/shared';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { cn } from '../../../lib/cn';
import { usePeriod } from '../../../state/period';
import { Modal } from '../../ui/Modal';

// The compact header shows the short English month (Jan … Dec); Arabic month names are already short.
const SHORT_ENGLISH = Array.from({ length: 12 }, (_, i) => new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' }).format(Date.UTC(2000, i, 1)));
const monthName = (m: number) => (currentLanguage() === 'en' ? SHORT_ENGLISH : ARABIC_MONTH_NAMES)[m - 1]!;

/**
 * Phones and tablets: the shared month / year selector (the same period state
 * as the desktop PeriodSelector) as a pill in the header. The arrows step a
 * month (a year on annual screens); the label opens a sheet to pick one.
 * `arrows`: where the arrows show (they make room on narrow screens).
 */
export function PeriodPill({ mode = 'month', arrows }: { mode?: 'month' | 'year'; arrows: 'from-390' | 'from-430' }) {
  const { period, setPeriod, goNext, goPrevious } = usePeriod();
  const [open, setOpen] = useState(false);
  const yearly = mode === 'year';
  const stepYear = (delta: number) => setPeriod({ ...period, year: period.year + delta });
  const arrowClass = cn(
    'hidden h-[42px] w-8 shrink-0 place-items-center rounded-full text-slate-500 transition-colors hover:text-slate-900 dark:text-slate-400 dark:hover:text-white disabled:opacity-40',
    arrows === 'from-390' ? 'min-[390px]:grid' : 'min-[430px]:grid',
  );
  return (
    <>
      <div className="flex h-11 shrink-0 items-center rounded-full border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <button type="button" onClick={yearly ? () => stepYear(-1) : goPrevious} disabled={yearly && period.year <= MIN_YEAR} className={arrowClass} aria-label={yearly ? t('السنة السابقة') : t('الشهر السابق')}>
          <ChevronRight className="size-[18px]" />
        </button>
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          aria-label={yearly ? t('اختيار السنة') : t('اختيار الشهر')}
          className={cn('flex h-[42px] items-center gap-1 whitespace-nowrap px-3 text-sm font-bold text-slate-900 dark:text-white', arrows === 'from-390' ? 'min-[390px]:px-1' : 'min-[430px]:px-1')}
        >
          <span>{yearly ? period.year : `${monthName(period.month)} ${period.year}`}</span>
          <ChevronDown className="size-4 text-slate-500 dark:text-slate-400" aria-hidden />
        </button>
        <button type="button" onClick={yearly ? () => stepYear(1) : goNext} disabled={yearly && period.year >= MAX_YEAR} className={arrowClass} aria-label={yearly ? t('السنة التالية') : t('الشهر التالي')}>
          <ChevronLeft className="size-[18px]" />
        </button>
      </div>
      {open && <PeriodSheet mode={mode} onClose={() => setOpen(false)} />}
    </>
  );
}

function PeriodSheet({ mode, onClose }: { mode: 'month' | 'year'; onClose: () => void }) {
  const { period, setPeriod, goToCurrent } = usePeriod();
  const now = currentPeriod();
  const yearly = mode === 'year';
  // The year shown in the sheet; picking a month applies both.
  const [year, setYear] = useState(period.year);
  const pick = (p: { year: number; month: number }) => {
    setPeriod(p);
    onClose();
  };
  const cell = (selected: boolean) =>
    cn(
      'relative h-12 rounded-xl border text-sm font-bold transition-colors',
      selected
        ? 'border-brand-600 bg-brand-600 text-white'
        : 'border-slate-200 bg-slate-50 text-slate-900 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950 dark:text-white dark:hover:border-slate-700',
    );
  const nowDot = <span aria-hidden className="absolute bottom-1.5 left-1/2 size-1 -translate-x-1/2 rounded-full bg-brand-600 dark:bg-brand-400" />;
  const years = Array.from({ length: 12 }, (_, i) => period.year - 6 + i).filter((y) => y >= MIN_YEAR && y <= MAX_YEAR);

  return (
    <Modal open onClose={onClose} title={yearly ? t('اختيار السنة') : t('اختيار الشهر')} size="sm" guard={false}>
      {yearly ? (
        <div className="grid grid-cols-3 gap-2">
          {years.map((y) => (
            <button key={y} type="button" onClick={() => pick({ ...period, year: y })} aria-pressed={y === period.year} className={cell(y === period.year)}>
              <span className="num">{y}</span>
              {y === now.year && y !== period.year && nowDot}
            </button>
          ))}
        </div>
      ) : (
        <>
          <div className="mb-3 flex items-center justify-between rounded-2xl bg-slate-100 p-1 dark:bg-slate-850">
            <button type="button" onClick={() => setYear((y) => y - 1)} disabled={year <= MIN_YEAR} className="grid h-10 w-11 place-items-center rounded-xl text-slate-500 hover:text-slate-900 disabled:opacity-40 dark:text-slate-400 dark:hover:text-white" aria-label={t('السنة السابقة')}>
              <ChevronRight className="size-5" />
            </button>
            <span className="num text-base font-extrabold text-slate-900 dark:text-white">{year}</span>
            <button type="button" onClick={() => setYear((y) => y + 1)} disabled={year >= MAX_YEAR} className="grid h-10 w-11 place-items-center rounded-xl text-slate-500 hover:text-slate-900 disabled:opacity-40 dark:text-slate-400 dark:hover:text-white" aria-label={t('السنة التالية')}>
              <ChevronLeft className="size-5" />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => {
              const selected = period.year === year && period.month === m;
              return (
                <button key={m} type="button" onClick={() => pick({ year, month: m })} aria-pressed={selected} className={cell(selected)}>
                  {monthName(m)}
                  {now.year === year && now.month === m && !selected && nowDot}
                </button>
              );
            })}
          </div>
        </>
      )}
      <button
        type="button"
        onClick={() => {
          if (yearly) setPeriod({ ...period, year: now.year });
          else goToCurrent();
          onClose();
        }}
        className="mt-3.5 h-12 w-full rounded-xl border border-slate-200 bg-slate-50 text-sm font-extrabold text-brand-700 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950 dark:text-brand-400"
      >
        {yearly ? t('السنة الحالية') : t('العودة للشهر الحالي')}
      </button>
    </Modal>
  );
}
