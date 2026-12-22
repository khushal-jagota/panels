import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    maxWorkers: process.env.CI ? undefined : 2,
    globalSetup: ['./tests/global_setup.ts'],
    setupFiles: ['./tests/setup.ts'],
  },
});
