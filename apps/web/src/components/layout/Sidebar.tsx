import { LogOut, Moon, PanelRightClose, PanelRightOpen, Search, Sun } from 'lucide-react';
import { type FocusEvent, type MouseEvent, type ReactNode, createContext, useCallback, useContext, useState } from 'react';
import { createPortal } from 'react-dom';
import { NavLink } from 'react-router';
import { cn } from '../../lib/cn';
import { useUpdatesUnread } from '../../features/updates/hooks';
import { useAuth } from '../../state/auth';
import { ADMIN_NAVIGATION, APP_HOME, NAVIGATION, type NavItem, SECONDARY_NAVIGATION } from './navigation';
import { t } from '@pfm/shared';
import { MallySymbol } from '../brand/MallyLogo';
import { Avatar, accountLabel } from '../../features/settings/avatar';

/**
 * Tooltips for the collapsed sidebar. Rendered fixed (in a portal) so the
 * sidebar's scroll container cannot clip them; placed to the inline-end
 * side of the item (the left in RTL), vertically centred.
 */
type TipHandlers = { show: (e: MouseEvent<HTMLElement> | FocusEvent<HTMLElement>, label: string) => void; hide: () => void };
const TipContext = createContext<TipHandlers | null>(null);

function useCollapsedTip(collapsed: boolean, label: string) {
  const tip = useContext(TipContext);
  if (!collapsed || !tip) return {};
  return {
    // The collapsed sidebar has its own side tooltips: the app-wide icon tooltip stays out of the way.
    'data-no-tooltip': '',
    onMouseEnter: (e: MouseEvent<HTMLElement>) => tip.show(e, label),
    onFocus: (e: FocusEvent<HTMLElement>) => tip.show(e, label),
    onMouseLeave: tip.hide,
    onBlur: tip.hide,
  };
}

function TipLayer({ children }: { children: ReactNode }) {
  const [tip, setTip] = useState<{ label: string; top: number; right: number } | null>(null);
  const show = useCallback((e: MouseEvent<HTMLElement> | FocusEvent<HTMLElement>, label: string) => {
    const r = e.currentTarget.getBoundingClientRect();
    setTip({ label, top: r.top + r.height / 2, right: window.innerWidth - r.left + 10 });
  }, []);
  const hide = useCallback(() => setTip(null), []);
  return (
    <TipContext.Provider value={{ show, hide }}>
      {children}
      {tip &&
        createPortal(
          <div
            role="tooltip"
            className="pointer-events-none fixed z-[70] -translate-y-1/2 animate-fade-in whitespace-nowrap rounded-md bg-slate-900 px-2 py-1 text-xs font-semibold text-white shadow-pop dark:bg-slate-700"
            style={{ top: tip.top, right: tip.right }}
          >
            {tip.label}
          </div>,
          document.body,
        )}
    </TipContext.Provider>
  );
}

export function Brand({ collapsed = false }: { collapsed?: boolean }) {
  return (
    <div className={cn('flex min-w-0 items-center gap-3', collapsed ? 'justify-center' : 'px-2')}>
      <MallySymbol className="size-9" />
      {!collapsed && (
        <div className="min-w-0 leading-tight">
          <p className="text-[15px] font-extrabold tracking-tight text-slate-900 dark:text-white">{t('مالي')}</p>
          <p className="truncate text-[11px] text-slate-500">{t('إدارة الأموال الشخصية')}</p>
        </div>
      )}
    </div>
  );
}

/** One height, gap and focus ring for every sidebar row (links, sign-out). */
const ROW = 'group relative flex items-center gap-2.5 rounded-lg text-[13.5px] leading-5 outline-none transition-[background-color,color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-brand-500/40';
const ROW_SIZE = (collapsed: boolean) => (collapsed ? 'mx-auto size-9 justify-center' : 'h-9 px-2.5');
const ROW_IDLE = 'font-medium text-slate-600 hover:bg-slate-100/60 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/35 dark:hover:text-slate-100';
const ICON_IDLE = 'text-slate-400 group-hover:text-slate-600 dark:text-slate-500 dark:group-hover:text-slate-300';

function NavEntry({ item, collapsed, onNavigate, dot = false }: { item: NavItem; collapsed: boolean; onNavigate?: () => void; dot?: boolean }) {
  const { path, label, icon: Icon, ready } = item;
  const tipProps = useCollapsedTip(collapsed, label);
  return (
    <NavLink
      to={path}
      end={path === APP_HOME || path === '/admin'}
      onClick={onNavigate}
      {...tipProps}
      aria-label={collapsed ? label : undefined}
      className={({ isActive }) =>
        cn(
          ROW,
          ROW_SIZE(collapsed),
          // Active route: tinted surface + a short accent bar just inside the inline-start edge (expanded only;
          // collapsed items are centred, so the surface alone marks them).
          collapsed
            ? 'before:hidden'
            : 'before:absolute before:start-0 before:top-1/2 before:h-4 before:w-[3px] before:-translate-y-1/2 before:rounded-full before:bg-brand-500 before:transition-transform before:duration-200',
          isActive
            ? 'bg-slate-100 font-semibold text-slate-900 shadow-[inset_0_0_0_1px_rgb(226_232_240/0.7)] before:scale-y-100 dark:bg-slate-800/80 dark:text-white dark:shadow-[inset_0_0_0_1px_rgb(51_65_85/0.45)]'
            : cn(ROW_IDLE, 'before:scale-y-0'),
        )
      }
    >
      {({ isActive }) => (
        <>
          <Icon
            className={cn('size-[18px] shrink-0 transition-colors duration-150', isActive ? 'text-brand-600 dark:text-brand-400' : ICON_IDLE)}
            aria-hidden
          />
          {!collapsed && <span className="flex-1 truncate">{label}</span>}
          {dot && (
            // Something new on this page (e.g. updates published since the last visit).
            <span className={cn('size-2 shrink-0 rounded-full bg-brand-500', collapsed && 'absolute end-2 top-2')}>
              <span className="sr-only">{t('جديد')}</span>
            </span>
          )}
          {!collapsed && !ready && (
            <span className="shrink-0 rounded-full bg-slate-100 px-1.5 py-px text-[10px] font-medium text-slate-400 dark:bg-slate-800">{t('قريباً')}</span>
          )}
        </>
      )}
    </NavLink>
  );
}

export const ADMIN_DISPLAY_ORDER = ['/admin', '/admin/users', '/admin/analytics', '/admin/gamification', '/admin/market', '/admin/sms-templates', '/admin/app-banners', '/admin/system', '/admin/announcements', '/admin/updates', '/admin/billing', '/admin/security'];

export function SidebarNav({ onNavigate, collapsed = false }: { onNavigate?: () => void; collapsed?: boolean }) {
  const { user } = useAuth();
  // Administrators see the platform group first, in display order (overview, users, analytics, gamification).
  const groups = user?.role === 'admin' ? [{ ...ADMIN_NAVIGATION, items: ADMIN_DISPLAY_ORDER.map((p) => ADMIN_NAVIGATION.items.find((i) => i.path === p)!) }, ...NAVIGATION] : NAVIGATION;
  return (
    <nav aria-label={t('القائمة الرئيسية')} className="flex flex-col gap-4">
      {groups.map((group) => (
        <div key={group.title}>
          <GroupTitle title={group.title} collapsed={collapsed} />
          <ul className="flex flex-col gap-0.5">
            {group.items.map((item) => (
              <li key={item.path}>
                <NavEntry item={item} collapsed={collapsed} onNavigate={onNavigate} />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/** A group's heading: its title, or a short rule when the sidebar is collapsed. */
function GroupTitle({ title, collapsed }: { title: string; collapsed: boolean }) {
  return collapsed ? (
    <div className="mx-auto mb-1.5 h-px w-6 bg-slate-200 dark:bg-slate-800" aria-hidden />
  ) : (
    <p className="mb-1 px-2.5 text-[11px] font-semibold tracking-wide text-slate-400 dark:text-slate-500">{title}</p>
  );
}

/** Settings + help + sign out: the last group, flowing right after the main navigation. */
export function SidebarFooter({ onNavigate, collapsed = false }: { onNavigate?: () => void; collapsed?: boolean }) {
  const { user, logout } = useAuth();
  const unreadUpdates = useUpdatesUnread(!!user);
  return (
    <div>
      <GroupTitle title={SECONDARY_NAVIGATION.title} collapsed={collapsed} />
      <ul className="flex flex-col gap-0.5" aria-label={SECONDARY_NAVIGATION.title}>
        {SECONDARY_NAVIGATION.items.map((item) => (
          <li key={item.path}>
            <NavEntry item={item} collapsed={collapsed} onNavigate={onNavigate} dot={item.path === '/updates' && (unreadUpdates.data ?? 0) > 0} />
          </li>
        ))}
        {user && (
          <li>
            <SignOutEntry collapsed={collapsed} onSignOut={logout} />
          </li>
        )}
      </ul>
      {user && <AccountEntry user={user} collapsed={collapsed} onNavigate={onNavigate} />}
    </div>
  );
}

/** Who is signed in: the photo (or initials), name and email, opening the account settings. */
function AccountEntry({ user, collapsed, onNavigate }: { user: NonNullable<ReturnType<typeof useAuth>['user']>; collapsed: boolean; onNavigate?: () => void }) {
  const name = accountLabel(user);
  const tipProps = useCollapsedTip(collapsed, name);
  return (
    <NavLink
      to="/settings/account"
      onClick={onNavigate}
      {...tipProps}
      aria-label={collapsed ? `${name} — ${t('الحساب')}` : undefined}
      className={cn(
        'mt-3 flex items-center gap-2.5 rounded-xl border border-slate-200/80 outline-none transition-colors hover:bg-slate-100/60 focus-visible:ring-2 focus-visible:ring-brand-500/40 dark:border-slate-800 dark:hover:bg-slate-800/35',
        collapsed ? 'mx-auto size-11 justify-center border-transparent dark:border-transparent' : 'p-2',
      )}
    >
      <Avatar user={user} className="size-8 text-sm" />
      {!collapsed && (
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-[13px] font-semibold text-slate-900 dark:text-white">{name}</span>
          {name !== user.email && (
            <span dir="ltr" className="block truncate text-end text-[11px] text-slate-500">
              {user.email}
            </span>
          )}
        </span>
      )}
    </NavLink>
  );
}

function SignOutEntry({ collapsed, onSignOut }: { collapsed: boolean; onSignOut: () => void }) {
  const label = t('تسجيل الخروج');
  const tipProps = useCollapsedTip(collapsed, label);
  return (
    <button
      type="button"
      onClick={onSignOut}
      {...tipProps}
      aria-label={collapsed ? label : undefined}
      className={cn(ROW, ROW_SIZE(collapsed), collapsed ? '' : 'w-full', ROW_IDLE)}
    >
      <LogOut className={cn('size-[18px] shrink-0 transition-colors duration-150', ICON_IDLE)} aria-hidden />
      {!collapsed && <span className="flex-1 truncate text-start">{label}</span>}
    </button>
  );
}

/** Full sidebar body: identity on top, then every group (main and secondary) in one scrolling region. */
export function SidebarContent({
  collapsed = false,
  onNavigate,
  onToggleCollapsed,
  onSearch,
  theme,
}: {
  collapsed?: boolean;
  onNavigate?: () => void;
  onToggleCollapsed?: () => void;
  /** Shows a search row under the brand (the phone menu, where the header has no room for it). */
  onSearch?: () => void;
  /** With onSearch: a light/dark switch beside it, for phones under 400px whose header has no room for one. */
  theme?: { dark: boolean; onToggle: () => void };
}) {
  return (
    <TipLayer>
      <div className="flex h-full flex-col gap-4">
        <div className={cn('flex items-center', collapsed ? 'flex-col gap-3' : 'justify-between gap-2')}>
          <Brand collapsed={collapsed} />
          {onToggleCollapsed && <CollapseToggle collapsed={collapsed} onToggle={onToggleCollapsed} />}
        </div>
        {onSearch && (
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onSearch}
              className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-500 transition hover:border-slate-300 hover:text-slate-800 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400 dark:hover:text-white"
            >
              <Search className="size-4 shrink-0" aria-hidden />
              <span className="truncate">{t('ابحث في حسابك…')}</span>
            </button>
            {theme && (
              <button
                type="button"
                onClick={theme.onToggle}
                className="grid size-11 shrink-0 place-items-center rounded-xl border border-slate-200 bg-slate-50 text-slate-500 transition hover:border-slate-300 hover:text-slate-800 min-[400px]:hidden dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400 dark:hover:text-white"
                aria-label={theme.dark ? t('الوضع الفاتح') : t('الوضع الداكن')}
              >
                {theme.dark ? <Sun className="size-[18px]" /> : <Moon className="size-[18px]" />}
              </button>
            )}
          </div>
        )}
        <div className={cn('-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-1 pb-1', collapsed && 'overflow-x-hidden')}>
          <SidebarNav collapsed={collapsed} onNavigate={onNavigate} />
          <SidebarFooter collapsed={collapsed} onNavigate={onNavigate} />
        </div>
      </div>
    </TipLayer>
  );
}

function CollapseToggle({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const label = collapsed ? t('توسيع القائمة') : t('طي القائمة');
  const tipProps = useCollapsedTip(collapsed, label);
  return (
    <button
      type="button"
      onClick={onToggle}
      {...tipProps}
      title={collapsed ? undefined : label}
      aria-label={label}
      aria-expanded={!collapsed}
      className="grid size-8 shrink-0 place-items-center rounded-lg text-slate-400 outline-none ring-1 ring-inset ring-slate-200/80 transition-[background-color,color,box-shadow] duration-150 hover:bg-slate-100 hover:text-slate-700 focus-visible:ring-2 focus-visible:ring-brand-500/40 active:scale-95 dark:ring-slate-800 dark:hover:bg-slate-800 dark:hover:text-slate-200"
    >
      {/* key: the icon fades in when it swaps */}
      {collapsed ? (
        <PanelRightOpen key="open" className="size-[17px] animate-fade-in" aria-hidden />
      ) : (
        <PanelRightClose key="close" className="size-[17px] animate-fade-in" aria-hidden />
      )}
    </button>
  );
}
