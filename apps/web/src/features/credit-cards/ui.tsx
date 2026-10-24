/** Shared pieces of the credit card screens. */
import { CARD_NETWORK_LABELS, type CardNetwork, type CardObligationStatus, type CreditCardSummary, cardLook, cardNumberText } from '@pfm/shared';
import type { CSSProperties } from 'react';
import { CalendarRange, CreditCard } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import type { BadgeTone } from '../../components/ui/Card';
import { segment, segmented } from '../../components/ui/Filters';
import { cn } from '../../lib/cn';
import { t } from '@pfm/shared';

export const DUE_STATUS: Record<CardObligationStatus, { label: string; tone: BadgeTone }> = {
  paid: { label: t('مدفوع'), tone: 'success' },
  partial: { label: t('مدفوع جزئياً'), tone: 'warning' },
  overdue: { label: t('متأخر'), tone: 'danger' },
  due_today: { label: t('مستحق اليوم'), tone: 'brand' },
  upcoming: { label: t('قادم'), tone: 'neutral' },
};

export const CARD_STATUS: Record<CreditCardSummary['figures']['status'], { label: string; tone: BadgeTone }> = {
  clear: { label: t('لا مستحقات'), tone: 'success' },
  upcoming: { label: t('مستحقات قادمة'), tone: 'neutral' },
  due_soon: { label: t('سداد قريب'), tone: 'warning' },
  due_today: { label: t('مستحق اليوم'), tone: 'brand' },
  overdue: { label: t('سداد متأخر'), tone: 'danger' },
};

export const daysText = (n: number) =>
  n === 0 ? t('اليوم') : n === 1 ? t('غداً') : n === -1 ? t('منذ يوم') : n < 0 ? t('متأخر {0} {1}', [-n, -n <= 10 ? t('أيام') : t('يوماً')]) : t('بعد {0} {1}', [n, n <= 10 ? t('أيام') : t('يوماً')]);

/** Utilization bar: green → amber → rose by the card's own thresholds. */
export function UtilizationBar({ card, className }: { card: CreditCardSummary; className?: string }) {
  const pct = card.figures.utilizationPercent === null ? 0 : Number(card.figures.utilizationPercent);
  const [warn, , high] = [card.utilizationThresholds[0] ?? 70, 0, card.utilizationThresholds.at(-1) ?? 95];
  const tone = pct >= high ? 'bg-rose-500' : pct >= warn ? 'bg-amber-500' : 'bg-emerald-500';
  return (
    <div
      role="progressbar"
      aria-label={t('نسبة استخدام {0}', [card.name])}
      aria-valuenow={Math.round(Math.min(pct, 100))}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cn('h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800', className)}
    >
      <span className={cn('block h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none', tone)} style={{ width: `${Math.min(pct, 100)}%` }} />
    </div>
  );
}

/** What the face needs — a saved card, or the settings form's live values. */
export type CardFaceData = Pick<CreditCardSummary, 'name' | 'nickname' | 'issuer' | 'network' | 'lastFour' | 'color' | 'accentColor' | 'numberDisplay' | 'status'>;

/** The network as a plain wordmark in the card's ink (no brand artwork). */
function NetworkMark({ network, compact }: { network: CardNetwork | null; compact?: boolean }) {
  if (!network || network === 'other') return <CreditCard className={cn('shrink-0 opacity-90', compact ? 'size-5' : 'size-6')} aria-hidden />;
  const text = { visa: 'VISA', mastercard: 'mastercard', meeza: 'meeza', amex: 'AMEX' }[network];
  return (
    <span dir="ltr" className={cn('shrink-0 font-black leading-none tracking-tight', network === 'visa' && 'italic', compact ? 'text-sm' : 'text-base')} aria-label={CARD_NETWORK_LABELS[network]} role="img">
      {text}
    </span>
  );
}

/**
 * The card's face: its own colour (readable ink computed for it), name,
 * nickname, issuer, network and masked number. A disabled / archived card
 * keeps its colour, muted.
 */
export function CardFace({ card, compact }: { card: CardFaceData; compact?: boolean }) {
  const look = cardLook(card.color, card.accentColor);
  const number = cardNumberText(card.lastFour, card.numberDisplay);
  const style = {
    '--card-from': look.stops[0],
    '--card-via': look.stops[1] ?? look.stops[0],
    '--card-to': look.stops.at(-1),
    color: look.ink,
  } as CSSProperties;
  return (
    <div
      className={cn('card-face relative isolate overflow-hidden rounded-2xl shadow-raised', card.status !== 'active' && 'grayscale-[70%]', compact ? 'p-4' : 'p-5')}
      style={style}
      data-card-color={look.preset}
    >
      <span className="absolute -end-6 -top-10 -z-10 size-32 rounded-full bg-white/10" aria-hidden />
      <span className="absolute -bottom-12 end-16 -z-10 size-28 rounded-full bg-white/5" aria-hidden />
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-xs" style={{ color: look.inkMuted }}>
            {card.issuer || t('بطاقة ائتمان')}
          </p>
          <p className={cn('truncate font-bold leading-snug', compact ? 'text-base' : 'text-lg')}>{card.name || t('اسم البطاقة')}</p>
          {card.nickname && (
            <p className="truncate text-xs" style={{ color: look.inkMuted }}>
              {card.nickname}
            </p>
          )}
        </div>
        <NetworkMark network={card.network} compact={compact} />
      </div>
      <div className={cn('flex items-end justify-between gap-3', compact ? 'mt-3' : 'mt-5')}>
        <span className={cn('block rounded-md', compact ? 'h-6 w-8' : 'h-7 w-10')} style={{ background: look.accent }} aria-hidden />
        {number && (
          <p className="font-mono text-sm tracking-widest" style={{ color: look.inkMuted }} dir="ltr">
            {number}
          </p>
        )}
      </div>
    </div>
  );
}

const SECTIONS = [
  { to: '/credit-cards', label: t('البطاقات'), icon: CreditCard },
  { to: '/credit-cards/installments', label: t('التقسيط'), icon: CalendarRange },
] as const;

/** The credit-card section's pages: the cards (and each card) and installment plans. */
export function CardsSectionNav() {
  const path = useLocation().pathname;
  const current = path.startsWith('/credit-cards/installments') ? '/credit-cards/installments' : '/credit-cards';
  return (
    <nav aria-label={t('أقسام البطاقات')} className="max-w-full overflow-x-auto">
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
