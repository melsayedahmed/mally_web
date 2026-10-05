import { LogOut, PanelRightClose, PanelRightOpen } from 'lucide-react';
import { type FocusEvent, type MouseEvent, type ReactNode, createContext, useCallback, useContext, useState } from 'react';
import { createPortal } from 'react-dom';
import { NavLink } from 'react-router';
import { cn } from '../../lib/cn';
import { useAuth } from '../../state/auth';
import { ADMIN_NAVIGATION, NAVIGATION, type NavItem, SECONDARY_NAVIGATION } from './navigation';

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
    <div className={cn('flex items-center gap-3', collapsed ? 'justify-center' : 'px-2')}>
      <div className="relative grid size-9 shrink-0 place-items-center overflow-hidden rounded-xl bg-gradient-to-br from-brand-400 to-brand-700 text-lg font-extrabold text-white shadow-xs ring-1 ring-inset ring-white/15">
        م
      </div>
      {!collapsed && (
        <div className="min-w-0 leading-tight">
          <p className="text-[15px] font-extrabold tracking-tight text-slate-900 dark:text-white">مالي</p>
          <p className="truncate text-[11px] text-slate-500">إدارة الأموال الشخصية</p>
        </div>
      )}
    </div>
  );
}

function NavEntry({ item, collapsed, onNavigate }: { item: NavItem; collapsed: boolean; onNavigate?: () => void }) {
  const { path, label, icon: Icon, ready } = item;
  const tipProps = useCollapsedTip(collapsed, label);
  return (
    <NavLink
      to={path}
      end={path === '/' || path === '/admin'}
      onClick={onNavigate}
      {...tipProps}
      aria-label={collapsed ? label : undefined}
      className={({ isActive }) =>
        cn(
          'group relative flex items-center gap-3 rounded-lg text-[13.5px] transition-colors duration-150',
          collapsed ? 'mx-auto size-9 justify-center' : 'px-3 py-[7px]',
          // Active route: tinted surface + a short accent bar on the inline-start edge.
          'before:absolute before:inset-y-2 before:-start-3 before:w-[3px] before:rounded-full before:bg-brand-500 before:opacity-0 before:transition-opacity',
          isActive
            ? 'bg-slate-100 font-bold text-slate-900 before:opacity-100 dark:bg-slate-800/80 dark:text-white'
            : 'font-medium text-slate-600 hover:bg-slate-100/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/50 dark:hover:text-slate-100',
        )
      }
    >
      {({ isActive }) => (
        <>
          <Icon
            className={cn('size-[18px] shrink-0 transition-colors', isActive ? 'text-brand-600 dark:text-brand-400' : 'text-slate-400 group-hover:text-slate-600 dark:group-hover:text-slate-300')}
            aria-hidden
          />
          {!collapsed && <span className="flex-1 truncate">{label}</span>}
          {!collapsed && !ready && (
            <span className="rounded-full bg-slate-100 px-1.5 py-px text-[10px] text-slate-400 dark:bg-slate-800">قريباً</span>
          )}
        </>
      )}
    </NavLink>
  );
}

const ADMIN_DISPLAY_ORDER = ['/admin', '/admin/users', '/admin/analytics'];

export function SidebarNav({ onNavigate, collapsed = false }: { onNavigate?: () => void; collapsed?: boolean }) {
  const { user } = useAuth();
  // Administrators see the platform group first, in display order (overview, users, analytics).
  const groups = user?.role === 'admin' ? [{ ...ADMIN_NAVIGATION, items: ADMIN_DISPLAY_ORDER.map((p) => ADMIN_NAVIGATION.items.find((i) => i.path === p)!) }, ...NAVIGATION] : NAVIGATION;
  return (
    <nav aria-label="القائمة الرئيسية" className="flex flex-col gap-3">
      {groups.map((group) => (
        <div key={group.title}>
          {collapsed ? (
            <div className="mx-auto mb-2 h-px w-6 bg-slate-200 dark:bg-slate-800" aria-hidden />
          ) : (
            <p className="mb-0.5 px-3 text-[11px] font-bold text-slate-400 dark:text-slate-500">{group.title}</p>
          )}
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

/** Settings + help + sign out, pinned to the bottom of the sidebar. */
export function SidebarFooter({ onNavigate, collapsed = false }: { onNavigate?: () => void; collapsed?: boolean }) {
  const { user, logout } = useAuth();
  return (
    <div className="border-t border-slate-200/70 pt-2.5 dark:border-slate-800">
      <ul className="flex flex-col gap-0.5" aria-label={SECONDARY_NAVIGATION.title}>
        {SECONDARY_NAVIGATION.items.map((item) => (
          <li key={item.path}>
            <NavEntry item={item} collapsed={collapsed} onNavigate={onNavigate} />
          </li>
        ))}
        {user && (
          <li>
            <SignOutEntry collapsed={collapsed} onSignOut={logout} />
          </li>
        )}
      </ul>
    </div>
  );
}

function SignOutEntry({ collapsed, onSignOut }: { collapsed: boolean; onSignOut: () => void }) {
  const label = 'تسجيل الخروج';
  const tipProps = useCollapsedTip(collapsed, label);
  return (
    <button
      type="button"
      onClick={onSignOut}
      {...tipProps}
      aria-label={collapsed ? label : undefined}
      className={cn(
        'group flex w-full items-center gap-3 rounded-lg text-[13.5px] font-medium text-slate-600 transition-colors duration-150 hover:bg-slate-100/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/50 dark:hover:text-slate-100',
        collapsed ? 'mx-auto size-9 justify-center' : 'px-3 py-[7px]',
      )}
    >
      <LogOut className="size-[18px] shrink-0 text-slate-400 transition-colors group-hover:text-slate-600 dark:group-hover:text-slate-300" aria-hidden />
      {!collapsed && <span className="flex-1 truncate text-start">{label}</span>}
    </button>
  );
}

/** Full sidebar body: identity, primary navigation (scrolls), pinned secondary area. */
export function SidebarContent({
  collapsed = false,
  onNavigate,
  onToggleCollapsed,
}: {
  collapsed?: boolean;
  onNavigate?: () => void;
  onToggleCollapsed?: () => void;
}) {
  return (
    <TipLayer>
      <div className="flex h-full flex-col gap-4">
        <div className={cn('flex items-center gap-2', collapsed ? 'flex-col' : 'justify-between')}>
          <Brand collapsed={collapsed} />
          {onToggleCollapsed && <CollapseToggle collapsed={collapsed} onToggle={onToggleCollapsed} />}
        </div>
        <div className={cn('-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-4 [mask-image:linear-gradient(to_bottom,black_calc(100%-28px),transparent)]', collapsed && 'overflow-x-hidden')}>
          <SidebarNav collapsed={collapsed} onNavigate={onNavigate} />
        </div>
        <SidebarFooter collapsed={collapsed} onNavigate={onNavigate} />
      </div>
    </TipLayer>
  );
}

function CollapseToggle({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const label = collapsed ? 'توسيع القائمة' : 'طي القائمة';
  const tipProps = useCollapsedTip(collapsed, label);
  return (
    <button
      type="button"
      onClick={onToggle}
      {...tipProps}
      title={collapsed ? undefined : label}
      aria-label={label}
      aria-expanded={!collapsed}
      className="grid size-8 shrink-0 place-items-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
    >
      {collapsed ? <PanelRightOpen className="size-[18px]" aria-hidden /> : <PanelRightClose className="size-[18px]" aria-hidden />}
    </button>
  );
}
