import { formatNumber } from '@pfm/shared';
import { type MoneyInput, Money } from '@pfm/shared';
import { currencyText, useMoneyCurrency } from '../../lib/currency';
import { formatMoney } from '../../lib/money';
import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { decoyFigure, usePrivacy } from '../../lib/privacy';
import { t as tl } from '@pfm/shared';
import { isRtl } from '../../lib/locale';

/** Surface for every panel. `interactive` adds the hover lift used by linked cards. */
export function Card({ className, interactive, ...rest }: HTMLAttributes<HTMLDivElement> & { interactive?: boolean }) {
  return (
    <div
      className={cn(
        // min-w-0: as a grid/flex item a card may shrink below its content's width, so wide tables scroll inside it instead of widening the page on phones.
        'min-w-0 rounded-2xl border border-slate-200/80 bg-white shadow-card dark:border-slate-800 dark:bg-slate-900',
        interactive &&
          'transition-[border-color,box-shadow,transform] duration-200 hover:-translate-y-px hover:border-slate-300 hover:shadow-raised dark:hover:border-slate-700',
        className,
      )}
      {...rest}
    />
  );
}

export function CardHeader({
  title,
  subtitle,
  actions,
  icon,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-slate-100 px-5 py-3.5 dark:border-slate-800/80">
      <div className="flex min-w-0 items-center gap-2.5">
        {icon && <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">{icon}</span>}
        <div className="min-w-0">
          <h2 className="text-[15px] font-bold leading-6 text-slate-900 dark:text-white">{title}</h2>
          {subtitle && <p className="text-xs leading-5 text-slate-500">{subtitle}</p>}
        </div>
      </div>
      {actions}
    </div>
  );
}

/** Section title above a group of cards (dashboard / report pages). */
export function SectionTitle({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div>
        <h2 className="text-base font-bold text-slate-900 dark:text-white">{title}</h2>
        {subtitle && <p className="text-xs text-slate-500">{subtitle}</p>}
      </div>
      {actions}
    </div>
  );
}

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'brand' | 'yellow' | 'orange';
const badgeTones: Record<BadgeTone, { box: string; dot: string }> = {
  neutral: { box: 'bg-slate-100 text-slate-600 ring-slate-200/70 dark:bg-slate-800/70 dark:text-slate-300 dark:ring-slate-700/60', dot: 'bg-slate-400' },
  success: { box: 'bg-emerald-50 text-emerald-700 ring-emerald-200/70 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-500/20', dot: 'bg-emerald-500' },
  warning: { box: 'bg-amber-50 text-amber-700 ring-amber-200/70 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/20', dot: 'bg-amber-500' },
  danger: { box: 'bg-rose-50 text-rose-700 ring-rose-200/70 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-500/20', dot: 'bg-rose-500' },
  info: { box: 'bg-sky-50 text-sky-700 ring-sky-200/70 dark:bg-sky-500/10 dark:text-sky-300 dark:ring-sky-500/20', dot: 'bg-sky-500' },
  brand: { box: 'bg-brand-50 text-brand-700 ring-brand-200/70 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20', dot: 'bg-brand-500' },
  yellow: { box: 'bg-yellow-50 text-yellow-800 ring-yellow-300/70 dark:bg-yellow-400/10 dark:text-yellow-300 dark:ring-yellow-400/25', dot: 'bg-yellow-400' },
  orange: { box: 'bg-orange-50 text-orange-700 ring-orange-200/70 dark:bg-orange-500/15 dark:text-orange-300 dark:ring-orange-500/30', dot: 'bg-orange-500' },
};

/**
 * Status / financial badge. Semantic colours are used consistently:
 * success = settled / active, warning = near a limit or due soon,
 * danger = over budget / overdue / owed, info = neutral information.
 * The dot keeps the state readable without relying on colour alone (text + shape).
 */
export function Badge({ tone = 'neutral', children, dot = true }: { tone?: BadgeTone; children: ReactNode; dot?: boolean }) {
  const t = badgeTones[tone];
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset', t.box)}>
      {dot && <span className={cn('size-1.5 rounded-full', t.dot)} aria-hidden />}
      {children}
    </span>
  );
}

/**
 * Money display. Formatting is exact — the decimal string is never converted
 * to a float. The figure carries the weight; the currency is a quieter suffix.
 * In privacy mode the figure is blurred — a stand-in of the same shape, so
 * the real figure, its sign and its gain / loss colour are not in the page —
 * and read as «مبلغ مخفي»; the currency label stays sharp.
 * `currency`: the amount's own (a row of a wallet in another currency);
 * default: the screen's (MoneyCurrency), else the account's.
 */
export function MoneyText({
  value,
  className,
  signed = false,
  colored = false,
  currency,
}: {
  value: MoneyInput;
  className?: string;
  signed?: boolean;
  colored?: boolean;
  currency?: string | null;
}) {
  const hidden = usePrivacy();
  const screen = useMoneyCurrency();
  const label = currencyText(currency ?? screen);
  const m = Money.of(value);
  if (hidden) return <HiddenAmount shape={formatShape(m.abs())} className={className} label={label} />;
  const figure = formatMoney(m.abs(), { withCurrency: false });
  const sign = m.isNegative() ? '−' : signed && m.isPositive() ? '+' : '';
  return (
    <span
      dir={isRtl() ? 'rtl' : 'ltr'}
      className={cn(
        'inline-flex items-baseline gap-1 whitespace-nowrap',
        !isRtl() && 'flex-row-reverse justify-end',
        colored && m.isNegative() && 'text-rose-600 dark:text-rose-400',
        colored && m.isPositive() && 'text-emerald-600 dark:text-emerald-400',
        className,
      )}
    >
      <span className="num">
        {sign}
        {figure}
      </span>
      <span className="text-[0.72em] font-medium opacity-60">{label}</span>
    </span>
  );
}

const exactFigure = (value: string) => formatNumber(value, { minimumFractionDigits: 2, maximumFractionDigits: 8 });

/**
 * An exact engine amount that may carry more than 2 decimals (e.g. a
 * certificate's return per payout, e.g. 159.375). Shown exactly as computed — the
 * decimal string is formatted, never converted to a float or rounded.
 */
export function ExactAmountText({ value, className, currency }: { value: string; className?: string; currency?: string | null }) {
  const hidden = usePrivacy();
  const screen = useMoneyCurrency();
  const label = currencyText(currency ?? screen);
  if (hidden) return <HiddenAmount shape={exactFigure(value)} className={className} label={label} />;
  return (
    <span dir={isRtl() ? 'rtl' : 'ltr'} className={cn('inline-flex items-baseline gap-1 whitespace-nowrap', !isRtl() && 'flex-row-reverse justify-end', className)}>
      <span className="num">{exactFigure(value)}</span>
      <span className="text-[0.72em] font-medium opacity-60">{label}</span>
    </span>
  );
}

/** The figure as it would be formatted (its shape only: never rendered as is while hidden). */
const formatShape = (m: Money) => formatNumber(m.toString(), { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * A hidden amount: a blurred stand-in with the shape of the figure (every
 * digit a 0: same width and alignment), the currency label sharp. Nothing of
 * the value in the text, the selection or the accessibility tree.
 */
export function HiddenAmount({ shape, className, label }: { shape: string; className?: string | undefined; label?: string }) {
  const screen = currencyText(useMoneyCurrency());
  return (
    <span dir={isRtl() ? 'rtl' : 'ltr'} className={cn('inline-flex items-baseline gap-1 whitespace-nowrap', !isRtl() && 'flex-row-reverse justify-end', className)}>
      <span className="num privacy-blur" aria-hidden>
        {decoyFigure(shape)}
      </span>
      <span className="sr-only">{tl('مبلغ مخفي')}</span>
      <span className="text-[0.72em] font-medium opacity-60" aria-hidden>
        {label ?? screen}
      </span>
    </span>
  );
}
