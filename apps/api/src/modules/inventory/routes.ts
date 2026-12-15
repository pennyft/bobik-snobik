import { correctionSource } from './service.js';
import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { contract, pageSchema } from '../../app/openapi.js';
import {
  ApiError,
  pagination,
  forbidden,
  idParams,
  missing,
} from '../../lib/http.js';
import { rolesOf, type Auth } from '../auth/session.js';
import {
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
  app.get('/skus', contract({ query: pagination }), async (request) => {
    if (!canReadShipments(await roles(request))) throw forbidden();
    const { page, pageSize, search } = pagination.parse(request.query);
    const where = {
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
    return { items, total, page, pageSize };
  });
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
