import { PrismaClient } from '@prisma/client';
import { expect, it } from 'vitest';
import { buildServer } from './server.js';

it('reports readiness only when PostgreSQL accepts the query', async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is required');
  const healthy = new PrismaClient({ datasourceUrl: url });
  const unavailableUrl = new URL(url);
  unavailableUrl.pathname = '/bobik_m0_missing_database_for_test';
  const unavailable = new PrismaClient({
    datasourceUrl: unavailableUrl.toString(),
  });

  for (const [client, expectedStatus, expectedBody] of [
    [healthy, 200, 'ok'],
    [unavailable, 503, 'unavailable'],
  ] as const) {
    const app = buildServer({
      check: () => client.$queryRaw`SELECT 1`,
      close: () => client.$disconnect(),
    });
    try {
      const response = await app.inject('/health/ready');
      expect(response.statusCode).toBe(expectedStatus);
      expect(response.json()).toEqual({ status: expectedBody });
      expect(response.headers['cache-control']).toBe('no-store');
      expect((await app.inject('/health/live')).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  }
});
