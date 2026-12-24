/**
 * The public site rendered with react-dom/server: the landing page's calls to
 * action lead to the real sign-up / sign-in / guide routes, the feature
 * catalogue covers every guide area with real topics, the FAQ is a complete
 * accessible accordion, and nothing the public service doesn't run (the AI
 * assistant, live market data) is advertised as a feature; a guide topic shows
 * its breadcrumbs, the desktop / phone switch, the real screenshot and its
 * sections; an unknown topic says so. Signed in, the page leads into the app.
 * Clicks, keyboard, layouts and redirects in a real browser: npm run test:site.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { GUIDE_CATEGORIES, topicById } from '../src/features/guide/registry';
import manifest from '../src/features/guide/screenshots.json';
import { FAQ_COUNT, FAQ_GROUPS, FEATURE_CATALOG, TOUR_TOPICS, USE_CASES } from '../src/features/landing/content';
import { GuidePage } from '../src/pages/GuidePage';
import { LandingPage } from '../src/pages/LandingPage';
import { type AuthApi, AuthContext } from '../src/state/auth';

const auth = (signedIn: boolean): AuthApi => ({
  user: signedIn ? ({ id: 1 } as AuthApi['user']) : null,
  signedIn: () => undefined,
  updateUser: () => undefined,
  logout: () => undefined,
  signedOut: () => undefined,
  loggingOut: false,
});
const render = (path: string, page: 'landing' | 'guide', signedIn = false) =>
  renderToStaticMarkup(
    createElement(
      AuthContext.Provider,
      { value: auth(signedIn) },
      createElement(
        MemoryRouter,
        { initialEntries: [path] },
        createElement(Routes, null, page === 'landing' ? createElement(Route, { path: '/', element: createElement(LandingPage) }) : [createElement(Route, { key: 'h', path: '/guide', element: createElement(GuidePage) }), createElement(Route, { key: 't', path: '/guide/:topicId', element: createElement(GuidePage) })]),
      ),
    ),
  );
/** Every link: its href and its visible text. */
const links = (html: string) => [...html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>([^]*?)<\/a>/g)].map((m) => ({ href: m[1]!, text: m[2]!.replace(/<[^>]+>/g, '') }));
const hasLink = (html: string, href: string, text: string) => links(html).some((l) => l.href === href && l.text.includes(text));

describe('landing page', () => {
  const html = render('/', 'landing');
  const shots = (manifest as { shots: Record<string, unknown> }).shots;
  it('leads to sign-up, sign-in, the features and the guide', () => {
    expect(hasLink(html, '/register', 'ابدأ الآن')).toBe(true);
    expect(hasLink(html, '#features', 'اكتشف المميزات')).toBe(true);
    expect(hasLink(html, '/guide', 'استكشف دليل الاستخدام')).toBe(true);
    expect(html).toContain('href="/login"');
    expect(html).toContain('href="/privacy"');
    for (const id of ['features', 'use-cases', 'tour', 'guide', 'how-it-works', 'privacy', 'faq']) expect(html).toContain(`id="${id}"`);
    expect(html.match(/<h1/g)).toHaveLength(1);
  });
  it('the feature catalogue: every guide area, real topics only, each card linked to its guide page', () => {
    expect(new Set(FEATURE_CATALOG.map((g) => g.category))).toEqual(new Set(GUIDE_CATEGORIES.map((c) => c.id)));
    for (const g of FEATURE_CATALOG) for (const f of g.features) expect(topicById(f.topic), f.topic).toBeDefined();
    const first = FEATURE_CATALOG[0]!;
    expect(html).toContain('role="tablist"');
    expect(html).toContain(`id="feature-tab-${first.category}"`);
    for (const f of first.features) expect(html).toContain(`href="/guide/${f.topic}"`);
    expect(html).toContain(`href="/guide#cat-${first.category}"`);
  });
  it('shows real screenshots: the hero, every use case and every tour tab', () => {
    expect(html).toContain('src="/guide/shots/ar/desktop/dashboard.jpg"');
    for (const id of [...TOUR_TOPICS, ...USE_CASES.map((u) => u.topic)]) expect(shots[id], id).toBeTruthy();
    for (const u of USE_CASES) expect(html).toContain(`src="/guide/shots/ar/desktop/${u.topic}.jpg"`);
  });
  it('the FAQ: every question is a button that controls its answer, the first one open, all answers in the page', () => {
    expect(FAQ_COUNT).toBeGreaterThanOrEqual(15);
    const buttons = [...html.matchAll(/<button[^>]*data-faq[^>]*>/g)].map((m) => m[0]);
    expect(buttons).toHaveLength(FAQ_COUNT);
    expect(buttons.filter((b) => b.includes('aria-expanded="true"'))).toHaveLength(1);
    for (const g of FAQ_GROUPS)
      for (const f of g.items) {
        expect(html).toContain(`aria-controls="faq-a-${f.id}"`);
        expect(html).toContain(`id="faq-a-${f.id}" role="region" aria-labelledby="faq-q-${f.id}"`);
        expect(html).toContain(f.a.ar.slice(0, 30));
      }
  });
  it('advertises nothing the public service doesn’t run, and invents no price or numbers', () => {
    // The AI assistant is not a feature card (it depends on the operator's setup); the FAQ says plainly who has it:
    // Pro and the free trial, a limited number of questions, only after agreeing.
    expect(FEATURE_CATALOG.some((g) => g.features.some((f) => f.topic === 'ai-assistant'))).toBe(false);
    expect(html).toContain('نعم، لمشتركي Pro وفي التجربة المجانية');
    expect(html).toContain('بعدد محدود من الأسئلة في اليوم. لا يعمل إلا بعد موافقتك');
    // The Free plan and Pro exist, but prices are set by administrators: the page names no price or amount.
    expect(html).not.toMatch(/\$|سعر الاشتراك|\d\s*(ج\.م|جنيه|EGP)|آلاف المستخدمين|users trust/i);
    expect(html).toContain('بلا تجديد تلقائي ولا بيانات بطاقة');
  });
  it('signed in, leads into the app instead of sign-up', () => {
    const signed = render('/', 'landing', true);
    expect(hasLink(signed, '/app', 'افتح التطبيق')).toBe(true);
    expect(hasLink(signed, '/app', 'العودة إلى التطبيق')).toBe(true);
    expect(signed).not.toContain('href="/login"');
    expect(signed).not.toContain('href="/register"');
  });
});

describe('guide', () => {
  it('a topic: breadcrumbs, device switch, real screenshot, sections and related links', () => {
    const html = render('/guide/wallets', 'guide');
    const topic = topicById('wallets')!;
    expect(html).toContain('aria-label="مسار التنقل"');
    expect(html).toContain('aria-current="page"');
    expect(html).toMatch(/role="radio"[^>]*aria-checked="true"/);
    expect(html).toMatch(/<img[^>]+src="\/guide\/shots\/ar\/(desktop|mobile)\/wallets\.jpg"/);
    expect(html).toContain(topic.title.ar);
    expect(html).toContain('ما على الشاشة');
    for (const r of topic.related) expect(html).toContain(`href="/guide/${r}"`);
    expect(html.match(/<h1/g)).toHaveLength(1);
  });
  it('the home lists every category (with an anchor per category); search results replace it', () => {
    const home = render('/guide', 'guide');
    expect(home).toContain('دليل الاستخدام المصوّر');
    for (const c of GUIDE_CATEGORIES) expect(home).toContain(`id="cat-${c.id}"`);
    const results = render('/guide?q=ذهب', 'guide');
    expect(results).toContain('href="/guide/gold"');
  });
  it('an unknown topic says so and links back', () => {
    const html = render('/guide/nope', 'guide');
    expect(html).toContain('هذا الموضوع غير موجود');
    expect(html).toContain('href="/guide"');
  });
});
