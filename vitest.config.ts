import { availableParallelism } from 'node:os'

import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['test/unit/**/*.spec.ts'], hookTimeout: 60_000 } },
      { test: { name: 'contract', include: ['test/contract/**/*.spec.ts'], hookTimeout: 60_000, testTimeout: 20_000 } },
      {
        test: {
          name: 'integration',
          include: ['test/integration/**/*.spec.ts'],
          globalSetup: ['test/integration/buildProject.ts'],
          hookTimeout: 60_000,
          testTimeout: 60_000,
          maxConcurrency: Math.min(availableParallelism(), 5),
        },
      },
    ],
  },
})
