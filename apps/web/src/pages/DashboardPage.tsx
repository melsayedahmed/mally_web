/**
 * Dashboard — the monthly command centre. Every figure comes from the API
 * (calculation engine): the overview, the monthly report (investments, net
 * worth, budget totals — same engine), the payday forecast, the month's
 * association obligations, the ledger and the stock-market widget (its own
 * request: the stock page's totals). This page only lays them out; bar
 * widths and ring arcs are presentation geometry, never financial maths.
 */
import { formatPercent } from '@pfm/shared';
import {
  ASSET_CATEGORIES,
  type AssetsSummary,
  type CalendarDay,
  type ComparisonItem,
  type CurrencyHeadline,
  type DashboardOverview,
  Money,
  WALLET_MOVEMENT_CLASS,
  WALLET_MOVEMENT_EFFECT,
  WALLET_MOVEMENT_LABELS,
} from '@pfm/shared';
import {
  CandlestickChart,
  AlertTriangle,
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpLeft,
  ArrowUpRight,
  Building2,
  CalendarClock,
  CheckCircle2,
  ChevronLeft,
  Coins,
  Crown,
  Gem,
  HandCoins,
  Landmark,
  type LucideIcon,
  Minus,
  PiggyBank,
  Plus,
  Receipt,
  Scale,
  ScrollText,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { buttonClass } from '../components/ui/Button';
import { Badge, Card, CardHeader, MoneyText, SectionTitle } from '../components/ui/Card';
import { EmptyState, ErrorState, Skeleton, SkeletonCards, SkeletonChart } from '../components/ui/States';
import { useObligations } from '../features/associations/hooks';
import { StockMarketWidget } from '../features/investments/dashboard-widget';
import { GamificationWidget } from '../features/gamification/GamificationWidget';
import { BudgetStatusBadge, UsageBar } from '../features/budget/BudgetStatusBadge';
import { type LedgerEntry, useDashboardOverview, useLedger } from '../features/dashboard/hooks';
import { currencyName } from '../features/currency/CurrencySelect';
import { CurrencyTag } from '../features/currency/ui';
import { CurrencyViewBar, useCurrencyView } from '../features/currency/view';
import { GettingStartedCard } from '../features/getting-started/GettingStarted';
import { MoneyCurrency, useFormatMoney } from '../lib/currency';
import { pageCurrency } from '../lib/locale';
import { usePayday } from '../features/payday/hooks';
import { useMonthlyReport } from '../features/reports/hooks';
import { BreakdownBars, pct } from '../features/transactions/charts';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatDecimal, formatShortDate, formatWeekday } from '../lib/format';
import { usePeriod } from '../state/period';
import { t as tl } from '@pfm/shared';

// ---------------------------------------------------------------- small pieces

/** Up/down indicator. Colour shows whether the change is good news (expenses down = good). */
function Trend({ item, compact = false }: { item: ComparisonItem | undefined; compact?: boolean }) {
  if (!item || item.direction === 'same' || item.change === null) {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-400">
        <Minus className="size-3.5" /> {compact ? '—' : tl('بدون تغيير')}
      </span>
    );
  }
  const Icon = item.direction === 'up' ? ArrowUpLeft : ArrowDownLeft;
  const tone =
    item.favorable === null
      ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
      : item.favorable
        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400'
        : 'bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-400';
  return (
    <span className={cn('inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-xs font-bold', tone)}>
      <Icon className="size-3.5" aria-label={item.direction === 'up' ? tl('ارتفاع') : tl('انخفاض')} />
      {item.unit === 'percent' ? (
        <span className="num">{tl('{0} نقطة', [item.change?.replace('-', '')])}</span>
      ) : item.changePercent !== null ? (
        <span className="num">{item.changePercent.replace('-', '')}%</span>
      ) : (
        <MoneyText value={Money.of(item.change).abs()} />
      )}
    </span>
  );
}

const ACCENTS = {
  income: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  expense: 'bg-rose-500/10 text-rose-600 dark:text-rose-400',
  net: 'bg-brand-500/10 text-brand-600 dark:text-brand-400',
  wallet: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
  loans: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  debts: 'bg-rose-500/10 text-rose-600 dark:text-rose-400',
  invest: 'bg-violet-500/10 text-violet-600 dark:text-violet-400',
  worth: 'bg-brand-500/10 text-brand-600 dark:text-brand-400',
} as const;

function Kpi({
  label,
  icon: Icon,
  accent,
  children,
  footer,
  to,
}: {
  label: string;
  icon: LucideIcon;
  accent: keyof typeof ACCENTS;
  children: ReactNode;
  footer?: ReactNode;
  to?: string;
}) {
  const body = (
    <Card interactive={!!to} className="flex h-full flex-col p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-slate-500 sm:text-[13px] dark:text-slate-400">{label}</p>
        <span className={cn('grid size-7 shrink-0 place-items-center rounded-lg sm:size-8', ACCENTS[accent])}>
          <Icon className="size-4" />
        </span>
      </div>
      <div className="mt-2 text-lg font-extrabold leading-7 tracking-tight text-slate-900 sm:mt-2.5 sm:text-2xl sm:leading-8 dark:text-white [&>span]:flex-wrap">{children}</div>
      {footer && <div className="mt-1.5 flex min-h-5 flex-wrap items-center gap-1.5 text-[11px] leading-4 text-slate-500 sm:mt-2 sm:text-xs">{footer}</div>}
    </Card>
  );
  return to ? (
    <Link to={to} className="block rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
      {body}
    </Link>
  ) : (
    body
  );
}

function CardLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    // -my-1 py-1: a 24px tap target (WCAG 2.5.8) without moving the card header.
    <Link to={to} className="-my-1 inline-flex items-center gap-0.5 rounded-md py-1 text-xs font-bold text-brand-700 hover:text-brand-800 dark:text-brand-400 dark:hover:text-brand-300">
      {children}
      <ChevronLeft className="size-3.5" />
    </Link>
  );
}

/**
 * Each currency's own figures for the month, side by side — the default way
 * several currencies are shown: never added, never converted.
 */
function CurrencyHeadlines({ rows }: { rows: CurrencyHeadline[] }) {
  return (
    <section aria-label={tl('الأرقام لكل عملة')} className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
      {rows.map((r) => (
        <MoneyCurrency key={r.currency} currency={r.currency}>
          <Card className="p-4">
            <p className="mb-2 flex items-center justify-between gap-2 text-xs font-semibold text-slate-500">
              <span>{currencyName(r.currency)}</span>
              <span className="num">{tl('{0} محفظة', [r.wallets])}</span>
            </p>
            <dl className="grid grid-cols-3 gap-2 text-xs">
              <div className="min-w-0">
                <dt className="text-slate-500">{tl('الأرصدة')}</dt>
                <dd className="truncate font-bold text-slate-900 dark:text-white">
                  <MoneyText value={r.walletBalance} colored={Money.of(r.walletBalance).isNegative()} />
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-slate-500">{tl('دخل الشهر')}</dt>
                <dd className="truncate font-bold text-emerald-700 dark:text-emerald-400">
                  <MoneyText value={r.income} />
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-slate-500">{tl('مصروفات الشهر')}</dt>
                <dd className="truncate font-bold text-slate-900 dark:text-white">
                  <MoneyText value={r.expenses} />
                </dd>
              </div>
            </dl>
          </Card>
        </MoneyCurrency>
      ))}
    </section>
  );
}

function DashboardSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy aria-label={tl('جارٍ تحميل لوحة التحكم')}>
      <Skeleton className="h-[76px] w-full rounded-2xl" />
      <SkeletonCards count={8} className="grid-cols-2" cardClassName="h-[118px]" />
      <div className="grid gap-4 lg:grid-cols-3">
        <SkeletonChart className="lg:col-span-2" />
        <SkeletonChart variant="donut" />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- 2–3. income vs expenses, savings

/** Current vs previous month, as paired horizontal bars on one shared scale. */
function ComparisonCard({ data }: { data: DashboardOverview }) {
  const items = data.comparison.filter((c) => c.unit !== 'percent');
  const values = items.flatMap((c) => [c.current, c.previous]).filter((v): v is string => v !== null);
  const max = values.reduce((m, v) => Money.max(m, Money.of(v).abs()), Money.zero());
  const tone: Record<string, string> = { income: 'bg-chart-income', expenses: 'bg-chart-expense', savings: 'bg-chart-net' };
  return (
    <Card className="lg:col-span-2">
      <CardHeader title={tl('الدخل مقابل المصروفات')} subtitle={tl('{0} مقارنة بـ {1}', [data.label, data.previousLabel])} icon={<Scale className="size-4" />} />
      <div className="flex flex-col gap-5 p-5">
        {items.map((c) => (
          <div key={c.key}>
            <div className="mb-2 flex items-center justify-between gap-3">
              <span className="text-sm font-bold text-slate-800 dark:text-slate-100">{c.label}</span>
              <Trend item={c} />
            </div>
            {(
              [
                [data.label, c.current, false],
                [data.previousLabel, c.previous, true],
              ] as const
            ).map(([label, value, previous]) => (
              <div key={label} className="grid grid-cols-[5.5rem_1fr_auto] items-center gap-3 py-0.5 text-xs sm:grid-cols-[7rem_1fr_auto]">
                <span className={cn('truncate', previous ? 'text-slate-400' : 'font-semibold text-slate-600 dark:text-slate-300')}>{label}</span>
                <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  {value !== null && (
                    <div
                      className={cn('h-full rounded-full transition-[width] duration-500', tone[c.key], previous && 'opacity-35', Money.of(value).isNegative() && 'bg-rose-500')}
                      style={{ width: `${pct(Money.of(value).abs().toString(), max)}%` }}
                    />
                  )}
                </div>
                <span className={cn('min-w-24 text-end', previous ? 'text-slate-400' : 'font-bold text-slate-800 dark:text-slate-100')}>
                  {value === null ? '—' : <MoneyText value={value} />}
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </Card>
  );
}

/** Savings this month with the savings rate as a ring (0–100%, clamped for drawing only). */
function SavingsCard({ data }: { data: DashboardOverview }) {
  const { savings } = data;
  const deficit = savings.state === 'deficit';
  const rate = savings.ratePercent === null ? 0 : Math.max(0, Math.min(100, Number(savings.ratePercent)));
  const r = 42;
  const c = 2 * Math.PI * r;
  const rateItem = data.comparison.find((x) => x.key === 'savingsRate');
  return (
    <Card className="flex flex-col">
      <CardHeader title={tl('الادخار')} subtitle={tl('الصافي = الدخل − المصروفات')} icon={<PiggyBank className="size-4" />} />
      {/* The figures sit beside the ring when they have 12rem, else under it (a third of a laptop screen, small phones). */}
      <div className="flex flex-1 flex-wrap items-center gap-5 p-5">
        <div className="relative size-28 shrink-0">
          <svg viewBox="0 0 100 100" className="size-full -rotate-90" aria-hidden>
            <circle cx="50" cy="50" r={r} fill="none" strokeWidth="9" className="stroke-slate-100 dark:stroke-slate-800" />
            <circle
              cx="50"
              cy="50"
              r={r}
              fill="none"
              strokeWidth="9"
              strokeLinecap="round"
              strokeDasharray={`${(rate / 100) * c} ${c}`}
              className={cn('transition-[stroke-dasharray] duration-700', deficit ? 'stroke-rose-500' : 'stroke-brand-500')}
            />
          </svg>
          <div className="absolute inset-0 grid place-items-center text-center">
            <div>
              <p className="num text-xl font-extrabold text-slate-900 dark:text-white">{formatPercent(savings.ratePercent, { keepDecimals: true })}</p>
              <p className="text-[10px] font-semibold text-slate-400">{tl('نسبة الادخار')}</p>
            </div>
          </div>
        </div>
        <div className="min-w-0 flex-1 basis-48">
          <Badge tone={deficit ? 'danger' : savings.state === 'break_even' ? 'neutral' : 'success'}>
            {deficit ? tl('عجز') : savings.state === 'break_even' ? tl('متعادل') : tl('ادخار')}
          </Badge>
          <p className="mt-2 text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">
            <MoneyText value={savings.deficit ?? savings.savings} className={deficit ? 'text-rose-600 dark:text-rose-400' : undefined} />
          </p>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            {deficit ? tl('المصروفات أكبر من الدخل هذا الشهر.') : savings.ratePercent === null ? tl('لا يوجد دخل مسجل هذا الشهر.') : tl('من دخل الشهر بقي بعد المصروفات.')}
          </p>
          <div className="mt-2">
            <Trend item={rateItem} />
          </div>
        </div>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- 4. spending breakdown (daily calendar)

/** Sequential single-hue intensity (the expense hue), 5 steps relative to the month's busiest day. */
const LEVELS = [
  { cell: 'bg-slate-50 text-slate-500 dark:bg-slate-800/40 dark:text-slate-400', swatch: 'bg-slate-100 dark:bg-slate-800' },
  { cell: 'bg-indigo-100 text-indigo-900 dark:bg-indigo-950 dark:text-indigo-200', swatch: 'bg-indigo-100 dark:bg-indigo-950' },
  { cell: 'bg-indigo-200 text-indigo-900 dark:bg-indigo-900 dark:text-indigo-100', swatch: 'bg-indigo-200 dark:bg-indigo-900' },
  { cell: 'bg-indigo-400 text-white dark:bg-indigo-700', swatch: 'bg-indigo-400 dark:bg-indigo-700' },
  { cell: 'bg-indigo-600 text-white dark:bg-indigo-500', swatch: 'bg-indigo-600 dark:bg-indigo-500' },
];

function level(day: CalendarDay, max: string): number {
  const ratio = Money.of(day.total).ratioTo(max);
  if (!ratio || ratio.isZero()) return 0;
  if (ratio.lte(0.25)) return 1;
  if (ratio.lte(0.5)) return 2;
  if (ratio.lte(0.75)) return 3;
  return 4;
}

/** Phones: a day's cell is ~30px wide, so whole amounts drop their ".00" (the full amount is in the cell's title and label). */
const withoutZeroCents = (formatted: string) => formatted.replace(/[.٫]0+$/, '');

function ExpenseCalendar({ data }: { data: DashboardOverview }) {
  const formatMoney = useFormatMoney();
  const { calendar } = data;
  const peak = calendar.weeks.flat().find((d) => d && d.count > 0 && d.total === calendar.max);
  return (
    <Card>
      <CardHeader
        title={tl('المصروف اليومي')}
        icon={<CalendarClock className="size-4" />}
        subtitle={peak ? tl('أعلى يوم: {0} {1} ({2})', [formatWeekday(peak.date), formatShortDate(peak.date), formatMoney(peak.total)]) : tl('لا توجد مصروفات في {0}', [data.label])}
      />
      <div className="p-4 sm:p-5">
        <div className="grid grid-cols-7 gap-1 sm:gap-1.5" role="grid" aria-label={tl('مصروفات {0} حسب اليوم', [data.label])}>
          {calendar.weekdayLabels.map((w) => (
            <div key={w} role="columnheader" className="pb-1 text-center text-[11px] font-semibold text-slate-400">
              <span className="hidden sm:inline">{w}</span>
              <span className="sm:hidden">{w.replace('ال', '').slice(0, 2)}</span>
            </div>
          ))}
          {calendar.weeks.flat().map((d, i) =>
            d === null ? (
              <div key={`blank-${i}`} aria-hidden className="aspect-square lg:aspect-auto lg:h-16" />
            ) : (
              <div
                key={d.date}
                role="gridcell"
                title={tl('{0} {1}: {2} ({3} عملية)', [formatWeekday(d.date), formatShortDate(d.date), formatMoney(d.total), d.count])}
                aria-label={`${d.day}: ${formatMoney(d.total)}`}
                className={cn('flex aspect-square flex-col justify-between rounded-md p-1 transition-transform hover:scale-105 sm:p-1.5 lg:aspect-auto lg:h-16', LEVELS[level(d, calendar.max)]!.cell)}
              >
                <span className="num text-[11px] font-bold sm:text-xs">{d.day}</span>
                {d.count > 0 && (
                  <span className="num truncate text-end text-[9px] leading-tight sm:text-[11px]">
                    <span className="sm:hidden">{withoutZeroCents(formatMoney(d.total, { withCurrency: false }))}</span>
                    <span className="hidden sm:inline">{formatMoney(d.total, { withCurrency: false })}</span>
                  </span>
                )}
              </div>
            ),
          )}
        </div>
        <div className="mt-3 flex items-center justify-end gap-1.5 text-[11px] text-slate-400" aria-hidden>
          {tl('أقل')}
          {LEVELS.map((l, i) => (
            <span key={i} className={cn('size-3 rounded-sm', l.swatch)} />
          ))}
          {tl('أكثر')}
        </div>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- 8–9. obligations and recent activity

const CLASS_ICON: Record<string, LucideIcon> = {
  income: TrendingUp,
  expense: Receipt,
  transfer: ArrowLeftRight,
  receivable: HandCoins,
  liability: Landmark,
  investment: Gem,
  savings: PiggyBank,
};

function RecentActivity({ entries, loading }: { entries: LedgerEntry[] | undefined; loading: boolean }) {
  const recent = (entries ?? []).slice(0, 8);
  return (
    <Card>
      <CardHeader title={tl('أحدث العمليات')} subtitle={tl('كل حركات المحافظ في الشهر')} icon={<ArrowLeftRight className="size-4" />} actions={<CardLink to="/current-month">{tl('معاملات الشهر')}</CardLink>} />
      {loading ? (
        <div className="flex flex-col gap-3 p-5">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-10" />
          ))}
        </div>
      ) : recent.length === 0 ? (
        <EmptyState
          compact
          icon={<ArrowLeftRight />}
          title={tl('لا توجد عمليات هذا الشهر')}
          description={tl('سجّل دخلاً أو مصروفاً ليظهر هنا.')}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Link to="/income" className={buttonClass('secondary', 'sm')}>
                {tl('سجّل دخلاً')}
              </Link>
              <Link to="/expenses" className={buttonClass('secondary', 'sm')}>
                {tl('سجّل مصروفاً')}
              </Link>
            </div>
          }
        />
      ) : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800/70">
          {recent.map((e) => {
            const cls = WALLET_MOVEMENT_CLASS[e.kind];
            const Icon = CLASS_ICON[cls] ?? ArrowLeftRight;
            const inflow = WALLET_MOVEMENT_EFFECT[e.kind] === 1;
            return (
              <MoneyCurrency key={`${e.kind}-${e.sourceId}`} currency={e.currency}>
                <li className="flex items-center gap-3 px-5 py-3">
                  <span
                    className={cn(
                      'grid size-9 shrink-0 place-items-center rounded-lg',
                      cls === 'income' ? ACCENTS.income : cls === 'expense' ? ACCENTS.expense : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400',
                    )}
                  >
                    <Icon className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">
                      {WALLET_MOVEMENT_LABELS[e.kind]}
                      {e.description && <span className="font-normal text-slate-500"> · {e.description}</span>}
                    </p>
                    <p className="flex items-center gap-1.5 text-xs text-slate-500">
                      {e.walletName} <CurrencyTag currency={e.currency} /> · <span className="num">{formatShortDate(e.date)}</span>
                    </p>
                    {e.expenseFee && e.kind === 'expense' && (
                      <p className="text-xs text-amber-700 dark:text-amber-400">
                        {tl('+ رسوم')}{' '}<MoneyText value={e.expenseFee} />{' '}{tl('· إجمالي الخصم')}{' '}<MoneyText value={Money.of(e.amount).plus(e.expenseFee).toString()} className="font-semibold" />
                      </p>
                    )}
                    {e.transferFee && e.kind === 'transfer_out' && e.transferFeePayer === 'source' && (
                      <p className="text-xs text-amber-700 dark:text-amber-400">
                        {tl('+ رسوم')}{' '}<MoneyText value={e.transferFee} />{' '}{tl('· إجمالي الخارج')}{' '}<MoneyText value={Money.of(e.amount).plus(e.transferFee).toString()} className="font-semibold" />
                      </p>
                    )}
                  </div>
                  <MoneyText
                    value={inflow ? e.amount : Money.of(e.amount).negated().toString()}
                    signed
                    className={cn('text-sm font-bold', inflow ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-700 dark:text-slate-200')}
                  />
                </li>
              </MoneyCurrency>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

/** Assets & properties counted in net worth: the user's share, in total and by category (same figures as the assets page). */
function AssetsStrip({ assets }: { assets: AssetsSummary }) {
  return (
    <Link to="/assets" className="block rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500" data-dashboard-assets>
      <Card interactive className="p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex items-center gap-2 text-[13px] font-semibold text-slate-500 dark:text-slate-400">
            <Building2 className="size-4" aria-hidden />
            {tl('الأصول والممتلكات')}
            <span className="font-normal">{tl('— حصتك، ضمن صافي الثروة')}</span>
          </p>
          <p className="text-xl font-extrabold tracking-tight text-slate-900 dark:text-white">
            <MoneyText value={assets.attributableValue} />
          </p>
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-4">
          {assets.byCategory.map((c) => (
            <div key={c.category} className="flex flex-col">
              <dt className="text-slate-500">{tl(ASSET_CATEGORIES[c.category].label)}</dt>
              <dd className="font-semibold text-slate-800 dark:text-slate-100">
                <MoneyText value={c.attributableValue} />
              </dd>
            </div>
          ))}
        </dl>
        {assets.excludedCount > 0 && <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">{tl('أصول مستبعدة من صافي الثروة: {0}', [assets.excludedCount])}</p>}
      </Card>
    </Link>
  );
}

function ObligationRow({ icon: Icon, title, meta, amount, badge }: { icon: LucideIcon; title: string; meta: ReactNode; amount: ReactNode; badge?: ReactNode }) {
  return (
    <li className="flex items-center gap-3 px-5 py-3">
      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
        <Icon className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 truncate text-sm font-semibold text-slate-800 dark:text-slate-100">
          {title} {badge}
        </p>
        <p className="text-xs text-slate-500">{meta}</p>
      </div>
      <div className="text-sm font-bold text-slate-800 dark:text-slate-100">{amount}</div>
    </li>
  );
}

/** Payday, installments and certificate returns: amounts in the account's currency, whatever the view. */
function UpcomingObligations({ data }: { data: DashboardOverview }) {
  return (
    <MoneyCurrency currency={pageCurrency()}>
      <UpcomingObligationsBody data={data} />
    </MoneyCurrency>
  );
}

function UpcomingObligationsBody({ data }: { data: DashboardOverview }) {
  const payday = usePayday();
  const obligations = useObligations(data.period);
  const next = payday.data?.next ?? null;
  const items = obligations.data?.items ?? [];
  const nextReturn = data.investments.certificates.nextReturn;
  const overdue = data.investments.certificates.overdueReturns;
  const nothing = !next && items.length === 0 && !nextReturn;
  return (
    <Card>
      <CardHeader title={tl('الالتزامات القادمة')} subtitle={tl('يوم القبض والأقساط والعوائد')} icon={<CalendarClock className="size-4" />} actions={<CardLink to="/payday">{tl('يوم القبض')}</CardLink>} />
      {payday.isPending && obligations.isPending ? (
        <div className="flex flex-col gap-3 p-5">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      ) : nothing ? (
        <EmptyState compact icon={<CheckCircle2 />} title={tl('لا توجد التزامات قادمة')} />
      ) : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800/70">
          {next && (
            <ObligationRow
              icon={CalendarClock}
              title={tl('القبض القادم')}
              meta={
                <>
                  {formatWeekday(next.expectedDate)} <span className="num">{formatShortDate(next.expectedDate)}</span> ·{' '}
                  {next.daysUntil === 0 ? tl('اليوم') : <>{tl('بعد')}{' '}<span className="num">{next.daysUntil}</span>{' '}{tl('يوم')}</>}
                  {next.totals.remainingPlanned !== null && tl(' · المتبقي بعد الخصومات')}
                </>
              }
              amount={next.totals.remainingPlanned === null ? <span className="text-xs font-medium text-slate-400">{tl('لا يوجد مبلغ متوقع')}</span> : <MoneyText value={next.totals.remainingPlanned} />}
            />
          )}
          {items.map((o) => (
            <ObligationRow
              key={`${o.associationId}-${o.installmentNumber}`}
              icon={Users}
              title={o.name}
              badge={
                <Badge tone={o.paid ? 'success' : o.status === 'partial' ? 'brand' : 'warning'}>{o.paid ? tl('مدفوع') : o.status === 'partial' ? tl('مدفوع جزئياً') : tl('مستحق')}</Badge>
              }
              meta={
                <>
                  {tl('القسط')}{' '}<span className="num">{o.installmentNumber}</span> · <span className="num">{formatShortDate(o.dueDate)}</span>
                  {o.status === 'partial' && (
                    <>
                      {tl('{0}· المتبقي', [' '])}{' '}<MoneyText value={o.remainingAmount} />
                    </>
                  )}
                </>
              }
              amount={<MoneyText value={o.amount} />}
            />
          ))}
          {nextReturn && (
            <ObligationRow
              icon={ScrollText}
              title={tl('عائد شهادة {0}', [nextReturn.certificateNumber])}
              badge={overdue > 0 ? <Badge tone="warning">{tl('{0} متأخر', [overdue])}</Badge> : undefined}
              meta={<span className="num">{formatShortDate(nextReturn.dueDate)}</span>}
              amount={<MoneyText value={nextReturn.expectedAmount} className="text-emerald-600 dark:text-emerald-400" />}
            />
          )}
        </ul>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- page

export function DashboardPage() {
  const { period } = usePeriod();
  // The currency the figures are in: by default the account's own (exactly as before); another, or consolidated.
  const view = useCurrencyView();
  const { data, isPending, isError, error, refetch, isPlaceholderData } = useDashboardOverview(period, view.params);
  const report = useMonthlyReport(period, view.params);
  const ledger = useLedger(period);

  if (isPending) return <DashboardSkeleton />;
  if (isError) {
    return (
      <Card>
        <ErrorState message={error instanceof ApiError ? error.message : tl('حدث خطأ غير متوقع')} onRetry={() => refetch()} />
      </Card>
    );
  }

  if (data.wallets.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={<Wallet />}
          title={tl('مرحباً بك في مالي')}
          description={tl('ابدأ بإضافة محفظتك الأولى. كل الأرصدة والتقارير تُحسب تلقائياً من العمليات التي تسجلها.')}
          action={
            <Link to="/settings/wallets" className={buttonClass('primary')}>
              <Plus className="size-4" />
              {tl('إضافة محفظة')}
            </Link>
          }
        />
      </Card>
    );
  }

  const { kpis, savings, comparison, investments } = data;
  const cmp = Object.fromEntries(comparison.map((c) => [c.key, c])) as Record<ComparisonItem['key'], ComparisonItem>;
  const alerts = [...data.budgetAlerts.overBudget, ...data.budgetAlerts.nearLimit];
  const deficit = savings.state === 'deficit';
  const money = report.data?.money;
  const budget = report.data?.budget;
  const walletMax = data.wallets.reduce((m, w) => Money.max(m, Money.of(w.balance).abs()), Money.zero());
  const viewCurrency = data.view?.currency ?? view.currency;

  return (
    <MoneyCurrency currency={viewCurrency}>
      <div className={cn('flex flex-col gap-7 transition-opacity', isPlaceholderData && 'opacity-60')}>
        <GettingStartedCard />
        <CurrencyViewBar view={view} />
        {data.byCurrency && data.byCurrency.length > 1 && <CurrencyHeadlines rows={data.byCurrency} />}
        {/* Month status */}
        <div
          role="status"
          className={cn(
            'relative flex flex-wrap items-center justify-between gap-3 overflow-hidden rounded-2xl border px-5 py-4',
            deficit
              ? 'border-rose-200 bg-rose-50/80 dark:border-rose-500/20 dark:bg-rose-500/[0.06]'
              : 'border-brand-200/80 bg-brand-50/70 dark:border-brand-500/20 dark:bg-brand-500/[0.06]',
          )}
        >
          <div className="flex items-center gap-3">
            <span
              className={cn(
                'grid size-10 shrink-0 place-items-center rounded-xl',
                deficit ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400' : 'bg-brand-500/15 text-brand-700 dark:text-brand-400',
              )}
            >
              {deficit ? <AlertTriangle className="size-5" /> : <CheckCircle2 className="size-5" />}
            </span>
            <div>
              <p className="font-bold text-slate-900 dark:text-white">
                {deficit ? tl('عجز في {0}', [data.label]) : savings.state === 'break_even' ? tl('{0}: الدخل يساوي المصروفات', [data.label]) : tl('ادخار في {0}', [data.label])}
              </p>
              <p className="text-[13px] text-slate-600 dark:text-slate-400">{deficit ? tl('المصروفات أكبر من الدخل هذا الشهر.') : tl('الدخل يغطي مصروفات الشهر.')}</p>
            </div>
          </div>
          <div className="flex gap-2">
            <Link to="/income" className={buttonClass('secondary', 'sm')}>
              <TrendingUp className="size-4" />{' '}{tl('الدخل')}
            </Link>
            <Link to="/expenses" className={buttonClass('secondary', 'sm')}>
              <Receipt className="size-4" />{' '}{tl('المصروفات')}
            </Link>
          </div>
        </div>

        <GamificationWidget />

        {/* 1. Financial overview */}
        <section className="flex flex-col gap-3" aria-label={tl('الملخص المالي')}>
          <SectionTitle title={tl('الملخص المالي')} subtitle={tl('{0} · الأرصدة والالتزامات بالقيمة الحالية', [data.label])} />
          <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
            <Kpi label={tl('دخل الشهر')} to="/income" icon={TrendingUp} accent="income" footer={<Trend item={cmp.income} />}>
              <MoneyText value={kpis.monthlyIncome} />
            </Kpi>
            <Kpi label={tl('مصروفات الشهر')} to="/expenses" icon={ArrowUpRight} accent="expense" footer={<Trend item={cmp.expenses} />}>
              <MoneyText value={kpis.monthlyExpenses} />
            </Kpi>
            <Kpi
              label={tl('صافي الادخار')}
              icon={PiggyBank}
              accent="net"
              footer={
                <>
                  <Trend item={cmp.savings} />
                  {savings.ratePercent !== null && <span className="num">{savings.ratePercent}%</span>}
                </>
              }
            >
              <MoneyText value={kpis.net} signed colored />
            </Kpi>
            <Kpi label={tl('إجمالي أرصدة المحافظ')} to="/wallets" icon={Wallet} accent="wallet" footer={tl('المحافظ النشطة — الرصيد الحالي')}>
              <MoneyText value={kpis.totalWalletBalance} />
            </Kpi>
            <Kpi label={tl('سلف لم تُرد')} to="/loans" icon={HandCoins} accent="loans" footer={tl('مبالغ لك عند الآخرين')}>
              <MoneyText value={kpis.outstandingLoans} />
            </Kpi>
            <Kpi label={tl('ديون لسه عليا')} to="/debts" icon={Landmark} accent="debts" footer={tl('مبالغ عليك للآخرين')}>
              <MoneyText value={kpis.outstandingDebts} />
            </Kpi>
            <Kpi label={tl('الاستثمارات')} to="/gold" icon={Coins} accent="invest" footer={tl('الذهب + الشهادات + البورصة وسحابات الادخار')}>
              {money ? <MoneyText value={money.investmentValue} /> : <Skeleton className="h-7 w-32 max-w-full" />}
            </Kpi>
            <Kpi label={tl('صافي الثروة')} to="/reports/monthly" icon={Gem} accent="worth" footer={tl('المحافظ + السلف + الاستثمارات + الأصول − الديون')}>
              {money ? <MoneyText value={money.netFinancialPosition} colored={money.netFinancialPosition.startsWith('-')} /> : <Skeleton className="h-7 w-32 max-w-full" />}
            </Kpi>
          </div>
        </section>

        {/* 2–3. Income vs expenses + savings */}
        <section className="grid gap-4 lg:grid-cols-3" aria-label={tl('الدخل والادخار')}>
          <ComparisonCard data={data} />
          <SavingsCard data={data} />
        </section>

        {/* 4. Spending breakdown */}
        <section className="flex flex-col gap-3" aria-label={tl('توزيع المصروفات')}>
          <SectionTitle title={tl('توزيع المصروفات')} subtitle={tl('الاستثمارات والتحويلات والسلف لا تُحتسب مصروفات')} />
          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader title={tl('المصروفات حسب التصنيف')} subtitle={data.label} icon={<Receipt className="size-4" />} />
              <BreakdownBars items={data.expensesByCategory.map((c) => ({ ...c, count: 0 }))} barClass="bg-chart-expense" empty={tl('لا توجد مصروفات في هذا الشهر')} />
            </Card>
            <Card>
              <CardHeader title={tl('أكبر 5 مصروفات')} subtitle={data.label} icon={<ArrowUpRight className="size-4" />} />
              {data.topExpenses.length ? (
                <ol className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {data.topExpenses.map((t) => (
                    <li key={t.id} className="flex items-center gap-3 px-5 py-3 text-sm">
                      <span className="num grid size-7 shrink-0 place-items-center rounded-lg bg-slate-100 text-xs font-extrabold text-slate-500 dark:bg-slate-800 dark:text-slate-400">{t.rank}</span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
                          <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: t.categoryColor }} aria-hidden />
                          <span className="truncate">{t.categoryName}</span>
                        </span>
                        <span className="num text-xs text-slate-400">{formatShortDate(t.date)}</span>
                      </span>
                      <span className="flex flex-col items-end">
                        <MoneyText value={t.amount} className="font-bold" />
                        {t.currency && t.originalAmount && t.currency !== viewCurrency && <MoneyText value={t.originalAmount} currency={t.currency} className="text-[11px] text-slate-500" />}
                      </span>
                    </li>
                  ))}
                </ol>
              ) : (
                <EmptyState
                  compact
                  icon={<Receipt />}
                  title={tl('لا توجد مصروفات في هذا الشهر')}
                  action={
                    <Link to="/expenses" className={buttonClass('secondary', 'sm')}>
                      {tl('سجّل مصروفاً')}
                    </Link>
                  }
                />
              )}
            </Card>
          </div>
          <ExpenseCalendar data={data} />
        </section>

        {/* 5–6. Wallets + budget */}
        <section className="grid gap-4 lg:grid-cols-2" aria-label={tl('المحافظ والميزانية')}>
          <Card>
            <CardHeader title={tl('المحافظ')} subtitle={tl('الرصيد الحالي للمحافظ النشطة')} icon={<Wallet className="size-4" />} actions={<CardLink to="/wallets">{tl('كل المحافظ')}</CardLink>} />
            {data.topWallet && (
              <div className="mx-5 mt-4 flex items-center gap-3 rounded-xl border border-slate-200/80 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-950/40">
                <Crown className="size-5 text-amber-500" />
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-slate-500">{tl('أعلى رصيد')}</p>
                  <p className="truncate font-bold text-slate-800 dark:text-slate-100">{data.topWallet.name}</p>
                </div>
                <MoneyText value={data.topWallet.balance} className="font-extrabold" />
              </div>
            )}
            <ul className="flex flex-col gap-3 px-5 py-4">
              {data.wallets.map((w) => (
                <li key={w.walletId}>
                  <div className="mb-1 flex items-center justify-between gap-3 text-sm">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate font-medium text-slate-700 dark:text-slate-200">{w.name}</span>
                      {w.currency && <CurrencyTag currency={w.currency} />}
                    </span>
                    <span className="flex flex-col items-end">
                      <MoneyText value={w.balance} colored={Money.of(w.balance).isNegative()} className="font-bold" />
                      {w.currency && w.originalBalance && w.currency !== viewCurrency && <MoneyText value={w.originalBalance} currency={w.currency} className="text-[11px] text-slate-500" />}
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                    <div
                      className={cn('h-full rounded-full', Money.of(w.balance).isNegative() ? 'bg-rose-500' : 'bg-sky-500/80')}
                      style={{ width: `${pct(Money.of(w.balance).abs().toString(), walletMax)}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          </Card>

          <Card>
            <CardHeader
              title={tl('حالة الميزانية')}
              subtitle={tl('تنبيه عند 80% وتجاوز عند أكثر من 100%')}
              icon={<PiggyBank className="size-4" />}
              actions={budget && budget.budgetedCount > 0 ? <BudgetStatusBadge status={budget.overallStatus} /> : <CardLink to="/budget">{tl('الميزانية')}</CardLink>}
            />
            {budget && budget.budgetedCount > 0 && (
              <div className="border-b border-slate-100 px-5 py-4 dark:border-slate-800/70">
                <div className="mb-2 flex items-baseline justify-between gap-2 text-xs text-slate-500">
                  <span>
                    {tl('الصرف')}{' '}<MoneyText value={budget.totalActual} className="font-bold text-slate-800 dark:text-slate-100" />{' '}{tl('من')}{' '}<MoneyText value={budget.totalBudget} />
                  </span>
                  <span className="num font-bold text-slate-700 dark:text-slate-200">{formatPercent(budget.overallUsagePercent, { keepDecimals: true })}</span>
                </div>
                <UsageBar usagePercent={budget.overallUsagePercent} status={budget.overallStatus} />
              </div>
            )}
            {alerts.length === 0 ? (
              <EmptyState compact icon={<CheckCircle2 className="text-emerald-500" />} title={tl('لا توجد تنبيهات')} description={tl('كل التصنيفات أقل من 80% من ميزانيتها.')} />
            ) : (
              <ul className="flex flex-col gap-4 p-5">
                {alerts.map((l) => (
                  <li key={l.categoryId}>
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-sm">
                      <span className="flex min-w-0 items-center gap-2 font-semibold text-slate-800 dark:text-slate-100">
                        <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: l.color }} aria-hidden />
                        <span className="truncate">{l.name}</span>
                      </span>
                      <BudgetStatusBadge status={l.status} />
                    </div>
                    <UsageBar usagePercent={l.usagePercent} status={l.status} />
                    <p className="mt-1 text-[11px] text-slate-500">
                      <MoneyText value={l.actual} />{' '}{tl('من')}{' '}<MoneyText value={l.budget ?? '0'} /> · <span className="num">{l.usagePercent ?? '-'}%</span>
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>

        {/* 7. Loans, debts, associations and investments */}
        <section className="flex flex-col gap-3" aria-label={tl('الجمعيات والاستثمارات')}>
          <SectionTitle title={tl('الجمعيات والاستثمارات')} subtitle={tl('أرصدة قائمة حالياً، منفصلة عن مصروفات الشهر')} />
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi label={tl('المتبقي في الجمعيات')} to="/associations" icon={Users} accent="invest" footer={tl('أقساط متبقية في الجمعيات النشطة')}>
              <MoneyText value={kpis.associationRemaining} />
            </Kpi>
            <Link to="/gold" className="block rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
              <Card interactive className="h-full p-4 sm:p-5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[13px] font-semibold text-slate-500 dark:text-slate-400">{tl('الذهب والفضة')}</p>
                  <span className="grid size-8 place-items-center rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400">
                    <Coins className="size-4" />
                  </span>
                </div>
                <p className="mt-2.5 text-[22px] font-extrabold tracking-tight text-slate-900 sm:text-2xl dark:text-white">
                  {money ? <MoneyText value={money.preciousMetalsValue} /> : <Skeleton className="h-7 w-32 max-w-full" />}
                </p>
                <p className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                  <span>{tl('ذهب')}</span>
                  <span className="num">{tl('{0} جم', [formatDecimal(investments.gold.totalGrams)])}</span>·<span>{tl('ربح')}</span>
                  <MoneyText value={investments.gold.totalProfit} signed colored className="font-bold" />
                </p>
                {investments.silver.transactionCount > 0 && (
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                    <span>{tl('فضة')}</span>
                    <span className="num">{tl('{0} جم', [formatDecimal(investments.silver.totalGrams)])}</span>·<span>{tl('ربح')}</span>
                    <MoneyText value={investments.silver.totalProfit} signed colored className="font-bold" />
                  </p>
                )}
              </Card>
            </Link>
            <Link to="/certificates" className="block rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
              <Card interactive className="h-full p-4 sm:p-5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[13px] font-semibold text-slate-500 dark:text-slate-400">{tl('الشهادات البنكية')}</p>
                  <span className="grid size-8 place-items-center rounded-lg bg-sky-500/10 text-sky-600 dark:text-sky-400">
                    <ScrollText className="size-4" />
                  </span>
                </div>
                <p className="mt-2.5 text-[22px] font-extrabold tracking-tight text-slate-900 sm:text-2xl dark:text-white">
                  {money ? <MoneyText value={money.certificatesValue} /> : <Skeleton className="h-7 w-32 max-w-full" />}
                </p>
                <p className="mt-2 text-xs text-slate-500">
                  <span className="num">{investments.certificates.count}</span>{' '}{tl('شهادة ·')}{' '}<span className="num">{investments.certificates.nearMaturityCount}</span>{' '}{tl('قريبة الاستحقاق')}
                </p>
              </Card>
            </Link>
            <StockInvestmentsCard stocks={investments.stocks} />
          </div>
          {(data.assets.count > 0 || data.assets.excludedCount > 0) && <AssetsStrip assets={data.assets} />}
          {investments.gold.unvaluedCount > 0 && (
            <p className="inline-flex items-center gap-1.5 self-start rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
              <AlertTriangle className="size-3.5" />{' '}{tl('{0} عملية ذهب بدون سعر لوزنها (محسوبة بسعر الشراء)', [investments.gold.unvaluedCount])}
            </p>
          )}
          {investments.silver.unvaluedCount > 0 && (
            <p className="inline-flex items-center gap-1.5 self-start rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
              <AlertTriangle className="size-3.5" />{' '}{tl('{0} قطعة فضة بدون سعر لعيارها (محسوبة بسعر الشراء)', [investments.silver.unvaluedCount])}
            </p>
          )}
          <StockMarketWidget />
        </section>

        {/* 8–9. Upcoming obligations + recent transactions */}
        <section className="grid gap-4 lg:grid-cols-2" aria-label={tl('الالتزامات والعمليات')}>
          <UpcomingObligations data={data} />
          <RecentActivity entries={ledger.data} loading={ledger.isPending} />
        </section>
      </div>
    </MoneyCurrency>
  );
}

/**
 * The stock market in the investments section: the stock page's own figures
 * (portfolios valued at the latest recorded price, unpriced holdings at cost)
 * plus the savings clouds' actual balance — the same amounts added to
 * «الاستثمارات» and «صافي الثروة». The price basis is always stated.
 */
function StockInvestmentsCard({ stocks }: { stocks: DashboardOverview['investments']['stocks'] }) {
  const total = Money.of(stocks.value).plus(stocks.clouds.value);
  const priceNote =
    stocks.unpricedHoldings > 0
      ? tl('{0} سهم بلا سعر (محسوب بالتكلفة)', [stocks.unpricedHoldings])
      : stocks.latestPriceDate
        ? tl('بآخر سعر مسجل {0}{1}', [formatShortDate(stocks.latestPriceDate), stocks.staleHoldings ? tl(' · {0} سعر قديم', [stocks.staleHoldings]) : ''])
        : tl('لا توجد أسهم مملوكة');
  return (
    <Link to="/investments" className="block rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
      <Card interactive className="h-full p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[13px] font-semibold text-slate-500 dark:text-slate-400">{tl('البورصة وسحابات الادخار')}</p>
          <span className="grid size-8 place-items-center rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
            <CandlestickChart className="size-4" />
          </span>
        </div>
        <p className="mt-2.5 text-[22px] font-extrabold tracking-tight text-slate-900 sm:text-2xl dark:text-white">
          <MoneyText value={total.toString()} />
        </p>
        <p className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
          <span>
            {tl('محافظ')}{' '}<MoneyText value={stocks.value} />
          </span>
          {Money.of(stocks.clouds.value).isPositive() && (
            <span>
              {tl('· سحابات')}{' '}<MoneyText value={stocks.clouds.value} />
            </span>
          )}
          <span>{tl('· غير محقق')}</span>
          <MoneyText value={stocks.unrealized} signed colored className="font-bold" />
        </p>
        <p className={cn('mt-1 text-[11px]', stocks.unpricedHoldings || stocks.staleHoldings ? 'text-amber-700 dark:text-amber-400' : 'text-slate-500')}>
          {priceNote}
          {stocks.unvaluedPortfolios > 0 && tl(' · {0} محفظة بلا تقييم غير محسوبة', [stocks.unvaluedPortfolios])}
        </p>
      </Card>
    </Link>
  );
}
