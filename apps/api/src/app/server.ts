import Fastify from 'fastify';
export function buildServer(database?: {
  check: () => Promise<unknown>;
  close: () => Promise<void>;
}) {
  const app = Fastify({
    logger: {
      redact: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
      ],
    },
    bodyLimit: 256 * 1024,
  });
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
