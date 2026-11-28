/**
 * npm run test:responsive [-- --only /path,/path] [--langs ar,en] [--sizes name,name]
 *                            [--out <dir>] [--shots] [--dialogs] [--concurrency 3] [--chrome <path>]
 *
 * Every page of the app in a real browser at phone, tablet, laptop and wide
 * sizes, in Arabic (RTL) and English (LTR), against a throwaway copy of the app
 * (its own empty database, deleted afterwards — see stack.ts) with the guide's
 * demo accounts, a brand-new account (setup wizard) and one administrator per
 * language (admin pages). For each page and size it records:
 * - sideways scrolling of the page (content wider than the screen), the
 *   culprit (the deepest element whose removal ends it) and the outermost
 *   elements sticking out — content inside its own horizontal scroller (a wide
 *   table) is listed apart, as `scrollers`;
 * - fixed elements cut off by the screen edge;
 * - siblings in a row or grid drawn over each other, and text spilling out of
 *   its box or cut off without an ellipsis;
 * - on touch screens, tap targets smaller than 24×24 px (WCAG 2.5.8);
 * - fixed elements (the quick-action button) still covering content when the
 *   page is scrolled to its end;
 * - with --dialogs, the same checks inside each page's add/new dialogs and
 *   the shell's menu drawer and quick-action menu.
 * Writes results.json and summary.md to --out (a temporary folder by default),
 * screenshots too with --shots. Exits with 1 when any page scrolls sideways.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Browser, BrowserContext, Cookie, Page } from 'playwright-core';
import { hashPassword } from '../../apps/api/src/lib/auth';
import { GUIDE_TOPICS } from '../../apps/web/src/features/guide/registry';
import { LANGS, type Lang, appRoutes } from './lib';
import { type DemoIds, seedDemo } from './seed';
import { type Stack, launchBrowser, startStack } from './stack';

const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const PASSWORD = 'demo-guide-pass-1';
const ADMIN_PASSWORD = 'qa-admin-pass-1';
const adminEmail = (lang: Lang) => `qa.admin.${lang}@example.com`;

// ---------------------------------------------------------------- sizes

export interface Size {
  width: number;
  height: number;
  /** Phones and tablets: touch, mobile viewport, DPR 2. Laptops and up: mouse, DPR 1. */
  touch: boolean;
}

/** Each range from the smallest phone to ultrawide, plus the Realme C12 (720×1600 panel at DPR 2 → 360×800 CSS px; 320×711 with the larger display size; landscape). */
export const SIZES: Record<string, Size> = {
  'phone-320': { width: 320, height: 640, touch: true },
  'realme-c12-large-display': { width: 320, height: 711, touch: true },
  'phone-340': { width: 340, height: 720, touch: true },
  'realme-c12': { width: 360, height: 800, touch: true },
  'realme-c12-in-browser': { width: 360, height: 680, touch: true },
  'phone-375': { width: 375, height: 667, touch: true },
  'phone-390': { width: 390, height: 844, touch: true },
  'phone-412': { width: 412, height: 915, touch: true },
  'phone-430': { width: 430, height: 932, touch: true },
  'phone-480': { width: 480, height: 854, touch: true },
  'tablet-600': { width: 600, height: 960, touch: true },
  'tablet-768': { width: 768, height: 1024, touch: true },
  'realme-c12-landscape': { width: 800, height: 360, touch: true },
  'tablet-1023': { width: 1023, height: 768, touch: true },
  'laptop-1024': { width: 1024, height: 768, touch: false },
  'laptop-1280': { width: 1280, height: 800, touch: false },
  'laptop-1366': { width: 1366, height: 768, touch: false },
  'desktop-1440': { width: 1440, height: 900, touch: false },
  'desktop-1920': { width: 1920, height: 1080, touch: false },
  'wide-2560': { width: 2560, height: 1440, touch: false },
  'ultrawide-3440': { width: 3440, height: 1440, touch: false },
};

// ---------------------------------------------------------------- pages

type Session = 'none' | 'user' | 'fresh' | 'admin';
export interface Visit {
  route: string;
  /** With {placeholders} for the demo records' ids. */
  path: string;
  session: Session;
  note?: string;
}

const ID_ROUTES: Record<string, { path: string; note?: string }> = {
  '/credit-cards/:id': { path: '/credit-cards/{card}' },
  '/credit-cards/installments/:id': { path: '/credit-cards/installments/{plan}' },
  '/investments/:id': { path: '/investments/{portfolio}' },
  '/assets/:id': { path: '/assets/{timeshare}?tab=timeshare', note: 'a Time Share, on its own tab (the guide shows an apartment)' },
  '/freelance/clients/:id': { path: '/freelance/clients/{client}' },
  '/freelance/projects/:id': { path: '/freelance/projects/{project}' },
  '/admin/users/:id': { path: '/admin/users/{demoUser}' },
  '/guide/:topicId': { path: '/guide/dashboard' },
  '/investments/subscriptions/offerings/:id': { path: '/investments/subscriptions/offerings/1', note: 'no offering in the demo data: its not-found state' },
  '/investments/subscriptions/applications/:id': { path: '/investments/subscriptions/applications/1', note: 'no application in the demo data: its not-found state' },
};
const PUBLIC = new Set(['/', '/login', '/register', '/forgot-password', '/reset-password', '/verify-email', '/privacy', '/guide', '/guide/:topicId']);

/** Every route of the app (App.tsx) with a page to open and how to be signed in. */
export function visits(only?: string[]): Visit[] {
  const topicByRoute = new Map(GUIDE_TOPICS.map((t) => [t.shot.path.replace(/\{[a-z]+\}/g, ':id').split('?')[0]!, t]));
  const out: Visit[] = [];
  for (const route of appRoutes()) {
    if (route === '/app/*') continue; // forwards /app/<page> to /<page>
    const topic = topicByRoute.get(route);
    const session: Session = route.startsWith('/admin') ? 'admin' : topic?.shot.freshAccount ? 'fresh' : PUBLIC.has(route) || topic?.shot.signedOut ? 'none' : 'user';
    const special = ID_ROUTES[route];
    const path = special?.path ?? (route === '*' ? '/no-such-page' : route === '/settings/*' ? '/settings' : (topic?.shot.path.split('?')[0] ?? route));
    out.push({ route, path, session, note: special?.note });
  }
  return only ? out.filter((v) => only.some((o) => v.route === o || v.path === o)) : out;
}

// ---------------------------------------------------------------- measuring (runs in the page)

export interface Finding {
  /** Short CSS-like path of the element (up to four levels). */
  el: string;
  text: string;
  detail: string;
}
export interface Measure {
  vw: number;
  vh: number;
  pageOverflow: number;
  /**
   * When the page scrolls sideways: the chain down to the deepest element whose
   * removal ends it (found by hiding one child at a time), and that element's
   * children with their widths (when no single one of them is the cause).
   */
  culprit: string[];
  /** Loading placeholders still on the page when measured (0 = the real content was measured). */
  loading: number;
  stickOut: Finding[];
  fixedCut: Finding[];
  scrollers: Finding[];
  overlaps: Finding[];
  spills: Finding[];
  clipped: Finding[];
  smallTargets: Finding[];
  covered: Finding[];
  /** Wide screens: empty space each side of the page content. */
  gutter: number;
}

function measureIn(root: Element | null, opts: { touch: boolean; minTap: number; endOfPage: boolean }): Measure {
  const de = document.documentElement;
  const vw = de.clientWidth;
  const vh = window.innerHeight;
  const scope = root ?? document.body;
  const styles = new Map<Element, CSSStyleDeclaration>();
  const cs = (el: Element) => {
    let s = styles.get(el);
    if (!s) {
      s = getComputedStyle(el);
      styles.set(el, s);
    }
    return s;
  };
  const describe = (el: Element) => {
    const parts: string[] = [];
    let e: Element | null = el;
    for (let i = 0; e && e !== document.body && i < 4; i++, e = e.parentElement) {
      const cn = typeof (e as HTMLElement).className === 'string' ? (e as HTMLElement).className : '';
      const cls = cn.split(/\s+/).filter(Boolean).slice(0, 4).join('.');
      parts.unshift(e.tagName.toLowerCase() + (e.id ? `#${e.id}` : '') + (cls ? `.${cls}` : ''));
    }
    return parts.join(' > ');
  };
  const last = (el: Element) => describe(el).split(' > ').pop()!;
  const textOf = (el: Element) => ((el as HTMLElement).innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 70);
  const shown = (el: Element, r: DOMRect) => {
    if (r.width < 2 || r.height < 2) return false;
    const s = cs(el);
    return s.visibility !== 'hidden' && Number(s.opacity) > 0.02;
  };
  const insideClipper = (el: Element) => {
    for (let p = el.parentElement; p && p !== document.body && p !== de; p = p.parentElement) if (cs(p).overflowX !== 'visible') return true;
    return false;
  };
  const insideFixed = (el: Element) => {
    for (let p: Element | null = el; p && p !== document.body; p = p.parentElement) if (cs(p).position === 'fixed') return true;
    return false;
  };
  const area = (a: DOMRect, b: DOMRect) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const finding = (el: Element, detail: string): Finding => ({ el: describe(el), text: textOf(el), detail });

  const all = Array.from(scope.querySelectorAll('*'));
  const rects = new Map(all.map((el) => [el, el.getBoundingClientRect()] as const));
  const rectOf = (el: Element) => rects.get(el) ?? el.getBoundingClientRect();
  const visible = all.filter((el) => shown(el, rectOf(el)));

  // Sticking out of the screen sideways (outermost element only).
  const out = new Set<Element>();
  for (const el of visible) {
    const r = rectOf(el);
    if (r.right <= vw + 0.5 && r.left >= -0.5) continue;
    if (insideClipper(el)) continue;
    out.add(el);
  }
  const outermost = [...out].filter((el) => {
    for (let p = el.parentElement; p; p = p.parentElement) if (out.has(p)) return false;
    return true;
  });
  const stickOut: Finding[] = [];
  const fixedCut: Finding[] = [];
  for (const el of outermost) {
    const r = rectOf(el);
    (insideFixed(el) ? fixedCut : stickOut).push(finding(el, `x ${Math.round(r.left)}…${Math.round(r.right)} of ${vw}`));
  }

  const scrollers: Finding[] = [];
  const spills: Finding[] = [];
  const clipped: Finding[] = [];
  const overlaps: Finding[] = [];
  for (const el of visible) {
    const s = cs(el);
    const he = el as HTMLElement;
    if (he.scrollWidth > he.clientWidth + 1 && he.clientWidth > 0) {
      if (s.overflowX === 'auto' || s.overflowX === 'scroll') scrollers.push(finding(el, `content ${he.scrollWidth}px in ${he.clientWidth}px`));
      else if (s.overflowX === 'visible') {
        // A badge poking a few px out of its button is by design.
        if (he.scrollWidth > he.clientWidth + 4 && s.display !== 'inline' && textOf(el) && !['svg', 'html', 'body'].includes(el.tagName.toLowerCase()))
          spills.push(finding(el, `content ${he.scrollWidth}px in ${he.clientWidth}px`));
      } else if (s.textOverflow !== 'ellipsis' && el.tagName.toLowerCase() !== 'select') {
        // Only text that is really cut (decorative shapes outside a clipping box are by design).
        const box = rectOf(el);
        const cut = Array.from(el.querySelectorAll('*')).find((d) => {
          if (!Array.from(d.childNodes).some((n) => n.nodeType === 3 && n.textContent!.trim())) return false;
          const r = rectOf(d);
          return shown(d, r) && (r.right > box.right + 1 || r.left < box.left - 1);
        });
        if (cut) clipped.push(finding(cut, `text cut by ${last(el)} (${Math.round(box.width)}px wide)`));
      }
    }
    if (s.display.includes('flex') || s.display.includes('grid')) {
      const kids = Array.from(el.children).filter((k) => {
        const ks = cs(k);
        return ks.position !== 'absolute' && ks.position !== 'fixed' && shown(k, rectOf(k));
      });
      if (kids.length < 2 || kids.length > 80) continue;
      for (let i = 0; i < kids.length; i++)
        for (let j = i + 1; j < kids.length; j++) {
          const a = rectOf(kids[i]!);
          const b = rectOf(kids[j]!);
          const o = area(a, b);
          if (o > 4 && o > 0.06 * Math.min(a.width * a.height, b.width * b.height)) overlaps.push(finding(kids[i]!, `overlaps "${textOf(kids[j]!)}" (${Math.round(o)}px²)`));
        }
    }
  }

  const smallTargets: Finding[] = [];
  if (opts.touch) {
    const targets = scope.querySelectorAll('a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], [role="menuitem"]');
    for (const el of Array.from(targets)) {
      const r = rectOf(el);
      if (!shown(el, r) || cs(el).display === 'inline') continue;
      let w = r.width;
      let h = r.height;
      const label = el.closest('label');
      if (label) {
        const lr = rectOf(label);
        w = Math.max(w, lr.width);
        h = Math.max(h, lr.height);
      }
      if (Math.min(w, h) < opts.minTap) smallTargets.push(finding(el, `${Math.round(w)}×${Math.round(h)}px`));
    }
  }

  const covered: Finding[] = [];
  if (opts.endOfPage && !root) {
    de.style.scrollBehavior = 'auto';
    window.scrollTo(0, de.scrollHeight);
    const bars = Array.from(document.body.querySelectorAll('*'))
      .filter((el) => cs(el).position === 'fixed')
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ el, r }) => shown(el, r) && r.width * r.height < 0.4 * vw * vh);
    const main = document.querySelector('main');
    if (main && bars.length) {
      for (const el of Array.from(main.querySelectorAll('a[href], button, input, select, textarea, h2, h3, p, td, li, dd'))) {
        const r = el.getBoundingClientRect();
        if (!shown(el, r)) continue;
        for (const b of bars) {
          if (b.el.contains(el) || el.contains(b.el)) continue;
          if (area(r, b.r) > 0.25 * r.width * r.height) covered.push(finding(el, `under ${last(b.el)}`));
        }
      }
    }
    window.scrollTo(0, 0);
  }

  let gutter = 0;
  const mainEl = document.querySelector('main');
  if (mainEl?.parentElement) gutter = Math.round((mainEl.parentElement.getBoundingClientRect().width - mainEl.getBoundingClientRect().width) / 2);

  // The culprit of sideways scrolling: descend into the one child whose hiding ends it.
  const over = () => Math.max(de.scrollWidth, document.body.scrollWidth) - de.clientWidth;
  const pageOverflow = over();
  const culprit: string[] = [];
  if (pageOverflow > 0 && !root) {
    let node: Element = document.body;
    for (let depth = 0; depth < 40; depth++) {
      let found: HTMLElement | null = null;
      for (const k of Array.from(node.children) as HTMLElement[]) {
        if (cs(k).display === 'none') continue;
        const before = k.style.display;
        k.style.display = 'none';
        const ends = over() <= 0;
        k.style.display = before;
        if (ends) {
          found = k;
          break;
        }
      }
      if (!found) break;
      culprit.push(`${last(found)} [${Math.round(found.getBoundingClientRect().width)}px] "${textOf(found).slice(0, 40)}"`);
      node = found;
    }
    // No single child of the deepest one is the cause: list them (the row is too wide as a whole).
    const kids = Array.from(node.children).filter((k) => cs(k).display !== 'none');
    if (kids.length > 1) culprit.push(`children: ${kids.map((k) => `${Math.round(k.getBoundingClientRect().width)}px ${last(k).split('.')[0]}"${textOf(k).slice(0, 16)}"`).join(' + ')}`);
  }

  const cap = <T,>(a: T[]) => a.slice(0, 12);
  return {
    vw,
    vh,
    pageOverflow,
    culprit: culprit.slice(-5),
    loading: scope.querySelectorAll('[data-state="loading"]').length,
    stickOut: cap(stickOut),
    fixedCut: cap(fixedCut),
    scrollers: cap(scrollers),
    overlaps: cap(overlaps),
    spills: cap(spills),
    clipped: cap(clipped),
    smallTargets: cap(smallTargets),
    covered: cap(covered),
    gutter,
  };
}

// ---------------------------------------------------------------- browser

export interface Sessions {
  user: Record<Lang, { cookies: Cookie[]; ids: DemoIds & { demoUser?: number } }>;
  fresh: Record<Lang, Cookie[]>;
  admin: Record<Lang, Cookie[]>;
}
export interface Result {
  route: string;
  path: string;
  lang: Lang;
  size: string;
  note?: string;
  error?: string;
  m?: Measure;
  dialogs?: { button: string; m: Measure; panelOverflow: number; offScreen: string | null }[];
  shell?: { what: string; m: Measure; offScreen: string | null }[];
  pageErrors?: string[];
}
/** Where the app runs and the browser that opens it. */
export interface Env {
  base: string;
  browser: Browser;
  sessions: Sessions;
}

export async function newContext(env: Env, lang: Lang, size: Size, cookies: Cookie[]): Promise<BrowserContext> {
  const ctx = await env.browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: size.touch ? 2 : 1,
    isMobile: size.touch,
    hasTouch: size.touch,
    locale: lang === 'ar' ? 'ar-EG' : 'en-GB',
    timezoneId: 'Africa/Cairo',
  });
  await ctx.addInitScript((l) => {
    // tsx keeps function names with an `__name` helper; the measuring code runs in the page, which has none.
    (globalThis as unknown as { __name: (f: unknown) => unknown }).__name = (f) => f;
    localStorage.setItem('pfm.language', l);
    localStorage.setItem('pfm.theme', JSON.stringify('dark'));
    localStorage.setItem('pfm.install.dismissedAt', String(Date.now()));
  }, lang);
  if (cookies.length) await ctx.addCookies(cookies);
  return ctx;
}

/** Loaded, and every loading placeholder replaced by its content (up to 45 s: the throwaway database answers one request at a time). */
export async function settle(page: Page) {
  await page.waitForLoadState('load');
  await page.waitForTimeout(700);
  const until = Date.now() + 45_000;
  while (Date.now() < until && (await page.locator('[data-state="loading"]').count()) > 0) await page.waitForTimeout(250);
  await page.waitForTimeout(300);
}

export const STILL = '*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition-duration:0s!important;caret-color:transparent!important}';

async function closeDialogs(page: Page) {
  for (let i = 0; i < 4 && (await page.locator('[role="dialog"]').count()); i++) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
  }
}

/** The dialog panel (or menu) on screen: where it sits and whether its own content scrolls sideways. */
async function panelBox(page: Page, selector: string) {
  return page.evaluate((sel) => {
    const els = Array.from(document.querySelectorAll(sel));
    const el = els[els.length - 1] as HTMLElement | undefined;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const off = r.left < -0.5 || r.right > vw + 0.5 || r.top < -0.5 || r.bottom > vh + 0.5 ? `panel x ${Math.round(r.left)}…${Math.round(r.right)} y ${Math.round(r.top)}…${Math.round(r.bottom)} in ${vw}×${vh}` : null;
    return { off, overflow: el.scrollWidth - el.clientWidth };
  }, selector);
}

function emptyMeasure(): Measure {
  return { vw: 0, vh: 0, pageOverflow: 0, culprit: [], loading: 0, stickOut: [], fixedCut: [], scrollers: [], overlaps: [], spills: [], clipped: [], smallTargets: [], covered: [], gutter: 0 };
}

/** The measuring function, defined once in the page (so dialogs and menus can be measured with their panel as the root). */
export async function installMeasure(page: Page) {
  await page.evaluate(`window.__measureIn = ${measureIn.toString()}`);
}

export async function measure(page: Page, size: Size, root: string | null = null): Promise<Measure> {
  return page.evaluate(
    ([sel, opts]) => {
      const fn = (window as unknown as { __measureIn: (root: Element | null, o: typeof opts) => Measure }).__measureIn;
      const roots = sel ? document.querySelectorAll(sel) : null;
      return fn(roots ? (roots[roots.length - 1] ?? null) : null, opts);
    },
    [root, { touch: size.touch, minTap: 24, endOfPage: root === null }] as const,
  );
}

/** Playwright's error without its terminal colours (ESC [ … m). */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
const clickError = (e: unknown) => `could not open: ${(e as Error).message.replace(ANSI, '').replace(/\s+/g, ' ').slice(0, 400)}`;

async function checkDialogs(page: Page, lang: Lang, size: Size) {
  const found: NonNullable<Result['dialogs']> = [];
  const pattern = lang === 'ar' ? /^(\+\s*)?(إضافة|أضف|جديد|جديدة|إنشاء|سجّل|تسجيل (?!الخروج)|شراء|بيع|تحويل جديد)/ : /^(\+\s*)?(add|new|create|record|log|buy|sell)\b/i;
  // Add / new buttons: a "+" icon, or a label that starts with add / new.
  const names = await page.evaluate((src) => {
    const re = new RegExp(src.source, src.flags);
    const main = document.querySelector('main');
    return Array.from(main?.querySelectorAll('button') ?? [])
      .filter((b) => !b.disabled && b.getBoundingClientRect().width > 0 && (b.querySelector('svg.lucide-plus, svg.lucide-circle-plus') || re.test((b.innerText || b.getAttribute('aria-label') || '').trim())))
      .map((b) => (b.innerText || b.getAttribute('aria-label') || '').trim())
      .filter((v, i, a) => v && a.indexOf(v) === i)
      .slice(0, 4);
  }, { source: pattern.source, flags: pattern.flags });
  for (const name of names) {
    const before = page.url();
    try {
      const byText = page.locator('main button').filter({ hasText: name });
      await ((await byText.count()) ? byText : page.locator(`main button[aria-label="${name.replace(/"/g, '\\"')}"]`)).first().click({ timeout: 5000 });
      await page.waitForTimeout(600);
      if ((await page.locator('[role="dialog"]').count()) > 0) {
        const box = await panelBox(page, '[role="dialog"]');
        found.push({ button: name, m: await measure(page, size, '[role="dialog"]'), panelOverflow: box?.overflow ?? 0, offScreen: box?.off ?? null });
      }
    } catch (e) {
      found.push({ button: name, m: emptyMeasure(), panelOverflow: 0, offScreen: clickError(e) });
    }
    await closeDialogs(page);
    if (page.url() !== before) {
      await page.goto(before, { waitUntil: 'load' });
      await settle(page);
      await page.addStyleTag({ content: STILL });
      await installMeasure(page);
    }
  }
  return found;
}

/** The shell's drawer and quick-action menu, on phones and tablets. */
async function checkShell(page: Page, lang: Lang, size: Size) {
  const found: NonNullable<Result['shell']> = [];
  const open = async (what: string, label: string, panel: string) => {
    try {
      await page.locator(`button[aria-label="${label}"]`).first().click({ timeout: 4000 });
      await page.waitForTimeout(500);
      const box = await panelBox(page, panel);
      found.push({ what, m: await measure(page, size, panel), offScreen: box?.off ?? null });
    } catch (e) {
      found.push({ what, m: emptyMeasure(), offScreen: clickError(e) });
    }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
  };
  await open('menu drawer', lang === 'ar' ? 'فتح القائمة' : 'Open the menu', '[role="dialog"] aside');
  await open('quick actions', lang === 'ar' ? 'إضافة سريعة' : 'Quick add', '[role="menu"]');
  return found;
}

const slug = (route: string) => (route === '/' ? 'landing' : route === '*' ? 'not-found' : route.replace(/^\//, '').replace(/[/:*]+/g, '_'));

/** One page in one language at several sizes of one kind (touch, or mouse): loaded once, then resized. */
export async function checkVisit(env: Env, v: Visit, lang: Lang, group: string[], opts: { shots?: string; shotSizes?: string[]; dialogs?: boolean } = {}): Promise<Result[]> {
  const results: Result[] = [];
  const first = SIZES[group[0]!]!;
  const { sessions } = env;
  const cookies = v.session === 'user' ? sessions.user[lang].cookies : v.session === 'admin' ? sessions.admin[lang] : v.session === 'fresh' ? sessions.fresh[lang] : [];
  let path: string;
  try {
    path = v.path.replace(/\{([a-zA-Z]+)\}/g, (_, key: string) => {
      const id = (sessions.user[lang].ids as Record<string, number | undefined>)[key];
      if (id === undefined) throw new Error(`the demo data has no ${key}`);
      return String(id);
    });
  } catch (e) {
    return group.map((size) => ({ route: v.route, path: v.path, lang, size, error: (e as Error).message }));
  }
  const ctx = await newContext(env, lang, first, cookies);
  const pageErrors: string[] = [];
  try {
    const page = await ctx.newPage();
    page.on('pageerror', (e) => pageErrors.push(e.message.split('\n')[0]!));
    await page.goto(env.base + path, { waitUntil: 'load', timeout: 60_000 });
    await settle(page);
    await closeDialogs(page);
    await page.addStyleTag({ content: STILL });
    await installMeasure(page);
    for (const name of group) {
      const size = SIZES[name]!;
      const r: Result = { route: v.route, path, lang, size: name, note: v.note };
      try {
        await page.setViewportSize({ width: size.width, height: size.height });
        await page.waitForTimeout(350);
        r.m = await measure(page, size);
        if (opts.shots && (!opts.shotSizes || opts.shotSizes.includes(name))) {
          const dir = join(opts.shots, lang, name);
          mkdirSync(dir, { recursive: true });
          await page.screenshot({ path: join(dir, `${slug(v.route)}.jpg`), type: 'jpeg', quality: 60, fullPage: true });
        }
        if (opts.dialogs && v.session !== 'none' && ['phone-320', 'realme-c12', 'tablet-768', 'laptop-1280'].includes(name)) r.dialogs = await checkDialogs(page, lang, size);
        if (opts.dialogs && v.route === '/app' && size.touch && ['phone-320', 'realme-c12', 'tablet-768'].includes(name)) r.shell = await checkShell(page, lang, size);
      } catch (e) {
        r.error = (e as Error).message.split('\n')[0];
      }
      if (pageErrors.length) r.pageErrors = [...new Set(pageErrors)];
      results.push(r);
    }
  } catch (e) {
    return group.map((size) => ({ route: v.route, path, lang, size, error: (e as Error).message.split('\n')[0], pageErrors }));
  } finally {
    await ctx.close();
  }
  return results;
}

// ---------------------------------------------------------------- set-up

/** The throwaway app with its accounts: the demo account (seeded), a brand-new one and an administrator, per language. */
export async function setUp({ apiPort, webPort, langs, chrome }: { apiPort: number; webPort: number; langs: readonly Lang[]; chrome?: string }): Promise<{ stack: Stack; env: Env }> {
  const stack = await startStack({
    apiPort,
    webPort,
    label: 'responsive',
    // One administrator per language (this temporary database only), with the starter data a new account gets.
    prepare: async (db) => {
      const hash = await hashPassword(ADMIN_PASSWORD);
      for (const lang of LANGS) {
        await db.transaction(async (tx) => {
          const { rows } = await tx.query<{ id: number }>(
            `INSERT INTO users (email, phone, password_hash, password_changed_at, role, email_verified_at, onboarding_completed_at)
             VALUES ($1, $2, $3, now(), 'admin', now(), now()) RETURNING id`,
            [adminEmail(lang), lang === 'ar' ? '+201090000101' : '+201090000202', hash],
          );
          await tx.query(`SELECT set_config('app.user_id', $1, true)`, [String(rows[0]!.id)]);
          await tx.exec('SET LOCAL ROLE pfm_app');
          await tx.query('SELECT seed_workspace()');
          if (lang === 'en') await tx.query(`UPDATE settings SET language = 'en'`);
        });
      }
    },
  });
  try {
    const browser = await launchBrowser(chrome);
    const env: Env = { base: stack.base, browser, sessions: { user: {} as Sessions['user'], fresh: {} as Sessions['fresh'], admin: {} as Sessions['admin'] } };
    const desk = SIZES['desktop-1440']!;
    for (const lang of langs) {
      const ctx = await newContext(env, lang, desk, []);
      const page = await ctx.newPage();
      await page.goto(`${env.base}/login`, { waitUntil: 'load' });
      const { ids, problems } = await seedDemo(page, lang, PASSWORD);
      for (const p of problems) console.warn(`  seed (${lang}): ${p}`);
      env.sessions.user[lang] = { cookies: await ctx.cookies(), ids };
      await ctx.close();

      const adminCtx = await newContext(env, lang, desk, []);
      const adminPage = await adminCtx.newPage();
      await adminPage.goto(`${env.base}/login`, { waitUntil: 'load' });
      env.sessions.user[lang].ids.demoUser = await adminPage.evaluate(
        async ({ email, password, demoEmail }) => {
          const res = await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
          if (!res.ok) throw new Error(`admin login ${res.status}`);
          const list = await (await fetch(`/api/admin/users?search=${encodeURIComponent(demoEmail)}`)).json();
          let id: number | undefined;
          const walk = (v: unknown): void => {
            if (id !== undefined || !v || typeof v !== 'object') return;
            const o = v as Record<string, unknown>;
            if (o.email === demoEmail && typeof o.id === 'number') id = o.id;
            else Object.values(o).forEach(walk);
          };
          walk(list);
          return id;
        },
        { email: adminEmail(lang), password: ADMIN_PASSWORD, demoEmail: `guide.demo.${lang}@example.com` },
      );
      env.sessions.admin[lang] = await adminCtx.cookies();
      await adminCtx.close();

      const freshCtx = await newContext(env, lang, desk, []);
      const freshPage = await freshCtx.newPage();
      await freshPage.goto(`${env.base}/login`, { waitUntil: 'load' });
      await freshPage.evaluate(
        async ({ lang, pass }) => {
          const res = await fetch('/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `qa.new.${lang}@example.com`, phone: lang === 'ar' ? '01090000303' : '01090000404', password: pass, confirmPassword: pass, language: lang }) });
          if (!res.ok) throw new Error(`register ${res.status}`);
        },
        { lang, pass: PASSWORD },
      );
      env.sessions.fresh[lang] = await freshCtx.cookies();
      await freshCtx.close();
    }
    return { stack, env };
  } catch (e) {
    await stack.stop();
    throw e;
  }
}

// ---------------------------------------------------------------- report

export function writeReport(out: string, results: Result[], sizeNames: string[], langs: readonly Lang[]): number {
  mkdirSync(out, { recursive: true });
  results.sort((a, b) => a.route.localeCompare(b.route) || a.lang.localeCompare(b.lang) || sizeNames.indexOf(a.size) - sizeNames.indexOf(b.size));
  writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 1));
  const lines: string[] = ['# Responsive check', '', `Pages: ${new Set(results.map((r) => r.route)).size} · languages: ${langs.join(', ')} · sizes: ${sizeNames.join(', ')}`, ''];
  const overflow = results.filter((r) => (r.m?.pageOverflow ?? 0) > 0);
  lines.push(`## Pages that scroll sideways (${overflow.length})`, '');
  for (const r of overflow) {
    lines.push(`- ${r.route} · ${r.lang} · ${r.size}: +${r.m!.pageOverflow}px`);
    if (r.m!.culprit.length) lines.push(`  - culprit: ${r.m!.culprit.join(' › ')}`);
    for (const f of r.m!.stickOut.slice(0, 3)) lines.push(`  - ${f.detail} — ${f.el} "${f.text}"`);
  }
  const section = (title: string, pick: (m: Measure) => Finding[]) => {
    const rows = results.filter((r) => r.m && pick(r.m).length);
    lines.push('', `## ${title} (${rows.length} page·size)`, '');
    for (const r of rows) lines.push(`- ${r.route} · ${r.lang} · ${r.size}: ${pick(r.m!).slice(0, 3).map((f) => `${f.detail} — ${f.el} "${f.text}"`).join(' | ')}`);
  };
  section('Fixed elements cut off by the screen edge', (m) => m.fixedCut);
  section('Covered by a fixed element at the end of the page', (m) => m.covered);
  section('Overlapping siblings', (m) => m.overlaps);
  section('Text spilling out of its box', (m) => m.spills);
  section('Cut off without an ellipsis', (m) => m.clipped);
  section('Tap targets under 24px (touch sizes)', (m) => m.smallTargets);
  section('Horizontal scrollers (content scrolls inside its own box)', (m) => m.scrollers);
  // Inside a dialog everything sits in its scrolling body, so sideways overflow shows up as a scroller there.
  const dialogIssues = (d: NonNullable<Result['dialogs']>[number]) =>
    [
      d.offScreen,
      d.panelOverflow > 0 ? `panel scrolls sideways +${d.panelOverflow}px` : null,
      d.m.scrollers.length ? `scrolls sideways inside: ${d.m.scrollers[0]!.detail} — ${d.m.scrollers[0]!.el}` : null,
      d.m.stickOut.length ? `${d.m.stickOut.length} out of screen` : null,
      d.m.overlaps.length ? `${d.m.overlaps.length} overlap(s): ${d.m.overlaps[0]!.el}` : null,
      d.m.spills.length ? `${d.m.spills.length} spill(s): ${d.m.spills[0]!.el} "${d.m.spills[0]!.text}"` : null,
      d.m.smallTargets.length ? `${d.m.smallTargets.length} small target(s): ${d.m.smallTargets.map((f) => f.detail).join(', ')}` : null,
    ].filter(Boolean);
  const dialogs = results.filter((r) => r.dialogs?.some((d) => dialogIssues(d).length));
  const opened = results.reduce((n, r) => n + (r.dialogs?.length ?? 0), 0);
  lines.push('', `## Dialogs (${opened} opened; ${dialogs.length} page·size with findings)`, '');
  for (const r of dialogs) for (const d of r.dialogs!) if (dialogIssues(d).length) lines.push(`- ${r.route} · ${r.lang} · ${r.size} · "${d.button}": ${dialogIssues(d).join('; ')}`);
  const shell = results.filter((r) => r.shell);
  lines.push('', '## Shell menus', '');
  for (const r of shell) for (const s of r.shell!) lines.push(`- ${r.lang} · ${r.size} · ${s.what}: ${s.offScreen ?? 'on screen'}; overflow ${s.m.pageOverflow}; ${s.m.stickOut.length} out; ${s.m.smallTargets.length} small target(s)`);
  const loading = results.filter((r) => r.m?.loading);
  lines.push('', `## Measured while still loading (${loading.length} page·size — re-check these)`, '');
  for (const r of loading) lines.push(`- ${r.route} · ${r.lang} · ${r.size}: ${r.m!.loading} placeholder(s)`);
  const errors = results.filter((r) => r.error || r.pageErrors?.length);
  lines.push('', `## Errors (${errors.length})`, '');
  for (const r of errors) lines.push(`- ${r.route} · ${r.lang} · ${r.size}: ${r.error ?? ''} ${r.pageErrors?.join(' | ') ?? ''}`);
  lines.push('', '## Empty space each side on wide screens', '');
  const gutters = new Map<string, number[]>();
  for (const r of results) if (r.m && SIZES[r.size]!.width >= 1920) gutters.set(r.size, [...(gutters.get(r.size) ?? []), r.m.gutter]);
  for (const [size, g] of gutters) lines.push(`- ${size}: ${Math.min(...g)}–${Math.max(...g)}px`);
  writeFileSync(join(out, 'summary.md'), lines.join('\n') + '\n');
  return overflow.length;
}

// ---------------------------------------------------------------- main

async function main() {
  const out = arg('--out') ?? mkdtempSync(join(tmpdir(), 'pfm-responsive-'));
  const sizeNames = arg('--sizes')?.split(',').map((s) => s.trim()) ?? Object.keys(SIZES);
  for (const n of sizeNames) if (!SIZES[n]) throw new Error(`Unknown size "${n}" (known: ${Object.keys(SIZES).join(', ')})`);
  const langs = (arg('--langs')?.split(',') ?? [...LANGS]).filter((l): l is Lang => (LANGS as readonly string[]).includes(l));
  const all = visits(arg('--only')?.split(',').map((s) => s.trim()));
  const opts = { shots: args.includes('--shots') ? join(out, 'shots') : undefined, shotSizes: arg('--shot-sizes')?.split(','), dialogs: args.includes('--dialogs') };
  console.log(`Responsive check: ${all.length} page(s) × ${langs.length} language(s) × ${sizeNames.length} size(s) → ${out}`);
  const results: Result[] = [];
  let stack: Stack | undefined;
  let env: Env | undefined;
  let failed = false;
  try {
    ({ stack, env } = await setUp({ apiPort: Number(arg('--api-port') ?? 4290), webPort: Number(arg('--web-port') ?? 5290), langs, chrome: arg('--chrome') }));
    // Jobs: one per page, language and input kind (touch sizes share a phone context, the rest a desktop one).
    const groups = [sizeNames.filter((n) => SIZES[n]!.touch), sizeNames.filter((n) => !SIZES[n]!.touch)].filter((g) => g.length);
    const jobs = all.flatMap((v) => langs.flatMap((lang) => groups.map((g) => ({ v, lang, group: g }))));
    const total = jobs.length;
    let done = 0;
    const worker = async () => {
      for (let job = jobs.shift(); job; job = jobs.shift()) {
        results.push(...(await checkVisit(env!, job.v, job.lang, job.group, opts)));
        if (++done % 10 === 0) console.log(`  ${done}/${total} done`);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Number(arg('--concurrency') ?? 3)) }, worker));
  } catch (e) {
    console.error((e as Error).message);
    failed = true;
  } finally {
    await env?.browser.close().catch(() => undefined);
    await stack?.stop();
  }
  const sideways = writeReport(out, results, sizeNames, langs);
  console.log(`\n${results.length} page·size checks; ${sideways} scroll sideways. Report: ${join(out, 'summary.md')}`);
  process.exit(failed || sideways ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
