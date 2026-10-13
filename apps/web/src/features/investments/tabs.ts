/** The portfolio page's sections (each one a ?tab= value). */
export const PORTFOLIO_TABS = ['history', 'clouds', 'dividends', 'actions', 'journal', 'alerts', 'performance', 'whatif', 'rebalance', 'news', 'prices', 'settings'] as const;
export type PortfolioTab = (typeof PORTFOLIO_TABS)[number];

/** The sections in three groups: what happened · understanding and following it · prices and setup. Every tab is in exactly one group. */
export const PORTFOLIO_TAB_GROUPS: { key: string; label: string; tabs: readonly PortfolioTab[] }[] = [
  { key: 'activity', label: 'النشاط', tabs: ['history', 'dividends', 'actions', 'clouds'] },
  { key: 'insights', label: 'التحليل والمتابعة', tabs: ['performance', 'alerts', 'rebalance', 'whatif', 'journal', 'news'] },
  { key: 'setup', label: 'الأسعار والإعدادات', tabs: ['prices', 'settings'] },
];

/** The tab named in the URL, or the transactions tab for anything else. */
export const tabFromParam = (value: string | null): PortfolioTab => ((PORTFOLIO_TABS as readonly string[]).includes(value ?? '') ? (value as PortfolioTab) : 'history');

export const groupOfTab = (tab: PortfolioTab) => PORTFOLIO_TAB_GROUPS.find((g) => g.tabs.includes(tab))!;
