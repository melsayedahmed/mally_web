/** Shared visual pieces of the financial journey: icons, progress, league and rarity marks. */
import { formatCount } from '@pfm/shared';
import { type League, type LevelInfo, RARITY_LABELS, type Rarity } from '@pfm/shared';
import {
  Banknote,
  Brain,
  ClipboardCheck,
  Coins,
  Compass,
  Crown,
  Flame,
  Gem,
  Landmark,
  LayoutGrid,
  type LucideIcon,
  PiggyBank,
  ScrollText,
  Shield,
  Sprout,
  Target,
  TrendingUp,
  Trophy,
} from 'lucide-react';
import { cn } from '../../lib/cn';
import { t } from '@pfm/shared';

export const ICONS: Record<string, LucideIcon> = {
  sprout: Sprout,
  banknote: Banknote,
  layout: LayoutGrid,
  target: Target,
  brain: Brain,
  trending: TrendingUp,
  gem: Gem,
  landmark: Landmark,
  crown: Crown,
  coins: Coins,
  scroll: ScrollText,
  flame: Flame,
  trophy: Trophy,
  piggy: PiggyBank,
  shield: Shield,
  clipboard: ClipboardCheck,
  compass: Compass,
};
export const iconOf = (key: string): LucideIcon => ICONS[key] ?? Trophy;

/** XP and other counters, grouped in the interface language. */
export const n = (v: number) => formatCount(v);

/** Slim progress bar (brand gradient); `value` 0–100. */
export function Progress({ value, className, tone = 'brand', label }: { value: number; className?: string; tone?: 'brand' | 'amber' | 'muted'; label?: string }) {
  const fill = {
    brand: 'bg-gradient-to-l from-brand-500 to-brand-600 dark:from-brand-400 dark:to-brand-500',
    amber: 'bg-gradient-to-l from-amber-400 to-amber-500',
    muted: 'bg-slate-300 dark:bg-slate-600',
  }[tone];
  const v = Math.max(0, Math.min(100, value));
  return (
    <div
      className={cn('h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800', className)}
      role="progressbar"
      aria-valuenow={Math.round(v)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
    >
      <div className={cn('h-full rounded-full transition-[width] duration-700 ease-out', fill)} style={{ width: `${v}%` }} />
    </div>
  );
}

/** Level emblem: number in a ring that fills with progress to the next level. */
export function LevelRing({ info, size = 64 }: { info: LevelInfo; size?: number }) {
  const r = size / 2 - 4;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth="4" className="stroke-slate-100 dark:stroke-slate-800" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - info.progressPercent / 100)}
          className="stroke-brand-500 transition-[stroke-dashoffset] duration-700 dark:stroke-brand-400"
        />
      </svg>
      <div className="absolute inset-0 grid place-items-center">
        <div className="text-center leading-none">
          <span className="block text-[10px] font-semibold text-slate-500">{t('مستوى')}</span>
          <span className="block text-xl font-extrabold tabular-nums text-slate-900 dark:text-white">{info.level}</span>
        </div>
      </div>
    </div>
  );
}

export const LEAGUE_STYLE: Record<League, string> = {
  bronze: 'bg-orange-100 text-orange-800 ring-orange-200 dark:bg-orange-500/10 dark:text-orange-300 dark:ring-orange-500/20',
  silver: 'bg-slate-100 text-slate-700 ring-slate-300 dark:bg-slate-700/40 dark:text-slate-200 dark:ring-slate-600',
  gold: 'bg-amber-100 text-amber-800 ring-amber-300 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/30',
  diamond: 'bg-cyan-100 text-cyan-800 ring-cyan-300 dark:bg-cyan-500/10 dark:text-cyan-300 dark:ring-cyan-500/30',
};

export function LeagueBadge({ league, label }: { league: League; label: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold ring-1 ring-inset', LEAGUE_STYLE[league])}>
      <Shield className="size-3.5" aria-hidden />
      {label}
    </span>
  );
}

export const RARITY_STYLE: Record<Rarity, { ring: string; chip: string; icon: string }> = {
  common: { ring: 'ring-slate-200 dark:ring-slate-700', chip: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300', icon: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300' },
  uncommon: { ring: 'ring-emerald-200 dark:ring-emerald-500/30', chip: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300', icon: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-emerald-300' },
  rare: { ring: 'ring-sky-200 dark:ring-sky-500/30', chip: 'bg-sky-50 text-sky-700 dark:bg-sky-500/10 dark:text-sky-300', icon: 'bg-sky-50 text-sky-600 dark:bg-sky-500/10 dark:text-sky-300' },
  epic: { ring: 'ring-violet-200 dark:ring-violet-500/30', chip: 'bg-violet-50 text-violet-700 dark:bg-violet-500/10 dark:text-violet-300', icon: 'bg-violet-50 text-violet-600 dark:bg-violet-500/10 dark:text-violet-300' },
  legendary: {
    ring: 'ring-amber-300 dark:ring-amber-500/40',
    chip: 'bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300',
    icon: 'bg-gradient-to-br from-amber-100 to-amber-50 text-amber-700 dark:from-amber-500/20 dark:to-amber-500/5 dark:text-amber-300',
  },
};

export function RarityChip({ rarity }: { rarity: Rarity }) {
  return <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-bold', RARITY_STYLE[rarity].chip)}>{RARITY_LABELS[rarity]}</span>;
}

export function StreakPill({ days, active }: { days: number; active: boolean }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold tabular-nums ring-1 ring-inset',
        days > 0 ? 'bg-orange-50 text-orange-700 ring-orange-200 dark:bg-orange-500/10 dark:text-orange-300 dark:ring-orange-500/20' : 'bg-slate-100 text-slate-500 ring-slate-200 dark:bg-slate-800 dark:ring-slate-700',
      )}
      title={active ? t('سجّلت نشاطاً اليوم') : t('سجّل نشاطاً مالياً اليوم لتستمر السلسلة')}
    >
      <Flame className={cn('size-3.5', days > 0 && 'fill-orange-400/40')} aria-hidden />
      {days > 0 ? `${n(days)} ${days === 1 ? t('يوم') : days <= 10 ? t('أيام') : t('يوماً')}` : t('لا سلسلة بعد')}
    </span>
  );
}
