import { ChevronLeft, Eye, EyeOff, Moon, Search, Sun } from 'lucide-react';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { Spinner } from '../ui/States';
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
import { BottomNav, MobileHeader } from './mobile/MobileNav';
import { MorePanel } from './mobile/MorePanel';
import { isMoreState, useHistoryLevels, useMobileNav } from './mobile/mobileHistory';
import { t as tl } from '@pfm/shared';

type Theme = 'light' | 'dark';

/** Dark-first: dark unless the user chose light (a per-browser preference). */
function useTheme(): [Theme, () => void, (theme: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(() => readStored<Theme | null>('pfm.theme', null) ?? 'dark');
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0b0d10' : '#f6f7f9');
    writeStored('pfm.theme', theme);
  }, [theme]);
  return [theme, () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')), setTheme];
}

function useSidebarCollapsed(): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState<boolean>(() => readStored<boolean>('pfm.sidebarCollapsed', false));
  useEffect(() => writeStored('pfm.sidebarCollapsed', collapsed), [collapsed]);
  return [collapsed, () => setCollapsed((c) => !c)];
}

// Desktop header (lg and up) buttons.
const iconButton =
  'grid size-10 shrink-0 place-items-center rounded-xl text-slate-500 transition-colors hover:bg-slate-200/60 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white';

/**
 * The signed-in app's frame.
 * - Desktop (lg and up): the sidebar and the top bar, as before.
 * - Phones and tablets: the mobile header, the bottom navigation (with the
 *   «إضافة» sheet) and the «المزيد» screen, which lists every sidebar page.
 */
export function AppShell() {
  const [addOpen, setAddOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [theme, toggleTheme, setTheme] = useTheme();
  const [collapsed, toggleCollapsed] = useSidebarCollapsed();
  const location = useLocation();
  // «المزيد» is a history entry (mobileHistory): Back closes it, and Back from a page opened there shows it again.
  useHistoryLevels();
  const { openMore, closeMore } = useMobileNav();
  const moreOpen = isMoreState(location.state);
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

  // From «المزيد», search opens over it (a result opens above it, so Back returns there).
  const openSearch = useCallback(() => setSearchOpen(true), []);

  // Global search: Ctrl/⌘ + K anywhere in the app.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openSearch();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [openSearch]);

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

      <div className="flex min-w-0 flex-col">
        {/* Phones and tablets */}
        <MobileHeader current={current} moreOpen={moreOpen} amountsHidden={amountsHidden} onTogglePrivacy={() => setAmountsHidden(!amountsHidden)} onSearch={openSearch} />

        {/* Desktop */}
        <header className="sticky top-0 z-30 hidden border-b border-slate-200/70 bg-slate-50/80 backdrop-blur-md lg:block print:hidden dark:border-slate-800/80 dark:bg-slate-950/75">
          <div className="mx-auto flex h-16 max-w-7xl items-center gap-3 px-6">
            <div className="min-w-0">
              {group && (
                <nav aria-label={tl('مسار التنقل')} className="flex items-center gap-1 text-[11px] font-medium text-slate-400">
                  <span>{group}</span>
                  <ChevronLeft className="size-3" aria-hidden />
                  <span className="text-slate-500 dark:text-slate-400">{current?.label}</span>
                </nav>
              )}
              <h1 className="truncate text-lg font-extrabold leading-7 tracking-tight text-slate-900 dark:text-white">{current?.label ?? tl('مالي')}</h1>
            </div>
            <div className="ms-auto flex items-center gap-2">
              {current?.usesPeriod && <PeriodSelector mode={current.periodMode ?? 'month'} />}
              <button type="button" onClick={openSearch} className={iconButton} aria-label={tl('بحث (Ctrl+K)')} title={tl('بحث (Ctrl+K)')}>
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
              <button type="button" onClick={toggleTheme} className={iconButton} aria-label={theme === 'dark' ? tl('الوضع الفاتح') : tl('الوضع الداكن')}>
                {theme === 'dark' ? <Sun className="size-[18px]" /> : <Moon className="size-[18px]" />}
              </button>
            </div>
          </div>
        </header>
        {/* Bottom padding keeps the end of every page scrollable clear of the bottom navigation (phones, tablets) or the quick-action button (desktop). */}
        {/* Re-keyed on a privacy toggle too: every amount on the page is drawn again, from the cache (no refetch). */}
        <main
          key={`${location.pathname}|${amountsHidden ? 'hidden' : 'shown'}`}
          className="mx-auto w-full max-w-7xl flex-1 animate-fade-up px-4 pb-[calc(var(--mobile-nav-h)+env(safe-area-inset-bottom)+1.5rem)] pt-3 sm:px-6 sm:pt-4 lg:pb-28 lg:pt-6 print:max-w-none print:animate-none print:p-0"
        >
          <PageErrorBoundary>
            {/* Pages load on first visit (App.tsx): the shell stays while the page's chunk arrives. */}
            <Suspense fallback={<Spinner />}>
              <Outlet />
            </Suspense>
          </PageErrorBoundary>
          <GamificationListener />
        </main>
        {moreOpen && <MorePanel onClose={closeMore} onSearch={openSearch} theme={{ dark: theme === 'dark', set: (dark) => setTheme(dark ? 'dark' : 'light') }} />}
        <BottomNav
          moreOpen={moreOpen}
          onMore={moreOpen ? closeMore : openMore}
          onAdd={() => {
            closeMore();
            setAddOpen(true);
          }}
        />
        <QuickActions suspended={moreOpen || searchOpen} sheetOpen={addOpen} onSheetClose={() => setAddOpen(false)} />
        <SearchDialog open={searchOpen} onClose={() => setSearchOpen(false)} />
        <FeatureTour />
      </div>
    </div>
  );
}
