import { Cloud, Goal, Layers, Layers3, Receipt, Sparkles, Ticket } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { segment, segmented } from '../../components/ui/Filters';
import { cn } from '../../lib/cn';

const SECTIONS = [
  { to: '/investments', label: 'المحافظ', short: 'المحافظ', icon: Layers },
  { to: '/investments/clouds', label: 'سحابات الادخار', short: 'السحابات', icon: Cloud },
  { to: '/investments/goals', label: 'الأهداف', short: 'الأهداف', icon: Goal },
  { to: '/investments/realized', label: 'الأرباح المحققة', short: 'الأرباح', icon: Receipt },
  { to: '/investments/actions', label: 'الإجراءات المؤسسية', short: 'الإجراءات', icon: Layers3 },
  { to: '/investments/subscriptions', label: 'الاكتتابات', short: 'الاكتتابات', icon: Ticket },
  { to: '/investments/rewards', label: 'المهام والنقاط', short: 'النقاط', icon: Sparkles },
] as const;

/** The stock section's pages: portfolios (and each portfolio), savings clouds, goals, the realized profit / loss report, corporate actions, subscriptions and tasks / points (short labels on phones). */
export function InvestmentSectionNav() {
  const path = useLocation().pathname;
  const current = SECTIONS.slice(1).find((s) => path.startsWith(s.to))?.to ?? '/investments';
  return (
    <nav aria-label="أقسام البورصة" className="max-w-full overflow-x-auto">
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
