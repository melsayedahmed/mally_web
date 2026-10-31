/**
 * Product guide maintenance: route discovery, change detection and the
 * documentation checks shared by `npm run docs:check`, `npm run docs:capture`,
 * the Vercel build and the guide test.
 *
 * Files:
 * - apps/web/src/features/guide/screenshots.json — what was captured: per topic
 *   the source hash at capture time and each language × viewport image.
 * - apps/web/src/features/guide/reviewed.json — per topic, the source hash at
 *   which its written content was last confirmed (`npm run docs:review`).
 * - apps/web/public/guide/shots/<lang>/<viewport>/<topic>.jpg — the images.
 *
 * A topic's "source hash" covers the files its `sources` name (files or whole
 * directories, line endings normalised): when the page's code changes, its
 * screenshots are stale and its text is flagged for review — text never
 * updates itself, so a person confirms it.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GUIDE_TOPICS, UNDOCUMENTED_ROUTES } from '../../apps/web/src/features/guide/registry';
import type { GuideTopic, Localized } from '../../apps/web/src/features/guide/types';
import { LANDING_TOPIC_IDS } from '../../apps/web/src/features/landing/content';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const GUIDE_DIR = join(ROOT, 'apps', 'web', 'src', 'features', 'guide');
export const MANIFEST_PATH = join(GUIDE_DIR, 'screenshots.json');
export const REVIEWED_PATH = join(GUIDE_DIR, 'reviewed.json');
export const SHOTS_DIR = join(ROOT, 'apps', 'web', 'public', 'guide', 'shots');

export const LANGS = ['ar', 'en'] as const;
export type Lang = (typeof LANGS)[number];
export const VIEWPORTS = {
  desktop: { width: 1440, height: 900, deviceScaleFactor: 1 },
  mobile: { width: 390, height: 844, deviceScaleFactor: 2 },
} as const;
export type ViewportName = keyof typeof VIEWPORTS;

export interface ShotFile {
  /** Public URL of the image. */
  src: string;
  width: number;
  height: number;
  bytes: number;
}
export interface ShotEntry {
  sourceHash: string;
  capturedAt: string;
  appVersion: string;
  files: Record<Lang, Record<ViewportName, ShotFile>>;
}
export interface Manifest {
  shots: Record<string, ShotEntry>;
}

// ---------------------------------------------------------------- routes

/** Every route declared in App.tsx (nested paths joined) plus each settings tab. */
export function appRoutes(): string[] {
  const app = readFileSync(join(ROOT, 'apps', 'web', 'src', 'App.tsx'), 'utf8');
  const routes = new Set<string>();
  const stack: string[] = [];
  for (const raw of app.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('</Route>')) {
      stack.pop();
      continue;
    }
    if (!line.startsWith('<Route')) continue;
    const path = /\bpath="([^"]*)"/.exec(line)?.[1];
    const index = /\bindex\b/.test(line.split('element=')[0] ?? '');
    const dynamic = /\bpath=\{/.test(line);
    const segment = index ? '' : (path ?? null);
    const selfClosing = line.endsWith('/>');
    const full = '/' + [...stack, segment ?? ''].filter(Boolean).join('/');
    if (!dynamic && (path !== undefined || index)) routes.add(full === '/*' ? '*' : full);
    if (!selfClosing) stack.push(segment ?? '');
  }
  const settings = readFileSync(join(ROOT, 'apps', 'web', 'src', 'pages', 'SettingsPage.tsx'), 'utf8');
  for (const m of settings.matchAll(/\{\s*path:\s*'([a-z-]+)'/g)) routes.add(`/settings/${m[1]}`);
  return [...routes].sort();
}

const excluded = (route: string) =>
  UNDOCUMENTED_ROUTES.some((u) => (u.pattern.endsWith('/*') && u.pattern !== '/settings/*' ? route.startsWith(u.pattern.slice(0, -1)) : route === u.pattern));

// ---------------------------------------------------------------- change detection

function filesUnder(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) => filesUnder(join(path, e.name)));
}

/** Hash of the files a topic names; line endings normalised so Windows and Linux checkouts agree. */
export function sourceHash(topic: GuideTopic): string {
  const h = createHash('sha256');
  for (const source of [...topic.sources].sort()) {
    const abs = join(ROOT, source);
    if (!existsSync(abs)) {
      h.update(`missing:${source}\n`);
      continue;
    }
    for (const file of filesUnder(abs)) {
      h.update(relative(ROOT, file).split(sep).join('/') + '\n');
      h.update(readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
    }
  }
  return h.digest('hex').slice(0, 16);
}

export const readJson = <T>(path: string, fallback: T): T => (existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : fallback);
export const loadManifest = () => readJson<Manifest>(MANIFEST_PATH, { shots: {} });
export const loadReviewed = () => readJson<Record<string, string>>(REVIEWED_PATH, {});
export const shotPath = (lang: Lang, viewport: ViewportName, id: string) => join(SHOTS_DIR, lang, viewport, `${id}.jpg`);
export const shotSrc = (lang: Lang, viewport: ViewportName, id: string) => `/guide/shots/${lang}/${viewport}/${id}.jpg`;

// ---------------------------------------------------------------- checks

export interface DocsReport {
  /** Must be fixed: missing coverage or files, broken references, incomplete content. */
  errors: string[];
  /** Screenshots older than their page's code. */
  staleShots: string[];
  /** Topics whose page changed since their text was last confirmed. */
  needsReview: string[];
  /** Image files no topic uses. */
  orphans: string[];
  /** Routes documented by topics. */
  coverage: { routes: number; documented: number; excluded: number };
}

const empty = (v: Localized | undefined) => !v || !v.ar.trim() || !v.en.trim();

export function checkDocs(): DocsReport {
  const errors: string[] = [];
  const routes = appRoutes();
  const documented = new Set(GUIDE_TOPICS.flatMap((t) => t.routes));
  const ids = new Set<string>();

  for (const route of routes) {
    if (!documented.has(route) && !excluded(route)) errors.push(`Route ${route} has no guide topic (add one in apps/web/src/features/guide/topics, or list it in UNDOCUMENTED_ROUTES with a reason).`);
  }
  for (const t of GUIDE_TOPICS) {
    if (ids.has(t.id)) errors.push(`Duplicate topic id "${t.id}".`);
    ids.add(t.id);
    if (!/^[a-z0-9-]+$/.test(t.id)) errors.push(`Topic id "${t.id}" must be lower-case letters, digits and dashes.`);
    if (!t.routes.length) errors.push(`${t.id}: lists no route.`);
    for (const r of t.routes) if (!routes.includes(r)) errors.push(`${t.id}: route ${r} no longer exists in the app.`);
    const shotRoute = t.shot.path.replace(/\{[a-z]+\}/g, ':id').split(/[?#]/)[0]!;
    if (!t.routes.includes(shotRoute)) errors.push(`${t.id}: its screenshot path ${t.shot.path} isn't one of its routes.`);
    for (const [name, value] of [['title', t.title], ['summary', t.summary], ['purpose', t.purpose]] as const) if (empty(value)) errors.push(`${t.id}: ${name} is missing a language.`);
    if (!t.elements.length) errors.push(`${t.id}: describes no screen element.`);
    for (const v of [...t.elements, ...t.rules, ...t.cautions, ...t.workflows.flatMap((w) => [w.title, ...w.steps])]) if (empty(v)) errors.push(`${t.id}: a text is missing a language.`);
    for (const w of t.workflows) if (!w.steps.length) errors.push(`${t.id}: workflow "${w.title.en}" has no step.`);
    for (const s of t.sources) if (!existsSync(join(ROOT, s))) errors.push(`${t.id}: source ${s} doesn't exist (update the topic's sources).`);
    if (!t.sources.length) errors.push(`${t.id}: lists no source file.`);
  }
  for (const t of GUIDE_TOPICS) for (const r of t.related) if (!ids.has(r) || r === t.id) errors.push(`${t.id}: related topic "${r}" doesn't exist.`);
  for (const id of LANDING_TOPIC_IDS) if (!ids.has(id)) errors.push(`The landing page links to guide topic "${id}", which doesn't exist.`);

  const manifest = loadManifest();
  const reviewed = loadReviewed();
  const staleShots: string[] = [];
  const needsReview: string[] = [];
  for (const t of GUIDE_TOPICS) {
    const entry = manifest.shots[t.id];
    const hash = sourceHash(t);
    if (!entry) {
      errors.push(`${t.id}: no screenshots yet — run npm run docs:capture.`);
    } else {
      for (const lang of LANGS) for (const vp of Object.keys(VIEWPORTS) as ViewportName[]) {
        const f = entry.files?.[lang]?.[vp];
        if (!f || !existsSync(shotPath(lang, vp, t.id))) errors.push(`${t.id}: the ${lang} ${vp} screenshot is missing — run npm run docs:capture -- --only ${t.id}.`);
      }
      if (entry.sourceHash !== hash) staleShots.push(t.id);
    }
    if (reviewed[t.id] !== hash) needsReview.push(t.id);
  }
  for (const id of Object.keys(manifest.shots)) if (!ids.has(id)) errors.push(`screenshots.json lists "${id}", which is no longer a topic — run npm run docs:capture -- --prune.`);
  const orphans: string[] = [];
  for (const lang of LANGS)
    for (const vp of Object.keys(VIEWPORTS))
      for (const f of existsSync(join(SHOTS_DIR, lang, vp)) ? readdirSync(join(SHOTS_DIR, lang, vp)) : []) {
        if (!ids.has(f.replace(/\.jpg$/, ''))) orphans.push(`${lang}/${vp}/${f}`);
      }
  const excludedCount = routes.filter((r) => !documented.has(r) && excluded(r)).length;
  return { errors, staleShots, needsReview, orphans, coverage: { routes: routes.length, documented: routes.length - excludedCount - errors.filter((e) => e.startsWith('Route ')).length, excluded: excludedCount } };
}
