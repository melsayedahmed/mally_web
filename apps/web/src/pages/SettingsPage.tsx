import { Banknote, BellRing, Bot, Info, Languages, ListChecks, Tag, Tags, UserRound, Wallet } from 'lucide-react';
import { Fragment, useEffect, useRef } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router';
import { McpSection } from '../features/mcp/McpSection';
import { CategoriesSection, IncomeSourcesSection, WalletsSection } from '../features/settings/sections';
import { AboutSection } from '../features/settings/AboutSection';
import { GettingStartedSettings } from '../features/getting-started/GettingStarted';
import { AccountSection } from '../features/settings/AccountSection';
import { NotificationsSection } from '../features/settings/NotificationsSection';
import { PreferencesSection } from '../features/settings/PreferencesSection';
import { StatusesSection } from '../features/settings/StatusesSection';
import { TagsSection } from '../features/tags/TagsSection';
import { cn } from '../lib/cn';
import { t as tl } from '@pfm/shared';

/** The tabs in related groups: the account's data, how the app behaves, the account itself, and the platform. */
/** About the platform: getting started (tour and checklist), then who made it. */
function AboutTab() {
  return (
    <div className="flex flex-col gap-4">
      <GettingStartedSettings />
      <AboutSection />
    </div>
  );
}

const GROUPS = [
  {
    label: tl('البيانات الأساسية'),
    tabs: [
      { path: 'categories', label: tl('تصنيفات المصروفات'), icon: Tags, element: <CategoriesSection /> },
      { path: 'wallets', label: tl('المحافظ'), icon: Wallet, element: <WalletsSection /> },
      { path: 'income-sources', label: tl('مصادر الدخل'), icon: Banknote, element: <IncomeSourcesSection /> },
      { path: 'statuses', label: tl('الحالات المالية'), icon: ListChecks, element: <StatusesSection /> },
      { path: 'transaction-tags', label: tl('وسوم العمليات'), icon: Tag, element: <TagsSection /> },
    ],
  },
  {
    label: tl('التفضيلات'),
    tabs: [
      // Language, the account's currency and the exchange rates between its currencies, together.
      { path: 'preferences', label: tl('اللغة والعملات'), icon: Languages, element: <PreferencesSection /> },
      { path: 'notifications', label: tl('الإشعارات'), icon: BellRing, element: <NotificationsSection /> },
    ],
  },
  {
    label: tl('الحساب'),
    tabs: [
      { path: 'account', label: tl('الحساب'), icon: UserRound, element: <AccountSection /> },
      { path: 'ai-clients', label: tl('عملاء الذكاء الاصطناعي'), icon: Bot, element: <McpSection /> },
    ],
  },
  { label: tl('عن المنصة'), tabs: [{ path: 'about', label: tl('عن المنصة'), icon: Info, element: <AboutTab /> }] },
];
const TABS = GROUPS.flatMap((g) => g.tabs);

/** Settings & master data: one tab (and URL) per section. */
export function SettingsPage() {
  const { pathname } = useLocation();
  const nav = useRef<HTMLElement>(null);
  // On a phone the tabs scroll sideways: keep the open one in sight.
  useEffect(() => {
    const el = nav.current;
    if (el && el.scrollWidth > el.clientWidth) el.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [pathname]);

  return (
    <div className="flex flex-col gap-6">
      <nav ref={nav} aria-label={tl('أقسام الإعدادات')} className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:overflow-visible sm:px-0">
        <div className="flex w-max items-center gap-1 rounded-xl border border-slate-200/80 bg-white p-1 shadow-xs sm:w-auto sm:flex-wrap sm:gap-x-4 dark:border-slate-800 dark:bg-slate-900">
          {GROUPS.map((g, i) => (
            <Fragment key={g.label}>
              {/* A line between groups in the one-row strip; when the tabs wrap, the wider gap separates them (a line could end a row). */}
              {i > 0 && <span aria-hidden className="mx-0.5 h-5 w-px shrink-0 bg-slate-200 sm:hidden dark:bg-slate-700" />}
              <ul aria-label={g.label} className="flex gap-0.5">
                {g.tabs.map(({ path, label, icon: Icon }) => (
                  <li key={path}>
                    <NavLink
                      to={`/settings/${path}`}
                      className={({ isActive }) =>
                        cn(
                          'flex items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-semibold transition',
                          isActive
                            ? 'bg-slate-100 text-slate-900 shadow-xs ring-1 ring-inset ring-slate-200 dark:bg-slate-800 dark:text-white dark:ring-slate-700 [&>svg]:text-brand-600 dark:[&>svg]:text-brand-400'
                            : 'text-slate-500 hover:bg-slate-50 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/60 dark:hover:text-white',
                        )
                      }
                    >
                      <Icon className="size-4" aria-hidden />
                      {label}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </Fragment>
          ))}
        </div>
      </nav>

      <Routes>
        <Route index element={<Navigate to="categories" replace />} />
        {TABS.map((t) => (
          <Route key={t.path} path={t.path} element={t.element} />
        ))}
        {/* Exchange rates are part of «اللغة والعملات» now; old links land on them there. */}
        <Route path="exchange-rates" element={<Navigate to={{ pathname: '/settings/preferences', hash: '#exchange-rates' }} replace />} />
        <Route path="*" element={<Navigate to="categories" replace />} />
      </Routes>
    </div>
  );
}
