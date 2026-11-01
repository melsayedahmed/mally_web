/**
 * The emails' one layout (lib/email-template) and what each email says:
 * written in the recipient's language and direction (Arabic right-to-left,
 * English left-to-right), the button and its written-out link going to the
 * exact same URL, a state per kind of email, email-safe markup (tables, inline
 * styles, no scripts or images), everything escaped, and the token of a reset
 * or verification link only in the link itself. End to end: each account's
 * saved language decides the language of its emails. How they look in Gmail,
 * Outlook and on phones is checked by rendering and by sending real emails to
 * test addresses.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../src/lib/display';
import { type Content, notificationEmail, resetEmail, testEmail, verificationEmail } from '../src/lib/mailer';
import { TEST_PASSWORD, type TestContext, createTestContext } from './helpers';

const APP = 'https://app.example.com';
const TOKEN = 'Abc123_-tokenvalue-that-must-stay-in-the-link-only-xyz';
const RESET = `${APP}/reset-password#token=${TOKEN}`;
const VERIFY = `${APP}/verify-email#token=${TOKEN}`;
const PREFS = `${APP}/settings/notifications`;

const count = (s: string, part: string) => s.split(part).length - 1;
const textOf = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('one layout for every email', () => {
  const all = (lang: 'ar' | 'en'): Content[] => [
    resetEmail({ to: 'u@example.com', link: RESET, expiresInMinutes: 60, lang }),
    verificationEmail({ to: 'u@example.com', link: VERIFY, expiresInHours: 24, lang }),
    notificationEmail({ to: 'u@example.com', title: 'تم تغيير كلمة المرور', message: 'تم تغيير كلمة مرور حسابك وتسجيل الخروج من الأجهزة الأخرى. إذا لم تكن أنت، أعد تعيينها فوراً.', link: `${APP}/settings/account`, preferencesLink: PREFS, category: 'security', type: 'password_changed', lang }),
    testEmail({ lang, appUrl: APP, sentAt: '1 Nov 2026' }),
  ];

  it('Arabic: right-to-left on the document and on every block; English: left-to-right', () => {
    for (const m of all('ar')) {
      expect(m.html).toMatch(/<html lang="ar" dir="rtl"/);
      expect(m.html).not.toContain('dir="ltr" align="left"');
      expect(count(m.html, 'dir="rtl"')).toBeGreaterThan(5);
      expect(m.subject.endsWith(' — مالي')).toBe(true);
    }
    for (const m of all('en')) {
      expect(m.html).toMatch(/<html lang="en" dir="ltr"/);
      expect(m.html).not.toContain('dir="rtl"');
      expect(m.subject.endsWith(' — Mally')).toBe(true);
      expect(m.subject + textOf(m.html)).not.toMatch(/[؀-ۿ]/);
    }
  });

  it('email-safe: tables for layout, inline styles, a button Outlook draws, no scripts, no images, at most 600px wide', () => {
    for (const m of [...all('ar'), ...all('en')]) {
      expect(m.html).toContain('role="presentation"');
      expect(m.html).toContain('max-width:600px');
      expect(m.html).toContain('<v:roundrect');
      expect(m.html).not.toMatch(/<script|<img|javascript:/i);
      expect(m.html).toMatch(/@media only screen and \(max-width:600px\)/);
    }
  });

  it('a state per kind of email: security (reset), brand (verification), success (password changed, test)', () => {
    const [reset, verify, changed, test] = all('en');
    expect(reset!.html).toContain('#4f46e5');
    expect(textOf(reset!.html)).toContain('Account security');
    expect(verify!.html).toContain('bgcolor="#0b8a6d" style="height:5px');
    expect(changed!.html).toContain('bgcolor="#059669" style="height:5px');
    expect(textOf(changed!.html)).toContain('Security confirmation');
    expect(test!.html).toContain('bgcolor="#059669" style="height:5px');
    const maintenance = notificationEmail({ to: 'u', title: 'صيانة', message: 'نص', link: null, preferencesLink: PREFS, category: 'system', type: 'maintenance', lang: 'en' });
    expect(maintenance.html).toContain('bgcolor="#d97706" style="height:5px');
  });
});

describe('links and tokens', () => {
  it('the button, its written-out link and the plain text all lead to the same URL; the token appears nowhere else', () => {
    for (const lang of ['ar', 'en'] as const) {
      for (const [m, url] of [
        [resetEmail({ to: 'u@example.com', link: RESET, expiresInMinutes: 60, lang }), RESET],
        [verificationEmail({ to: 'u@example.com', link: VERIFY, expiresInHours: 24, lang }), VERIFY],
      ] as const) {
        // The Outlook button, the button, the written-out link (its href and its text).
        expect(count(m.html, `href="${url}"`)).toBe(3);
        expect(count(m.html, TOKEN)).toBe(4);
        expect(m.text).toContain(url);
        expect(count(m.text, TOKEN)).toBe(1);
        expect(m.subject).not.toContain(TOKEN);
        // The preheader (shown in inbox lists) never carries the link.
        const preheader = /<div style="display:none[^>]*>([^<]*)/.exec(m.html)![1]!;
        expect(preheader).not.toContain(TOKEN);
      }
    }
  });

  it('escapes every value; a notice without a link has no button', () => {
    const m = notificationEmail({ to: 'u', title: 'عنوان <b>x</b>', message: 'نص <script>alert(1)</script> "q"', link: `${APP}/a?x="1"&y=<2>`, preferencesLink: PREFS, lang: 'ar' });
    expect(m.html).not.toContain('<script>');
    expect(m.html).not.toContain('<b>x</b>');
    expect(m.html).toContain('href="https://app.example.com/a?x=&#34;1&#34;&#38;y=&#60;2&#62;"');
    const plain = notificationEmail({ to: 'u', title: 'عنوان', message: 'نص', link: null, preferencesLink: PREFS, lang: 'ar' });
    expect(plain.html).not.toContain('v:roundrect');
    expect(plain.html).toContain(`href="${PREFS}"`);
  });

  it('every notification email says why it came and links to the email preferences, in HTML and plain text', () => {
    for (const lang of ['ar', 'en'] as const) {
      const m = notificationEmail({ to: 'u', title: 'أهلاً بك في مالي', message: 'مساحتك المالية الخاصة جاهزة. أكمل الإعداد السريع لتبدأ.', link: `${APP}/onboarding`, preferencesLink: PREFS, category: 'system', type: 'welcome', lang });
      expect(m.html).toContain(`href="${PREFS}"`);
      expect(m.text).toContain(PREFS);
      expect(textOf(m.html)).toContain(lang === 'ar' ? 'إدارة إشعارات البريد' : 'Manage email notifications');
      expect(textOf(m.html)).toContain(lang === 'ar' ? 'ابدأ الآن' : 'Get started');
    }
  });
});

describe('localized content', () => {
  it('reset and verification: the details in the recipient’s language', () => {
    expect(resetEmail({ to: 'u', link: RESET, expiresInMinutes: 60, lang: 'en' })).toMatchObject({ subject: 'Reset your password — Mally' });
    expect(textOf(resetEmail({ to: 'u', link: RESET, expiresInMinutes: 60, lang: 'en' }).html)).toContain('60 minutes');
    expect(textOf(resetEmail({ to: 'u', link: RESET, expiresInMinutes: 60, lang: 'ar' }).html)).toContain('60 دقيقة');
    expect(verificationEmail({ to: 'u', link: VERIFY, expiresInHours: 24, lang: 'ar' }).subject).toBe('تأكيد البريد الإلكتروني — مالي');
    expect(textOf(verificationEmail({ to: 'u@example.com', link: VERIFY, expiresInHours: 24, lang: 'en' }).html)).toContain('u@example.com');
  });

  it('a notification’s stored Arabic title and text are written in English for an English account', () => {
    const m = notificationEmail({ to: 'u', title: 'تسجيل دخول جديد إلى حسابك', message: 'تم تسجيل الدخول إلى حسابك. إذا لم تكن أنت، غيّر كلمة المرور فوراً.', link: `${APP}/settings/account`, preferencesLink: PREFS, category: 'security', type: 'new_login', lang: 'en' });
    expect(m.subject).toBe('New sign-in to your account — Mally');
    expect(textOf(m.html)).not.toMatch(/[؀-ۿ]/);
    expect(textOf(m.html)).toContain('Security alert');
  });

  it('Arabic stays the default (an account without a language, an older caller)', () => {
    expect(resetEmail({ to: 'u', link: RESET, expiresInMinutes: 60 }).html).toMatch(/<html lang="ar" dir="rtl"/);
  });
});

describe('each account’s language decides its emails', () => {
  let ctx: TestContext;
  beforeEach(async () => {
    ctx = await createTestContext({ appUrl: APP });
  });
  afterEach(() => ctx.close());

  it('Arabic by default; after switching to English: reset, verification and notification emails in English', async () => {
    await ctx.request('POST', '/api/auth/forgot-password', { email: ctx.user.email });
    expect(ctx.mail.at(-1)!.lang).toBe('ar');
    expect(ctx.notificationMail.at(-1)!.lang).toBe('ar');

    expect((await ctx.patch('/api/settings', { language: 'en' })).status).toBe(200);
    await ctx.request('POST', '/api/auth/forgot-password', { email: ctx.user.email });
    expect(ctx.mail.at(-1)).toMatchObject({ to: ctx.user.email, lang: 'en' });

    expect((await ctx.post('/api/account/email-verification', {})).status).toBe(200);
    expect(ctx.verificationMail.at(-1)).toMatchObject({ to: ctx.user.email, lang: 'en' });

    ctx.notificationMail.length = 0;
    expect((await ctx.request('POST', '/api/auth/login', { email: ctx.user.email, password: TEST_PASSWORD })).status).toBe(200);
    expect(ctx.notificationMail.at(-1)).toMatchObject({ title: 'تسجيل دخول جديد إلى حسابك', category: 'security', type: 'new_login', lang: 'en' });
  });
});
