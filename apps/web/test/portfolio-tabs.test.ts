import { describe, expect, it } from 'vitest';
import { PORTFOLIO_TABS, PORTFOLIO_TAB_GROUPS, groupOfTab, tabFromParam } from '../src/features/investments/tabs';

describe('portfolio page sections', () => {
  it('every section is in exactly one group, so none becomes unreachable', () => {
    const grouped = PORTFOLIO_TAB_GROUPS.flatMap((g) => g.tabs);
    expect([...grouped].sort()).toEqual([...PORTFOLIO_TABS].sort());
    expect(new Set(grouped).size).toBe(grouped.length);
  });

  it('old ?tab= links keep opening their section, unknown ones fall back to transactions', () => {
    expect(tabFromParam('rebalance')).toBe('rebalance');
    expect(groupOfTab(tabFromParam('rebalance')).key).toBe('insights');
    expect(tabFromParam('dividends')).toBe('dividends');
    expect(tabFromParam('nonsense')).toBe('history');
    expect(tabFromParam(null)).toBe('history');
    expect(groupOfTab('settings').key).toBe('setup');
  });
});
