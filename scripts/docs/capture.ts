/**
 * npm run docs:capture [-- --all | --only id,id | --prune] [--data-dir <dir>] [--chrome <path>]
 *
 * Takes the guide's screenshots from the real app:
 * 1. starts a throwaway API (its own empty local database in a temporary
 *    directory, a clean environment — no keys, no production database) and
 *    the web dev server pointed at it;
 * 2. seeds two demo accounts (Arabic and English) with the same invented,
 *    deterministic records — no real person's data is ever involved;
 * 3. for each topic to capture, opens its page signed in (or signed out / as a
 *    brand-new account, as the topic says), waits for loading to finish,
 *    refuses error screens, runs the topic's steps and saves a JPEG at each
 *    viewport (desktop 1440×900, phone 390×844 @2x) in both languages;
 * 4. records each topic's source hash in screenshots.json, then stops
 *    everything it started and deletes the temporary database.
 *
 * Default: only topics whose page changed since their screenshots (or that
 * have none). A topic that fails keeps its previous screenshots and makes the
 * run exit with 1, with the reason printed.
 */
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { GUIDE_TOPICS } from '../../apps/web/src/features/guide/registry';
import type { GuideTopic } from '../../apps/web/src/features/guide/types';
import { LANGS, type Lang, MANIFEST_PATH, type Manifest, ROOT, SHOTS_DIR, VIEWPORTS, type ViewportName, loadManifest, shotPath, shotSrc, sourceHash } from './lib';
import { seedDemoMarket } from './demo-market';
import { type DemoIds, seedDemo } from './seed';
import { type Stack, launchBrowser, startStack } from './stack';

/**
 * The month the screenshots show. The demo records are dated back from today, so in the first days of a
 * month the current one is still nearly empty: then every page opens on the previous, complete month (the
 * app's own month selection, kept for the tab). Otherwise null — the current month, as a user sees it.
 */
const SHOT_PERIOD = (() => {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date()).split('-').map(Number) as [number, number, number];
  if (d >= 10) return null;
  return m === 1 ? { year: y - 1, month: 12 } : { year: y, month: m - 1 };
})();

const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const API_PORT = Number(arg('--api-port') ?? 4280);
const WEB_PORT = Number(arg('--web-port') ?? 5280);
const BASE = `http://localhost:${WEB_PORT}`;
const PASSWORD = 'demo-guide-pass-1';
/** The assistant is on, as on the live service, so its pages show what a user sees. Not a real key: no picture asks a question, so nothing is sent. */
const ASSISTANT_ON = { GEMINI_API_KEY: 'none', AI_MODEL: 'gemini-3.5-flash-lite', AI_FREE_TIER: 'true' };

const manifest: Manifest = loadManifest();
const only = arg('--only')?.split(',').map((s) => s.trim());
const targets = GUIDE_TOPICS.filter((t) => {
  if (only) return only.includes(t.id);
  if (args.includes('--all')) return true;
  const e = manifest.shots[t.id];
  return !e || e.sourceHash !== sourceHash(t) || LANGS.some((l) => (Object.keys(VIEWPORTS) as ViewportName[]).some((v) => !exists(shotPath(l, v, t.id))));
});
function exists(p: string) {
  try {
    statSync(p);
    return true;
  } catch {
    return false;
  }
}

if (args.includes('--prune')) {
  const ids = new Set(GUIDE_TOPICS.map((t) => t.id));
  for (const id of Object.keys(manifest.shots)) if (!ids.has(id)) delete manifest.shots[id];
  for (const lang of LANGS)
    for (const vp of Object.keys(VIEWPORTS) as ViewportName[])
      for (const id of listJpg(join(SHOTS_DIR, lang, vp))) if (!ids.has(id)) unlinkSync(shotPath(lang, vp, id));
  writeManifest();
  console.log('Pruned screenshots of removed topics.');
}
function listJpg(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith('.jpg'))
      .map((f) => f.slice(0, -4));
  } catch {
    return [];
  }
}
function writeManifest() {
  const sorted: Manifest = { shots: Object.fromEntries(Object.entries(manifest.shots).sort(([a], [b]) => a.localeCompare(b))) };
  writeFileSync(MANIFEST_PATH, JSON.stringify(sorted, null, 2) + '\n');
}

if (!targets.length) {
  console.log('Every screenshot is up to date. (Use --all to retake them all.)');
  process.exit(0);
}

// ---------------------------------------------------------------- run

let browser: Browser | undefined;
let stack: Stack | undefined;
const failures: string[] = [];
const appVersion = (() => {
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version ?? '0.0.0';
  try {
    const sha = execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim();
    const dirty = execSync('git status --porcelain', { cwd: ROOT }).toString().trim() ? '+changes' : '';
    return `${version}+${sha}${dirty}`;
  } catch {
    return version;
  }
})();

try {
  console.log(`Capturing ${targets.length} topic(s): ${targets.map((t) => t.id).join(', ')}`);
  // The demo market (invented prices) goes in before the API starts: «السوق اليوم» and the automatic prices have something to show.
  stack = await startStack({ apiPort: API_PORT, webPort: WEB_PORT, dataDir: arg('--data-dir'), label: 'capture', prepare: seedDemoMarket, env: ASSISTANT_ON });
  browser = await launchBrowser(arg('--chrome'));

  // Demo accounts, one per language, same records.
  const sessions = {} as Record<Lang, { cookies: Awaited<ReturnType<BrowserContext['cookies']>>; ids: DemoIds }>;
  for (const lang of LANGS) {
    const ctx = await newContext(lang, 'desktop');
    const page = await ctx.newPage();
    await page.goto(`${BASE}/login`, { waitUntil: 'load' });
    const { ids, problems } = await seedDemo(page, lang, PASSWORD);
    for (const p of problems) console.warn(`  seed (${lang}): ${p}`);
    sessions[lang] = { cookies: await ctx.cookies(), ids };
    await ctx.close();
  }
  // The Pro demo accounts, only when a Pro-only screen is captured.
  const proSessions = {} as Partial<Record<Lang, (typeof sessions)[Lang]>>;
  if (targets.some((t) => t.shot.pro)) {
    for (const lang of LANGS) {
      const ctx = await newContext(lang, 'desktop');
      const page = await ctx.newPage();
      await page.goto(`${BASE}/login`, { waitUntil: 'load' });
      const { ids, problems } = await seedDemo(page, lang, PASSWORD, { pro: true });
      for (const p of problems) console.warn(`  seed pro (${lang}): ${p}`);
      proSessions[lang] = { cookies: await ctx.cookies(), ids };
      await ctx.close();
    }
  }

  for (const topic of targets) {
    const files = {} as Record<Lang, Record<ViewportName, { src: string; width: number; height: number; bytes: number }>>;
    let ok = true;
    for (const lang of LANGS) {
      files[lang] = {} as Record<ViewportName, { src: string; width: number; height: number; bytes: number }>;
      for (const vp of Object.keys(VIEWPORTS) as ViewportName[]) {
        try {
          files[lang][vp] = await capture(topic, lang, vp, (topic.shot.pro ? proSessions[lang] : undefined) ?? sessions[lang]);
        } catch (e) {
          ok = false;
          failures.push(`${topic.id} (${lang} ${vp}): ${(e as Error).message.split('\n')[0]}`);
        }
      }
    }
    if (ok) {
      manifest.shots[topic.id] = { sourceHash: sourceHash(topic), capturedAt: new Date().toISOString(), appVersion, files };
      writeManifest();
      console.log(`  ✓ ${topic.id}`);
    } else {
      console.log(`  ✗ ${topic.id} — kept its previous screenshots`);
    }
  }
} catch (e) {
  failures.push((e as Error).message);
} finally {
  await browser?.close().catch(() => undefined);
  await stack?.stop();
}

if (failures.length) {
  console.error(`\n${failures.length} screenshot(s) failed:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log('\nDone. Review the images, then run npm run docs:check.');

// ---------------------------------------------------------------- capture

async function newContext(lang: Lang, vp: ViewportName): Promise<BrowserContext> {
  const ctx = await browser!.newContext({ viewport: { width: VIEWPORTS[vp].width, height: VIEWPORTS[vp].height }, deviceScaleFactor: VIEWPORTS[vp].deviceScaleFactor, locale: lang === 'ar' ? 'ar-EG' : 'en-GB', timezoneId: 'Africa/Cairo', isMobile: vp === 'mobile', hasTouch: vp === 'mobile' });
  await ctx.addInitScript(
    ({ l, period }) => {
      localStorage.setItem('pfm.language', l);
      localStorage.setItem('pfm.theme', JSON.stringify('dark'));
      localStorage.setItem('pfm.install.dismissedAt', String(Date.now()));
      if (period) sessionStorage.setItem('pfm.selectedPeriod', JSON.stringify(period));
    },
    { l: lang, period: SHOT_PERIOD },
  );
  return ctx;
}


async function settle(page: Page) {
  await page.waitForLoadState('load');
  await page.waitForTimeout(1200);
  const until = Date.now() + 20_000;
  while (Date.now() < until && (await page.locator('[data-state="loading"]').count()) > 0) await page.waitForTimeout(300);
  await page.waitForTimeout(500);
}

async function dismissDialogs(page: Page) {
  for (let i = 0; i < 4 && (await page.getByRole('dialog').count()); i++) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
  }
}

async function capture(topic: GuideTopic, lang: Lang, vp: ViewportName, session: { cookies: Awaited<ReturnType<BrowserContext['cookies']>>; ids: DemoIds }) {
  const ctx = await newContext(lang, vp);
  try {
    const page = await ctx.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    if (topic.shot.freshAccount) {
      await page.goto(`${BASE}/login`, { waitUntil: 'load' });
      await page.evaluate(
        async ({ lang, pass }) => {
          const res = await fetch('/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `guide.new.${lang}.${Date.now()}@example.com`, phone: '0109' + String(Date.now()).slice(-7), password: pass, confirmPassword: pass, language: lang }) });
          if (!res.ok) throw new Error(`register ${res.status}`);
        },
        { lang, pass: PASSWORD },
      );
    } else if (!topic.shot.signedOut) {
      await ctx.addCookies(session.cookies);
    }
    const path = topic.shot.path.replace(/\{([a-z]+)\}/g, (_, key: keyof DemoIds) => {
      const id = session.ids[key];
      if (id === undefined) throw new Error(`the demo data has no ${key} (seeding it failed)`);
      return String(id);
    });
    const res = await page.goto(BASE + path, { waitUntil: 'load', timeout: 60_000 });
    if (!res || res.status() >= 400) throw new Error(`${path} answered ${res?.status()}`);
    await settle(page);
    await dismissDialogs(page);
    for (const step of topic.shot.steps ?? []) {
      if ('wait' in step) await page.waitForTimeout(step.wait);
      else {
        await page.getByRole('button', { name: step.click[lang] }).first().click({ timeout: 10_000 });
        await page.waitForTimeout(900);
      }
    }
    // Still images: no motion, no blinking caret, no passing toast.
    await page.addStyleTag({ content: '*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition-duration:0s!important;caret-color:transparent!important}[data-toasts]{display:none!important}' });
    await page.waitForTimeout(250);
    if ((await page.locator('[data-state="error"]').count()) > 0) throw new Error(`the page shows an error state (${path})`);
    if (pageErrors.length) throw new Error(`the page threw: ${pageErrors[0]}`);
    const file = shotPath(lang, vp, topic.id);
    mkdirSync(join(file, '..'), { recursive: true });
    await page.screenshot({ path: file, type: 'jpeg', quality: 72, fullPage: false });
    const { width, height, deviceScaleFactor } = VIEWPORTS[vp];
    return { src: shotSrc(lang, vp, topic.id), width: width * deviceScaleFactor, height: height * deviceScaleFactor, bytes: statSync(file).size };
  } finally {
    await ctx.close();
  }
}
