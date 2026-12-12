import { defineConfig } from '@playwright/test';
const apiPort = process.env.E2E_API_PORT ?? '3001';
const webPort = process.env.E2E_WEB_PORT ?? '4173';
const baseURL = `http://127.0.0.1:${webPort}`;

export default defineConfig({
  testDir: './tests/e2e',
  use: {
    baseURL,
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
  },
  webServer: [
    {
      command: 'node --env-file-if-exists=.env apps/api/dist/main.js',
      env: { PORT: apiPort, APP_ORIGIN: baseURL },
      url: `http://127.0.0.1:${apiPort}/health/live`,
    },
    {
      command: `node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port ${webPort} --strictPort`,
      env: { BOBIK_API_PORT: apiPort },
      cwd: './apps/web',
      url: baseURL,
    },
  ],
});
