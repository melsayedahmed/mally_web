import { Activity, BrainCircuit, CalendarClock, Cloud, Eye, FileText, Goal, Layers, Layers3, Receipt, Sparkles, Table2, Ticket } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { segment, segmented } from '../../components/ui/Filters';
import { cn } from '../../lib/cn';
import { t } from '@pfm/shared';

const SECTIONS = [
  { to: '/investments', label: t('المحافظ الاستثمارية'), short: t('محافظ الأسهم'), icon: Layers },
  { to: '/investments/market', label: t('السوق اليوم'), short: t('السوق'), icon: Activity },
  { to: '/investments/intelligence', label: t('ذكاء الاستثمار'), short: t('الذكاء'), icon: BrainCircuit },
  { to: '/investments/prices', label: t('بيانات السوق'), short: t('الأسعار'), icon: Table2 },
  { to: '/investments/watchlist', label: t('قائمة المتابعة'), short: t('المتابعة'), icon: Eye },
  { to: '/investments/calendar', label: t('الروزنامة'), short: t('الروزنامة'), icon: CalendarClock },
  { to: '/investments/clouds', label: t('سحابات الادخار'), short: t('السحابات'), icon: Cloud },
  { to: '/investments/goals', label: t('الأهداف'), short: t('الأهداف'), icon: Goal },
  { to: '/investments/realized', label: t('الأرباح المحققة'), short: t('الأرباح'), icon: Receipt },
  { to: '/investments/reports', label: t('تقارير البورصة'), short: t('التقارير'), icon: FileText },
  { to: '/investments/actions', label: t('الإجراءات المؤسسية'), short: t('الإجراءات'), icon: Layers3 },
  { to: '/investments/subscriptions', label: t('الاكتتابات'), short: t('الاكتتابات'), icon: Ticket },
  { to: '/investments/rewards', label: t('المهام والنقاط'), short: t('النقاط'), icon: Sparkles },
] as const;

/** The stock section's pages: portfolios (and each portfolio), savings clouds, goals, the realized profit / loss report, corporate actions, subscriptions and tasks / points (short labels on phones). */
export function InvestmentSectionNav() {
  const path = useLocation().pathname;
  const current = SECTIONS.slice(1).find((s) => path.startsWith(s.to))?.to ?? '/investments';
  return (
    <nav aria-label={t('أقسام البورصة')} className="max-w-full overflow-x-auto">
      <ul className={cn(segmented, 'w-max')}>
        {SECTIONS.map(({ to, label, short, icon: Icon }) => (
          <li key={to}>
            <Link to={to} aria-current={current === to ? 'page' : undefined} aria-label={label} className={cn(segment(current === to), 'flex items-center gap-1.5 whitespace-nowrap px-2.5 py-1.5 text-sm sm:px-3')}>
              <Icon className="size-4 shrink-0" aria-hidden />
              <span className="sm:hidden">{short}</span>
              <span className="hidden sm:inline">{label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
