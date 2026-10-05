/**
 * Builds the whole app in Vercel's Build Output API format (.vercel/output):
 *
 *   static/              the React app (Vite build)
 *   functions/api.func/  the Fastify API as one bundled Node.js function
 *   config.json          routing: /api/* → function, real files, else index.html
 *
 * Bundling the API (with the TypeScript workspace package @pfm/shared) into a
 * single file means the function needs no node_modules and no TypeScript at
 * runtime. Run with `npm run build:vercel`; Vercel runs it on every deploy.
 */
import { execSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '.vercel', 'output');
const fn = join(out, 'functions', 'api.func');

rmSync(out, { recursive: true, force: true });
mkdirSync(fn, { recursive: true });

// 1. Web app.
execSync('npm run build -w @pfm/web', { cwd: root, stdio: 'inherit' });
cpSync(join(root, 'apps', 'web', 'dist'), join(out, 'static'), { recursive: true });

// 2. API function.
await build({
  entryPoints: [join(root, 'apps', 'api', 'src', 'vercel.ts')],
  outfile: join(fn, 'index.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  legalComments: 'none',
  // PGlite is the local-development driver and is loaded only without DATABASE_URL;
  // pg-native is an optional add-on of `pg`. Neither is used on Vercel.
  external: ['@electric-sql/pglite', 'pg-native'],
  // CommonJS dependencies (fastify, pg) call require() for Node built-ins.
  // (Aliased: bundled ESM dependencies such as pdfkit import createRequire themselves.)
  banner: { js: "import { createRequire as __bannerCreateRequire } from 'node:module'; const require = __bannerCreateRequire(import.meta.url);" },
  logLevel: 'warning',
});
// Fonts for the PDF report (the bundled code looks for ./fonts next to index.mjs).
cpSync(join(root, 'apps', 'api', 'assets', 'fonts'), join(fn, 'fonts'), { recursive: true });
writeFileSync(
  join(fn, '.vc-config.json'),
  JSON.stringify({ runtime: 'nodejs22.x', handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false, maxDuration: 30 }, null, 2),
);

// 3. Routing. Security headers apply to every response; hashed assets are immutable.
const securityHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};
writeFileSync(
  join(out, 'config.json'),
  JSON.stringify(
    {
      version: 3,
      // Daily job (Vercel sends CRON_SECRET): platform wealth snapshot + every user's reminders.
      // 05:00 UTC = 07:00/08:00 Cairo, so reminders are waiting in the morning.
      crons: [{ path: '/api/internal/daily-jobs', schedule: '0 5 * * *' }],
      routes: [
        { src: '/(.*)', headers: securityHeaders, continue: true },
        { src: '/assets/(.*)', headers: { 'Cache-Control': 'public, max-age=31536000, immutable' }, continue: true },
        // The service worker and manifest must be re-checked on every load so new deployments are picked up.
        { src: '/sw\\.js', headers: { 'Cache-Control': 'no-cache', 'Content-Type': 'text/javascript; charset=utf-8' }, continue: true },
        { src: '/manifest\\.webmanifest', headers: { 'Cache-Control': 'no-cache', 'Content-Type': 'application/manifest+json' }, continue: true },
        { src: '/api(?:/.*)?', dest: '/api' },
        { handle: 'filesystem' },
        // Client-side routes (/income, /reports/monthly, …) all load the SPA.
        { src: '/.*', dest: '/index.html' },
      ],
    },
    null,
    2,
  ),
);

process.stdout.write(`Vercel output ready: ${out}\n`);
