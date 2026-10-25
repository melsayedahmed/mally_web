/** Assets & properties in the browser: totals (share vs. whole), categories, cards and their badges, in Arabic and English. */
import { type AssetItem, type AssetsOverview, assetFigures, registerTranslations, setMoneyDisplayResolver, summarizeAssets } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { ToastProvider } from '../src/components/ui/Toast';
import { AssetsPage } from '../src/pages/AssetsPage';

const asset = (a: Partial<AssetItem> & Pick<AssetItem, 'id' | 'category' | 'subtype' | 'name' | 'currentValue'>): AssetItem => {
  const base = { purchasePrice: null, ownershipPercent: '100.00', valueBasis: 'whole' as const, status: 'owned' as const, salePrice: null, ...a };
  return {
    purchaseDate: null,
    valuedOn: '2026-10-01',
    soldOn: null,
    includeInNetWorth: true,
    incomeSourceId: null,
    incomeSourceName: null,
    details: {},
    notes: null,
    duplicateOf: null,
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
    ...base,
    ...assetFigures(base),
  } as AssetItem;
};
const ASSETS: AssetItem[] = [
  asset({ id: 1, category: 'real_estate', subtype: 'apartment', name: 'شقة المعادي', currentValue: '3000000.00', purchasePrice: '1000000.00', ownershipPercent: '50.00' }),
  asset({ id: 2, category: 'vehicle', subtype: 'car', name: 'السيارة', currentValue: '400000.00', purchasePrice: '450000.00' }),
  asset({ id: 3, category: 'business', subtype: 'business_share', name: 'حصة المصنع', currentValue: '250000.00', valueBasis: 'share', ownershipPercent: '25.00', includeInNetWorth: false }),
  asset({ id: 4, category: 'other', subtype: 'watch', name: 'ساعة جدي', currentValue: '50000.00', duplicateOf: 2 }),
];
const DATA: AssetsOverview = { assets: ASSETS, summary: summarizeAssets(ASSETS, [{ month: '2026-09', value: '1900000.00' }, { month: '2026-10', value: '1950000.00' }]) };

function render(data: AssetsOverview) {
  const qc = new QueryClient();
  qc.setQueryData(['assets'], data);
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(ToastProvider, null, createElement(AssetsPage)))));
}
afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));

describe('the assets page', () => {
  it('the totals: your share (counted) apart from the whole value; categories; a left-out asset and a possible duplicate are marked', () => {
    // 1,500,000 (half the flat) + 400,000 (car) + 50,000 (watch); the business share is left out.
    expect(DATA.summary).toMatchObject({ count: 3, excludedCount: 1, attributableValue: '1950000.00', totalMarketValue: '3450000.00' });
    const html = render(DATA);
    expect(html).toMatch(/data-assets-total[\s\S]*?1,950,000/);
    for (const x of ['العقارات', 'السيارات والمركبات', 'المشروعات التجارية', 'أصول أخرى', 'خارج صافي الثروة', 'قد يكون مكرراً', 'ملكية 50%', 'إضافة أصل', 'أصول مستبعدة من صافي الثروة: 1', 'تطور القيمة', 'توزيع الأصول']) {
      expect(html, x).toContain(x);
    }
    // Unrealized results from the purchase prices: +1,000,000 on the flat's half, −50,000 on the car.
    expect(html).toContain('1,000,000');
    expect(html).toContain('50,000');
  });

  it('no assets: an invitation, no totals or charts', () => {
    const html = render({ assets: [], summary: summarizeAssets([]) });
    expect(html).toContain('لم تسجّل أي أصل بعد');
    expect(html).not.toContain('data-assets-total');
  });

  it('English: every fixed text translated; only the user’s own names stay as written', () => {
    registerTranslations('en', en);
    setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
    const html = render(DATA);
    for (const x of ['Your share of asset value', 'Full market value', 'Real estate', 'Cars and vehicles', 'Business projects', 'Other assets', 'Not in net worth', 'Possible duplicate', 'Add asset', 'Apartment', 'Watch']) expect(html, x).toContain(x);
    // Chart axes format numbers with the locale chosen when the page loads (the app reloads on a language change).
    const visible = html.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ').replace(/شقة المعادي|السيارة|حصة المصنع|ساعة جدي/g, '');
    expect(visible).not.toMatch(/[؀-ۿ]/);
  });
});
