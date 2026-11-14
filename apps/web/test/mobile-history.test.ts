/** Phones and tablets: the hierarchy Back walks (components/layout/mobile/mobileHistory.ts). */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALL_NAV_ITEMS } from '../src/components/layout/navigation';
import { APP_SECTIONS, MORE_STATE, ancestorsOf, isMoreState } from '../src/components/layout/mobile/mobileHistory';

/** The signed-in app's routes without an id, read from App.tsx (admin pages under /admin). */
function appRoutes(): string[] {
  const src = readFileSync(join(__dirname, '../src/App.tsx'), 'utf8');
  const block = src.slice(src.indexOf('<Route element={<PrivateApp />}>'), src.indexOf('{PLACEHOLDERS.map'));
  const adminStart = block.indexOf('<Route path="admin"');
  const adminEnd = block.indexOf('</Route>', adminStart);
  const out = new Set<string>();
  for (const m of block.matchAll(/<Route (?:index|path="([^"]*)")/g)) {
    const inAdmin = m.index! > adminStart && m.index! < adminEnd;
    const path = m[1] === undefined ? '' : m[1]!.replace(/\/\*$/, '');
    if (path.includes(':') || path === '*') continue;
    out.add(inAdmin ? `/admin${path ? `/${path}` : ''}` : `/${path}`);
  }
  return [...out].sort();
}

describe('the sections Back goes up through', () => {
  it('are exactly the app’s routes (a new page is part of the hierarchy as soon as it has a route)', () => {
    expect([...APP_SECTIONS].sort()).toEqual(appRoutes());
    for (const item of ALL_NAV_ITEMS) expect(APP_SECTIONS, item.path).toContain(item.path);
  });

  it('a page’s ancestors are the sections in its address, outermost first', () => {
    expect(ancestorsOf('/investments/intelligence/stocks/5')).toEqual(['/investments', '/investments/intelligence']);
    expect(ancestorsOf('/investments/intelligence/scanner/stocks/7')).toEqual(['/investments', '/investments/intelligence', '/investments/intelligence/scanner']);
    expect(ancestorsOf('/investments/subscriptions/offerings/3')).toEqual(['/investments', '/investments/subscriptions']);
    expect(ancestorsOf('/credit-cards/installments/4')).toEqual(['/credit-cards', '/credit-cards/installments']);
    expect(ancestorsOf('/freelance/clients/2')).toEqual(['/freelance', '/freelance/clients']);
    expect(ancestorsOf('/admin/users/9')).toEqual(['/admin', '/admin/users']);
    expect(ancestorsOf('/settings/wallets')).toEqual(['/settings']);
    expect(ancestorsOf('/gold/report')).toEqual(['/gold']);
    // /reports is no page of its own: a report goes straight up to «المزيد».
    expect(ancestorsOf('/reports/annual')).toEqual([]);
    expect(ancestorsOf('/loans')).toEqual([]);
  });

  it('«المزيد» is a flag in the route state, nothing else', () => {
    expect(isMoreState(MORE_STATE)).toBe(true);
    expect(isMoreState(null)).toBe(false);
    expect(isMoreState({ other: 1 })).toBe(false);
  });
});
