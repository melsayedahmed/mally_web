/**
 * «المزيد» on phones and tablets: the account, search, appearance and
 * language, then every page of the desktop sidebar in the same groups and
 * order (administrators get the platform group first, as there), and sign out.
 * It replaces the old menu drawer; nothing it listed is lost.
 */
import { type AppLanguage, t } from '@pfm/shared';
import { ChevronLeft, LogOut, Moon, Search, Sun, UserRound } from 'lucide-react';
import { type MouseEvent, useEffect, useRef } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { useMyBilling } from '../../../features/billing/hooks';
import { useSaveLanguage } from '../../../features/settings/hooks';
import { useUpdatesUnread } from '../../../features/updates/hooks';
import { cn } from '../../../lib/cn';
import { pageLanguage } from '../../../lib/locale';
import { useAuth } from '../../../state/auth';
import { Skeleton } from '../../ui/States';
import { ADMIN_NAVIGATION, APP_HOME, NAVIGATION, type NavGroup, type NavItem, SECONDARY_NAVIGATION } from '../navigation';
import { ADMIN_DISPLAY_ORDER } from '../Sidebar';
import { MOBILE_TABS } from './MobileNav';
import { useMobileNav } from './mobileHistory';
import { Avatar, accountLabel } from '../../../features/settings/avatar';

const card = 'rounded-2xl border border-slate-200/80 bg-white shadow-card dark:border-slate-800 dark:bg-slate-900';
const segmentedBox = 'flex gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-850';
const segment = (active: boolean) =>
  cn(
    'flex h-10 flex-1 items-center justify-center gap-1.5 rounded-[9px] text-[13px] font-bold transition-colors disabled:opacity-60',
    active ? 'bg-white text-brand-700 shadow-xs dark:bg-slate-900 dark:text-brand-400' : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white',
  );

export function MorePanel({
  onClose,
  onSearch,
  theme,
}: {
  onClose: () => void;
  onSearch: () => void;
  theme: { dark: boolean; set: (dark: boolean) => void };
}) {
  const { user, logout } = useAuth();
  const heading = useRef<HTMLHeadingElement>(null);
  const unreadUpdates = useUpdatesUnread(!!user);

  // Its own scroll: the page under it stays where it was. Escape closes it.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[aria-modal="true"]')) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  // A page opens above «المزيد» (Back returns here); a bottom tab's page opens as the tab does (right above
  // الرئيسية); the page already under «المزيد» just closes it.
  const { pathname } = useLocation();
  const { toTop } = useMobileNav();
  const follow = (e: MouseEvent, to: string) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (to === pathname) {
      e.preventDefault();
      onClose();
    } else if (MOBILE_TABS.some((tab) => tab.path === to)) {
      e.preventDefault();
      toTop(to);
    }
  };

  const groups: NavGroup[] = [
    ...(user?.role === 'admin' ? [{ ...ADMIN_NAVIGATION, items: ADMIN_DISPLAY_ORDER.map((p) => ADMIN_NAVIGATION.items.find((i) => i.path === p)!) }] : []),
    ...NAVIGATION,
    SECONDARY_NAVIGATION,
  ];

  return (
    <div
      role="region"
      aria-label={t('المزيد')}
      className="fixed inset-x-0 bottom-0 top-[calc(4rem+env(safe-area-inset-top))] z-[35] animate-fade-in overflow-y-auto overscroll-contain bg-slate-50 lg:hidden print:hidden dark:bg-slate-950"
    >
      <h2 ref={heading} tabIndex={-1} className="sr-only">
        {t('المزيد')}
      </h2>
      <div className="mx-auto flex max-w-xl flex-col gap-4 px-4 pb-[calc(var(--mobile-nav-h)+env(safe-area-inset-bottom)+1.5rem)] pt-2 max-[359px]:px-3 md:max-w-4xl md:px-6">
        <div className="flex flex-col gap-4 md:grid md:grid-cols-2">
          <AccountCard onNavigate={follow} />
          <section className={cn(card, 'flex flex-col gap-3 p-3.5')}>
            <div className="flex flex-col gap-2">
              <span className="text-xs font-bold text-slate-500 dark:text-slate-400">{t('المظهر')}</span>
              <div className={segmentedBox}>
                <button type="button" onClick={() => theme.set(true)} aria-pressed={theme.dark} className={segment(theme.dark)}>
                  <Moon className="size-4" aria-hidden />
                  {t('داكن')}
                </button>
                <button type="button" onClick={() => theme.set(false)} aria-pressed={!theme.dark} className={segment(!theme.dark)}>
                  <Sun className="size-4" aria-hidden />
                  {t('فاتح')}
                </button>
              </div>
            </div>
            <LanguageSwitch />
          </section>
        </div>

        <button
          type="button"
          onClick={onSearch}
          className="flex h-12 items-center gap-2.5 rounded-[14px] border border-slate-200 bg-white px-3.5 text-start text-sm text-slate-500 transition-colors hover:border-slate-300 hover:text-slate-800 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400 dark:hover:text-white"
        >
          <Search className="size-[18px] shrink-0" aria-hidden />
          <span className="truncate">{t('ابحث في حسابك…')}</span>
        </button>

        <nav aria-label={t('القائمة الرئيسية')} className="flex flex-col gap-4 md:block md:columns-2 md:gap-4">
          {groups.map((g) => (
            <div key={g.title} className="flex flex-col gap-2 md:mb-4 md:break-inside-avoid">
              <h3 className="px-1 text-xs font-bold text-slate-500 dark:text-slate-400">{g.title}</h3>
              <ul className={cn(card, 'overflow-hidden')}>
                {g.items.map((item, i) => (
                  <li key={item.path} className={cn(i > 0 && 'border-t border-slate-100 dark:border-slate-800')}>
                    <MoreLink item={item} onNavigate={follow} isNew={item.path === '/updates' && (unreadUpdates.data ?? 0) > 0} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>

        {user && (
          <button
            type="button"
            onClick={logout}
            className="flex h-[52px] items-center justify-center gap-2 rounded-[14px] border border-slate-200 bg-white text-sm font-extrabold text-rose-600 transition-colors hover:border-rose-200 dark:border-slate-800 dark:bg-slate-900 dark:text-rose-400"
          >
            <LogOut className="size-[18px]" aria-hidden />
            {t('تسجيل الخروج')}
          </button>
        )}
      </div>
    </div>
  );
}

function MoreLink({ item, onNavigate, isNew }: { item: NavItem; onNavigate: (e: MouseEvent, to: string) => void; isNew: boolean }) {
  const Icon = item.icon;
  return (
    <NavLink
      to={item.path}
      end={item.path === APP_HOME || item.path === '/admin'}
      onClick={(e) => onNavigate(e, item.path)}
      className={({ isActive }) =>
        cn(
          'group flex min-h-[52px] items-center gap-3 px-3.5 text-sm font-semibold outline-none transition-colors focus-visible:bg-slate-100 dark:focus-visible:bg-slate-800',
          isActive ? 'bg-brand-500/[0.07] text-slate-900 dark:bg-brand-400/[0.08] dark:text-white' : 'text-slate-800 hover:bg-slate-50 dark:text-slate-100 dark:hover:bg-slate-800/50',
        )
      }
    >
      {({ isActive }) => (
        <>
          <span className={cn('grid size-8 shrink-0 place-items-center rounded-[10px]', isActive ? 'bg-brand-500/12 text-brand-700 dark:bg-brand-400/14 dark:text-brand-400' : 'bg-slate-100 text-slate-500 dark:bg-slate-850 dark:text-slate-400')}>
            <Icon className="size-[18px]" aria-hidden />
          </span>
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
          {item.path === '/life-events' && <span className="shrink-0 rounded-full bg-amber-500/10 px-2 py-px text-[11px] font-extrabold text-amber-700 dark:text-amber-400">Pro</span>}
          {isNew && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-brand-500/12 px-2 py-px text-[11px] font-extrabold text-brand-700 dark:bg-brand-400/14 dark:text-brand-400">
              <span aria-hidden className="size-[5px] rounded-full bg-current" />
              {t('جديد')}
            </span>
          )}
          <ChevronLeft className="size-[18px] shrink-0 text-slate-400 dark:text-slate-500" aria-hidden />
        </>
      )}
    </NavLink>
  );
}

/** The account, its plan and this month's transactions against the Free limit (the same figures as /subscription). */
function AccountCard({ onNavigate }: { onNavigate: (e: MouseEvent, to: string) => void }) {
  const { user } = useAuth();
  const billing = useMyBilling();
  const b = billing.data;
  const used = b?.usage.transactionsPerMonth ?? 0;
  const limit = b?.limits.transactionsPerMonth ?? null;
  const name = user ? accountLabel(user) : t('حسابك');
  return (
    <section className={cn(card, 'flex flex-col gap-2.5 p-4')}>
      <div className="flex items-center gap-3">
        {user ? (
          <Avatar user={user} className="size-11 text-base" />
        ) : (
          <span className="grid size-11 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-500 dark:bg-slate-850 dark:text-slate-400" aria-hidden>
            <UserRound className="size-5" />
          </span>
        )}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-[15px] font-extrabold text-slate-900 dark:text-white">{name}</span>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {!b ? <Skeleton className="h-3.5 w-24" /> : b.plan === 'pro' ? (b.onTrial ? `Pro · ${t('تجربة مجانية')}` : 'Pro') : t('الخطة المجانية')}
          </span>
        </span>
        {b?.plan === 'free' && (
          <Link
            to="/subscription"
            onClick={(e) => onNavigate(e, '/subscription')}
            className="grid h-9 shrink-0 place-items-center rounded-[10px] border border-brand-200 bg-brand-500/10 px-3 text-[13px] font-extrabold text-brand-700 dark:border-brand-900 dark:bg-brand-400/14 dark:text-brand-400"
          >
            {t('ترقية')}
          </Link>
        )}
      </div>
      {b && limit !== null && (
        <>
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>{t('عمليات هذا الشهر')}</span>
            <span className="num font-extrabold text-slate-900 dark:text-white">
              {used} / {limit}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-850">
            <div className="h-full rounded-full bg-brand-600 dark:bg-brand-400" style={{ width: `${Math.min(100, limit > 0 ? (used / limit) * 100 : 100)}%` }} />
          </div>
        </>
      )}
    </section>
  );
}

/** The interface language: saved with the account, then the page reloads in it (as in Settings → اللغة والعملات). */
function LanguageSwitch() {
  const save = useSaveLanguage();
  const lang = pageLanguage();
  const choose = (l: AppLanguage) => () => l !== lang && !save.isPending && save.mutate(l);
  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs font-bold text-slate-500 dark:text-slate-400">{t('اللغة')}</span>
      <div className={segmentedBox}>
        <button type="button" lang="ar" onClick={choose('ar')} aria-pressed={lang === 'ar'} disabled={save.isPending} className={segment(lang === 'ar')}>
          العربية
        </button>
        <button type="button" lang="en" onClick={choose('en')} aria-pressed={lang === 'en'} disabled={save.isPending} className={segment(lang === 'en')}>
          English
        </button>
      </div>
    </div>
  );
}
