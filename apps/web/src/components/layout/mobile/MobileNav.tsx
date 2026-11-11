/**
 * Phones and tablets (under lg, where the desktop sidebar takes over): the
 * signed-in app's header and bottom navigation.
 *
 * Bottom navigation: الرئيسية · العمليات · [+ إضافة] · المحافظ · المزيد.
 * Every page keeps its own path; «المزيد» lists every page of the sidebar
 * (MorePanel), so nothing the desktop reaches is out of reach here.
 */
import { t } from '@pfm/shared';
import { ChevronRight, Eye, EyeOff, LayoutGrid, List, type LucideIcon, House, Plus, Search, Wallet } from 'lucide-react';
import { useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { cn } from '../../../lib/cn';
import { NotificationBell } from '../../../features/notifications/NotificationBell';
import { APP_HOME, type NavItem } from '../navigation';
import { PeriodPill } from './PeriodSheet';

interface MobileTab {
  key: string;
  path: string;
  label: string;
  icon: LucideIcon;
  /** Pages that belong to the tab (it shows as current on them). */
  match: string[];
}

/**
 * «العمليات» opens the month's transactions (/current-month); the income,
 * expense and transfer pages belong to it too.
 */
export const MOBILE_TABS: MobileTab[] = [
  { key: 'home', path: APP_HOME, label: t('الرئيسية'), icon: House, match: [APP_HOME] },
  { key: 'tx', path: '/current-month', label: t('العمليات'), icon: List, match: ['/current-month', '/income', '/expenses', '/transfers'] },
  { key: 'wallets', path: '/wallets', label: t('المحافظ'), icon: Wallet, match: ['/wallets'] },
];

const matches = (pathname: string, path: string) => pathname === path || pathname.startsWith(`${path}/`);
/** The tab a page belongs to, if any (other pages belong to «المزيد»). */
export const tabOf = (pathname: string) => MOBILE_TABS.find((tab) => tab.match.some((p) => matches(pathname, p)));
/** A tab's own page: no back button there. */
const isTabRoot = (pathname: string) => MOBILE_TABS.some((tab) => tab.path === pathname);

export const mobileIconButton =
  'grid size-10 min-[430px]:size-11 shrink-0 place-items-center rounded-xl text-slate-500 transition-colors hover:bg-slate-200/60 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white';

/** Back: to the previous page in this tab's history, or the dashboard when the page was opened directly (a link, a notification). */
function useBack() {
  const navigate = useNavigate();
  return () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) navigate(-1);
    else navigate(APP_HOME);
  };
}

export function MobileHeader({
  current,
  moreOpen,
  amountsHidden,
  onTogglePrivacy,
  onSearch,
}: {
  current: NavItem | undefined;
  moreOpen: boolean;
  amountsHidden: boolean;
  onTogglePrivacy: () => void;
  onSearch: () => void;
}) {
  const { pathname } = useLocation();
  const back = useBack();
  const home = !moreOpen && pathname === APP_HOME;
  const root = moreOpen || isTabRoot(pathname);
  // A tab's own page is titled by its tab (Claude Design: «العمليات», not «معاملات الشهر»).
  const tabTitle = MOBILE_TABS.find((tab) => tab.path === pathname)?.label;
  const title = moreOpen ? t('المزيد') : (tabTitle ?? current?.label ?? t('مالي'));
  const period = !moreOpen && current?.usesPeriod;

  return (
    <header className="sticky top-0 z-30 bg-slate-50 pt-[env(safe-area-inset-top)] lg:hidden print:hidden dark:bg-slate-950">
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-1 px-4 max-[359px]:px-3 min-[430px]:gap-2 sm:px-6">
        {!root && (
          <button type="button" onClick={back} className={cn(mobileIconButton, '-ms-1.5 text-slate-900 dark:text-white')} aria-label={t('رجوع')}>
            <ChevronRight className="size-6" />
          </button>
        )}
        {home ? (
          // The dashboard shows the brand mark; its title stays for screen readers.
          <h1 className="me-1 shrink-0">
            <span aria-hidden className="grid size-[34px] place-items-center rounded-[10px] bg-gradient-to-br from-brand-400 to-brand-700 text-lg font-extrabold text-white">
              {t('م')}
            </span>
            <span className="sr-only">{title}</span>
          </h1>
        ) : (
          <h1 className={cn('me-1 min-w-0 truncate font-extrabold text-slate-900 dark:text-white', root ? 'text-xl' : 'text-[17px]')}>{title}</h1>
        )}
        {period && <PeriodPill mode={current.periodMode ?? 'month'} arrows={home ? 'from-390' : 'from-430'} />}
        <span className="flex-1" />
        <button type="button" onClick={onSearch} className={cn(mobileIconButton, home ? 'hidden min-[360px]:grid' : 'hidden md:grid')} aria-label={t('بحث')}>
          <Search className="size-[22px]" />
        </button>
        <button
          type="button"
          onClick={onTogglePrivacy}
          className={cn(mobileIconButton, amountsHidden && 'bg-brand-500/12 text-brand-700 dark:bg-brand-400/14 dark:text-brand-400')}
          aria-pressed={amountsHidden}
          aria-label={amountsHidden ? t('إظهار المبالغ') : t('إخفاء المبالغ')}
        >
          {amountsHidden ? <EyeOff className="size-[22px]" /> : <Eye className="size-[22px]" />}
        </button>
        <div className={cn(!root && 'hidden md:block')}>
          <NotificationBell buttonClass={mobileIconButton} />
        </div>
      </div>
    </header>
  );
}

export function BottomNav({ moreOpen, onMore, onAdd, onTab }: { moreOpen: boolean; onMore: () => void; onAdd: () => void; onTab: () => void }) {
  const { pathname } = useLocation();
  const currentTab = moreOpen ? undefined : tabOf(pathname);

  // While it shows, toasts and the install banner sit above it (index.css).
  useEffect(() => {
    document.documentElement.dataset.mobileNav = '';
    return () => {
      delete document.documentElement.dataset.mobileNav;
    };
  }, []);

  const item = (active: boolean) =>
    cn('flex min-w-0 flex-1 flex-col items-center justify-center gap-[3px] pt-1.5 outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 rounded-xl', active ? 'text-brand-700 dark:text-brand-400' : 'text-slate-500 dark:text-slate-400');
  const pill = (active: boolean) => cn('grid h-[30px] w-[54px] place-items-center rounded-full transition-colors', active && 'bg-brand-500/12 dark:bg-brand-400/14');
  const label = (active: boolean) => cn('whitespace-nowrap text-[11px]', active ? 'font-extrabold' : 'font-semibold');

  const tabLink = (tab: MobileTab) => {
    const active = currentTab?.key === tab.key;
    const Icon = tab.icon;
    return (
      <Link key={tab.key} to={tab.path} onClick={onTab} aria-current={active ? 'page' : undefined} className={item(active)}>
        <span className={pill(active)}>
          <Icon className="size-[22px]" strokeWidth={active ? 2.2 : 1.9} aria-hidden />
        </span>
        <span className={label(active)}>{tab.label}</span>
      </Link>
    );
  };
  // «المزيد» is current while it is open, and on every page that belongs to no other tab.
  const moreActive = moreOpen || !tabOf(pathname);

  return (
    <nav
      aria-label={t('التنقل الرئيسي')}
      className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden print:hidden dark:border-slate-800 dark:bg-[#101317]/95"
    >
      <div className="mx-auto flex h-[var(--mobile-nav-h)] max-w-xl items-stretch px-1.5">
        {MOBILE_TABS.slice(0, 2).map(tabLink)}
        <div className="flex flex-1 flex-col items-center gap-[3px]">
          <button
            type="button"
            onClick={onAdd}
            aria-label={t('إضافة عملية')}
            aria-haspopup="dialog"
            className="-mt-5 grid size-[58px] place-items-center rounded-[19px] bg-brand-600 text-white shadow-[0_0_0_5px_var(--color-slate-50),0_10px_22px_rgb(11_138_109/0.38)] transition-transform outline-none focus-visible:ring-4 focus-visible:ring-brand-500/40 active:scale-95 dark:shadow-[0_0_0_5px_var(--color-slate-950),0_10px_22px_rgb(11_138_109/0.38)]"
          >
            <Plus className="size-7" strokeWidth={2.4} aria-hidden />
          </button>
          <span aria-hidden className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
            {t('إضافة')}
          </span>
        </div>
        {tabLink(MOBILE_TABS[2]!)}
        <button type="button" onClick={onMore} aria-expanded={moreOpen} className={item(moreActive)}>
          <span className={pill(moreActive)}>
            <LayoutGrid className="size-[22px]" strokeWidth={moreActive ? 2.2 : 1.9} aria-hidden />
          </span>
          <span className={label(moreActive)}>{t('المزيد')}</span>
        </button>
      </div>
    </nav>
  );
}
