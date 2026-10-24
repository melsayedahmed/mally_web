/**
 * «سياسة الخصوصية» page: one h1, a heading per section linked from the table
 * of contents, the dates, and the deployment's own facts — the contact
 * address only when the server has one, and only the providers it uses.
 * Every policy text has an English translation. Rendered with react-dom/server in Node.
 */
import { type PrivacyFacts, privacyPolicy, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PrivacyPolicyContent } from '../src/pages/PrivacyPolicyPage';

const facts: PrivacyFacts = { contactEmail: 'privacy@example.com', aiProvider: 'gemini', emailProvider: 'gmail', databaseHost: 'neon', hosting: 'vercel', marketData: null, push: true };
const render = (f: PrivacyFacts | null) => renderToStaticMarkup(createElement(PrivacyPolicyContent, { facts: f }));

describe('privacy policy page', () => {
  it('has one h1, a linked heading per section and the dates', () => {
    const html = render(facts);
    const sections = privacyPolicy(facts);
    expect(html.match(/<h1/g)).toHaveLength(1);
    for (const s of sections) {
      expect(html).toContain(`id="${s.id}"`);
      expect(html).toContain(`href="#${s.id}"`);
    }
    expect(html.match(/<h2/g)).toHaveLength(sections.length + 1); // + the table of contents
    expect(html).toMatch(/تاريخ السريان/);
    expect(html).toMatch(/آخر تحديث/);
  });

  it('names the providers the service uses, and the contact address when there is one', () => {
    const html = render(facts);
    expect(html).toContain('privacy@example.com');
    expect(html).toContain('Google Gemini (Google LLC)');
    expect(html).toContain('Neon');
    expect(html).toContain('Gmail (Google LLC)');
    expect(html).not.toContain('Resend');
    expect(html).not.toContain('EODHD');
  });

  it('without the server facts it states the possibilities and invents no address', () => {
    const html = render(null);
    expect(html).not.toMatch(/[\w.-]+@[\w-]+\.\w+/);
    expect(html).toContain('لم يُضبط عنوان بريد للتواصل بعد');
    expect(html).toContain('Google Gemini أو Anthropic أو OpenAI');
  });

  it('every text of the policy has an English version (built with English active, as the app does)', () => {
    registerTranslations('en', en);
    setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
    try {
      for (const f of [facts, null, { ...facts, aiProvider: null, contactEmail: null, emailProvider: null, push: false, marketData: 'eodhd' as const, hosting: 'self_hosted' as const }]) {
        for (const s of privacyPolicy(f)) {
          const texts = [s.title, ...s.blocks.flatMap((b) => (b.kind === 'list' ? b.items : [b.text]))];
          for (const text of texts) expect(/[\u0600-\u06FF]/.test(text), text).toBe(false);
        }
      }
    } finally {
      setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' }));
    }
  });
});
