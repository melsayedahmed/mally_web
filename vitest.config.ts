import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: ['packages/shared', 'apps/api', 'apps/web'],
    // API tests each open their own in-memory PostgreSQL (PGlite, WASM).
    // Capping worker processes keeps memory bounded on many-core machines.
    pool: 'forks',
    poolOptions: { forks: { maxForks: 4, minForks: 1 } },
  },
});
