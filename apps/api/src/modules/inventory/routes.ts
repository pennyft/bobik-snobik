import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { contract, pageSchema } from '../../app/openapi.js';
import { ApiError, forbidden, idParams, missing } from '../../lib/http.js';
import { rolesOf, type Auth } from '../auth/session.js';
import {
  batchQuery,
  batchResponse,
  datesQuery,
  operationResponse,
  productionBody,
  receiptBody,
} from './contracts.js';
import {
  batchDetail,
  batchHistory,
  canReadProduction,
  listBatches,
  listProduction,
  listReceipts,
} from './queries.js';
import { postInventory } from './service.js';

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
  app.post(
    '/receipts',
    contract({
      body: receiptBody,
      response: operationResponse,
      status: 201,
      idempotent: true,
    }),
    async (request, reply) =>
      reply
        .code(201)
        .send(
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
      reply
        .code(201)
        .send(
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
      const { userId } = await auth.session(request, { role: 'P' });
      const records = await db.idempotencyKey.findMany({
        where: {
          userId,
          key: keyParams.parse(request.params).key,
          responseStatus: 201,
        },
        select: { responseBody: true },
        take: 2,
      });
      if (!records.length) throw missing();
      if (records.length > 1)
        throw new ApiError(
          409,
          'AMBIGUOUS_KEY',
          'Повторите исходный запрос с тем же ключом',
        );
      return records[0]?.responseBody;
    },
  );
}
