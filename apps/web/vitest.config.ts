import { defineConfig } from 'vitest/config';

// PWA checks (service worker, manifest, on-device privacy) run in Node with small fakes of the browser APIs.
export default defineConfig({
  test: {
    name: 'web',
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
});
