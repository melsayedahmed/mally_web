/**
 * A chart of money in privacy mode: drawn blurred (its shape stays a soft
 * impression, its axes, labels and figures unreadable), inert — no tooltip,
 * hover or focus can show a value — and hidden from assistive technology,
 * which hears only that the chart is hidden. Same size: no layout shift.
 * Its amounts render masked underneath too (the formatters), so nothing of
 * them is in the page text. Visual privacy only, not a security boundary.
 */
import { EyeOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { t } from '@pfm/shared';

export function PrivacyBlur({ active, children, className }: { active: boolean; children: ReactNode; className?: string }) {
  if (!active) return <>{children}</>;
  return (
    <div role="img" aria-label={t('الرسم مخفي لأن المبالغ مخفية')} className={cn('relative', className)}>
      <div aria-hidden inert className="pointer-events-none select-none blur-[6px]">
        {children}
      </div>
      <span aria-hidden className="absolute inset-0 m-auto flex h-fit w-fit items-center gap-1.5 rounded-full bg-white/80 px-3 py-1 text-xs font-medium text-slate-600 shadow-xs dark:bg-slate-900/80 dark:text-slate-300">
        <EyeOff className="size-3.5" />{' '}{t('المبالغ مخفية')}
      </span>
    </div>
  );
}
