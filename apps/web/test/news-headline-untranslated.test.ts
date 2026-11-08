/**
 * Step E.3: in English, the API client translates server-prepared Arabic labels — but a publisher's headline
 * and the alias a company was matched by are shown exactly as published. (Before the fix, an Arabic headline
 * containing "من" became "… of …" through the "{0} من {1}" pattern.)
 */
import { registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/lib/api';

afterEach(() => {
  vi.unstubAllGlobals();
  setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' }));
});

describe('news headlines are never translated', () => {
  it('keeps Arabic headlines and match evidence as published in English mode; interface labels still translate', async () => {
    registerTranslations('en', en);
    setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
    const headline = 'مجلس الوزراء يقر طرح حصة من أسهم بنك القاهرة';
    const body = {
      data: {
        items: [{ key: 'article-1', headline, article: { companies: [{ symbol: 'FWRY', name: 'Fawry', via: 'alias', evidence: 'فوري' }] } }],
        related: [{ key: 'article-2', headline: 'المصرية للاتصالات تحقق 5 من 6 أهداف' }],
        label: 'من',
        status: 'من',
      },
    };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    const v = await api.get<any>('/investments/intelligence/news');
    expect(v.items[0].headline).toBe(headline);
    expect(v.items[0].article.companies[0].evidence).toBe('فوري');
    expect(v.related[0].headline).toBe('المصرية للاتصالات تحقق 5 من 6 أهداف');
    // A server-prepared label (not a user or publisher field) is still translated.
    expect(v.status).toBe('From');
  });
});
