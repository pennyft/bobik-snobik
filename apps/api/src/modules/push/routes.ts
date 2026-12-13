import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { contract } from '../../app/openapi.js';
import { ApiError, forbidden } from '../../lib/http.js';
import { lockAccounts, type Auth } from '../auth/session.js';
import { pushEndpoint, type Vapid } from './transport.js';

export const endpointSchema = z
  .string()
  .max(2048)
  .refine(
    (value) => Boolean(pushEndpoint(value)),
    'Этот поставщик уведомлений не поддерживается',
  );
const device = z.strictObject({ endpoint: endpointSchema });
const subscription = device.extend({
  p256dh: z
    .base64url()
    .length(87)
    .refine((value) => Buffer.from(value, 'base64url')[0] === 4),
  auth: z.base64url().length(22),
});

export function registerPush(
  app: FastifyInstance,
  db: PrismaClient,
  auth: Auth,
  vapid?: Vapid,
) {
  app.get('/push/config', contract(), async (request) => {
    await auth.session(request, { role: 'A' });
    return { publicKey: vapid?.publicKey ?? null };
  });
  app.post(
    '/push/status',
    contract({ body: device, response: z.object({ active: z.boolean() }) }),
    async (request) => {
      const { userId } = await auth.session(request, {
        role: 'A',
        mutation: true,
      });
      const { endpoint } = device.parse(request.body);
      const found = await db.pushSubscription.findFirst({
        where: { endpoint, userId, active: true },
        select: { id: true },
      });
      return { active: Boolean(found) };
    },
  );
  app.post(
    '/push/subscriptions',
    contract({ body: subscription, status: 204 }),
    async (request, reply) => {
      if (!vapid)
        throw new ApiError(
          503,
          'PUSH_DISABLED',
          'Уведомления пока не настроены на сервере',
        );
      const data = subscription.parse(request.body);
      await db.$transaction(async (tx) => {
        await lockAccounts(tx);
        const { userId } = await auth.session(request, {
          role: 'A',
          mutation: true,
          db: tx,
        });
        const old = await tx.pushSubscription.findUnique({
          where: { endpoint: data.endpoint },
        });
        if (old?.userId !== undefined && old.userId !== userId)
          throw forbidden();
        const active = await tx.pushSubscription.count({
          where: { userId, active: true },
        });
        if (active >= 10 && !old?.active)
          throw new ApiError(
            409,
            'PUSH_LIMIT',
            'Достигнут предел активных устройств',
          );
        await tx.pushSubscription.upsert({
          where: { endpoint: data.endpoint },
          create: { ...data, userId },
          update: { p256dh: data.p256dh, auth: data.auth, active: true },
        });
      });
      return reply.code(204).send();
    },
  );
  app.post(
    '/push/unsubscribe',
    contract({ body: device, status: 204 }),
    async (request, reply) => {
      const { userId } = await auth.session(request, { mutation: true });
      const { endpoint } = device.parse(request.body);
      await db.pushSubscription.updateMany({
        where: { endpoint, userId },
        data: { active: false },
      });
      return reply.code(204).send();
    },
  );
}
