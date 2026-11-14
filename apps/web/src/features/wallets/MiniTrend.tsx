/**
 * The mini trend on a wallet card: the wallet's end-of-day balance over the
 * last 30 days (GET /api/wallets/trends, one request for every card), as a
 * small line with a light fill, the change in percent and the period.
 * Rising is green with an up arrow and a "+", falling red with a down arrow
 * and a "−", unchanged neutral with a dash: never colour alone. Decorative
 * (no axes, tooltip or animation); screen readers hear one sentence. The row
 * keeps the same height in every state, so cards don't jump. In privacy mode
 * the line is blurred and the percentage masked.
 */
import { type WalletTrend, formatPercent, t } from '@pfm/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import { Skeleton } from '../../components/ui/States';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate } from '../../lib/format';
import { MASK, usePrivacy } from '../../lib/privacy';

/** Under ['wallets', …]: every save that refreshes the wallets refreshes the trends too. */
export const useWalletTrends = () => useQuery({ queryKey: ['wallets', 'trends'], queryFn: () => api.get<WalletTrend[]>('/wallets/trends'), staleTime: 60_000 });

const W = 100;
const H = 28;
const PAD = 2;

/** The line and its filled area for a series, scaled to its own range (a flat series sits in the middle). */
export function sparklinePaths(values: readonly number[]): { line: string; area: string } | null {
  if (values.length < 2 || values.some((v) => !Number.isFinite(v))) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const x = (i: number) => (i / (values.length - 1)) * W;
  const y = (v: number) => (span === 0 ? H / 2 : PAD + (1 - (v - min) / span) * (H - 2 * PAD));
  const pts = values.map((v, i) => `${x(i).toFixed(2)},${y(v).toFixed(2)}`);
  const line = `M${pts.join(' L')}`;
  return { line, area: `${line} L${W},${H} L0,${H} Z` };
}

/** "+6.25%", "−6.25%", "0.00%"; a change too small to show at two decimals is "<0.01%"; null without a meaningful percentage. */
export function trendPercentText(trend: Pick<WalletTrend, 'percent' | 'direction'>): string | null {
  if (trend.percent === null || trend.direction === null) return null;
  if (trend.direction === 'flat') return formatPercent('0.00', { keepDecimals: true });
  const size = trend.percent.replace(/^-/, '');
  const shown = Number(size) === 0 ? '<0.01%' : formatPercent(size, { keepDecimals: true });
  return `${trend.direction === 'up' ? '+' : '−'}${shown}`;
}

/** What the trend says, for screen readers (no amounts). */
export function trendSentence(trend: WalletTrend | undefined, hidden: boolean): string {
  if (!trend || trend.coverage === 'unavailable' || trend.direction === null) return t('لا يتوفر سجل كافٍ لعرض اتجاه الرصيد.');
  if (hidden) return t('اتجاه الرصيد مخفي لأن المبالغ مخفية.');
  const period = trend.coverage === 'partial' ? t('منذ فتحها في {0}', [formatShortDate(trend.points[0]!.date)]) : t('في آخر {0} يومًا', [trend.days]);
  const pct = trendPercentText(trend);
  if (trend.direction === 'flat') return t('الرصيد بلا تغيير {0}.', [period]);
  if (trend.direction === 'up') return pct ? t('ارتفع الرصيد بنسبة {0} {1}.', [pct, period]) : t('ارتفع الرصيد {0}.', [period]);
  return pct ? t('انخفض الرصيد بنسبة {0} {1}.', [pct, period]) : t('انخفض الرصيد {0}.', [period]);
}

const TONE = {
  up: 'text-emerald-600 dark:text-emerald-400',
  down: 'text-rose-600 dark:text-rose-400',
  flat: 'text-slate-400 dark:text-slate-500',
} as const;
const ICON = { up: ArrowUpRight, down: ArrowDownRight, flat: Minus } as const;

/** `wide`: the line fills the space beside the figure (the phone's «اتجاه الرصيد» card); otherwise the card's small sparkline. */
export function MiniTrend({ trend, loading, wide = false }: { trend: WalletTrend | undefined; loading: boolean; wide?: boolean }) {
  const hidden = usePrivacy();
  const row = wide ? 'flex h-12 items-center gap-3' : 'mt-2 flex h-7 items-center gap-2';
  if (loading) {
    return (
      <span className={row} aria-hidden>
        <Skeleton className={wide ? 'h-10 flex-1' : 'h-6 w-24'} />
        <Skeleton className="ms-auto h-3 w-20" />
      </span>
    );
  }
  const paths = trend && trend.coverage !== 'unavailable' ? sparklinePaths(trend.points.map((p) => Number(p.balance))) : null;
  if (!trend || !paths || trend.direction === null) {
    return (
      <span className={cn(row, 'text-[11px] text-slate-400 dark:text-slate-500')} data-trend="unavailable">
        <Minus className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">{t('لا يتوفر سجل كافٍ للاتجاه')}</span>
      </span>
    );
  }
  const Icon = ICON[trend.direction];
  const pct = trendPercentText(trend);
  const period = trend.coverage === 'partial' ? t('منذ {0}', [formatShortDate(trend.points[0]!.date)]) : t('آخر {0} يومًا', [trend.days]);
  return (
    <span className={row} data-trend={trend.direction}>
      <span className="sr-only">{trendSentence(trend, hidden)}</span>
      {/* Time runs left to right, as in every chart of the app. */}
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={cn(wide ? 'h-12 min-w-0 flex-1 overflow-visible' : 'h-7 w-24 shrink-0 overflow-visible', TONE[trend.direction], hidden && 'blur-[3px]')} aria-hidden focusable="false">
        <path d={paths.area} fill="currentColor" fillOpacity={0.1} stroke="none" />
        <path d={paths.line} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <span className="ms-auto flex min-w-0 flex-col items-end leading-tight" aria-hidden>
        <span className={cn('flex items-center gap-0.5 text-xs font-semibold tabular-nums', TONE[trend.direction])}>
          <Icon className="size-3.5 shrink-0" />
          {/* Unchanged without a percentage (a zero balance throughout) says so in words, not with a dash. */}
          <span dir="ltr">{hidden ? MASK : (pct ?? (trend.direction === 'flat' ? t('بدون تغيير') : '—'))}</span>
        </span>
        <span className="truncate text-[10px] text-slate-400 dark:text-slate-500">{period}</span>
      </span>
    </span>
  );
}
