import { defineConfig } from 'vitest/config';

// Backend and engine tests only. UI tests run from static/app with jsdom.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
  },
});
