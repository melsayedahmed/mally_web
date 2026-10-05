import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  // Development only: where `npm run dev` forwards /api (the local Fastify server).
  // In production the web app calls /api on its own origin (Vercel routes it to the API function).
  const env = loadEnv(mode, process.cwd(), '');
  const apiTarget = env.API_PROXY_TARGET || 'http://127.0.0.1:4000';

  return {
    plugins: [react(), tailwindcss()],
    server: {
      port: 5173,
      proxy: {
        '/api': { target: apiTarget, changeOrigin: true },
      },
    },
    preview: {
      proxy: {
        '/api': { target: apiTarget, changeOrigin: true },
      },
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
