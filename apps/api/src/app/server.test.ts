import { describe, it, expect } from 'vitest';
import { buildServer } from './server.js';
describe('health', () => {
  it('reports liveness but not database readiness', async () => {
    const app = buildServer();
    try {
      expect((await app.inject('/health/live')).json()).toEqual({ status: 'ok' });
      expect((await app.inject('/health/ready')).statusCode).toBe(503);
    } finally { await app.close(); }
  });
});
