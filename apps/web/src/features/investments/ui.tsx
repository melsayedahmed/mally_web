/**
 * Investments: shared presentation. Prices are exact decimal strings (up to
 * 4 places) shown with their date and source — a manual price, or a provider
 * end-of-day close — and never described as live.
 */
import {
  type InvestmentPortfolioSummary,
  type InvestmentValuationMode,
  type MarketDataStatus,
  Money,
  type PerformancePoint,
  QUOTE_DATA_TYPE_LABELS,
  type ResolvedPrice,
} from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Clock, Layers, Link2, Minus, MoreHorizontal, PenLine, Plus, ShieldCheck } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import { buttonClass } from '../../components/ui/Button';
import { Badge, MoneyText } from '../../components/ui/Card';
import { menuKeyTarget } from '../../components/ui/FloatingActionMenu';
import { PrivacyBlur } from '../../components/ui/PrivateChart';
import { cn } from '../../lib/cn';
import { MASK, amountsHidden, usePrivacy } from '../../lib/privacy';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { t as tl } from '@pfm/shared';
import { appLocale } from '@pfm/shared';

const qtyFormat = new Intl.NumberFormat(appLocale(), { maximumFractionDigits: 4 });
const priceFormat = new Intl.NumberFormat(appLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 4 });

/** Shares, e.g. "1,250" or "10.5". */
export const formatQty = (q: string) => qtyFormat.format(q as Intl.StringNumericLiteral);
/** A share price without the currency (2–4 decimals). */
/** Index points (not money): never masked. */
export const formatIndexPoints = (p: string) => priceFormat.format(p as Intl.StringNumericLiteral);
/** A share / gold price (money): masked in privacy mode. */
export const formatPrice = (p: string) => (amountsHidden() ? MASK : formatIndexPoints(p));

export function PriceText({ value, className }: { value: string; className?: string }) {
  return (
    <span dir="rtl" className={cn('inline-flex items-baseline gap-1 whitespace-nowrap', className)}>
      <span className="num">{priceFormat.format(value as Intl.StringNumericLiteral)}</span>
      <span className="text-[0.72em] font-medium opacity-60">{tl('ج.م')}</span>
    </span>
  );
}

/** Where a price comes from and how old it is — always shown next to the price. */
export function PriceSource({ price, compact = false }: { price: ResolvedPrice | null; compact?: boolean }) {
  if (!price) return <Badge tone="warning">{tl('بدون سعر — مُقيَّم بالتكلفة')}</Badge>;
  const label = price.source === 'manual' ? tl('سعر يدوي') : `${QUOTE_DATA_TYPE_LABELS[price.dataType]} · ${price.provider === 'eodhd' ? 'EODHD' : price.provider}`;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
      <Badge tone={price.source === 'manual' ? 'neutral' : 'info'}>{label}</Badge>
      <span>{formatShortDate(price.date)}</span>
      {price.stale && <Badge tone="warning">{price.source === 'manual' ? tl('قديم ({0} يوم)', [price.ageDays]) : tl('سعر قديم')}</Badge>}
      {!compact && price.retrievedAt && <span>{tl('· جُلب {0}', [formatTimestamp(price.retrievedAt)])}</span>}
    </span>
  );
}

export function ValuationBadge({ mode }: { mode: InvestmentValuationMode }) {
  return mode === 'holdings' ? <Badge tone="info" dot={false}>{tl('القيمة من الأسهم والأسعار')}</Badge> : <Badge tone="info" dot={false}>{tl('تقييم يدوي للمحفظة')}</Badge>;
}

/** Return in EGP with its percentage; colour plus an explicit sign (never colour alone). */
export function ReturnText({ value, percent, className }: { value: string | null; percent?: string | null; className?: string }) {
  if (value === null) return <span className={cn('text-slate-400', className)}>—</span>;
  return (
    <span className={cn('inline-flex flex-wrap items-baseline gap-x-1.5', className)}>
      <MoneyText value={value} signed colored />
      {percent !== null && percent !== undefined && (
        <span className={cn('num text-[0.8em] font-semibold', Money.of(value).isNegative() ? 'text-rose-600 dark:text-rose-400' : Money.of(value).isPositive() ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500')}>
          ({Number(percent) > 0 ? '+' : ''}
          {percent}%)
        </span>
      )}
    </span>
  );
}

export function Kpi({ label, children, hint, emphasis = false }: { label: string; children: ReactNode; hint?: ReactNode; emphasis?: boolean }) {
  return (
    <div className={cn('min-w-0 rounded-xl px-3.5 py-3 ring-1 ring-inset', emphasis ? 'bg-brand-50/70 ring-brand-200/70 dark:bg-brand-500/10 dark:ring-brand-500/20' : 'bg-white/80 ring-slate-200/70 dark:bg-slate-900/60 dark:ring-slate-700/60')}>
      <p className="truncate text-xs text-slate-500">{label}</p>
      <div className="mt-1 text-lg font-bold text-slate-900 dark:text-white">{children}</div>
      {hint && <p className="mt-0.5 text-[11px] leading-4 text-slate-500">{hint}</p>}
    </div>
  );
}

/**
 * Switch between the combined view and each portfolio: a quiet underline tab
 * bar. Active portfolios are tabs; an archived one appears only while it is
 * open. Scrolls sideways inside itself on narrow screens (never the page) and
 * keeps the open tab in view.
 */
export function PortfolioSwitcher({ portfolios, currentId, onAdd }: { portfolios: InvestmentPortfolioSummary[]; currentId: number | null; onAdd?: () => void }) {
  const tabs = portfolios.filter((s) => s.portfolio.status === 'active' || s.portfolio.id === currentId);
  const strip = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const nav = strip.current;
    const tab = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !tab) return;
    const n = nav.getBoundingClientRect();
    const t = tab.getBoundingClientRect();
    if (t.left < n.left) nav.scrollLeft -= n.left - t.left + 12;
    else if (t.right > n.right) nav.scrollLeft += t.right - n.right + 12;
  }, [currentId]);
  const tab = (current: boolean) =>
    cn(
      'relative flex h-11 items-center gap-1.5 whitespace-nowrap px-1 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500',
      'after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:rounded-full',
      current ? 'text-slate-900 after:bg-brand-600 dark:text-white dark:after:bg-brand-400' : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200',
    );
  return (
    <nav ref={strip} aria-label={tl('المحافظ الاستثمارية')} className="min-w-0 overflow-x-auto border-b border-slate-200 dark:border-slate-800">
      <ul className="flex w-max items-center gap-6 px-0.5">
        <li>
          <Link to="/investments" aria-current={currentId === null ? 'page' : undefined} className={tab(currentId === null)}>
            <Layers className="size-4 shrink-0" aria-hidden />{' '}{tl('كل المحافظ')}
          </Link>
        </li>
        {tabs.map((s) => (
          <li key={s.portfolio.id}>
            <Link to={`/investments/${s.portfolio.id}`} aria-current={s.portfolio.id === currentId ? 'page' : undefined} className={tab(s.portfolio.id === currentId)}>
              <span className="max-w-48 truncate">{s.portfolio.name}</span>
              {s.portfolio.status === 'archived' && <span className="text-xs font-normal text-slate-400">{tl('(مؤرشفة)')}</span>}
            </Link>
          </li>
        ))}
        {onAdd && (
          <li>
            <button type="button" onClick={onAdd} className={cn(tab(false), 'text-brand-700 hover:text-brand-800 dark:text-brand-300 dark:hover:text-brand-200')}>
              <Plus className="size-4" aria-hidden />{' '}{tl('محفظة جديدة')}
            </button>
          </li>
        )}
      </ul>
    </nav>
  );
}

const pctFormat = (p: string) => `${Number(p) > 0 ? '+' : Number(p) < 0 ? '−' : ''}${Math.abs(Number(p)).toFixed(2)}%`;
const direction = (value: string | null) => (value === null ? 0 : Money.of(value).isPositive() ? 1 : Money.of(value).isNegative() ? -1 : 0);

/** A gain / loss in EGP: arrow + sign + colour (never colour alone). */
export function ChangeText({ value, className, bare = false }: { value: string | null; className?: string; /** Without the currency (a table column already says ج.م). */ bare?: boolean }) {
  const d = direction(value);
  if (value === null) return <span className={cn('text-slate-400', className)}>—</span>;
  const Icon = d > 0 ? ArrowUpRight : d < 0 ? ArrowDownRight : Minus;
  return (
    <span className={cn('inline-flex items-center gap-0.5 whitespace-nowrap', d > 0 ? 'text-emerald-700 dark:text-emerald-400' : d < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500', className)}>
      <Icon className="size-3.5 shrink-0" aria-hidden />
      {bare ? (
        <span className="num">
          {d > 0 ? '+' : d < 0 ? '−' : ''}
          {formatMoney(Money.of(value).abs(), { withCurrency: false })}
        </span>
      ) : (
        <MoneyText value={value} signed />
      )}
    </span>
  );
}

/** A return percentage as a small tinted pill with an explicit sign. */
export function PercentPill({ percent, value, className }: { percent: string | null; value?: string | null; className?: string }) {
  if (percent === null) return <span className={cn('text-slate-400', className)}>—</span>;
  const d = value !== undefined ? direction(value) : Math.sign(Number(percent));
  return (
    <span
      className={cn(
        'num inline-flex items-center rounded-md px-1.5 py-0.5 text-xs font-bold whitespace-nowrap',
        d > 0 ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400' : d < 0 ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-400' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
        className,
      )}
      dir="ltr"
    >
      {pctFormat(percent)}
    </span>
  );
}

/** A neutral two-letter monogram for a stock (the ticker when known) — no logos are invented. */
export function Monogram({ name, symbol, className }: { name: string; symbol: string | null; className?: string }) {
  const text = symbol ? symbol.slice(0, 2) : (name.trim().split(/\s+/)[0] ?? '').slice(0, 2);
  return (
    <span aria-hidden className={cn('grid size-9 shrink-0 place-items-center rounded-full bg-slate-100 text-[11px] font-bold tracking-wide text-slate-600 ring-1 ring-inset ring-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700', className)} dir="ltr">
      {text}
    </span>
  );
}

/** Price date / source on one quiet line; stale and missing prices are called out. */
export function PriceMeta({ price, className }: { price: ResolvedPrice | null; className?: string }) {
  if (!price)
    return (
      <span className={cn('inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-300', className)}>
        <AlertTriangle className="size-3" aria-hidden />{' '}{tl('لا يوجد سعر')}
      </span>
    );
  const source = price.source === 'manual' ? tl('يدوي') : `${QUOTE_DATA_TYPE_LABELS[price.dataType]}`;
  return (
    <span className={cn('inline-flex items-center gap-1 whitespace-nowrap text-[11px]', price.stale ? 'font-medium text-amber-700 dark:text-amber-300' : 'text-slate-500', className)}>
      {price.stale && <Clock className="size-3" aria-hidden />}
      {source} · <span>{formatShortDate(price.date)}</span>
      {price.stale && <span>{tl('· قديم')}</span>}
      {price.recordedPrice && <span title={tl('السعر المسجل {0} قبل تجزئة أو أسهم مجانية — معدّل للتقييم فقط', [formatPrice(price.recordedPrice)])}>{tl('· معدّل لإجراء مؤسسي')}</span>}
    </span>
  );
}

/**
 * The summary above a holdings table: one hero value with its change, then the
 * three figures that explain it, then a quiet line of details. Compact on
 * purpose — the table below stays the centrepiece.
 */
export function SummaryPanel({
  eyebrow,
  title,
  badges,
  actions,
  value,
  valueNote,
  cost,
  costNote,
  totalReturn,
  returnPercent,
  stats,
  details,
}: {
  eyebrow: string;
  title?: string;
  badges?: ReactNode;
  actions?: ReactNode;
  value: string | null;
  valueNote?: ReactNode;
  cost: string;
  costNote?: ReactNode;
  totalReturn: string | null;
  returnPercent: string | null;
  stats: { label: string; value: ReactNode }[];
  details?: ReactNode;
}) {
  return (
    <section aria-label={title ?? eyebrow} className="rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-200/80 sm:p-6 dark:bg-slate-900 dark:ring-slate-800">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          {title && <h2 className="truncate text-lg font-bold text-slate-900 dark:text-white">{title}</h2>}
          {badges && <div className="mt-1 flex flex-wrap gap-1.5">{badges}</div>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      <div className={cn('flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between', Boolean(title || badges || actions) && 'mt-4')}>
        <div className="min-w-0">
          <p className="text-xs font-medium text-slate-500">{eyebrow}</p>
          <p className="mt-1 text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
            {value === null ? <span className="text-2xl font-bold text-slate-400">{tl('لم تُقيَّم بعد')}</span> : <MoneyText value={value} />}
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm font-semibold">
            <ChangeText value={totalReturn} />
            <PercentPill percent={returnPercent} value={totalReturn} />
            {valueNote && <span className="text-xs font-normal text-slate-500">{valueNote}</span>}
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4 lg:flex lg:gap-0 lg:divide-x lg:divide-slate-200 dark:lg:divide-slate-800">
          <div className="min-w-0 lg:px-5 lg:first:ps-0">
            <dt className="text-xs text-slate-500">{tl('تكلفة الأسهم الحالية')}</dt>
            <dd className="mt-0.5 font-bold text-slate-900 dark:text-white">
              <MoneyText value={cost} />
            </dd>
            {costNote && <dd className="text-[11px] text-slate-500">{costNote}</dd>}
          </div>
          <div className="min-w-0 lg:px-5">
            <dt className="text-xs text-slate-500">{tl('الربح / الخسارة')}</dt>
            <dd className="mt-0.5 font-bold">
              <ChangeText value={totalReturn} />
            </dd>
          </div>
          <div className="min-w-0 lg:px-5">
            <dt className="text-xs text-slate-500">{tl('العائد الكلي')}</dt>
            <dd className="mt-0.5 font-bold">
              <PercentPill percent={returnPercent} value={totalReturn} className="text-sm" />
            </dd>
          </div>
          {stats.map((s) => (
            <div key={s.label} className="min-w-0 lg:px-5 lg:last:pe-0">
              <dt className="text-xs text-slate-500">{s.label}</dt>
              <dd className="mt-0.5 font-bold text-slate-900 dark:text-white">{s.value}</dd>
            </div>
          ))}
        </dl>
      </div>
      {details && <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 border-t border-slate-100 pt-3 text-xs text-slate-500 dark:border-slate-800">{details}</div>}
    </section>
  );
}

/** One "label value" pair for SummaryPanel details. */
export function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
      {label} <span className="font-semibold text-slate-700 dark:text-slate-200">{children}</span>
    </span>
  );
}

export interface MenuAction {
  key: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
}

/** Where a menu list goes for its button's current position (null once the button has left the screen). */
function placeMenu(button: HTMLElement | null, count: number) {
  const r = button?.getBoundingClientRect();
  if (!r || r.bottom < 0 || r.top > window.innerHeight) return null;
  const up = r.bottom + 8 + count * 40 > window.innerHeight && r.top > count * 40;
  return { top: up ? r.top - 4 : r.bottom + 4, left: Math.max(8, Math.min(r.left, window.innerWidth - 216)), up };
}

/**
 * A compact actions menu (⋯). The list is rendered in a portal with fixed
 * positioning so tables that scroll sideways never clip it. Keyboard: ↑/↓,
 * Home/End move; Escape closes and returns focus; Tab or a click outside closes.
 */
export function ActionsMenu({ label, actions, trigger, className }: { label: string; actions: MenuAction[]; trigger?: ReactNode; className?: string }) {
  const [pos, setPos] = useState<{ top: number; left: number; up: boolean } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();
  const enabled = actions.filter((a) => !a.disabled);
  const close = (focus = false) => {
    setPos(null);
    if (focus) button.current?.focus();
  };
  const count = actions.length;
  const openMenu = () => setPos(placeMenu(button.current, count));
  const isOpen = pos !== null;
  useEffect(() => {
    if (isOpen) items.current.find((b) => b && !b.disabled)?.focus({ preventScroll: true });
  }, [isOpen]);
  useEffect(() => {
    if (!isOpen) return;
    const onPointer = (e: PointerEvent) => {
      if (!list.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close(true);
      }
    };
    // Follow the button while the page scrolls; close once it is off screen.
    const onMove = () => setPos(placeMenu(button.current, count));
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
    };
  }, [isOpen, count]);
  const move = (e: KeyboardEvent<HTMLButtonElement>, a: MenuAction) => {
    const index = enabled.indexOf(a);
    const to = menuKeyTarget(e.key, index, enabled.length);
    if (to !== null) {
      e.preventDefault();
      items.current[actions.indexOf(enabled[to]!)]?.focus();
    } else if (e.key === 'Tab') close();
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={pos !== null}
        aria-controls={pos ? id : undefined}
        onClick={(e) => {
          e.stopPropagation();
          if (pos) close();
          else openMenu();
        }}
        className={cn(
          trigger
            ? buttonClass('secondary', 'sm')
            : 'grid size-8 place-items-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-brand-500 dark:hover:bg-slate-800 dark:hover:text-white',
          className,
        )}
      >
        {trigger ?? <MoreHorizontal className="size-4" aria-hidden />}
      </button>
      {pos &&
        createPortal(
          <div
            ref={list}
            id={id}
            role="menu"
            aria-label={label}
            dir="rtl"
            style={{ position: 'fixed', top: pos.top, left: pos.left, transform: pos.up ? 'translateY(-100%)' : undefined }}
            className="z-50 w-52 rounded-xl bg-white p-1 shadow-lg ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-700"
            onClick={(e) => e.stopPropagation()}
          >
            {actions.map((a, i) => (
              <button
                key={a.key}
                ref={(el) => {
                  items.current[i] = el;
                }}
                type="button"
                role="menuitem"
                disabled={a.disabled}
                onKeyDown={(e) => move(e, a)}
                onClick={() => {
                  close();
                  a.onSelect();
                }}
                className={cn(
                  'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-start text-sm font-medium transition focus:outline-none disabled:cursor-not-allowed disabled:opacity-40',
                  a.danger ? 'text-rose-600 hover:bg-rose-50 focus:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/10 dark:focus:bg-rose-500/10' : 'text-slate-700 hover:bg-slate-100 focus:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800 dark:focus:bg-slate-800',
                )}
              >
                {a.icon && <span className="text-slate-400 [&>svg]:size-4">{a.icon}</span>}
                {a.label}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}

/** One quiet line saying where prices come from (the full note lives in the prices tab). */
export function MarketStatusLine({ market }: { market: MarketDataStatus }) {
  const failed = market.state === 'active' && market.lastRun && market.lastRun.status !== 'ok';
  return (
    <p className={cn('flex items-start gap-1.5 text-xs leading-5', failed ? 'text-amber-700 dark:text-amber-300' : 'text-slate-500')}>
      {market.state === 'active' ? <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden /> : <PenLine className="mt-0.5 size-3.5 shrink-0" aria-hidden />}
      {market.state === 'active'
        ? tl('أسعار {0} من {1} — ليست لحظية{2}.', [market.dataType ? QUOTE_DATA_TYPE_LABELS[market.dataType] : '', market.providerName, failed ? tl('؛ تعذر آخر تحديث وتبقى آخر أسعار صحيحة') : ''])
        : tl('الأسعار يدوية — لا يوجد مزود أسعار مفعّل، ولا يُعرض أي سعر لم تُدخله بنفسك.')}
    </p>
  );
}

/** Whether prices are manual or come from a (licensed) provider, and how fresh the last refresh is. */
export function MarketStatusNote({ market }: { market: MarketDataStatus }) {
  if (market.state === 'active') {
    const failed = market.lastRun && market.lastRun.status !== 'ok';
    return (
      <div className={cn('flex items-start gap-2.5 rounded-xl px-3.5 py-3 text-sm leading-6', failed ? 'bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200' : 'bg-sky-50 text-sky-800 dark:bg-sky-500/10 dark:text-sky-200')}>
        {failed ? <AlertTriangle className="mt-1 size-4 shrink-0" aria-hidden /> : <ShieldCheck className="mt-1 size-4 shrink-0" aria-hidden />}
        <p>
          {tl('الأسعار الآلية: {0} من {1} — ليست أسعاراً لحظية، ويظهر بجانب كل سعر تاريخه.', [market.dataType ? QUOTE_DATA_TYPE_LABELS[market.dataType] : '', market.providerName])}
          {market.lastRun && <>{' '}{tl('آخر تحديث {0}', [formatTimestamp(market.lastRun.finishedAt)])}{failed ? tl(' تعذر ({0}) — تبقى آخر أسعار صحيحة كما هي.', [market.lastRun.detail ?? tl('خطأ')]) : '.'}</>}{' '}{tl('يمكنك دائماً إدخال السعر يدوياً.')}
        </p>
      </div>
    );
  }
  return (
    <div className="flex items-start gap-2.5 rounded-xl bg-slate-50 px-3.5 py-3 text-sm leading-6 text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
      <PenLine className="mt-1 size-4 shrink-0" aria-hidden />
      <p>
        {market.state === 'pending_license'
          ? tl('مزود الأسعار مُعدّ على الخادم لكنه غير مفعّل بانتظار تأكيد ترخيص عرض الأسعار للمستخدمين. حتى ذلك الحين: ')
          : tl('لا يوجد مزود أسعار آلي مفعّل. ')}
        {tl('الأسعار يدوية: سجّل سعر كل سهم وتاريخه من تطبيق شركة السمسرة أو كشف حسابك، أو سجّل قيمة المحفظة كلها يدوياً. لا يعرض التطبيق أي سعر لم يتم إدخاله أو جلبه من مصدر موثق.')}
      </p>
    </div>
  );
}

/** How money reaches / leaves the portfolio: chosen on each deposit and withdrawal, never fixed for the portfolio. */
export function FundingExplainer() {
  return (
    <p className="flex items-start gap-2 text-xs leading-5 text-slate-500">
      <Link2 className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      {tl('طريقة التمويل تُختار مع كل إضافة رأس مال أو سحب: «مستقل» لا يمس محافظك، و«من محفظة / إلى محفظة» يخصم من المحفظة التي تختارها أو يضيف إليها. الشراء والبيع والأسعار لا تمس محافظك، ولا تُسجَّل الأرباح دخلاً ولا الخسائر مصروفاً.')}
    </p>
  );
}

// ---------------------------------------------------------------- performance chart

export function useWidth(min = 280) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setWidth(Math.max(min, el.clientWidth));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [min]);
  return [ref, width] as const;
}

export function niceTicks(min: number, max: number, count = 4): number[] {
  const span = max - min || Math.abs(max) || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((s) => s >= raw) ?? raw;
  const start = Math.floor(min / step) * step;
  const ticks: number[] = [];
  for (let t = start; t <= max + step * 1e-9; t += step) ticks.push(Number(t.toFixed(10)));
  if (ticks[ticks.length - 1]! < max) ticks.push(ticks[ticks.length - 1]! + step);
  return ticks;
}

export const compact = new Intl.NumberFormat(appLocale(), { notation: 'compact', maximumFractionDigits: 1 });
const M = { top: 14, bottom: 26, left: 6, right: 48 };
const VALUE = 'var(--color-chart-income)';
const INVESTED = 'var(--color-chart-expense)';

/**
 * Portfolio value vs. net invested capital on the dates something was
 * recorded (no interpolation). One EGP axis, RTL time (oldest on the right),
 * crosshair tooltip, legend; "net invested" is dashed so the two lines
 * differ by more than colour.
 */
export interface ChartLabels {
  value: string;
  invested: string;
  aria: string;
  /** Footnote under the chart (null = none). */
  note: string | null;
}
const PORTFOLIO_LABELS: ChartLabels = {
  value: 'قيمة المحفظة',
  invested: tl('صافي رأس المال المستثمر'),
  aria: tl('أداء المحفظة: القيمة مقابل صافي رأس المال على التواريخ المسجلة'),
  note: tl('على التواريخ التي سُجلت فيها عمليات أو أسعار أو تقييمات فقط — بدون تقدير لما بينها.'),
};

/** Value over time; in privacy mode drawn blurred and inert. */
export function PerformanceChart(props: Parameters<typeof PerformanceChartPlot>[0]) {
  const hidden = usePrivacy();
  return (
    <PrivacyBlur active={hidden}>
      <PerformanceChartPlot {...props} />
    </PrivacyBlur>
  );
}

function PerformanceChartPlot({ points, height = 240, labels = PORTFOLIO_LABELS }: { points: PerformancePoint[]; height?: number; labels?: ChartLabels }) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const values = points.flatMap((p) => [Number(p.netInvested), ...(p.value === null ? [] : [Number(p.value)])]);
  const ticks = niceTicks(Math.min(0, ...values), Math.max(0, ...values));
  const yMin = ticks[0]!;
  const yMax = ticks[ticks.length - 1]!;
  const plotW = width - M.left - M.right;
  const plotH = height - M.top - M.bottom;
  const y = (v: number) => M.top + ((yMax - v) / (yMax - yMin || 1)) * plotH;
  const step = points.length > 1 ? plotW / (points.length - 1) : 0;
  const cx = (i: number) => (points.length > 1 ? M.left + plotW - i * step : M.left + plotW / 2);
  // A value line may have gaps (manual valuation not yet recorded).
  const segments: string[] = [];
  let current: string[] = [];
  points.forEach((p, i) => {
    if (p.value === null) {
      if (current.length) segments.push(current.join(' '));
      current = [];
    } else current.push(`${cx(i)},${y(Number(p.value))}`);
  });
  if (current.length) segments.push(current.join(' '));
  const invested = points.map((p, i) => `${cx(i)},${y(Number(p.netInvested))}`).join(' ');
  const every = Math.ceil(points.length / Math.max(1, Math.floor(plotW / 72)));
  const last = points[points.length - 1];

  return (
    <div>
      <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300" aria-label={tl('مفتاح الرسم')}>
        <li className="flex items-center gap-1.5">
          <svg width="18" height="6" aria-hidden>
            <line x1="0" x2="18" y1="3" y2="3" stroke={VALUE} strokeWidth="2" />
          </svg>
          {labels.value}
        </li>
        <li className="flex items-center gap-1.5">
          <svg width="18" height="6" aria-hidden>
            <line x1="0" x2="18" y1="3" y2="3" stroke={INVESTED} strokeWidth="2" strokeDasharray="4 3" />
          </svg>
          {labels.invested}
        </li>
      </ul>
      <div ref={ref} className="relative" onMouseLeave={() => setActive(null)}>
        <svg width={width} height={height} role="img" aria-label={labels.aria} className="block overflow-visible">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={M.left} x2={M.left + plotW} y1={y(t)} y2={y(t)} className="stroke-slate-100 dark:stroke-slate-800" strokeDasharray={t === 0 ? undefined : '3 3'} />
              <text x={M.left + plotW + 8} y={y(t)} dy="0.32em" className="fill-slate-400 text-[11px]" textAnchor="start" direction="ltr">
                {amountsHidden() ? MASK : compact.format(t)}
              </text>
            </g>
          ))}
          {points.length > 1 && <polyline points={invested} fill="none" stroke={INVESTED} strokeWidth="2" strokeDasharray="5 4" strokeLinejoin="round" />}
          {segments.map((s) => (s.includes(' ') ? <polyline key={s} points={s} fill="none" stroke={VALUE} strokeWidth="2" strokeLinejoin="round" /> : null))}
          {points.map((p, i) => (
            <g key={p.date}>
              {p.value !== null && (points.length <= 40 || active === i || i === points.length - 1) && (
                <circle cx={cx(i)} cy={y(Number(p.value))} r={active === i ? 5 : 4} fill={VALUE} className="stroke-white dark:stroke-slate-900" strokeWidth="2" />
              )}
              {i % every === 0 && (
                // The newest point sits on the left edge: anchor its label inward (RTL text, so "end" is its left side).
                <text x={cx(i)} y={height - 8} textAnchor={i === points.length - 1 && points.length > 1 ? 'end' : 'middle'} className="fill-slate-400 text-[11px]">
                  {formatShortDate(p.date)}
                </text>
              )}
            </g>
          ))}
          {active !== null && <line x1={cx(active)} x2={cx(active)} y1={M.top} y2={M.top + plotH} className="stroke-slate-300 dark:stroke-slate-600" strokeWidth="1" />}
          {points.map((p, i) => (
            <rect
              key={p.date}
              x={cx(i) - Math.max(step, 24) / 2}
              y={M.top}
              width={Math.max(step, 24)}
              height={plotH}
              fill="transparent"
              tabIndex={0}
              className="outline-none"
              onMouseEnter={() => setActive(i)}
              onFocus={() => setActive(i)}
              onBlur={() => setActive(null)}
              aria-label={tl('{0}: {1} {2}، {3} {4}', [formatShortDate(p.date), labels.value, p.value === null ? tl('غير مسجلة') : formatMoney(p.value), labels.invested, formatMoney(p.netInvested)])}
            />
          ))}
        </svg>
        {active !== null && points[active] && (
          <div
            role="tooltip"
            className={cn(
              'pointer-events-none absolute top-0 z-10 w-max rounded-lg bg-slate-900 px-3 py-2 text-xs text-white shadow-pop dark:bg-slate-700',
              // Its right edge sits on the point: near the left edge it opens rightwards, near the right edge leftwards.
              cx(active) < 120 ? 'translate-x-full' : cx(active) > width - 120 ? 'translate-x-0' : 'translate-x-1/2',
            )}
            style={{ right: width - cx(active) }}
          >
            <p className="font-semibold">{formatShortDate(points[active]!.date)}</p>
            <p className="mt-0.5">
              {labels.value}: {points[active]!.value === null ? tl('لم تُسجَّل بعد') : <MoneyText value={points[active]!.value!} />}
            </p>
            <p>
              {labels.invested}: <MoneyText value={points[active]!.netInvested} />
            </p>
          </div>
        )}
      </div>
      {last && labels.note && (
        <p className="mt-2 text-xs text-slate-500">
          {tl('{0} آخر نقطة {1}.', [labels.note, formatShortDate(last.date)])}
        </p>
      )}
    </div>
  );
}
