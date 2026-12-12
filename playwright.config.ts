import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
  },
  webServer: [
    {
      command: 'node --env-file-if-exists=.env apps/api/dist/main.js',
      url: 'http://127.0.0.1:3001/health/live',
    },
    {
      command:
        'node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4173 --strictPort',
      cwd: './apps/web',
      url: 'http://127.0.0.1:4173',
    },
  ],
});
