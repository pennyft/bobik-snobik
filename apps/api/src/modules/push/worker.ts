import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { sendPush, type Vapid } from './transport.js';

export function startPushWorker(
  app: FastifyInstance,
  db: PrismaClient,
  vapid: Vapid,
) {
  let running: Promise<void> | undefined;
  async function poll() {
    const ready = await db.notificationOutbox.findMany({
      where: {
        status: { in: ['PENDING', 'SENDING'] },
        nextAttemptAt: { lte: new Date() },
      },
      orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }],
      take: 10,
    });
    for (const job of ready) {
      if (job.attempts >= 5) {
        await db.notificationOutbox.updateMany({
          where: {
            id: job.id,
            attempts: { gte: 5 },
            nextAttemptAt: { lte: new Date() },
          },
          data: { status: 'FAILED' },
        });
        continue;
      }
      const lease = new Date(Date.now() + 120000);
      const claimed = await db.notificationOutbox.updateMany({
        where: {
          id: job.id,
          nextAttemptAt: { lte: new Date() },
          status: { in: ['PENDING', 'SENDING'] },
        },
        data: {
          status: 'SENDING',
          nextAttemptAt: lease,
          attempts: { increment: 1 },
        },
      });
      if (!claimed.count) continue;
      const active = {
        userId: job.recipientUserId,
        active: true,
        user: {
          active: true,
          mustChangePassword: false,
          roles: { some: { role: { code: 'A' as const } } },
        },
      };
      const subscriptions = await db.pushSubscription.findMany({
        where: { ...active, createdAt: { lte: job.nextAttemptAt } },
      });
      let retriable = false;
      let failed = false;
      for (const device of subscriptions) {
        const filter = { outboxId: job.id, subscriptionId: device.id };
        const previous = await db.notificationDelivery.findUnique({
          where: { outboxId_subscriptionId: filter },
        });
        if (previous?.status === 'FAILED') {
          failed = true;
          continue;
        }
        if (previous?.status === 'SENT') continue;
        if (
          !(await db.pushSubscription.findFirst({
            where: { ...active, id: device.id },
            select: { id: true },
          }))
        )
          continue;
        const code = await sendPush(
          vapid,
          device,
          `/admin/corrections?operationId=${job.operationId}`,
        ).catch(() => 503);
        const gone = code === 404 || code === 410;
        const retry =
          !gone &&
          (code === 408 || code === 429 || code >= 500) &&
          job.attempts < 4;
        const status =
          code >= 200 && code < 300 ? 'SENT' : retry ? 'PENDING' : 'FAILED';
        retriable ||= retry;
        failed ||= status === 'FAILED';
        await db.$transaction(async (tx) => {
          await tx.notificationDelivery.upsert({
            where: { outboxId_subscriptionId: filter },
            create: { ...filter, status, attempts: 1 },
            update: { status, attempts: { increment: 1 } },
          });
          if (gone)
            await tx.pushSubscription.update({
              where: { id: device.id },
              data: { active: false },
            });
        });
        if (status === 'FAILED')
          app.log.warn(
            { status: code, operation: job.operationId },
            'Web Push delivery failed',
          );
      }
      await db.notificationOutbox.updateMany({
        where: { id: job.id, nextAttemptAt: lease },
        data: retriable
          ? {
              status: 'PENDING',
              nextAttemptAt: new Date(Date.now() + 30000 * 2 ** job.attempts),
            }
          : {
              status: failed
                ? 'FAILED'
                : subscriptions.length
                  ? 'SENT'
                  : 'SKIPPED',
            },
      });
    }
  }
  const timer = setInterval(() => {
    if (!running)
      running = poll()
        .catch(() => {
          app.log.warn('Web Push outbox temporarily unavailable');
        })
        .finally(() => {
          running = undefined;
        });
  }, 5000);
  timer.unref();
  app.addHook('preClose', async () => {
    clearInterval(timer);
    await running;
  });
}
