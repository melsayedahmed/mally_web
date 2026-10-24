/**
 * npm run test:site [-- --chrome <path>] [--data-dir <dir>]
 *
 * The public site in a real browser, against a throwaway copy of the app (its
 * own empty database, deleted afterwards — see stack.ts):
 * - "/" is public: the landing page renders in Arabic and English, light and
 *   dark, at desktop / tablet / phone widths, with no horizontal overflow,
 *   no broken image and no script error;
 * - every link on the landing page and the guide home works: in-page anchors
 *   have a target, guide links name a real topic, internal pages open;
 * - the calls to action, the feature tabs (mouse and keyboard) and the FAQ
 *   accordion (mouse, keyboard, "expand all", a link to one answer);
 * - authentication and routing: signed out, /app and app pages go to sign-in
 *   (and back after it); signing up from the landing page leads to the setup
 *   wizard and then the dashboard at /app; signed in, "/" still shows the
 *   landing page with a way into the app, /app/<page> forwards to /<page>.
 * Exits with 1 and lists every failed check.
 */
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { GUIDE_TOPICS } from '../../apps/web/src/features/guide/registry';
import { FAQ_GROUPS, FEATURE_CATALOG } from '../../apps/web/src/features/landing/content';
import { type Stack, launchBrowser, startStack } from './stack';

const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const TOPICS = new Set(GUIDE_TOPICS.map((t) => t.id));
const FAQ_IDS = FAQ_GROUPS.flatMap((g) => g.items.map((i) => i.id));

const failures: string[] = [];
let passed = 0;
function check(name: string, ok: boolean, detail = '') {
  if (ok) passed++;
  else failures.push(detail ? `${name} — ${detail}` : name);
}

let base = '';
let browser!: Browser;
async function context(lang: 'ar' | 'en', width: number, theme: 'dark' | 'light' = 'dark'): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  await ctx.addInitScript(([l, th]) => {
    localStorage.setItem('pfm.language', l!);
    localStorage.setItem('pfm.theme', JSON.stringify(th));
  }, [lang, theme]);
  return ctx;
}
const pathOf = (page: Page) => {
  const u = new URL(page.url());
  return u.pathname + u.search;
};
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const inViewport = (page: Page, selector: string) =>
  page.evaluate((sel) => {
    const r = document.querySelector(sel)?.getBoundingClientRect();
    return !!r && r.top < window.innerHeight && r.bottom > 0;
  }, selector);
async function openLanding(page: Page, hash = '') {
  await page.goto(`${base}/${hash}`, { waitUntil: 'load' });
  await page.locator('h1').first().waitFor({ timeout: 30_000 });
}

// ---------------------------------------------------------------- layouts

async function layouts() {
  const cases: ['ar' | 'en', number, 'dark' | 'light'][] = [
    ['ar', 1440, 'dark'],
    ['ar', 1440, 'light'],
    ['ar', 1024, 'dark'],
    ['ar', 768, 'light'],
    ['ar', 390, 'dark'],
    ['en', 1440, 'light'],
    ['en', 768, 'dark'],
    ['en', 390, 'light'],
  ];
  for (const [lang, width, theme] of cases) {
    const tag = `landing ${lang} ${width}px ${theme}`;
    const ctx = await context(lang, width, theme);
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openLanding(page);
    await page.waitForTimeout(500);
    check(`${tag}: public at "/" without signing in`, pathOf(page) === '/');
    for (const id of ['features', 'use-cases', 'tour', 'guide', 'how-it-works', 'privacy', 'faq'])
      check(`${tag}: has the #${id} section`, (await page.locator(`#${id}`).count()) === 1);
    check(`${tag}: one h1`, (await page.locator('h1').count()) === 1);
    const o = await overflow(page);
    check(`${tag}: no horizontal overflow`, o <= 0, `${o}px`);
    const broken = await page.evaluate(async () => {
      const imgs = [...document.querySelectorAll('img')];
      for (const i of imgs) i.loading = 'eager';
      await Promise.all(imgs.map((i) => (i.complete ? null : new Promise((r) => ((i.onload = r), (i.onerror = r), setTimeout(r, 8000))))));
      return imgs.filter((i) => !i.naturalWidth).map((i) => i.getAttribute('src'));
    });
    check(`${tag}: no broken image`, broken.length === 0, broken.join(', '));
    check(`${tag}: lang and direction`, (await page.evaluate(() => [document.documentElement.lang, document.documentElement.dir].join())) === (lang === 'ar' ? 'ar,rtl' : 'en,ltr'));
    if (lang === 'en') {
      const arabic = await page.evaluate(() =>
        [...document.querySelectorAll('header *, main *, footer *')].filter((e) => e.children.length === 0 && /[؀-ۿ]/.test(e.textContent ?? '') && !e.closest('[lang="ar"]')).map((e) => (e.textContent ?? '').slice(0, 40)),
      );
      check(`${tag}: no untranslated Arabic`, arabic.length === 0, arabic.slice(0, 5).join(' | '));
    }
    if (width < 1024) {
      await page.getByRole('button', { name: lang === 'ar' ? 'القائمة' : 'Menu' }).click();
      check(`${tag}: the menu opens with the site links`, (await page.locator('#public-menu a[href="/guide"]').count()) === 1);
    }
    check(`${tag}: no script error`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
}

// ---------------------------------------------------------------- links

async function links() {
  const ctx = await context('ar', 1440);
  const page = await ctx.newPage();
  const internal = new Set<string>();
  for (const path of ['/', '/guide']) {
    await page.goto(base + path, { waitUntil: 'load' });
    await page.locator('h1').first().waitFor();
    // The feature tabs render one panel at a time: visit each so every card's link is collected.
    if (path === '/') for (const g of FEATURE_CATALOG) await page.locator(`#feature-tab-${g.category}`).click();
    const hrefs = await page.evaluate(() => [...new Set([...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')!))]);
    for (const href of hrefs) {
      if (/^https?:/.test(href)) {
        const rel = await page.locator(`a[href="${href}"]`).first().getAttribute('rel');
        check(`${path}: external link ${href} opens safely`, (rel ?? '').includes('noopener'));
      } else if (href.startsWith('#') || href.startsWith('/#')) {
        if (path === '/') check(`${path}: anchor ${href} has a target`, (await page.locator(href.replace(/^\//, '')).count()) === 1);
        else internal.add(href);
      } else if (href.startsWith('/guide/')) {
        check(`${path}: ${href} is a real guide topic`, TOPICS.has(href.slice(7).split(/[?#]/)[0]!));
      } else internal.add(href);
    }
  }
  for (const href of internal) {
    const p = await ctx.newPage();
    await p.goto(base + href, { waitUntil: 'load' });
    await p.locator('h1, form').first().waitFor({ timeout: 20_000 }).catch(() => undefined);
    const text = await p.locator('body').innerText();
    check(`link ${href} opens a page`, (await p.locator('h1, form').count()) > 0 && !text.includes('الصفحة غير موجودة'), pathOf(p));
    if (href.includes('#')) check(`link ${href} scrolls to its section`, await inViewport(p, `#${href.split('#')[1]}`));
    await p.close();
  }
  await ctx.close();
}

// ---------------------------------------------------------------- interactions

async function interactions() {
  const ctx = await context('ar', 1440);
  const page = await ctx.newPage();
  await openLanding(page);

  // Calls to action.
  await page.locator('#hero-title').waitFor();
  await page.getByRole('link', { name: 'ابدأ الآن' }).first().click();
  await page.waitForURL('**/register');
  check('“ابدأ الآن” opens the sign-up page', pathOf(page) === '/register');
  await openLanding(page);
  await page.getByRole('link', { name: 'اكتشف المميزات' }).click();
  await page.waitForTimeout(600);
  check('“اكتشف المميزات” jumps to the features', page.url().endsWith('#features') && (await inViewport(page, '#features-title')));
  await openLanding(page);
  await page.getByRole('link', { name: 'استكشف دليل الاستخدام' }).click();
  await page.waitForURL('**/guide');
  check('“استكشف دليل الاستخدام” opens the guide', pathOf(page) === '/guide');
  await openLanding(page);
  await page.locator('header').getByRole('link', { name: 'تسجيل الدخول' }).click();
  await page.waitForURL('**/login');
  check('the header’s sign-in opens the sign-in page', pathOf(page) === '/login');

  // Feature tabs: mouse, then keyboard (RTL: left = next).
  await openLanding(page);
  const selected = () => page.locator('#features [role="tab"][aria-selected="true"]').getAttribute('id');
  await page.locator('#feature-tab-invest').click();
  check('a feature tab shows its features', (await selected()) === 'feature-tab-invest' && (await page.locator('#feature-panel a[href="/guide/gold"]').count()) === 1);
  await page.locator(`#feature-tab-${FEATURE_CATALOG[0]!.category}`).click();
  await page.keyboard.press('ArrowLeft');
  check('ArrowLeft moves to the next feature tab (RTL)', (await selected()) === `feature-tab-${FEATURE_CATALOG[1]!.category}`);
  await page.keyboard.press('End');
  check('End moves to the last feature tab', (await selected()) === `feature-tab-${FEATURE_CATALOG.at(-1)!.category}`);
  await page.keyboard.press('Home');
  check('Home moves to the first feature tab', (await selected()) === `feature-tab-${FEATURE_CATALOG[0]!.category}` && (await page.evaluate(() => document.activeElement?.id)) === `feature-tab-${FEATURE_CATALOG[0]!.category}`);
  await page.locator('#feature-tab-obligations').click();
  await page.locator('#feature-panel a[href="/guide#cat-obligations"]').click();
  await page.waitForURL('**/guide#cat-obligations');
  await page.waitForTimeout(500);
  check('a feature area’s guide link opens that section of the guide', await inViewport(page, '#cat-obligations'));

  // Tour.
  await openLanding(page, '#tour');
  await page.locator('#tour-tab-budget').click();
  check('the tour shows the chosen page', /budget\.jpg$/.test((await page.locator('#tour-panel img').first().getAttribute('src')) ?? ''));

  // FAQ accordion.
  await openLanding(page, '#faq');
  const expanded = (id: string) => page.locator(`#faq-q-${id}`).getAttribute('aria-expanded');
  const [first, second] = FAQ_IDS as [string, string];
  check('the first answer starts open', (await expanded(first)) === 'true' && (await expanded(second)) === 'false');
  await page.locator(`#faq-q-${second}`).click();
  await page.waitForTimeout(400);
  check('clicking a question opens its answer', (await expanded(second)) === 'true' && (await page.locator(`#faq-a-${second}`).isVisible()));
  await page.locator(`#faq-q-${second}`).click();
  await page.waitForTimeout(400);
  check('clicking again closes it (and hides it from assistive tech)', (await expanded(second)) === 'false' && (await page.locator(`#faq-a-${second}`).getAttribute('inert')) !== null);
  await page.locator(`#faq-q-${first}`).focus();
  await page.keyboard.press('ArrowDown');
  check('ArrowDown moves to the next question', (await page.evaluate(() => document.activeElement?.id)) === `faq-q-${second}`);
  await page.keyboard.press('Enter');
  check('Enter opens the focused question', (await expanded(second)) === 'true');
  await page.keyboard.press(' ');
  check('Space closes it again', (await expanded(second)) === 'false');
  await page.keyboard.press('End');
  check('End moves to the last question', (await page.evaluate(() => document.activeElement?.id)) === `faq-q-${FAQ_IDS.at(-1)}`);
  await page.getByRole('button', { name: 'افتح كل الإجابات' }).click();
  const states = await page.locator('button[data-faq]').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-expanded')));
  check('“expand all” opens every answer', states.length === FAQ_IDS.length && states.every((s) => s === 'true'), `${states.length} questions`);
  const linked = FAQ_IDS.find((id) => id === 'price') ?? second;
  await openLanding(page, `#faq-${linked}`);
  await page.waitForTimeout(600);
  check('a link to one answer opens it and scrolls to it', (await expanded(linked)) === 'true' && (await inViewport(page, `#faq-${linked}`)));
  await ctx.close();
}

// ---------------------------------------------------------------- authentication and routing

async function auth() {
  const ctx = await context('ar', 1280);
  const page = await ctx.newPage();
  for (const [from, to] of [
    ['/app', '/login'],
    ['/wallets', '/login?next=%2Fwallets'],
    ['/app/wallets', '/login?next=%2Fwallets'],
  ] as const) {
    await page.goto(base + from, { waitUntil: 'load' });
    await page.waitForURL((u) => u.pathname === '/login', { timeout: 20_000 }).catch(() => undefined);
    check(`signed out, ${from} goes to sign-in`, pathOf(page) === to, pathOf(page));
  }

  // Sign up from the landing page.
  await openLanding(page);
  await page.getByRole('link', { name: 'ابدأ الآن' }).first().click();
  await page.waitForURL('**/register');
  const stamp = Date.now();
  const email = `site.check.${stamp}@example.com`;
  const password = 'site-check-pass-1';
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="tel"]').fill(`0155${String(stamp).slice(-7)}`);
  await page.locator('input[autocomplete="new-password"]').nth(0).fill(password);
  await page.locator('input[autocomplete="new-password"]').nth(1).fill(password);
  await page.locator('form button[type="submit"]').click();
  await page.waitForURL('**/onboarding', { timeout: 30_000 }).catch(() => undefined);
  check('signing up leads to the setup wizard', pathOf(page) === '/onboarding', pathOf(page));
  const done = await page.evaluate(async () => (await fetch('/api/onboarding/complete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).ok);
  check('the setup wizard can be completed', done);

  await page.goto(`${base}/app`, { waitUntil: 'load' });
  await page.locator('aside').first().waitFor({ timeout: 30_000 }).catch(() => undefined);
  check('signed in, /app is the dashboard', pathOf(page) === '/app' && (await page.locator('aside a[href="/app"][aria-current="page"]').count()) > 0);
  await openLanding(page);
  check('signed in, "/" is still the landing page', (await page.locator('#features').count()) === 1);
  await page.getByRole('link', { name: 'افتح التطبيق' }).first().click();
  await page.waitForURL('**/app');
  check('signed in, “افتح التطبيق” opens the dashboard', pathOf(page) === '/app');
  await page.goto(`${base}/app/budget`, { waitUntil: 'load' });
  await page.waitForURL((u) => u.pathname === '/budget', { timeout: 20_000 }).catch(() => undefined);
  check('/app/<page> forwards to /<page>', pathOf(page) === '/budget');
  await page.goto(`${base}/login`, { waitUntil: 'load' });
  await page.waitForURL((u) => u.pathname === '/app', { timeout: 20_000 }).catch(() => undefined);
  check('signed in, /login goes to the dashboard', pathOf(page) === '/app');

  // Sign out, then sign in from a deep link and land back on it.
  await page.evaluate(() => fetch('/api/auth/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
  await page.goto(`${base}/wallets`, { waitUntil: 'load' });
  await page.waitForURL('**/login?next=*');
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  await page.locator('form button[type="submit"]').click();
  await page.waitForURL('**/wallets', { timeout: 30_000 }).catch(() => undefined);
  check('signing in returns to the page that asked for it', pathOf(page) === '/wallets', pathOf(page));
  await ctx.close();
}

// ---------------------------------------------------------------- run

let stack: Stack | undefined;
try {
  stack = await startStack({ apiPort: Number(arg('--api-port') ?? 4281), webPort: Number(arg('--web-port') ?? 5281), dataDir: arg('--data-dir'), label: 'site' });
  base = stack.base;
  browser = await launchBrowser(arg('--chrome'));
  for (const [name, run] of [
    ['layouts', layouts],
    ['links', links],
    ['interactions', interactions],
    ['auth', auth],
  ] as const) {
    try {
      await run();
    } catch (e) {
      failures.push(`${name}: stopped early — ${(e as Error).message.split('\n')[0]}`);
    }
  }
} catch (e) {
  failures.push((e as Error).message);
} finally {
  await (browser as Browser | undefined)?.close().catch(() => undefined);
  await stack?.stop();
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed (${passed} passed):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`Public site check passed: ${passed} checks.`);
