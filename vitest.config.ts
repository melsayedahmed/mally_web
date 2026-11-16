import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: ['packages/shared', 'apps/api', 'apps/web'],
    // API tests each open their own in-memory PostgreSQL (PGlite, WASM).
    // Capping worker processes keeps memory bounded on many-core machines, and never more workers than
    // CPUs: on a 2-CPU CI runner, 4 CPU-heavy PGlite workers pushed the slowest tests past their timeout.
    pool: 'forks',
    poolOptions: { forks: { maxForks: Math.max(1, Math.min(4, availableParallelism())), minForks: 1 } },
  },
});
