import { BUDGET_STATUS_LABELS, type BudgetStatus } from '@pfm/shared';
import { Badge } from '../../components/ui/Card';

const TONES: Record<BudgetStatus, 'success' | 'warning' | 'danger' | 'neutral'> = {
  normal: 'success',
  near_limit: 'warning',
  over_budget: 'danger',
  unbudgeted: 'neutral',
};

/** One badge for budget status everywhere (budget page, dashboard, expenses). */
export function BudgetStatusBadge({ status }: { status: BudgetStatus }) {
  return <Badge tone={TONES[status]}>{BUDGET_STATUS_LABELS[status]}</Badge>;
}

/** Usage bar: fills to the usage (capped visually at 100%) in the status colour. */
export function UsageBar({ usagePercent, status }: { usagePercent: string | null; status: BudgetStatus }) {
  const color = status === 'over_budget' ? 'bg-rose-500' : status === 'near_limit' ? 'bg-amber-500' : 'bg-emerald-500';
  const width = usagePercent === null ? (status === 'over_budget' ? '100' : '0') : usagePercent;
  return (
    <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
      <div className={`h-full max-w-full rounded-full ${color}`} style={{ width: `${width}%` }} />
    </div>
  );
}
