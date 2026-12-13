import { describe, it, expect } from 'vitest';
import { buildServer } from './server.js';
describe('health', () => {
  it('accepts forwarded addresses only from the configured proxy', async () => {
    const app = buildServer(undefined, undefined, '172.30.0.2');
    app.get('/address', async (request) => request.ip);
    try {
      for (const remoteAddress of ['172.30.0.2', '172.30.0.3']) {
        const res = await app.inject({
          url: '/address',
          remoteAddress,
          headers: { 'x-forwarded-for': '192.0.2.10' },
        });
        expect(res.body).toBe(
          remoteAddress.endsWith('.2') ? '192.0.2.10' : remoteAddress,
        );
      }
    } finally {
      await app.close();
    }
  });
  it('reports liveness but not database readiness', async () => {
    const app = buildServer();
    try {
      expect((await app.inject('/health/live')).json()).toEqual({
        status: 'ok',
      });
      expect((await app.inject('/health/ready')).statusCode).toBe(503);
    } finally {
      await app.close();
    }
  });
});
