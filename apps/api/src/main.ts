import { PrismaClient } from '@prisma/client';
import { buildServer } from './app/server.js';

const prisma = process.env.DATABASE_URL ? new PrismaClient() : undefined;
const production = process.env.NODE_ENV === 'production';
const origin = process.env.APP_ORIGIN || undefined;
if (
  production &&
  (!origin ||
    !origin.startsWith('https://') ||
    new URL(origin).origin !== origin)
) {
  throw new Error('APP_ORIGIN must be the canonical HTTPS origin');
}
const app = buildServer(
  prisma && {
    check: () => prisma.$queryRaw`SELECT 1`,
    close: () => prisma.$disconnect(),
  },
  prisma && {
    prisma,
    auth: {
      origins: origin
        ? [origin]
        : [
            'http://127.0.0.1:5173',
            'http://localhost:5173',
            'http://127.0.0.1:4173',
          ],
      secureCookies: true,
    },
  },
);
const port = Number(process.env.PORT ?? '3001');
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error('Invalid PORT');
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    void app.close().catch(() => {
      process.exitCode = 1;
    });
  });
try {
  await app.listen({ port, host: '127.0.0.1' });
} catch (error) {
  app.log.error(error);
  process.exitCode = 1;
}
