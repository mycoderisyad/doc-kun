import { defineConfig } from 'vitest/config';
import { aliases } from './vitest.shared.js';

export default defineConfig({
  resolve: { alias: aliases },
  test: {
    include: ['**/*.integration.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    testTimeout: 600_000,
    hookTimeout: 600_000,
    fileParallelism: false,
  },
});
