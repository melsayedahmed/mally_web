/** Shared pieces of the credit card screens. */
import { type CardObligationStatus, type CreditCardSummary, maskedCard } from '@pfm/shared';
import { CalendarRange, CreditCard } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import type { BadgeTone } from '../../components/ui/Card';
import { segment, segmented } from '../../components/ui/Filters';
import { cn } from '../../lib/cn';

export const DUE_STATUS: Record<CardObligationStatus, { label: string; tone: BadgeTone }> = {
  paid: { label: 'مدفوع', tone: 'success' },
  partial: { label: 'مدفوع جزئياً', tone: 'warning' },
  overdue: { label: 'متأخر', tone: 'danger' },
  due_today: { label: 'مستحق اليوم', tone: 'brand' },
  upcoming: { label: 'قادم', tone: 'neutral' },
};

export const CARD_STATUS: Record<CreditCardSummary['figures']['status'], { label: string; tone: BadgeTone }> = {
  clear: { label: 'لا مستحقات', tone: 'success' },
  upcoming: { label: 'مستحقات قادمة', tone: 'neutral' },
  due_soon: { label: 'سداد قريب', tone: 'warning' },
  due_today: { label: 'مستحق اليوم', tone: 'brand' },
  overdue: { label: 'سداد متأخر', tone: 'danger' },
};

export const daysText = (n: number) =>
  n === 0 ? 'اليوم' : n === 1 ? 'غداً' : n === -1 ? 'منذ يوم' : n < 0 ? `متأخر ${-n} ${-n <= 10 ? 'أيام' : 'يوماً'}` : `بعد ${n} ${n <= 10 ? 'أيام' : 'يوماً'}`;

/** Utilization bar: green → amber → rose by the card's own thresholds. */
export function UtilizationBar({ card, className }: { card: CreditCardSummary; className?: string }) {
  const pct = card.figures.utilizationPercent === null ? 0 : Number(card.figures.utilizationPercent);
  const [warn, , high] = [card.utilizationThresholds[0] ?? 70, 0, card.utilizationThresholds.at(-1) ?? 95];
  const tone = pct >= high ? 'bg-rose-500' : pct >= warn ? 'bg-amber-500' : 'bg-emerald-500';
  return (
    <div
      role="progressbar"
      aria-label={`نسبة استخدام ${card.name}`}
      aria-valuenow={Math.round(Math.min(pct, 100))}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cn('h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800', className)}
    >
      <span className={cn('block h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none', tone)} style={{ width: `${Math.min(pct, 100)}%` }} />
    </div>
  );
}

/** The card's face: name, issuer, last four digits. */
export function CardFace({ card, compact }: { card: CreditCardSummary; compact?: boolean }) {
  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-2xl bg-gradient-to-br text-white shadow-raised',
        card.status === 'archived' ? 'from-slate-500 to-slate-700' : card.status === 'disabled' ? 'from-slate-600 to-slate-800' : 'from-violet-600 via-indigo-600 to-slate-800',
        compact ? 'p-4' : 'p-5',
      )}
    >
      <span className="absolute -left-6 -top-10 size-32 rounded-full bg-white/10" aria-hidden />
      <span className="absolute -bottom-12 left-16 size-28 rounded-full bg-white/5" aria-hidden />
      <div className="relative flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-xs text-white/70">{card.issuer ?? 'بطاقة ائتمان'}</p>
          <p className={cn('truncate font-bold', compact ? 'text-base' : 'text-lg')}>{card.name}</p>
        </div>
        <CreditCard className="size-6 shrink-0 text-white/80" aria-hidden />
      </div>
      <p className="relative mt-4 font-mono text-sm tracking-widest text-white/80" dir="ltr">
        {maskedCard(card.lastFour) ?? '•••• ••••'}
      </p>
    </div>
  );
}

const SECTIONS = [
  { to: '/credit-cards', label: 'البطاقات', icon: CreditCard },
  { to: '/credit-cards/installments', label: 'التقسيط', icon: CalendarRange },
] as const;

/** The credit-card section's pages: the cards (and each card) and installment plans. */
export function CardsSectionNav() {
  const path = useLocation().pathname;
  const current = path.startsWith('/credit-cards/installments') ? '/credit-cards/installments' : '/credit-cards';
  return (
    <nav aria-label="أقسام البطاقات" className="max-w-full overflow-x-auto">
      <ul className={cn(segmented, 'w-max')}>
        {SECTIONS.map(({ to, label, icon: Icon }) => (
          <li key={to}>
            <Link to={to} aria-current={current === to ? 'page' : undefined} className={cn(segment(current === to), 'flex items-center gap-1.5 whitespace-nowrap px-3 py-1.5 text-sm')}>
              <Icon className="size-4 shrink-0" aria-hidden />
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
