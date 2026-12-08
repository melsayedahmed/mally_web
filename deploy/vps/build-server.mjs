/**
 * Bundles the long-running API server (apps/api/src/server.ts) into one file for the VPS image:
 *
 *   dist-server/index.mjs   the Fastify API, @pfm/shared and every npm dependency in one file
 *   dist-server/migrate.mjs the migration job (apps/api/src/db/migrate-job.ts), run as the schema owner
 *   dist-server/mfa-reset.mjs the operator's two-factor recovery (apps/api/src/db/mfa-reset-cli.ts)
 *   dist-server/fonts/      fonts for the PDF report (the bundled code looks for ./fonts beside it)
 *   dist-server/node_modules/ native packages esbuild can't bundle (sharp, for image uploads) with what they need,
 *                           as npm ci installed them for this platform (scripts/native-deps.mjs)
 *
 * The same esbuild settings as scripts/build-vercel.mjs, with server.ts (app.listen, news schedule)
 * as the entry instead of the Vercel handler. Run by deploy/vps/Dockerfile.
 */
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { NATIVE_PACKAGES, copyNativeDeps } from '../../scripts/native-deps.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = join(root, 'dist-server');

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  legalComments: 'none',
  // PGlite is the local-development driver (loaded only without DATABASE_URL); pg-native is optional; unzipper (under
  // exceljs) requires @aws-sdk/client-s3 only to read from S3, which the app never does.
  // Native packages (sharp) are shipped beside the bundle instead (copyNativeDeps below).
  external: ['@electric-sql/pglite', 'pg-native', '@aws-sdk/client-s3', ...NATIVE_PACKAGES],
  // CommonJS dependencies (fastify, pg) call require() for Node built-ins.
  banner: { js: "import { createRequire as __bannerCreateRequire } from 'node:module'; const require = __bannerCreateRequire(import.meta.url);" },
  logLevel: 'warning',
};
await build({ ...common, entryPoints: [join(root, 'apps', 'api', 'src', 'server.ts')], outfile: join(out, 'index.mjs') });
await build({ ...common, entryPoints: [join(root, 'apps', 'api', 'src', 'db', 'migrate-job.ts')], outfile: join(out, 'migrate.mjs') });
// The operator's two-factor recovery (docker compose exec app node mfa-reset.mjs <email>).
await build({ ...common, entryPoints: [join(root, 'apps', 'api', 'src', 'db', 'mfa-reset-cli.ts')], outfile: join(out, 'mfa-reset.mjs') });
cpSync(join(root, 'apps', 'api', 'assets', 'fonts'), join(out, 'fonts'), { recursive: true });
const native = copyNativeDeps(root, out);
process.stdout.write(`Native packages beside the bundle: ${native.join(', ')}\n`);

process.stdout.write(`Server bundle ready: ${out}\n`);
