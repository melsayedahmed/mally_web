/** Checkout: copying a payment number (exactly as shown) and the InstaPay link, in Arabic and English. */
import { registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { ToastProvider } from '../src/components/ui/Toast';
import { COPY_FAILED, COPY_SUCCESS, CopyNumber, InstapayLink, TelegramPromo, copyText } from '../src/features/billing/checkout';

const render = (el: ReactElement) => renderToStaticMarkup(createElement(ToastProvider, null, el));
const english = () => {
  registerTranslations('en', en);
  setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
};
afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));

describe('copying a payment number', () => {
  it('copies exactly the number shown', async () => {
    const written: string[] = [];
    expect(await copyText('01000000000', { writeText: async (v) => void written.push(v) })).toBe(true);
    expect(written).toEqual(['01000000000']);
  });

  it('reports a failure (refused permission, no clipboard) instead of throwing', async () => {
    expect(await copyText('01000000000', { writeText: () => Promise.reject(new Error('NotAllowedError')) })).toBe(false);
    expect(await copyText('01000000000', undefined)).toBe(false);
  });

  it('localized feedback and an accessible, localized label', () => {
    expect(COPY_SUCCESS()).toBe('تم النسخ بنجاح');
    expect(COPY_FAILED()).toMatch(/تعذر النسخ/);
    const ar = render(createElement(CopyNumber, { value: '01000000000', label: 'فودافون كاش' }));
    expect(ar).toContain('aria-label="نسخ رقم فودافون كاش"');
    expect(ar).toContain('title="نسخ رقم فودافون كاش"');
    expect(ar).toContain('type="button"');
    expect(ar).toContain('data-copy="01000000000"');

    english();
    expect(COPY_SUCCESS()).toBe('Copied successfully');
    expect(COPY_FAILED()).not.toMatch(/[\u0600-\u06FF]/);
    expect(render(createElement(CopyNumber, { value: '01000000000', label: 'Vodafone Cash' }))).toContain('aria-label="Copy the Vodafone Cash number"');
  });
});

describe('the InstaPay link', () => {
  it('an https link opens in a new tab with no access back to the page', () => {
    const html = render(createElement(InstapayLink, { url: 'https://ipn.eg/S/mali/instapay/1' }));
    expect(html).toContain('href="https://ipn.eg/S/mali/instapay/1"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('افتح إنستاباي');
    english();
    expect(render(createElement(InstapayLink, { url: 'https://ipn.eg/S/mali/instapay/1' }))).toContain('Open InstaPay');
  });

  it('no link (or an unsafe one): nothing is shown, the number flow stays as it is', () => {
    for (const url of [null, '', 'http://ipn.eg/x', 'javascript:alert(1)']) expect(renderToStaticMarkup(createElement(InstapayLink, { url }))).toBe('');
  });
});

describe('the Telegram community card', () => {
  const URL_ = 'https://t.me/mali_community';
  it('Arabic: heading, invitation, helper and a safe external button', () => {
    const html = renderToStaticMarkup(createElement(TelegramPromo, { url: URL_ }));
    for (const text of ['خصمك مستنيك! 🎁', 'انضم لجروب التليجرام وخد كود خصم حصري على اشتراكك.', 'انسخ كود الخصم من الجروب وطبّقه هنا.', 'انضم لجروب التليجرام']) expect(html).toContain(text);
    expect(html).toContain('href="https://t.me/mali_community"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    // An invitation only: it promises no code to everyone and applies nothing.
    expect(html).not.toMatch(/<button|<form|<input/);
  });

  it('English copy', () => {
    english();
    const html = renderToStaticMarkup(createElement(TelegramPromo, { url: URL_ }));
    for (const text of ['Your Exclusive Discount Awaits! 🎁', 'Join our Telegram community to get an exclusive discount code for your subscription.', 'Copy your discount code from the group and apply it above.', 'Join Our Telegram Group']) expect(html).toContain(text);
    expect(html).not.toMatch(/[\u0600-\u06FF]/);
  });

  it('no link, or one that is not a Telegram https link: no card at all (never a dead button)', () => {
    for (const url of [null, '', 'http://t.me/x', 'https://evil.example/x', 'javascript:alert(1)']) expect(renderToStaticMarkup(createElement(TelegramPromo, { url }))).toBe('');
  });
});
