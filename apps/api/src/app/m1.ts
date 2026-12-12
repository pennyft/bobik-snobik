import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { registerErrors } from '../lib/http.js';
import { registerAuth } from '../modules/auth/routes.js';
import { createAuth, type AuthConfig } from '../modules/auth/session.js';
import { registerDirectories } from '../modules/directories/routes.js';
import { registerUsers } from '../modules/users/routes.js';
import { registerOpenApi } from './openapi.js';
import { registerInventory } from '../modules/inventory/routes.js';
import { registerReports } from '../modules/reports/routes.js';
import { registerPush } from '../modules/push/routes.js';
import { startPushWorker } from '../modules/push/worker.js';
import type { Vapid } from '../modules/push/transport.js';

export function registerM1(
  app: FastifyInstance,
  prisma: PrismaClient,
  config: AuthConfig,
  vapid?: Vapid,
) {
  if (vapid) startPushWorker(app, prisma, vapid);
  app.register(
    async (api) => {
      registerErrors(api);
      registerOpenApi(api, config.secureCookies);
      api.addHook('onRequest', async (_request, reply) => {
        reply.header('Cache-Control', 'no-store');
      });
      const auth = createAuth(prisma, config);
      registerAuth(api, prisma, auth);
      registerUsers(api, prisma, auth);
      registerDirectories(api, prisma, auth);
      registerInventory(api, prisma, auth);
      registerReports(api, prisma, auth);
      registerPush(api, prisma, auth, vapid);
    },
    { prefix: '/api/v1' },
  );
}
