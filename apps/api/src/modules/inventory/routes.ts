import { correctionSource } from './service.js';
import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { contract, pageSchema } from '../../app/openapi.js';
import {
  ApiError,
  unauthorized,
  pagination,
  forbidden,
  idParams,
  missing,
} from '../../lib/http.js';
import { packedStock, packingHistory } from './packing.js';
import { loadSkus, skuVersion } from './expenses.js';
import { reason } from './contracts.js';
import { audit, rolesOf, type Auth } from '../auth/session.js';
import {
  packingBody,
  packWriteOffBody,
  ovenBody,
  dryingBody,
  ovenQuery,
  batchQuery,
  batchResponse,
  datesQuery,
  operationResponse,
  productionBody,
  receiptBody,
  shipmentBody,
  writeOffBody,
  documentBody,
  correctionBody,
  shipmentsQuery,
  auditQuery,
  operationsQuery,
} from './contracts.js';
import {
  batchDetail,
  batchHistory,
  canReadProduction,
  rawGroups,
  listBatches,
  listProduction,
  listOven,
  listReceipts,
} from './queries.js';
import { postInventory, roleForRoute, type Command } from './service.js';
import {
  canReadAudit,
  canReadShipments,
  listAudit,
  listOperations,
  listShipments,
  listWriteOffs,
} from './document-queries.js';

const keySchema = z.uuid();
const key = (request: FastifyRequest) =>
  keySchema.parse(request.headers['idempotency-key']);
const keyParams = z.strictObject({ key: keySchema });

export function registerInventory(
  app: FastifyInstance,
  db: PrismaClient,
  auth: Auth,
) {
  const roles = async (request: FastifyRequest) =>
    rolesOf((await auth.session(request)).user);
  const requireRead = async (request: FastifyRequest) => {
    if (!canReadProduction(await roles(request))) throw forbidden();
  };
  const post = (
    path: string,
    schema: z.ZodType,
    parse: (body: unknown) => Command,
  ) => {
    app.post(
      path,
      contract({
        body: schema,
        response: operationResponse,
        status: 201,
        idempotent: true,
      }),
      async (request, reply) =>
        reply
          .code(201)
          .send(
            await postInventory(
              db,
              auth,
              request,
              key(request),
              parse(request.body),
            ),
          ),
    );
  };
  app.get('/raw-stock', contract({ query: pagination }), async (request) => {
    await requireRead(request);
    return rawGroups(db, pagination.parse(request.query));
  });
  const stockQuery = pagination.extend({ skuId: z.uuid().optional() });
  app.get('/packed-stock', contract({ query: stockQuery }), async (request) => {
    if (!(await roles(request)).length) throw forbidden();
    return packedStock(db, stockQuery.parse(request.query));
  });
  app.get('/packing', contract({ query: pagination }), async (request) => {
    const access = await roles(request);
    if (!access.length) throw forbidden();
    return packingHistory(
      db,
      pagination.parse(request.query),
      !canReadProduction(access),
    );
  });
  post('/packing', packingBody, (body) => ({
    route: 'packing',
    body: packingBody.parse(body),
  }));
  post('/pack-write-offs', packWriteOffBody, (body) => ({
    route: 'pack-write-offs',
    body: packWriteOffBody.parse(body),
  }));
  app.post(
    '/packing/preview',
    contract({ body: packingBody }),
    async (request) =>
      postInventory(db, auth, request, undefined, {
        route: 'packing',
        body: packingBody.parse(request.body),
      }),
  );
  app.post(
    '/pack-write-offs/preview',
    contract({ body: packWriteOffBody }),
    async (request) =>
      postInventory(db, auth, request, undefined, {
        route: 'pack-write-offs',
        body: packWriteOffBody.parse(request.body),
      }),
  );
  const skuQuery = pagination.extend({
    productTypeId: z.uuid().optional(),
    skuIds: z
      .string()
      .max(3699)
      .regex(/^[0-9a-f,-]+$/i)
      .refine((v) => v.split(',').every((id) => z.uuid().safeParse(id).success))
      .optional(),
  });
  app.get('/skus', contract({ query: skuQuery }), async (request) => {
    if (!(await roles(request)).length) throw forbidden();
    const { page, pageSize, search, productTypeId, skuIds } = skuQuery.parse(
      request.query,
    );
    const where = {
      productTypeId,
      id: skuIds ? { in: skuIds.split(',') } : undefined,
      active: true,
      productType: { active: true },
      OR: search
        ? ['article', 'name', 'code'].map((field) => ({
            [field]: { contains: search, mode: 'insensitive' },
          }))
        : undefined,
    };
    const [items, total] = await db.$transaction([
      db.sku.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { article: 'asc' },
      }),
      db.sku.count({ where }),
    ]);
    return {
      items: items.map((s) => ({ ...s, version: skuVersion(s) })),
      ...(skuIds
        ? {
            balances: (
              await db.stockBalance.findMany({
                where: { batchId: { in: items.map((s) => s.productTypeId) } },
              })
            ).map((b) => ({ id: b.batchId, quantity: b.quantity.toFixed(3) })),
          }
        : {}),
      total,
      page,
      pageSize,
    };
  });
  const delivery = z.discriminatedUnion('status', [
    z.strictObject({
      status: z.literal('DELIVERED'),
      revision: z.number().int().nonnegative(),
    }),
    z.strictObject({
      status: z.literal('SHIPPED'),
      revision: z.number().int().nonnegative(),
      reason,
    }),
  ]);
  app.post(
    '/shipments/:id/delivery',
    contract({ params: idParams, body: delivery }),
    async (request) => {
      const { id } = idParams.parse(request.params);
      const body = delivery.parse(request.body);
      const tokenHash = auth.requestHash(request);
      if (!tokenHash) throw unauthorized();
      return db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT u.id FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token_hash=${tokenHash} FOR SHARE OF u`;
        const { userId, user } = await auth.session(request, {
          db: tx,
          mutation: true,
        });
        const access = rolesOf(user);
        if (
          !canReadShipments(access) ||
          (body.status === 'SHIPPED' && !access.includes('A'))
        )
          throw forbidden();
        await tx.$queryRaw`SELECT operation_id FROM shipments WHERE operation_id=${id}::uuid FOR UPDATE`;
        const current = await tx.shipment.findUnique({
          where: { operationId: id },
          include: { operation: { select: { reversedBy: true } } },
        });
        if (!current) throw missing();
        if (current.operation.reversedBy)
          throw new ApiError(
            409,
            'REVERSED',
            'Документ уже отменён или исправлен',
          );
        if (current.status === body.status) return { status: current.status };
        const revision = await tx.auditLog.count({
          where: { entityType: 'delivery', entityId: id },
        });
        if (revision !== body.revision)
          throw new ApiError(
            409,
            'STALE_STATUS',
            'Статус уже менялся. Обновите журнал.',
          );
        await tx.shipment.update({
          where: { operationId: id },
          data: { status: body.status },
        });
        await audit(
          tx,
          request,
          body.status === 'DELIVERED'
            ? 'DELIVERY_CONFIRMED'
            : 'DELIVERY_REVOKED',
          userId,
          'delivery',
          id,
          {
            number: current.number,
            before: current.status,
            after: body.status,
            revision: revision + 1,
            ...(body.status === 'SHIPPED' ? { reason: body.reason } : {}),
          },
        );
        return { status: body.status };
      });
    },
  );
  app.post(
    '/shipments/check',
    contract({ body: shipmentBody }),
    async (request) => {
      const data = shipmentBody.parse(request.body);
      return db.$transaction(async (tx) => {
        const { user } = await auth.session(request, {
          db: tx,
          mutation: true,
        });
        if (!canReadShipments(rolesOf(user))) throw forbidden();
        const lines = await loadSkus(tx, data.items);
        const customer = await tx.customer.findUnique({
          where: { id: data.customerId, active: true },
        });
        if (!customer)
          throw new ApiError(
            409,
            'INACTIVE',
            'Выберите действующего покупателя',
          );
        const balances = await tx.stockBalance.findMany({
          where: { batchId: { in: lines.map((l) => l.productTypeId) } },
        });
        return {
          customer: customer.name,
          items: lines.map((l) => l.snapshot),
          balances: balances.map((b) => ({
            id: b.batchId,
            quantity: b.quantity.toFixed(3),
          })),
        };
      });
    },
  );
  post('/shipments', shipmentBody, (body) => ({
    route: 'shipments',
    body: shipmentBody.parse(body),
  }));
  post('/write-offs', writeOffBody, (body) => ({
    route: 'write-offs',
    body: writeOffBody.parse(body),
  }));
  post('/admin/operations', documentBody, (body) => ({
    route: 'admin/operations',
    body: documentBody.parse(body),
  }));
  post('/corrections', correctionBody, (body) => ({
    route: 'corrections',
    body: correctionBody.parse(body),
  }));
  app.post(
    '/corrections/preview',
    contract({ body: correctionBody }),
    async (request) =>
      postInventory(db, auth, request, undefined, {
        route: 'corrections',
        body: correctionBody.parse(request.body),
      }),
  );
  app.get(
    '/shipments',
    contract({ query: shipmentsQuery }),
    async (request) => {
      if (!canReadShipments(await roles(request))) throw forbidden();
      return listShipments(db, shipmentsQuery.parse(request.query));
    },
  );
  app.get('/write-offs', contract({ query: datesQuery }), async (request) => {
    const access = await roles(request);
    if (!access.length) throw forbidden();
    return listWriteOffs(
      db,
      datesQuery.parse(request.query),
      canReadProduction(access)
        ? canReadShipments(access)
          ? undefined
          : 'RAW'
        : 'PRODUCT',
    );
  });
  app.get(
    '/admin/operations',
    contract({ query: operationsQuery }),
    async (request) => {
      await auth.session(request, { role: 'A' });
      return listOperations(db, operationsQuery.parse(request.query));
    },
  );
  app.get(
    '/admin/operations/:id',
    contract({ params: idParams }),
    async (request) => {
      await auth.session(request, { role: 'A' });
      return correctionSource(db, idParams.parse(request.params).id);
    },
  );
  app.get(
    '/admin/operations/:id/history',
    contract({ params: idParams }),
    async (request) => {
      await auth.session(request, { role: 'A' });
      return correctionSource(db, idParams.parse(request.params).id, true);
    },
  );
  app.get('/audit', contract({ query: auditQuery }), async (request) => {
    if (!canReadAudit(await roles(request))) throw forbidden();
    return listAudit(db, auditQuery.parse(request.query));
  });
  app.post(
    '/receipts',
    contract({
      body: receiptBody,
      response: operationResponse,
      status: 201,
      idempotent: true,
    }),
    async (request, reply) =>
      reply.code(201).send(
        await postInventory(db, auth, request, key(request), {
          route: 'receipts',
          body: receiptBody.parse(request.body),
        }),
      ),
  );
  app.post(
    '/production',
    contract({
      body: productionBody,
      response: operationResponse,
      status: 201,
      idempotent: true,
    }),
    async (request, reply) =>
      reply.code(201).send(
        await postInventory(db, auth, request, key(request), {
          route: 'production',
          body: productionBody.parse(request.body),
        }),
      ),
  );
  app.get('/oven-loads', contract({ query: ovenQuery }), async (request) => {
    await requireRead(request);
    return listOven(db, ovenQuery.parse(request.query));
  });
  post('/oven-loads', ovenBody, (body) => ({
    route: 'oven-loads',
    body: ovenBody.parse(body),
  }));
  post('/drying', dryingBody, (body) => ({
    route: 'drying',
    body: dryingBody.parse(body),
  }));
  app.get(
    '/batches',
    contract({ query: batchQuery, response: pageSchema(batchResponse) }),
    async (request) =>
      listBatches(db, await roles(request), batchQuery.parse(request.query)),
  );
  app.get(
    '/batches/:id',
    contract({ params: idParams, response: batchResponse }),
    async (request) =>
      batchDetail(db, await roles(request), idParams.parse(request.params).id),
  );
  app.get(
    '/batches/:id/history',
    contract({ params: idParams, query: datesQuery }),
    async (request) =>
      batchHistory(
        db,
        await roles(request),
        idParams.parse(request.params).id,
        datesQuery.parse(request.query),
      ),
  );
  app.get('/receipts', contract({ query: datesQuery }), async (request) => {
    await requireRead(request);
    return listReceipts(db, datesQuery.parse(request.query));
  });
  app.get('/production', contract({ query: datesQuery }), async (request) => {
    await requireRead(request);
    return listProduction(db, datesQuery.parse(request.query));
  });
  app.get(
    '/operations/by-key/:key',
    contract({ params: keyParams, response: operationResponse }),
    async (request) => {
      const { userId, user } = await auth.session(request);
      const records = await db.idempotencyKey.findMany({
        where: {
          userId,
          key: keyParams.parse(request.params).key,
          responseStatus: 201,
        },
        select: { responseBody: true, route: true },
        take: 2,
      });
      const access = rolesOf(user);
      const permitted = [];
      for (const record of records) {
        if (record.route === 'write-offs') {
          const { operationId } = operationResponse.parse(record.responseBody);
          const doc = await db.writeOff.findUnique({
            where: { operationId },
            include: { batch: true },
          });
          if (
            doc &&
            (access.includes('A') ||
              access.includes(doc.batch.kind === 'RAW' ? 'P' : 'S'))
          )
            permitted.push(record);
        } else if (
          access.includes('A') ||
          (record.route === 'pack-write-offs' && access.includes('S')) ||
          access.includes(roleForRoute(record.route as Command['route']))
        )
          permitted.push(record);
      }
      if (!permitted.length) throw missing();
      if (permitted.length > 1)
        throw new ApiError(
          409,
          'AMBIGUOUS_KEY',
          'Повторите исходный запрос с тем же ключом',
        );
      return permitted[0]?.responseBody;
    },
  );
}
