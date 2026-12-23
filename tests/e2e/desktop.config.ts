import { defineConfig } from '@playwright/test';
import base from './playwright.config.ts';

export default defineConfig({
  ...base,
  testDir: 'desktop',
  testMatch: '**/*.spec.ts',
  testIgnore: [],
  workers: 1,
});
