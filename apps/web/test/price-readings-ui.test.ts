/**
 * Several price readings a day in the web app: the price form's reading-time field (prefilled with
 * the current time for a new reading, kept left-to-right inside the right-to-left Arabic page), a
 * reading's date and time shown together, in Arabic and English.
 */
import { type InvestmentPortfolioDetail, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactElement, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../src/components/ui/Toast';
import { PriceModal } from '../src/features/investments/forms';
import { priceStamp } from '../src/features/investments/price-stamp';

// The modal renders through a portal, which static rendering has no document for: render it in place.
vi.mock('react-dom', async (original) => ({ ...((await original()) as object), createPortal: (children: ReactElement) => children }));
vi.stubGlobal('document', { body: null });

afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));

const asset = { id: 7, portfolioId: 1, name: 'التجاري الدولي', symbol: 'COMI', priceSource: 'manual' };
const detail = { assets: [asset], holdings: [{ asset, open: true, price: null }] } as unknown as InvestmentPortfolioDetail;
const record = { id: 3, assetId: 7, price: '82.8500', priceDate: '2026-11-08', priceTime: '14:00', note: null, createdAt: '', updatedAt: '' };
const render = (el: ReactElement) =>
  renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: new QueryClient() }, createElement(ToastProvider, null, el))));
const timeInput = (html: string) => html.match(/<input[^>]*type="time"[^>]*>/)?.[0] ?? '';

describe('price form', () => {
  it('Arabic: a new reading has a time field with the current time, left-to-right, and says several readings a day are kept', () => {
    const html = render(createElement(PriceModal, { detail, assetId: 7, onClose: () => undefined }));
    expect(html).toContain('وقت القراءة (اختياري)');
    expect(html).toContain('بتوقيت القاهرة');
    expect(html).toContain('يمكن تسجيل أكثر من قراءة في اليوم بأوقات مختلفة');
    const input = timeInput(html);
    expect(input).toContain('dir="ltr"');
    expect(input).toMatch(/value="([01]\d|2[0-3]):[0-5]\d"/);
  });

  it("editing a reading shows its own time; an untimed price's field is empty", () => {
    expect(timeInput(render(createElement(PriceModal, { detail, record, onClose: () => undefined })))).toContain('value="14:00"');
    expect(timeInput(render(createElement(PriceModal, { detail, record: { ...record, priceTime: null }, onClose: () => undefined })))).toContain('value=""');
  });

  it('English: the labels are translated', () => {
    registerTranslations('en', en);
    setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
    const html = render(createElement(PriceModal, { detail, assetId: 7, onClose: () => undefined }));
    for (const x of ['Reading time (optional)', 'Cairo time, to the second if you like. Record several readings a day', 'You can record several readings a day at different times']) expect(html, x).toContain(x);
    expect(html).not.toContain('وقت القراءة');
  });
});

describe('reading date and time', () => {
  it('shows the time after the date, isolated so it reads correctly in right-to-left text; an untimed price shows the date only', () => {
    const withTime = priceStamp({ priceDate: '2026-11-08', priceTime: '14:00' });
    expect(withTime).toContain('⁨14:00⁩');
    expect(withTime.startsWith(priceStamp({ priceDate: '2026-11-08', priceTime: null }))).toBe(true);
    expect(priceStamp({ priceDate: '2026-11-08', priceTime: null })).not.toContain(':');
  });
});
