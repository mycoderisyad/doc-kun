import { defineConfig } from 'vitest/config';
import { aliases } from './vitest.shared.js';

export default defineConfig({
  resolve: { alias: aliases },
  test: {
    include: ['**/*.e2e.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    testTimeout: 180_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
});
