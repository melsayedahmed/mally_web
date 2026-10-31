import { ArrowLeftRight, Banknote, BellRing, Bot, Info, Languages, ListChecks, Tags, UserRound, Wallet } from 'lucide-react';
import { NavLink, Navigate, Route, Routes } from 'react-router';
import { ExchangeRatesSection } from '../features/currency/ExchangeRatesSection';
import { McpSection } from '../features/mcp/McpSection';
import { CategoriesSection, IncomeSourcesSection, WalletsSection } from '../features/settings/sections';
import { AboutSection } from '../features/settings/AboutSection';
import { AccountSection } from '../features/settings/AccountSection';
import { NotificationsSection } from '../features/settings/NotificationsSection';
import { PreferencesSection } from '../features/settings/PreferencesSection';
import { StatusesSection } from '../features/settings/StatusesSection';
import { cn } from '../lib/cn';
import { t as tl } from '@pfm/shared';

const TABS = [
  { path: 'categories', label: tl('تصنيفات المصروفات'), icon: Tags, element: <CategoriesSection /> },
  { path: 'wallets', label: tl('المحافظ'), icon: Wallet, element: <WalletsSection /> },
  { path: 'income-sources', label: tl('مصادر الدخل'), icon: Banknote, element: <IncomeSourcesSection /> },
  { path: 'statuses', label: tl('الحالات المالية'), icon: ListChecks, element: <StatusesSection /> },
  { path: 'notifications', label: tl('الإشعارات'), icon: BellRing, element: <NotificationsSection /> },
  { path: 'preferences', label: tl('اللغة والعملة'), icon: Languages, element: <PreferencesSection /> },
  { path: 'exchange-rates', label: tl('أسعار الصرف'), icon: ArrowLeftRight, element: <ExchangeRatesSection /> },
  { path: 'ai-clients', label: tl('عملاء الذكاء الاصطناعي'), icon: Bot, element: <McpSection /> },
  { path: 'account', label: tl('الحساب'), icon: UserRound, element: <AccountSection /> },
  { path: 'about', label: tl('عن المنصة'), icon: Info, element: <AboutSection /> },
];

/** Settings & master data: one tab (and URL) per section. */
export function SettingsPage() {
  return (
    <div className="flex flex-col gap-6">
      <nav aria-label={tl('أقسام الإعدادات')} className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <ul className="flex w-max gap-0.5 rounded-xl border border-slate-200/80 bg-white p-1 shadow-xs sm:w-auto dark:border-slate-800 dark:bg-slate-900">
          {TABS.map(({ path, label, icon: Icon }) => (
            <li key={path}>
              <NavLink
                to={`/settings/${path}`}
                className={({ isActive }) =>
                  cn(
                    'flex items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2 text-sm font-semibold transition',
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
      </nav>

      <Routes>
        <Route index element={<Navigate to="categories" replace />} />
        {TABS.map((t) => (
          <Route key={t.path} path={t.path} element={t.element} />
        ))}
        <Route path="*" element={<Navigate to="categories" replace />} />
      </Routes>
    </div>
  );
}
