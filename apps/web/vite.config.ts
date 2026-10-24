import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { type Plugin, defineConfig, loadEnv } from 'vite';

/** Static files every version precaches besides the built JS/CSS (all in public/). */
const SHELL_FILES = ['/index.html', '/manifest.webmanifest', '/favicon.svg', '/theme-init.js', '/icons/icon-192.png', '/icons/icon-512.png'];

/**
 * Emits dist/sw.js from sw/sw.js with this build's version and precache list.
 * The version hashes the build output, so every deploy that changes the app
 * installs a new service worker (and drops the old cache).
 */
function serviceWorker(): Plugin {
  return {
    name: 'pfm-service-worker',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const built = Object.values(bundle)
        .map((file) => `/${file.fileName}`)
        .filter((name) => /\.(js|css)$/.test(name))
        .sort();
      const html = bundle['index.html'];
      const fingerprint = createHash('sha256')
        .update(built.join('\n'))
        .update(html && html.type === 'asset' ? String(html.source) : '')
        .digest('hex')
        .slice(0, 12);
      const source = readFileSync(fileURLToPath(new URL('./sw/sw.js', import.meta.url)), 'utf8')
        .replace('const VERSION = __VERSION__;', `const VERSION = ${JSON.stringify(fingerprint)};`)
        .replace('const PRECACHE = __PRECACHE__;', `const PRECACHE = ${JSON.stringify([...SHELL_FILES, ...built])};`);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig(({ mode }) => {
  // Development only: where `npm run dev` forwards /api (the local Fastify server).
  // In production the web app calls /api on its own origin (Vercel routes it to the API function).
  const env = loadEnv(mode, process.cwd(), '');
  const apiTarget = env.API_PROXY_TARGET || 'http://127.0.0.1:4000';
  // A local API keeps the page's own Host: its cross-site check compares the browser's Origin with it, so the
  // page is same-origin on any dev port or address (5174, 127.0.0.1…). A remote API needs its own Host to be routed.
  const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/?$/.test(apiTarget);
  const proxy = { '/api': { target: apiTarget, changeOrigin: !local } };

  return {
    plugins: [react(), tailwindcss(), serviceWorker()],
    server: {
      port: 5173,
      proxy,
    },
    preview: {
      proxy,
    },
    build: {
      chunkSizeWarningLimit: 800,
      rollupOptions: {
        output: {
          // Libraries change far less often than the app: separate files stay cached across deploys.
          manualChunks: {
            react: ['react', 'react-dom', 'react-router'],
            vendor: ['@tanstack/react-query', 'lucide-react', 'decimal.js', 'zod'],
          },
        },
      },
    },
  };
});
