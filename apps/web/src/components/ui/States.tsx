import { AlertCircle, Inbox, Loader2, RotateCcw } from 'lucide-react';
import { type ReactNode, createContext, useContext } from 'react';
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

/*
 * Skeletons. Each one is shaped like the content it stands in for (cards,
 * tables, lists, charts, details, forms) so nothing jumps when the data
 * arrives. The pieces are hidden from screen readers; the outermost skeleton
 * is a single polite "loading" status (nested skeletons don't announce
 * again). The shimmer and the short delay before a skeleton appears (so a
 * fast response never flashes one) live in the `.skeleton` CSS class, which
 * also honours reduced motion. Logical spacing keeps them right in RTL and LTR.
 */

const InLoadingRegion = createContext(false);

/** The live "loading" status around a skeleton layout; inside another one it is a plain wrapper. */
export function LoadingRegion({ className, label, children }: { className?: string; label?: string; children: ReactNode }) {
  const nested = useContext(InLoadingRegion);
  if (nested) return <div className={className}>{children}</div>;
  return (
    <div role="status" aria-busy="true" aria-live="polite" data-state="loading" className={className}>
      <span className="sr-only">{label ?? t('جارٍ التحميل…')}</span>
      <InLoadingRegion.Provider value>{children}</InLoadingRegion.Provider>
    </div>
  );
}

/** Placeholder block with a soft shimmer; size it like the content it replaces so nothing jumps. */
export function Skeleton({ className, shape = 'block' }: { className?: string; shape?: 'block' | 'circle' | 'pill' }) {
  return (
    <div
      data-state="loading"
      className={cn('skeleton shrink-0 bg-slate-200/70 dark:bg-slate-800/80', shape === 'circle' ? 'rounded-full' : shape === 'pill' ? 'rounded-full' : 'rounded-lg', className)}
      aria-hidden
    />
  );
}

/** Varied line widths, so placeholder text reads as text rather than a grid of bars. */
const LINE_WIDTHS = ['w-full', 'w-11/12', 'w-4/5', 'w-5/6', 'w-3/4'];

/** Lines of text; the last one is shorter, like the end of a paragraph. */
export function SkeletonText({ lines = 3, className, lineClassName = 'h-3' }: { lines?: number; className?: string; lineClassName?: string }) {
  return (
    <LoadingRegion className={cn('flex flex-col gap-2.5', className)}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className={cn(lineClassName, lines > 1 && i === lines - 1 ? 'w-2/3' : LINE_WIDTHS[i % LINE_WIDTHS.length])} />
      ))}
    </LoadingRegion>
  );
}

/** A heading, optionally with its subtitle line. */
export function SkeletonHeading({ subtitle = false, className }: { subtitle?: boolean; className?: string }) {
  return (
    <LoadingRegion className={cn('flex flex-col gap-2', className)}>
      <Skeleton className="h-4 w-40" />
      {subtitle && <Skeleton className="h-3 w-56 max-w-full" />}
    </LoadingRegion>
  );
}

const cardShell = 'min-w-0 rounded-2xl border border-slate-200/80 bg-white shadow-card dark:border-slate-800 dark:bg-slate-900';

/** A card's header bar (title, optional action), matching CardHeader. */
function SkeletonCardHeader({ action = true }: { action?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5 dark:border-slate-800/80">
      <div className="flex items-center gap-2.5">
        <Skeleton className="size-8 rounded-lg" />
        <Skeleton className="h-3.5 w-32" />
      </div>
      {action && <Skeleton shape="pill" className="h-7 w-20" />}
    </div>
  );
}

/** Statistic / metric cards: a label and a figure, optionally a detail line. Used while a page's first data loads. */
export function SkeletonCards({ count = 4, className, cardClassName = 'h-[104px]', detail = false }: { count?: number; className?: string; cardClassName?: string; detail?: boolean }) {
  return (
    <LoadingRegion className={cn('grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4', className)}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className={cn(cardShell, 'p-5', cardClassName)}>
          <Skeleton className="h-3.5 w-24" />
          <Skeleton className="mt-4 h-7 w-36 max-w-full" />
          {detail && <Skeleton className="mt-3 h-3 w-20" />}
        </div>
      ))}
    </LoadingRegion>
  );
}

/** A card with a header and a few lines of text, for panels of mixed content. */
export function SkeletonCard({ lines = 3, header = true, className }: { lines?: number; header?: boolean; className?: string }) {
  return (
    <LoadingRegion className={cn(cardShell, className)}>
      {header && <SkeletonCardHeader action={false} />}
      <SkeletonText lines={lines} className="p-5" />
    </LoadingRegion>
  );
}

/**
 * A table: header row and body rows in proportional columns (the first one
 * wider, the last one end-aligned like an amount). Columns after the third
 * are hidden on phones, as the real tables hide theirs.
 */
export function SkeletonTable({ rows = 5, columns = 4, title = true, card = true, className }: { rows?: number; columns?: number; title?: boolean; card?: boolean; className?: string }) {
  const cols = Math.max(2, columns);
  const cell = (c: number) => cn('flex min-w-0 flex-1', c === 0 && 'flex-[2]', c === cols - 1 && 'justify-end', c >= 3 && 'hidden sm:flex');
  return (
    <LoadingRegion className={cn(card && cardShell, 'overflow-hidden', className)}>
      {title && <SkeletonCardHeader />}
      <div className="flex gap-4 border-b border-slate-100 bg-slate-50/60 px-5 py-3 dark:border-slate-800/70 dark:bg-slate-800/30">
        {Array.from({ length: cols }, (_, c) => (
          <div key={c} className={cell(c)}>
            <Skeleton className="h-2.5 w-16" />
          </div>
        ))}
      </div>
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="flex items-center gap-4 border-b border-slate-100 px-5 py-3.5 last:border-b-0 dark:border-slate-800/70">
          {Array.from({ length: cols }, (_, c) => (
            <div key={c} className={cell(c)}>
              {c === 0 ? (
                <div className="flex w-full min-w-0 flex-col gap-1.5">
                  <Skeleton className={cn('h-3.5', r % 2 ? 'w-3/5' : 'w-4/5')} />
                  <Skeleton className="h-2.5 w-2/5" />
                </div>
              ) : (
                <Skeleton className={cn('h-3.5', c === cols - 1 ? 'w-20' : (r + c) % 2 ? 'w-14' : 'w-20')} />
              )}
            </div>
          ))}
        </div>
      ))}
    </LoadingRegion>
  );
}

/** List items or user rows: an avatar/icon, two lines of text and an optional trailing value. */
export function SkeletonList({ rows = 4, avatar = true, trailing = true, card = false, className }: { rows?: number; avatar?: boolean; trailing?: boolean; card?: boolean; className?: string }) {
  return (
    <LoadingRegion className={cn(card && cardShell, 'divide-y divide-slate-100 dark:divide-slate-800', className)}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 px-5 py-3">
          {avatar && <Skeleton shape="circle" className="size-9" />}
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Skeleton className={cn('h-3.5', i % 2 ? 'w-1/2' : 'w-2/3')} />
            <Skeleton className="h-2.5 w-1/3" />
          </div>
          {trailing && <Skeleton className="h-3.5 w-16" />}
        </div>
      ))}
    </LoadingRegion>
  );
}

/** A user or profile row: avatar, name and e-mail, role badge. */
export function SkeletonUserRows({ rows = 5, className }: { rows?: number; className?: string }) {
  return <SkeletonList rows={rows} className={className} />;
}

/** Bar heights for the chart placeholder (fixed, so it never re-shuffles between renders). */
const BAR_HEIGHTS = ['h-[45%]', 'h-[70%]', 'h-[55%]', 'h-[85%]', 'h-[40%]', 'h-[65%]', 'h-[75%]', 'h-[50%]', 'h-[90%]', 'h-[60%]', 'h-[35%]', 'h-[80%]'];

/**
 * A chart in its container: title, then bars, a line area or a donut with its
 * legend. `height` is the plot's height class, matching the real chart's.
 */
export function SkeletonChart({ variant = 'bars', height = 'h-56', title = true, card = true, className }: { variant?: 'bars' | 'line' | 'donut'; height?: string; title?: boolean; card?: boolean; className?: string }) {
  return (
    <LoadingRegion className={cn(card && cardShell, className)}>
      {title && <SkeletonCardHeader action={false} />}
      <div className="p-5">
        {variant === 'donut' ? (
          <div className={cn('flex items-center justify-center gap-6', height)}>
            {/* Sized by width (at most 45% of the card), so ring + legend fit a phone or a third of a laptop screen. */}
            <div className="skeleton aspect-square w-[45%] max-w-44 shrink-0 rounded-full border-[18px] border-slate-200/70 dark:border-slate-800/80" data-state="loading" aria-hidden />
            <div className="flex min-w-0 flex-col gap-3">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="flex items-center gap-2">
                  <Skeleton shape="circle" className="size-2.5" />
                  <Skeleton className={cn('h-3', i % 2 ? 'w-14' : 'w-20')} />
                </div>
              ))}
            </div>
          </div>
        ) : variant === 'line' ? (
          <div className={cn('relative flex flex-col justify-between', height)}>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-px w-full bg-slate-100 dark:bg-slate-800" aria-hidden />
            ))}
            <Skeleton className="absolute inset-x-0 bottom-0 h-1/2 rounded-b-none rounded-t-[40%] opacity-70" />
          </div>
        ) : (
          <div className={cn('flex items-end gap-2 sm:gap-3', height)}>
            {BAR_HEIGHTS.map((h, i) => (
              <Skeleton key={i} className={cn('flex-1 rounded-b-none rounded-t-md', h, i >= 6 && 'hidden sm:block')} />
            ))}
          </div>
        )}
      </div>
    </LoadingRegion>
  );
}

/** A details panel (drawers and dialogs): a summary box of label / value pairs, then lines. */
export function SkeletonDetails({ fields = 4, lines = 3, className }: { fields?: number; lines?: number; className?: string }) {
  return (
    <LoadingRegion className={cn('flex flex-col gap-5', className)}>
      <div className="grid grid-cols-2 gap-4 rounded-xl bg-slate-50 p-4 dark:bg-slate-800/50">
        {Array.from({ length: fields }, (_, i) => (
          <div key={i} className="flex flex-col gap-2">
            <Skeleton className="h-2.5 w-16" />
            <Skeleton className={cn('h-4', i % 2 ? 'w-20' : 'w-28')} />
          </div>
        ))}
      </div>
      {lines > 0 && <SkeletonText lines={lines} />}
    </LoadingRegion>
  );
}

/** A settings form: labelled inputs and toggle rows, sized like Field. */
export function SkeletonForm({ fields = 3, toggles = 0, className }: { fields?: number; toggles?: number; className?: string }) {
  return (
    <LoadingRegion className={cn('flex flex-col gap-4', className)}>
      {Array.from({ length: fields }, (_, i) => (
        <div key={`f${i}`} className="flex flex-col gap-1.5">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-10 w-full rounded-xl" />
        </div>
      ))}
      {Array.from({ length: toggles }, (_, i) => (
        <div key={`t${i}`} className="flex items-center justify-between gap-3 py-1">
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className={cn('h-3.5', i % 2 ? 'w-1/3' : 'w-2/5')} />
            <Skeleton className="h-2.5 w-3/5" />
          </div>
          <Skeleton shape="pill" className="h-6 w-11" />
        </div>
      ))}
    </LoadingRegion>
  );
}

/**
 * A page-level section: metric cards, then panels side by side, then a table,
 * each optional, in the spacing pages use. For whole-page first loads only;
 * sections that load on their own keep their own skeletons.
 */
export function SkeletonPage({ stats = 4, panels = 2, table = true, chart, className }: { stats?: number; panels?: number; table?: boolean; chart?: 'bars' | 'line' | 'donut'; className?: string }) {
  return (
    <LoadingRegion className={cn('flex flex-col gap-4', className)}>
      {stats > 0 && <SkeletonCards count={stats} />}
      {chart && <SkeletonChart variant={chart} />}
      {panels > 0 && (
        <div className={cn('grid grid-cols-1 gap-4', panels > 1 && 'lg:grid-cols-2')}>
          {Array.from({ length: panels }, (_, i) => (
            <SkeletonCard key={i} lines={4} />
          ))}
        </div>
      )}
      {table && <SkeletonTable />}
    </LoadingRegion>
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
