/**
 * Subscriptions UI (static markup). Regression: a share price is stored with 4
 * decimals ("12.5000"); rendering it as money (2 decimals) threw and blanked
 * the offering page after «تسجيل طرح» and the opportunities list. Prices use
 * the 2–4 decimal price format; unknown terms say so instead of inventing.
 */
import type { OfferingTerms } from '@pfm/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OfferingTermsView } from '../src/features/investments/subscriptions/ui';

const terms: OfferingTerms = {
  offeringType: 'rights',
  exchange: 'EGX',
  companyName: 'شركة تجريبية',
  symbol: 'TSTA',
  phase: 'scheduled',
  announcementDate: '2026-10-01',
  subscriptionStart: '2026-10-10',
  subscriptionEnd: '2026-10-25',
  recordDate: '2026-10-06',
  exDate: '2026-10-05',
  paymentDeadline: null,
  expectedAllocationDate: null,
  expectedListingDate: null,
  offerPrice: '12.5000',
  minQuantity: '10.0000',
  maxQuantity: null,
  quantityStep: null,
  minAmount: null,
  ratioNew: '1',
  ratioBase: '3',
  entitlementRounding: null,
  excessAllowed: null,
  rightsTradable: true,
  rightsSymbol: 'TSTAR',
  rightsTradingStart: '2026-10-10',
  rightsTradingEnd: '2026-10-20',
  prospectusUrl: 'https://example.com/qa',
  sourceName: 'إفصاح تجريبي',
  verifiedOn: '2026-10-02',
  terms: null,
  notes: null,
  cancelReason: null,
  createdAt: '2026-10-02T10:00:00.000Z',
  updatedAt: '2026-10-02T10:00:00.000Z',
};

describe('offering terms', () => {
  it('renders a 4-decimal share price as a price (no crash, no rounding to piasters)', () => {
    const html = renderToStaticMarkup(createElement(OfferingTermsView, { o: terms }));
    expect(html).toContain('12.50');
    expect(html).toContain('TSTAR');
    for (const p of ['12.1234', '0.0001', '10.0000']) expect(() => renderToStaticMarkup(createElement(OfferingTermsView, { o: { ...terms, offerPrice: p } }))).not.toThrow();
    expect(renderToStaticMarkup(createElement(OfferingTermsView, { o: { ...terms, offerPrice: '12.1234' } }))).toContain('12.1234');
  });

  it('says what the terms do not state', () => {
    const html = renderToStaticMarkup(createElement(OfferingTermsView, { o: { ...terms, offerPrice: null, entitlementRounding: null, excessAllowed: null } }));
    expect(html).toContain('غير محدد');
    expect(html).toContain('غير محددة في الشروط');
  });
});
