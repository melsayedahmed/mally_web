/** The portfolio page's sections (each one a ?tab= value). */
import { t } from '@pfm/shared';
export const PORTFOLIO_TABS = ['history', 'clouds', 'dividends', 'actions', 'journal', 'alerts', 'orders', 'performance', 'whatif', 'rebalance', 'news', 'prices', 'settings'] as const;
export type PortfolioTab = (typeof PORTFOLIO_TABS)[number];

/** The sections in three groups: what happened · understanding and following it · prices and setup. Every tab is in exactly one group. */
export const PORTFOLIO_TAB_GROUPS: { key: string; label: string; tabs: readonly PortfolioTab[] }[] = [
  { key: 'activity', label: t('النشاط'), tabs: ['history', 'dividends', 'actions', 'clouds'] },
  { key: 'insights', label: t('التحليل والمتابعة'), tabs: ['performance', 'alerts', 'orders', 'rebalance', 'whatif', 'journal', 'news'] },
  { key: 'setup', label: t('الأسعار والإعدادات'), tabs: ['prices', 'settings'] },
];

/** The tab named in the URL, or the transactions tab for anything else. */
export const tabFromParam = (value: string | null): PortfolioTab => ((PORTFOLIO_TABS as readonly string[]).includes(value ?? '') ? (value as PortfolioTab) : 'history');

export const groupOfTab = (tab: PortfolioTab) => PORTFOLIO_TAB_GROUPS.find((g) => g.tabs.includes(tab))!;
