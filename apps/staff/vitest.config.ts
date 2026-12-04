import { defineConfig } from 'vitest/config';

// One file at a time: the specs share the company app's test database (they build the company app with its createTestApp, which
// migrates and empties it) and the machine is small.
export default defineConfig({
  test: {
    include: ['src/**/*.spec.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
