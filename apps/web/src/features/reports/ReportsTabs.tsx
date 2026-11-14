import { t } from '@pfm/shared';
import { NavLink } from 'react-router';
import { cn } from '../../lib/cn';

const TABS = [
  { to: '/reports/monthly', label: 'التقرير الشهري' },
  { to: '/reports/annual', label: 'التقرير السنوي' },
  { to: '/reports/financial', label: 'التقارير المالية الدقيقة' },
] as const;

/** The reports side by side: one tap between them (the menu still lists each). */
export function ReportsTabs() {
  return (
    <nav aria-label={t('التقارير')} className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 max-lg:mx-0 max-lg:grid max-lg:grid-cols-3 max-lg:overflow-visible max-lg:px-0" data-reports-tabs>
      {TABS.map((tab) => (
        <NavLink
          key={tab.to}
          to={tab.to}
          className={({ isActive }) =>
            cn(
              'shrink-0 rounded-xl px-3 py-1.5 text-sm font-semibold ring-1 ring-inset transition-colors',
              // Phones and tablets: three equal tabs, a long name on two lines (Claude Design's segmented row).
              'max-lg:grid max-lg:min-h-11 max-lg:place-items-center max-lg:px-1.5 max-lg:text-center max-lg:text-[13px] max-lg:leading-tight',
              isActive ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700',
            )
          }
        >
          {t(tab.label)}
        </NavLink>
      ))}
    </nav>
  );
}

/** "How is it calculated": the formula and its limits, folded under a section. */
export function Explain({ children }: { children: React.ReactNode }) {
  return (
    <details className="group border-t border-slate-100 px-5 py-2.5 text-xs text-slate-500 dark:border-slate-800" data-explain>
      <summary className="cursor-pointer select-none font-semibold text-slate-600 dark:text-slate-300">{t('كيف يُحسب؟')}</summary>
      <div className="mt-1.5 leading-5">{children}</div>
    </details>
  );
}
