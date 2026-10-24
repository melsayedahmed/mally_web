import { AlertCircle, Inbox, Loader2, RotateCcw } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { Button } from './Button';
import { t } from '@pfm/shared';

export function Spinner({ label = t('جارٍ التحميل…') }: { label?: string }) {
  return (
    <div role="status" data-state="loading" className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500">
      <Loader2 className="size-5 animate-spin text-brand-500" aria-hidden />
      {label}
    </div>
  );
}

/** Placeholder block with a soft shimmer; size it like the content it replaces so nothing jumps. */
export function Skeleton({ className }: { className?: string }) {
  return <div data-state="loading" className={cn('skeleton rounded-lg bg-slate-200/70 dark:bg-slate-800/80', className)} aria-hidden />;
}

/** Card-shaped skeleton grid used while a page's first data loads. */
export function SkeletonCards({ count = 4, className, cardClassName = 'h-[104px]' }: { count?: number; className?: string; cardClassName?: string }) {
  return (
    <div className={cn('grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4', className)} aria-busy aria-label={t('جارٍ التحميل')}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className={cn('rounded-2xl border border-slate-200/80 bg-white p-5 dark:border-slate-800 dark:bg-slate-900', cardClassName)}>
          <Skeleton className="h-3.5 w-24" />
          <Skeleton className="mt-4 h-7 w-36" />
        </div>
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  icon,
  action,
  compact = false,
}: {
  title: string;
  description?: string;
  icon?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={cn('flex animate-fade-in flex-col items-center justify-center px-6 text-center', compact ? 'py-8' : 'py-12')}>
      <div className="relative mb-4">
        <div className="absolute inset-0 -m-2 rounded-2xl bg-slate-100/80 blur-md dark:bg-slate-800/40" aria-hidden />
        <div className="relative grid size-12 place-items-center rounded-xl border border-slate-200 bg-white text-slate-400 shadow-xs dark:border-slate-700/80 dark:bg-slate-800/60 dark:text-slate-400 [&_svg]:size-6">
          {icon ?? <Inbox />}
        </div>
      </div>
      <h3 className="text-[15px] font-bold text-slate-800 dark:text-slate-100">{title}</h3>
      {description && <p className="mt-1 max-w-sm text-sm leading-6 text-slate-500">{description}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" data-state="error" className="flex flex-col items-center justify-center px-6 py-12 text-center">
      <div className="mb-4 grid size-12 place-items-center rounded-xl border border-rose-200 bg-rose-50 text-rose-500 dark:border-rose-500/20 dark:bg-rose-500/10">
        <AlertCircle className="size-6" />
      </div>
      <h3 className="text-[15px] font-bold text-slate-800 dark:text-slate-100">{t('تعذر تحميل البيانات')}</h3>
      <p className="mt-1 max-w-sm text-sm leading-6 text-slate-500">{message}</p>
      {onRetry && (
        <Button variant="secondary" className="mt-5" icon={<RotateCcw className="size-4" />} onClick={onRetry}>
          {t('إعادة المحاولة')}
        </Button>
      )}
    </div>
  );
}
