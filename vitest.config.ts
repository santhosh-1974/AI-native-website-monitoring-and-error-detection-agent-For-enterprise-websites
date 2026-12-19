import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['{apps,packages}/*/src/**/*.test.ts'],
    exclude: ['**/dist/**', '**/node_modules/**'],
    passWithNoTests: false,
    // DB integration suites share one PostgreSQL test database and acquire migration locks.
    fileParallelism: false,
  },
});
