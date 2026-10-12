import { Goal, Layers, Receipt } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { segment, segmented } from '../../components/ui/Filters';
import { cn } from '../../lib/cn';

const SECTIONS = [
  { to: '/investments', label: 'المحافظ', icon: Layers },
  { to: '/investments/goals', label: 'الأهداف', icon: Goal },
  { to: '/investments/realized', label: 'الأرباح المحققة', icon: Receipt },
] as const;

/** The stock section's pages: portfolios (and each portfolio), goals, and the realized profit / loss report. */
export function InvestmentSectionNav() {
  const path = useLocation().pathname;
  const current = path.startsWith('/investments/goals') ? '/investments/goals' : path.startsWith('/investments/realized') ? '/investments/realized' : '/investments';
  return (
    <nav aria-label="أقسام البورصة" className="max-w-full overflow-x-auto">
      <ul className={cn(segmented, 'w-max')}>
        {SECTIONS.map(({ to, label, icon: Icon }) => (
          <li key={to}>
            <Link to={to} aria-current={current === to ? 'page' : undefined} className={cn(segment(current === to), 'flex items-center gap-1.5 whitespace-nowrap px-3 py-1.5 text-sm')}>
              <Icon className="size-4 shrink-0" aria-hidden /> {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
