import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { registerErrors } from '../lib/http.js';
import { registerAuth } from '../modules/auth/routes.js';
import { createAuth, type AuthConfig } from '../modules/auth/session.js';
import { registerDirectories } from '../modules/directories/routes.js';
import { registerUsers } from '../modules/users/routes.js';
import { registerOpenApi } from './openapi.js';
import { registerInventory } from '../modules/inventory/routes.js';

export function registerM1(
  app: FastifyInstance,
  prisma: PrismaClient,
  config: AuthConfig,
) {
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
    },
    { prefix: '/api/v1' },
  );
}
