import { Prisma, type PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { contract, pageSchema } from '../../app/openapi.js';
import { pagination } from '../../lib/http.js';
import type { Auth } from '../auth/session.js';
import { shipmentsQuery } from './contracts.js';
import { listShipments, result, windowed } from './document-queries.js';
import { packedStock } from './packing.js';

const stockQuery = pagination.extend({
  stage: z.enum(['raw', 'oven', 'dried', 'packed']),
  includeZero: z.enum(['true', 'false']).default('false'),
});
const stockItem = z.object({
  name: z.string(),
  weight: z.string(),
  drying: z
    .object({ input: z.string(), output: z.string() })
    .nullable()
    .optional(),
  oldestLoadAt: z.iso.datetime().optional(),
  lastAddedAt: z.iso.datetime().nullable(),
});
const packedItem = stockItem.extend({
  article: z.string(),
  packGrams: z.number().int(),
  packs: z.string(),
});
const ordersQuery = shipmentsQuery
  .safeExtend({ buyer: z.string().trim().max(120).optional() })
  .refine((q) => !q.customerId && !q.batchId);
const order = z.object({
  number: z.string(),
  effectiveDate: z.iso.date(),
  createdAt: z.iso.datetime(),
  deliveredAt: z.iso.datetime().nullable(),
  customerSnapshot: z.string(),
  status: z.enum(['SHIPPED', 'DELIVERED']),
  totalWeight: z.string(),
  items: z.array(
    z.object({
      productSnapshot: z.string(),
      skuName: z.string().nullable(),
      article: z.string().nullable(),
      packGrams: z.number().int().nullable(),
      packs: z.number().int().nullable(),
      weight: z.string(),
    }),
  ),
});
const stocks = pageSchema(z.union([packedItem, stockItem])).extend({
  totalWeight: z.string(),
  totalPacks: z.string().optional(),
});
const orders = pageSchema(order).extend({
  counts: z.object({ SHIPPED: z.number(), DELIVERED: z.number() }),
});

async function balances(db: PrismaClient, q: z.infer<typeof stockQuery>) {
  const zeros = q.includeZero === 'true';
  if (q.stage === 'packed') {
    const page = await packedStock(db, q, zeros);
    return { ...page, items: page.items.map((item) => packedItem.parse(item)) };
  }
  const { skip, take } = windowed(q);
  const dried = q.stage === 'dried';
  const oven = q.stage === 'oven';
  // Oven stock belongs to the load, while its material belongs to the source batch.
  const source = dried
    ? Prisma.sql`product_types t LEFT JOIN batches b ON b.product_type_id=t.id AND b.kind='PRODUCT'`
    : Prisma.sql`material_types t LEFT JOIN batches b ON b.material_type_id=t.id AND b.kind='RAW'`;
  const addition = oven ? 'OVEN_LOAD' : dried ? 'PRODUCTION' : 'RECEIPT';
  const groups = Prisma.sql`
    SELECT t.id,t.name,coalesce(sum(s.quantity),0) AS weight,
      array_agg(s.batch_id) FILTER (WHERE s.batch_id IS NOT NULL ${oven ? Prisma.sql`AND s.quantity>0` : Prisma.empty}) AS ids
    FROM ${source}
    ${oven ? Prisma.sql`LEFT JOIN oven_loads l ON l.batch_id=b.id` : Prisma.empty}
    LEFT JOIN stock_balances s ON s.batch_id=${oven ? Prisma.sql`l.oven_id` : Prisma.sql`b.id`}
    WHERE strpos(lower(t.name COLLATE pg_catalog."und-x-icu"),lower(${q.search ?? ''} COLLATE pg_catalog."und-x-icu"))>0
    GROUP BY t.id
    HAVING sum(s.quantity)>0 OR (${zeros} AND t.active)`;
  const direction = q.sort === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  // Find additions only for the requested page. Joining movements before
  // summing balances would count a batch once for each of its movements.
  const [rows, totals] = await db.$transaction(
    [
      db.$queryRaw<
        {
          name: string;
          weight: string;
          input: string | null;
          output: string | null;
          oldestLoadAt: Date | null;
          lastAddedAt: Date | null;
        }[]
      >`
      SELECT g.name,g.weight::text AS weight, a.*
      FROM (${groups} ORDER BY t.name ${direction}, t.id LIMIT ${take} OFFSET ${skip}) g
      CROSS JOIN LATERAL (
        SELECT max(o.created_at) AS "lastAddedAt", min(o.created_at) AS "oldestLoadAt"
        ${dried ? Prisma.sql`, CASE WHEN bool_and(coalesce(i.weight>=m.delta AND p.oven_id IS NOT NULL AND po.weight=m.delta,false)) THEN sum(i.weight)::text END AS input, sum(m.delta)::text AS output` : Prisma.empty}
        FROM stock_movements m
        JOIN operations o ON o.id=m.operation_id
        ${
          dried
            ? Prisma.sql`LEFT JOIN production_runs p ON p.operation_id=o.id
          LEFT JOIN oven_loads l ON l.oven_id=p.oven_id
          LEFT JOIN production_inputs i ON i.run_id=p.operation_id AND i.batch_id=l.batch_id
          LEFT JOIN production_outputs po ON po.run_id=p.operation_id AND po.batch_id=m.batch_id`
            : Prisma.empty
        }
        WHERE m.batch_id=ANY(g.ids) AND m.delta>0 AND o.kind=${addition}::"OperationKind"
        AND NOT EXISTS(SELECT 1 FROM corrections c WHERE c.original_operation_id=o.id)
      ) a
      ORDER BY g.name ${direction},g.id`,
      db.$queryRaw<
        { n: number; weight: string }[]
      >`SELECT count(*)::int n,coalesce(sum(weight),0)::text AS weight FROM (${groups}) g`,
    ],
    { isolationLevel: 'RepeatableRead' },
  );
  return {
    ...result(
      rows.map((row) => ({
        name: row.name,
        weight: row.weight,
        ...(dried
          ? {
              drying:
                row.input && row.output
                  ? { input: row.input, output: row.output }
                  : null,
            }
          : {}),
        ...(oven && row.oldestLoadAt
          ? { oldestLoadAt: row.oldestLoadAt.toISOString() }
          : {}),
        lastAddedAt: row.lastAddedAt?.toISOString() ?? null,
      })),
      totals[0]!.n,
      q,
    ),
    totalWeight: totals[0]!.weight,
  };
}

export function registerOverview(
  app: FastifyInstance,
  db: PrismaClient,
  auth: Auth,
) {
  app.get(
    '/overview/stock',
    contract({ query: stockQuery, response: stocks }),
    async (request) => {
      await auth.session(request, { role: 'M' });
      return balances(db, stockQuery.parse(request.query));
    },
  );
  app.get(
    '/overview/shipments',
    contract({ query: ordersQuery, response: orders }),
    async (request) => {
      await auth.session(request, { role: 'M' });
      // Keep employee names, IDs, audit events and batch details out of the response.
      const page = await listShipments(
        db,
        ordersQuery.parse(request.query),
        true,
      );
      return orders.parse({
        ...page,
        items: page.items.map((doc) => ({
          ...doc,
          deliveredAt:
            doc.status === 'DELIVERED'
              ? (doc.delivery
                  .filter((event) => event.action === 'DELIVERY_CONFIRMED')
                  .at(-1)
                  ?.at.toISOString() ?? null)
              : null,
        })),
      });
    },
  );
}
