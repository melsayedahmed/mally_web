/** Latest updates in the app's language: Arabic text in Arabic, English in English; a note with only the other language says so. */
import { type AppUpdate, type AppUpdatesList, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { UpdatesPage } from '../src/pages/UpdatesPage';

const update = (u: Partial<AppUpdate> & Pick<AppUpdate, 'id' | 'title' | 'body'>): AppUpdate => ({
  titleEn: null,
  bodyEn: null,
  titleAr: null,
  bodyAr: null,
  category: 'feature',
  version: '2026.10.25-7b8c259',
  publishedAt: '2026-10-25T09:30:00.000Z',
  editedAt: null,
  unread: false,
  ...u,
});
const DATA: AppUpdatesList = {
  unreadCount: 0,
  updates: [
    // Generated from a commit: English from its message, Arabic from the areas it changed.
    update({ id: 3, title: 'Invite friends and earn Pro', body: 'Share your link.', titleEn: 'Invite friends and earn Pro', bodyEn: 'Share your link.', titleAr: 'جديد في «ادعُ أصدقاءك»', bodyAr: 'يضيف هذا الإصدار جديداً في «ادعُ أصدقاءك».' }),
    // No Arabic could be found for it: the English text, said to be English.
    update({ id: 2, title: 'Faster start-up', body: 'The app opens sooner.', titleEn: 'Faster start-up', bodyEn: 'The app opens sooner.', category: 'improvement' }),
    // Written by hand in Arabic only.
    update({ id: 1, title: 'تنبيه الصيانة', body: 'صيانة قصيرة الليلة.', titleAr: 'تنبيه الصيانة', bodyAr: 'صيانة قصيرة الليلة.', category: 'security' }),
  ],
};

function render(lang: 'ar' | 'en') {
  setMoneyDisplayResolver(() => ({ currency: 'EGP', lang }));
  const qc = new QueryClient();
  qc.setQueryData(['updates', 'list'], DATA);
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(UpdatesPage))));
}
const cards = (html: string) => html.split('<li>').slice(1);
afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));

describe('latest updates in the app language', () => {
  it('Arabic: the Arabic text of each update, the page in Arabic; an English-only note is marked, not the whole list', () => {
    const [referrals, faster, maintenance] = cards(render('ar'));
    expect(referrals).toContain('جديد في «ادعُ أصدقاءك»');
    expect(referrals).toContain('lang="ar"');
    expect(referrals).not.toContain('Invite friends');
    expect(referrals).not.toContain('data-update-other-language');
    expect(faster).toContain('Faster start-up');
    expect(faster).toContain('lang="en"');
    expect(faster).toContain('النص متاح بالإنجليزية فقط');
    expect(maintenance).toContain('تنبيه الصيانة');
    expect(render('ar')).toContain('ما الجديد في التطبيق');
  });

  it('English: the English text of each update; an Arabic-only note is marked; the page text in English', () => {
    registerTranslations('en', en);
    const html = render('en');
    const [referrals, faster, maintenance] = cards(html);
    expect(referrals).toContain('Invite friends and earn Pro');
    expect(referrals).not.toContain('ادعُ أصدقاءك');
    expect(faster).not.toContain('data-update-other-language');
    expect(maintenance).toContain('lang="ar"');
    expect(maintenance).toContain('Text available in Arabic only');
    // (Category badges are built when the module loads; the app loads it after choosing the language and reloads on a change.)
    expect(html).toContain('What&#x27;s new in the app');
    expect(html).not.toContain('ما الجديد في التطبيق');
  });

  it('switching the language changes the text shown, from the same data', () => {
    registerTranslations('en', en);
    const ar = render('ar');
    const enHtml = render('en');
    expect(ar).toContain('جديد في «ادعُ أصدقاءك»');
    expect(enHtml).toContain('Invite friends and earn Pro');
    expect(enHtml).not.toBe(ar);
    expect(render('ar')).toBe(ar);
  });
});
