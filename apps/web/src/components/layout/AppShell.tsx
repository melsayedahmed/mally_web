import { ChevronLeft, Eye, EyeOff, Menu, Moon, Search, Sun, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router';
import { cn } from '../../lib/cn';
import { bindPrivacyAccount, setAmountsHidden, usePrivacy } from '../../lib/privacy';
import { readStored, writeStored } from '../../lib/storage';
import { useAuth } from '../../state/auth';
import { ALL_NAV_ITEMS, navGroupOf } from './navigation';
import { GamificationListener } from '../../features/gamification/GamificationListener';
import { NotificationBell } from '../../features/notifications/NotificationBell';
import { QuickActions } from '../../features/quick-actions/QuickActions';
import { SearchDialog } from '../../features/search/SearchDialog';
import { FeatureTour } from '../../features/getting-started/GettingStarted';
import { PageErrorBoundary } from './PageErrorBoundary';
import { PeriodSelector } from './PeriodSelector';
import { SidebarContent } from './Sidebar';
import { t as tl } from '@pfm/shared';

type Theme = 'light' | 'dark';

/** Dark-first: dark unless the user chose light (a per-browser preference). */
function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => readStored<Theme | null>('pfm.theme', null) ?? 'dark');
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0b0d10' : '#f6f7f9');
    writeStored('pfm.theme', theme);
  }, [theme]);
  return [theme, () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))];
}

function useSidebarCollapsed(): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState<boolean>(() => readStored<boolean>('pfm.sidebarCollapsed', false));
  useEffect(() => writeStored('pfm.sidebarCollapsed', collapsed), [collapsed]);
  return [collapsed, () => setCollapsed((c) => !c)];
}

// Under 400px the header row (menu, month/year, bell, amounts) only fits with 32px buttons.
const iconButton =
  'grid size-9 max-[399px]:size-8 shrink-0 place-items-center rounded-xl sm:size-10 text-slate-500 transition-colors hover:bg-slate-200/60 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white';

export function AppShell() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [theme, toggleTheme] = useTheme();
  const [collapsed, toggleCollapsed] = useSidebarCollapsed();
  const location = useLocation();
  const { user } = useAuth();
  // Privacy mode follows this account's saved choice from the very first render (no flash of amounts).
  bindPrivacyAccount(user?.id ?? null);
  const amountsHidden = usePrivacy();
  // Match whole path segments: '/income' must not match '/income-planning'.
  // Admin pages are only named for administrators (others see "not authorized" without the admin title).
  const current = ALL_NAV_ITEMS.find(
    (i) =>
      (user?.role === 'admin' || !i.path.startsWith('/admin')) &&
      (location.pathname === i.path || location.pathname.startsWith(`${i.path}/`)),
  );
  const group = current ? navGroupOf(current.path) : undefined;

  useEffect(() => {
    if (current) document.title = tl('{0} — مالي', [current.label]);
  }, [current]);

  // Global search: Ctrl/⌘ + K anywhere in the app.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setMobileOpen(false);
        setSearchOpen(true);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // Close the drawer on navigation and on Escape.
  useEffect(() => setMobileOpen(false), [location.pathname]);
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMobileOpen(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mobileOpen]);

  return (
    <div
      className={cn(
        'min-h-dvh transition-[grid-template-columns] duration-200 lg:grid print:block',
        collapsed ? 'lg:grid-cols-[76px_1fr]' : 'lg:grid-cols-[256px_1fr]',
      )}
    >
      {/* Desktop sidebar (right side in RTL) */}
      <aside
        className={cn(
          'sticky top-0 hidden h-dvh border-e border-slate-200/70 bg-white/70 py-5 lg:block print:hidden dark:border-slate-800/80 dark:bg-slate-950',
          collapsed ? 'px-2' : 'px-3',
        )}
      >
        <SidebarContent collapsed={collapsed} onToggleCollapsed={toggleCollapsed} />
      </aside>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label={tl('القائمة')}>
          <div className="absolute inset-0 animate-fade-in bg-slate-950/55 backdrop-blur-[3px]" onClick={() => setMobileOpen(false)} aria-hidden />
          <aside className="absolute inset-y-0 right-0 flex w-[min(19rem,86vw)] animate-drawer-in flex-col bg-white px-3 py-5 shadow-pop dark:bg-slate-950 dark:ring-1 dark:ring-slate-800">
            <button type="button" onClick={() => setMobileOpen(false)} className={cn(iconButton, 'absolute end-3 top-4 size-9')} aria-label={tl('إغلاق القائمة')}>
              <X className="size-5" />
            </button>
            <SidebarContent
              onNavigate={() => setMobileOpen(false)}
              theme={{ dark: theme === 'dark', onToggle: toggleTheme }}
              onSearch={() => {
                setMobileOpen(false);
                setSearchOpen(true);
              }}
            />
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-30 border-b border-slate-200/70 bg-slate-50/80 backdrop-blur-md print:hidden dark:border-slate-800/80 dark:bg-slate-950/75">
          <div className="mx-auto flex h-16 max-w-7xl items-center gap-1 px-2 sm:gap-3 sm:px-6">
            <button type="button" onClick={() => setMobileOpen(true)} className={cn(iconButton, '-ms-2 lg:hidden')} aria-label={tl('فتح القائمة')} aria-expanded={mobileOpen}>
              <Menu className="size-5" />
            </button>
            <div className={cn('min-w-0', current?.usesPeriod && 'hidden sm:block')}>
              {group && (
                <nav aria-label={tl('مسار التنقل')} className="hidden items-center gap-1 text-[11px] font-medium text-slate-400 md:flex">
                  <span>{group}</span>
                  <ChevronLeft className="size-3" aria-hidden />
                  <span className="text-slate-500 dark:text-slate-400">{current?.label}</span>
                </nav>
              )}
              <h1 className="truncate text-lg font-extrabold leading-7 tracking-tight text-slate-900 dark:text-white">{current?.label ?? tl('مالي')}</h1>
            </div>
            <div className="ms-auto flex items-center gap-0.5 sm:gap-2">
              {current?.usesPeriod && <PeriodSelector mode={current.periodMode ?? 'month'} />}
              {/* On phones search lives in the menu (the header has no room); Ctrl/⌘ + K works everywhere. */}
              <button type="button" onClick={() => setSearchOpen(true)} className={cn(iconButton, 'hidden sm:grid')} aria-label={tl('بحث (Ctrl+K)')} title={tl('بحث (Ctrl+K)')}>
                <Search className="size-[18px]" />
              </button>
              <NotificationBell buttonClass={iconButton} />
              <button
                type="button"
                onClick={() => setAmountsHidden(!amountsHidden)}
                className={cn(iconButton, amountsHidden && 'text-brand-600 dark:text-brand-400')}
                aria-pressed={amountsHidden}
                aria-label={amountsHidden ? tl('إظهار المبالغ') : tl('إخفاء المبالغ')}
                title={amountsHidden ? tl('إظهار المبالغ') : tl('إخفاء المبالغ')}
              >
                {amountsHidden ? <EyeOff className="size-[18px]" /> : <Eye className="size-[18px]" />}
              </button>
              {/* Under 400px the theme switch lives in the menu (next to search): the header has no room. */}
              <button type="button" onClick={toggleTheme} className={cn(iconButton, 'max-[399px]:hidden')} aria-label={theme === 'dark' ? tl('الوضع الفاتح') : tl('الوضع الداكن')}>
                {theme === 'dark' ? <Sun className="size-[18px]" /> : <Moon className="size-[18px]" />}
              </button>
            </div>
          </div>
        </header>
        {/* Bottom padding keeps the end of every page scrollable clear of the quick-action button. */}
        {/* Re-keyed on a privacy toggle too: every amount on the page is drawn again, from the cache (no refetch). */}
        <main key={`${location.pathname}|${amountsHidden ? 'hidden' : 'shown'}`} className="mx-auto w-full max-w-7xl flex-1 animate-fade-up px-4 pb-28 pt-5 sm:px-6 sm:pt-6 print:max-w-none print:animate-none print:p-0">
          <PageErrorBoundary>
            <Outlet />
          </PageErrorBoundary>
          <GamificationListener />
        </main>
        <QuickActions suspended={mobileOpen || searchOpen} />
        <SearchDialog open={searchOpen} onClose={() => setSearchOpen(false)} />
        <FeatureTour />
      </div>
    </div>
  );
}
