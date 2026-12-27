import {
  Prisma,
  type OperationKind,
  type PrismaClient,
  type RoleCode,
} from '@prisma/client';
import {
  canReadShipments,
  documentNumber,
  firstReceipt,
  range,
  result,
  windowed,
  numbers,
} from './document-queries.js';
import { ApiError, forbidden, missing } from '../../lib/http.js';
import type { pagination } from '../../lib/http.js';
import type { z } from 'zod';
import type {
  batchQuery,
  batchStatus,
  datesQuery,
  ovenQuery,
} from './contracts.js';

const date = (value: Date) => value.toISOString().slice(0, 10);
const fixed = (value: Prisma.Decimal) => value.toFixed(3);
export const canReadProduction = (roles: RoleCode[]) =>
  roles.some((role) => role === 'P' || role === 'A');
const allowedKind = (roles: RoleCode[], requested?: 'RAW' | 'PRODUCT') => {
  if (canReadProduction(roles)) return requested;
  if (!roles.includes('S') || requested === 'RAW') throw forbidden();
  return 'PRODUCT';
};
type Batch = {
  id: string;
  kind: 'RAW' | 'PRODUCT';
  number: string;
  name: string;
  quantity: Prisma.Decimal;
  status: z.infer<typeof batchStatus>;
  effectiveDate: Date;
};
const summaries = Prisma.sql`
  SELECT b.id,b.material_type_id AS "materialId",dry.id AS "productId",dry.name AS "productName", b.kind, b.number, COALESCE(r.first_date,po.first_date,b.effective_date) AS "effectiveDate",
    COALESCE(mt.name,pt.name) AS name,
    sb.quantity,
    CASE
      WHEN b.kind = 'RAW' AND sb.quantity = 0 THEN 'CONSUMED'
      WHEN b.kind = 'RAW' AND sb.quantity = r.weight THEN 'RECEIVED'
      WHEN b.kind = 'RAW' THEN 'IN_PROGRESS'
      WHEN sb.quantity > 0 THEN 'IN_STOCK'
      WHEN po.weight > 0 AND po.weight = -COALESCE((
        SELECT sum(sm.delta) FROM stock_movements sm
        JOIN operations o ON o.id = sm.operation_id
        LEFT JOIN corrections c ON c.operation_id = o.id
        LEFT JOIN operations original ON original.id = c.original_operation_id
        WHERE sm.batch_id = b.id AND (o.kind = 'SHIPMENT' OR original.kind = 'SHIPMENT')
      ),0) THEN 'SHIPPED'
      ELSE 'DEPLETED'
    END AS status
  FROM batches b JOIN stock_balances sb ON sb.batch_id = b.id
  LEFT JOIN (SELECT batch_id,sum(weight) FILTER (WHERE c.operation_id IS NULL) weight,min(o.effective_date) first_date FROM receipts JOIN operations o ON o.id=receipts.operation_id LEFT JOIN corrections c ON c.original_operation_id=o.id GROUP BY batch_id) r ON r.batch_id=b.id
  LEFT JOIN (SELECT batch_id,sum(weight) FILTER (WHERE c.operation_id IS NULL) weight,min(o.effective_date) first_date FROM production_outputs JOIN operations o ON o.id=run_id LEFT JOIN corrections c ON c.original_operation_id=o.id GROUP BY batch_id) po ON po.batch_id=b.id
  LEFT JOIN material_types mt ON mt.id = b.material_type_id
  LEFT JOIN product_types pt ON pt.id = b.product_type_id LEFT JOIN product_types dry ON dry.id=mt.product_type_id AND dry.active
`;
const present = (row: Batch) => ({
  ...row,
  quantity: fixed(row.quantity),
  effectiveDate: date(row.effectiveDate),
});
type Dates = z.infer<typeof datesQuery>;
const scope = (kind?: 'RAW' | 'PRODUCT') =>
  kind
    ? Prisma.sql`AND kind = ${kind}::"BatchKind"`
    : Prisma.sql`AND kind IN ('RAW','PRODUCT')`;

export async function rawGroups(
  db: PrismaClient,
  {
    page,
    pageSize,
    search,
    includeZero,
  }: { page: number; pageSize: number; search?: string; includeZero?: string },
) {
  const needle = Prisma.sql`lower(${search ?? ''} COLLATE pg_catalog."und-x-icu")`;
  const groups = Prisma.sql`SELECT m.id,m.name,sum(s.quantity)::text quantity,count(*)::int count
    FROM material_types m JOIN batches b ON b.material_type_id=m.id
    JOIN stock_balances s ON s.batch_id=b.id
    WHERE b.kind='RAW' ${includeZero === 'true' ? Prisma.empty : Prisma.sql`AND s.quantity>0`}
    AND (strpos(lower(m.name COLLATE pg_catalog."und-x-icu"),${needle})>0 OR strpos(lower(b.number COLLATE pg_catalog."und-x-icu"),${needle})>0)
    GROUP BY m.id`;
  const [items, count] = await db.$transaction(
    [
      db.$queryRaw<
        { id: string; name: string; quantity: string; count: number }[]
      >`${groups} ORDER BY m.name,m.id LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      db.$queryRaw<{ n: number }[]>`SELECT count(*)::int n FROM (${groups}) g`,
    ],
    { isolationLevel: 'RepeatableRead' },
  );
  return { items, total: count[0]!.n, page, pageSize };
}
export async function listBatches(
  db: PrismaClient,
  roles: RoleCode[],
  filter: z.infer<typeof batchQuery>,
) {
  const { search, sort, status, available } = filter;
  const { skip, take } = windowed(filter);
  const where = Prisma.sql`WHERE true ${scope(allowedKind(roles, filter.kind))}
    ${filter.batchId ? Prisma.sql`AND id=${filter.batchId}::uuid` : Prisma.empty}
    ${filter.materialId ? Prisma.sql`AND "materialId"=${filter.materialId}::uuid` : Prisma.empty} ${filter.number ? Prisma.sql`AND number=${filter.number}` : Prisma.empty}
    ${status ? Prisma.sql`AND status = ${status}` : Prisma.empty}
    ${available === 'true' ? Prisma.sql`AND quantity > 0` : available === 'false' ? Prisma.sql`AND quantity = 0` : Prisma.empty}
    ${search ? Prisma.sql`AND (strpos(lower(number COLLATE pg_catalog."und-x-icu"), lower(${search} COLLATE pg_catalog."und-x-icu")) > 0 OR strpos(lower(name COLLATE pg_catalog."und-x-icu"), lower(${search} COLLATE pg_catalog."und-x-icu")) > 0)` : Prisma.empty}`;
  const order = sort === 'desc' ? Prisma.sql`DESC` : Prisma.sql`ASC`;
  const [rows, totals] = await db.$transaction(
    [
      db.$queryRaw<
        Batch[]
      >`SELECT batch_summary.*, CASE WHEN kind='RAW' THEN EXISTS (
        SELECT 1 FROM oven_loads l JOIN stock_balances os ON os.batch_id=l.oven_id
        WHERE l.batch_id=batch_summary.id AND os.quantity>0
      ) ELSE false END AS "inOven" FROM (${summaries}) batch_summary ${where} ORDER BY number ${order},id OFFSET ${skip} LIMIT ${take}`,
      db.$queryRaw<
        { total: number }[]
      >`SELECT count(*)::int AS total FROM (${summaries}) batch_summary ${where}`,
    ],
    { isolationLevel: 'RepeatableRead' },
  );
  return result(rows.map(present), totals[0]?.total ?? 0, filter);
}

export async function batchDetail(
  db: PrismaClient,
  roles: RoleCode[],
  id: string,
) {
  const kind = allowedKind(roles);
  return db.$transaction(
    async (tx) => {
      const [row] = await tx.$queryRaw<
        Batch[]
      >`SELECT * FROM (${summaries}) batch_summary WHERE id = ${id}::uuid ${scope(kind)}`;
      if (!row) throw missing();
      if (!canReadProduction(roles)) return present(row);
      const detail = await tx.batch.findUniqueOrThrow({
        where: { id },
        select: {
          receipts: {
            orderBy: { operation: { createdAt: 'asc' } },
            select: {
              operation: {
                select: {
                  effectiveDate: true,
                  actor: { select: { displayName: true } },
                },
              },
              supplierSnapshot: true,
              materialSnapshot: true,
              weight: true,
              operationId: true,
            },
          },
          inputs: {
            select: {
              run: {
                select: {
                  outputs: { select: { batchId: true, batchSnapshot: true } },
                },
              },
            },
            orderBy: { run: { operation: { createdAt: 'asc' } } },
          },
          outputs: {
            select: {
              run: {
                select: {
                  inputs: {
                    select: {
                      batchId: true,
                      batchSnapshot: true,
                      weight: true,
                    },
                  },
                },
              },
            },
          },
        },
      });
      return {
        ...present(row),
        receipts: detail.receipts.map((item) => ({
          ...item,
          weight: fixed(item.weight),
        })),
        sources: detail.outputs.flatMap((output) =>
          output.run.inputs.map((input) => ({
            ...input,
            weight: fixed(input.weight),
          })),
        ),
        products: detail.inputs.flatMap((input) => input.run.outputs),
      };
    },
    { isolationLevel: 'RepeatableRead' },
  );
}

export async function batchHistory(
  db: PrismaClient,
  roles: RoleCode[],
  id: string,
  filter: Dates,
) {
  const kind = allowedKind(roles);
  const target = await db.batch.findUnique({
    where: { id, kind, balance: { isNot: null } },
    select: { kind: true },
  });
  if (!target) throw missing();
  const kinds: OperationKind[] = [];
  if (canReadProduction(roles)) {
    kinds.push('RECEIPT', 'OVEN_LOAD', 'PRODUCTION', 'PACKING');
    if (target.kind === 'RAW') kinds.push('WRITE_OFF');
  }
  if (canReadShipments(roles)) kinds.push('SHIPMENT', 'WRITE_OFF');
  const contains = filter.search
    ? { contains: filter.search, mode: 'insensitive' as const }
    : undefined;
  const where: Prisma.StockMovementWhereInput = {
    batchId: id,
    effectiveDate: range(filter),
    operation: {
      AND: [
        {
          OR: [
            { kind: { in: kinds } },
            { correction: { originalOperation: { kind: { in: kinds } } } },
          ],
        },
        ...(contains
          ? [
              {
                OR: [
                  { ovenLoads: { some: { source: { number: contains } } } },
                  { receipt: { batchSnapshot: contains } },
                  { production: { number: contains } },
                  { shipment: { number: contains } },
                  { writeOff: { number: contains } },
                  { correction: { number: contains } },
                  { actor: { displayName: contains } },
                ],
              },
            ]
          : []),
      ],
    },
  };
  const [rows, total] = await db.$transaction(
    [
      db.stockMovement.findMany({
        where,
        ...windowed(filter),
        orderBy: [
          { effectiveDate: filter.sort },
          { createdAt: filter.sort },
          { id: filter.sort },
        ],
        include: {
          operation: {
            select: {
              kind: true,
              actor: { select: { displayName: true } },
              ...numbers,
              reversedBy: { select: { number: true } },
            },
          },
        },
      }),
      db.stockMovement.count({ where }),
    ],
    { isolationLevel: 'RepeatableRead' },
  );
  return result(
    rows.map((row) => ({
      id: row.id,
      operationId: row.operationId,
      isDefect: row.operation.writeOff?.isDefect,
      packing: !!row.operation.packDocument,
      drying: !!(
        row.operation.ovenLoads.length || row.operation.production?.ovenId
      ),
      kind: row.operation.kind,
      delta: fixed(row.delta),
      effectiveDate: date(row.effectiveDate),
      createdAt: row.createdAt.toISOString(),
      number: documentNumber(row.operation),
      reason:
        row.operation.writeOff?.reason ??
        (roles.includes('A') ? row.operation.correction?.reason : undefined),
      originalOperationId: row.operation.correction?.originalOperationId,
      reversedBy: row.operation.reversedBy?.number,
      actor: row.operation.actor.displayName,
    })),
    total,
    filter,
  );
}

export async function listReceipts(db: PrismaClient, filter: Dates) {
  const where: Prisma.ReceiptWhereInput = {
    batchId: filter.batchId,
    operation: { effectiveDate: range(filter), reversedBy: null },
    OR: filter.search
      ? ['batchSnapshot', 'materialSnapshot', 'supplierSnapshot'].map((k) => ({
          [k]: { contains: filter.search, mode: 'insensitive' },
        }))
      : undefined,
  };
  const [rows, total] = await db.$transaction(
    [
      db.receipt.findMany({
        where,
        ...windowed(filter),
        orderBy: [
          { operation: { effectiveDate: filter.sort } },
          { operationId: filter.sort },
        ],
        include: { operation: { select: { effectiveDate: true } } },
      }),
      db.receipt.count({ where }),
    ],
    { isolationLevel: 'RepeatableRead' },
  );
  return result(
    rows.map(({ operation, ...row }) => ({
      ...row,
      weight: fixed(row.weight),
      effectiveDate: date(operation.effectiveDate),
    })),
    total,
    filter,
  );
}

const openLoad = {
  operation: { reversedBy: null },
  oven: { balance: { quantity: { gt: 0 } } },
} satisfies Prisma.OvenLoadWhereInput;
export async function ovenMaterials(
  db: PrismaClient,
  filter: z.infer<typeof pagination>,
) {
  const where: Prisma.MaterialTypeWhereInput = {
    name: { contains: filter.search, mode: 'insensitive' },
    batches: { some: { loads: { some: openLoad } } },
  };
  const [items, total] = await db.$transaction(
    [
      db.materialType.findMany({
        where,
        select: { id: true, name: true },
        orderBy: [{ name: filter.sort }, { id: filter.sort }],
        ...windowed(filter),
      }),
      db.materialType.count({ where }),
    ],
    { isolationLevel: 'RepeatableRead' },
  );
  return result(items, total, filter);
}

export async function listOven(
  db: PrismaClient,
  filter: z.infer<typeof ovenQuery>,
) {
  const contains = { contains: filter.search, mode: 'insensitive' as const };
  const where: Prisma.OvenLoadWhereInput = {
    ovenId: filter.ovenId,
    batchId: filter.batchId,
    ...openLoad,
    source: { materialTypeId: filter.materialId },
    OR: filter.search
      ? filter.materialId
        ? [{ source: { number: contains } }]
        : [{ materialSnapshot: contains }, { source: { number: contains } }]
      : undefined,
  };
  const [rows, summary] = await db.$transaction(
    [
      db.ovenLoad.findMany({
        where,
        ...windowed(filter),
        orderBy: [
          { operation: { createdAt: filter.sort } },
          { ovenId: filter.sort },
        ],
        include: {
          operation: {
            select: {
              createdAt: true,
              actor: { select: { displayName: true } },
            },
          },
          source: {
            select: {
              number: true,
              materialTypeId: true,
              materialType: {
                select: {
                  productType: {
                    select: { id: true, name: true, active: true },
                  },
                },
              },
            },
          },
          oven: { select: { balance: true } },
        },
      }),
      db.stockBalance.aggregate({
        where: { batch: { inOven: where } },
        _count: true,
        _sum: { quantity: true },
      }),
    ],
    { isolationLevel: 'RepeatableRead' },
  );
  const items = rows.map(
    ({
      source,
      operation,
      oven,
      weight,
      materialSnapshot,
      ovenId,
      batchId,
      operationId,
    }) => {
      if (!oven.balance || oven.balance.quantity.gt(weight))
        throw new ApiError(
          503,
          'STOCK_INCONSISTENT',
          'Остаток в печи требует проверки',
        );
      const product = source.materialType?.productType;
      return {
        id: ovenId,
        operationId,
        batchId,
        number: source.number,
        name: materialSnapshot,
        materialId: source.materialTypeId,
        loadedWeight: fixed(weight),
        weight: fixed(oven.balance.quantity),
        createdAt: operation.createdAt.toISOString(),
        actor: operation.actor.displayName,
        productId: product?.active ? product.id : null,
        productName: product?.active ? product.name : null,
      };
    },
  );
  return {
    ...result(items, summary._count, filter),
    weight: summary._sum.quantity?.toFixed(3) ?? '0.000',
  };
}

export async function listProduction(db: PrismaClient, filter: Dates) {
  const needle = { contains: filter.search, mode: 'insensitive' as const };
  const where: Prisma.ProductionRunWhereInput = {
    operation: { effectiveDate: range(filter), reversedBy: null },
    OR: filter.batchId
      ? [
          { inputs: { some: { batchId: filter.batchId } } },
          { outputs: { some: { batchId: filter.batchId } } },
        ]
      : undefined,
    AND: filter.search
      ? [
          {
            OR: [
              { number: needle },
              { inputs: { some: { batchSnapshot: needle } } },
              {
                inputs: {
                  some: {
                    batch: { receipts: { some: { materialSnapshot: needle } } },
                  },
                },
              },
              { outputs: { some: { productSnapshot: needle } } },
            ],
          },
        ]
      : undefined,
  };
  const [rows, total] = await db.$transaction(
    [
      db.productionRun.findMany({
        where,
        ...windowed(filter),
        orderBy: [
          { operation: { effectiveDate: filter.sort } },
          { operationId: filter.sort },
        ],
        include: {
          operation: {
            select: {
              effectiveDate: true,
              actor: { select: { displayName: true } },
              reversedBy: { select: { number: true } },
            },
          },
          load: {
            select: {
              operationId: true,
              materialSnapshot: true,
              operation: {
                select: {
                  createdAt: true,
                  actor: { select: { displayName: true } },
                },
              },
            },
          },
          inputs: {
            include: {
              batch: {
                select: {
                  receipts: firstReceipt,
                },
              },
            },
          },
          outputs: true,
        },
      }),
      db.productionRun.count({ where }),
    ],
    { isolationLevel: 'RepeatableRead' },
  );
  return result(
    rows.map(({ operation, inputs, outputs, ...row }) => ({
      ...row,
      dryingLoss:
        row.ovenId && inputs[0] && outputs[0]
          ? fixed(inputs[0].weight.minus(outputs[0].weight))
          : undefined,
      effectiveDate: date(operation.effectiveDate),
      actor: operation.actor.displayName,
      reversedBy: operation.reversedBy?.number,
      inputs: inputs.map(({ batch, ...line }) => ({
        ...line,
        material:
          row.load?.materialSnapshot ?? batch.receipts[0]?.materialSnapshot,
        weight: fixed(line.weight),
      })),
      outputs: outputs.map((line) => ({ ...line, weight: fixed(line.weight) })),
    })),
    total,
    filter,
  );
}
