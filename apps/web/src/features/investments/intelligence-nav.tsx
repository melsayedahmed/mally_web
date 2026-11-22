/**
 * Investment Intelligence's own menu: all nine pages from the start. Built
 * pages are links; planned ones are shown, disabled and marked "coming soon".
 * The portfolio and stock pages need an id: they open the portfolio / stock
 * in view, else the first one, and are disabled (with the reason) when there
 * is none yet. This menu lives inside the stock section only, never in the
 * app's sidebar.
 */
import { t } from '@pfm/shared';
import { Bot, BriefcaseBusiness, ChartLine, FlaskConical, Gauge, LayoutDashboard, type LucideIcon, Newspaper, NotebookPen, Radar, Settings2, ShieldAlert } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router';
import { segment, segmented } from '../../components/ui/Filters';
import { cn } from '../../lib/cn';
import { useCommandCenter, usePortfolioIntelligence } from './hooks';

export const INTELLIGENCE_BASE = '/investments/intelligence';
export const intelligencePortfolioPath = (id: number) => `${INTELLIGENCE_BASE}/portfolios/${id}`;
export const intelligenceStockPath = (id: number) => `${INTELLIGENCE_BASE}/stocks/${id}`;

export type IntelligencePageKey = 'center' | 'portfolio' | 'performance' | 'trading' | 'stock' | 'news' | 'risk' | 'scanner' | 'copilot' | 'lab' | 'settings';

export interface IntelligenceNavItem {
  key: IntelligencePageKey;
  label: string;
  icon: LucideIcon;
  /** Where it opens; null when it can't open (planned, or nothing to show yet). */
  to: string | null;
  planned: boolean;
  /** Why a built page can't open yet (no portfolio / no stock). */
  reason?: string;
}

const PAGES: { key: IntelligencePageKey; label: string; icon: LucideIcon; planned: boolean }[] = [
  { key: 'center', label: t('مركز قيادة الاستثمار'), icon: LayoutDashboard, planned: false },
  { key: 'portfolio', label: t('ذكاء المحفظة'), icon: BriefcaseBusiness, planned: false },
  { key: 'performance', label: t('قياس الأداء'), icon: Gauge, planned: false },
  { key: 'trading', label: t('إحصائيات التداول'), icon: NotebookPen, planned: false },
  { key: 'stock', label: t('التحليل المعمق للسهم'), icon: ChartLine, planned: false },
  { key: 'news', label: t('ذكاء السوق والأخبار'), icon: Newspaper, planned: false },
  { key: 'risk', label: t('إدارة المخاطر والخروج'), icon: ShieldAlert, planned: false },
  { key: 'scanner', label: t('الإشارات الكمية وماسح السوق'), icon: Radar, planned: false },
  { key: 'copilot', label: t('مساعد الاستثمار الذكي'), icon: Bot, planned: true },
  { key: 'lab', label: t('مختبر الاستراتيجيات والاختبار التاريخي'), icon: FlaskConical, planned: false },
  { key: 'settings', label: t('إعدادات الذكاء'), icon: Settings2, planned: false },
];

export const INTELLIGENCE_SETTINGS_PATH = `${INTELLIGENCE_BASE}/settings`;
export const INTELLIGENCE_SCANNER_PATH = `${INTELLIGENCE_BASE}/scanner`;
export const INTELLIGENCE_RISK_PATH = `${INTELLIGENCE_BASE}/risk`;
export const INTELLIGENCE_NEWS_PATH = `${INTELLIGENCE_BASE}/news`;
export const INTELLIGENCE_LAB_PATH = `${INTELLIGENCE_BASE}/strategy-lab`;
export const INTELLIGENCE_PERFORMANCE_PATH = `${INTELLIGENCE_BASE}/performance`;
export const INTELLIGENCE_TRADING_PATH = `${INTELLIGENCE_BASE}/trading`;
/** Trading statistics of one portfolio (the page opens the first one without it). */
export const intelligenceTradingPath = (portfolioId: number | null) => (portfolioId ? `${INTELLIGENCE_TRADING_PATH}?portfolio=${portfolioId}` : INTELLIGENCE_TRADING_PATH);
/** Performance measurement of one portfolio (the page opens the first one without it). */
export const intelligencePerformancePath = (portfolioId: number | null) => (portfolioId ? `${INTELLIGENCE_PERFORMANCE_PATH}?portfolio=${portfolioId}` : INTELLIGENCE_PERFORMANCE_PATH);
/** The Risk & Exit Manager for one portfolio (the page opens the first one without it). */
export const intelligenceRiskPath = (portfolioId: number | null) => (portfolioId ? `${INTELLIGENCE_RISK_PATH}?portfolio=${portfolioId}` : INTELLIGENCE_RISK_PATH);

/** The nine entries, with where each opens given the portfolio and stock in view (pure, for tests). */
export function intelligenceNavItems(portfolioId: number | null, assetId: number | null): IntelligenceNavItem[] {
  return PAGES.map((p) => {
    if (p.planned) return { ...p, to: null };
    if (p.key === 'center') return { ...p, to: INTELLIGENCE_BASE };
    if (p.key === 'settings') return { ...p, to: INTELLIGENCE_SETTINGS_PATH };
    if (p.key === 'scanner') return { ...p, to: INTELLIGENCE_SCANNER_PATH };
    if (p.key === 'news') return { ...p, to: INTELLIGENCE_NEWS_PATH };
    if (p.key === 'lab') return { ...p, to: INTELLIGENCE_LAB_PATH };
    if (p.key === 'risk') return portfolioId ? { ...p, to: intelligenceRiskPath(portfolioId) } : { ...p, to: null, reason: t('لا توجد محفظة استثمارية بعد') };
    if (p.key === 'performance') return portfolioId ? { ...p, to: intelligencePerformancePath(portfolioId) } : { ...p, to: null, reason: t('لا توجد محفظة استثمارية بعد') };
    if (p.key === 'trading') return portfolioId ? { ...p, to: intelligenceTradingPath(portfolioId) } : { ...p, to: null, reason: t('لا توجد محفظة استثمارية بعد') };
    if (p.key === 'portfolio') return portfolioId ? { ...p, to: intelligencePortfolioPath(portfolioId) } : { ...p, to: null, reason: t('لا توجد محفظة استثمارية بعد') };
    return assetId ? { ...p, to: intelligenceStockPath(assetId) } : { ...p, to: null, reason: t('لا يوجد سهم مفتوح بعد') };
  });
}

/** Which page a path is. */
export function intelligencePageOf(path: string): IntelligencePageKey {
  if (path.startsWith(`${INTELLIGENCE_BASE}/portfolios/`)) return 'portfolio';
  if (path.startsWith(`${INTELLIGENCE_BASE}/stocks/`)) return 'stock';
  if (path === INTELLIGENCE_SETTINGS_PATH) return 'settings';
  if (path === INTELLIGENCE_SCANNER_PATH || path.startsWith(`${INTELLIGENCE_SCANNER_PATH}/`)) return 'scanner';
  if (path === INTELLIGENCE_RISK_PATH) return 'risk';
  if (path === INTELLIGENCE_PERFORMANCE_PATH) return 'performance';
  if (path === INTELLIGENCE_TRADING_PATH) return 'trading';
  if (path === INTELLIGENCE_LAB_PATH) return 'lab';
  if (path === INTELLIGENCE_NEWS_PATH || path.startsWith(`${INTELLIGENCE_NEWS_PATH}/`)) return 'news';
  return 'center';
}

/** The old single-page links (?portfolio= / ?asset=) and where they live now; null when there is nothing to forward. */
export function legacyIntelligencePath(params: URLSearchParams): string | null {
  const id = (k: string) => {
    const n = Number(params.get(k));
    return Number.isInteger(n) && n > 0 ? n : null;
  };
  const asset = id('asset');
  if (asset) return intelligenceStockPath(asset);
  const portfolio = id('portfolio');
  return portfolio ? intelligencePortfolioPath(portfolio) : null;
}

export function IntelligenceNavView({ items, current }: { items: IntelligenceNavItem[]; current: IntelligencePageKey }) {
  const ref = useRef<HTMLElement>(null);
  // On a narrow screen the menu scrolls sideways: bring the current page into view (only the menu scrolls, never the page).
  // Run again once the web font has loaded: the entries change width then.
  useEffect(() => {
    let live = true;
    const reveal = () => {
      const nav = ref.current;
      const active = nav?.querySelector<HTMLElement>('[aria-current="page"]');
      if (!live || !nav || !active) return;
      const n = nav.getBoundingClientRect();
      const a = active.getBoundingClientRect();
      if (a.left < n.left || a.right > n.right) nav.scrollLeft += a.left - n.left - (n.width - a.width) / 2;
    };
    reveal();
    void document.fonts?.ready.then(() => requestAnimationFrame(reveal));
    return () => {
      live = false;
    };
  }, [current]);
  return (
    // `relative`: the screen-reader-only reasons are absolutely positioned; without it they escape the sideways scroller and widen the page.
    <nav ref={ref} aria-label={t('صفحات ذكاء الاستثمار')} className="relative max-w-full overflow-x-auto">
      {/* Phones and tablets scroll it sideways; wide screens show all nine, wrapped. */}
      <ul className={cn(segmented, 'w-max gap-y-0.5 lg:w-auto lg:flex-wrap')}>
        {items.map(({ key, label, icon: Icon, to, planned, reason }) => (
          <li key={key}>
            {to ? (
              <Link to={to} aria-current={current === key ? 'page' : undefined} className={cn(segment(current === key), 'flex min-h-8 items-center gap-1.5 whitespace-nowrap')}>
                <Icon className="size-4 shrink-0" aria-hidden />
                <span>{label}</span>
              </Link>
            ) : (
              <span aria-disabled="true" title={planned ? t('قريبًا') : reason} className={cn(segment(false), 'flex min-h-8 cursor-not-allowed items-center gap-1.5 whitespace-nowrap opacity-60 hover:text-slate-500 dark:hover:text-slate-500')}>
                <Icon className="size-4 shrink-0" aria-hidden />
                <span>{label}</span>
                {planned && <span className="rounded-full bg-slate-200 px-1.5 py-px text-[10px] font-bold text-slate-600 dark:bg-slate-700 dark:text-slate-300">{t('قريبًا')}</span>}
                {!planned && reason && <span className="sr-only">{reason}</span>}
              </span>
            )}
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** The menu with its defaults: the portfolio / stock in view, else the first portfolio and its first open holding. */
export function IntelligenceNav({ portfolioId, assetId }: { portfolioId?: number | null; assetId?: number | null }) {
  const path = useLocation().pathname;
  const center = useCommandCenter();
  const pid = portfolioId ?? center.data?.portfolios[0]?.portfolioId ?? null;
  const portfolio = usePortfolioIntelligence(assetId ? null : pid);
  const aid = assetId ?? portfolio.data?.holdings[0]?.assetId ?? null;
  return <IntelligenceNavView items={intelligenceNavItems(pid, aid)} current={intelligencePageOf(path)} />;
}
