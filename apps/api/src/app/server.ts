import Fastify, { LogController } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { registerM1 } from './m1.js';
import type { AuthConfig } from '../modules/auth/session.js';
import type { Vapid } from '../modules/push/transport.js';

export function buildServer(
  database?: {
    check: () => Promise<unknown>;
    close: () => Promise<void>;
  },
  application?: { prisma: PrismaClient; auth: AuthConfig; vapid?: Vapid },
  trustedProxyIp?: string,
) {
  const app = Fastify({
    trustProxy: trustedProxyIp ?? false,
    logger: {
      redact: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
      ],
    },
    bodyLimit: 256 * 1024,
    logController: new LogController({ disableRequestLogging: true }),
  });
  app.addHook('onRequest', async (_request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header(
      'Content-Security-Policy',
      "default-src 'none'; frame-ancestors 'none'",
    );
  });
  app.addHook('onResponse', async (request, reply) => {
    request.log.info(
      {
        method: request.method,
        route: request.routeOptions.url,
        status: reply.statusCode,
        durationMs: reply.elapsedTime,
      },
      'Запрос завершён',
    );
  });
  if (application)
    registerM1(app, application.prisma, application.auth, application.vapid);
  if (database) app.addHook('onClose', database.close);
  app.get('/health/live', async () => ({ status: 'ok' }));
  app.get('/health/ready', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (database) {
      try {
        await database.check();
        return { status: 'ok' };
      } catch {
        app.log.warn('PostgreSQL readiness check failed');
      }
    }
    return reply.code(503).send({ status: 'unavailable' });
  });
  return app;
}
