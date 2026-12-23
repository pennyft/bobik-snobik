import { Prisma, type PrismaClient, type RoleCode } from '@prisma/client';
import type { z } from 'zod';
import type {
  auditQuery,
  datesQuery,
  operationsQuery,
  shipmentsQuery,
} from './contracts.js';

type Filter = z.infer<typeof datesQuery>;
export const canReadShipments = (roles: RoleCode[]) =>
  roles.some((role) => role === 'S' || role === 'A');
export const canReadAudit = (roles: RoleCode[]) => roles.includes('A');
export const firstReceipt = {
  select: { materialSnapshot: true },
  orderBy: [{ operation: { createdAt: 'asc' } }, { operationId: 'asc' }],
  take: 1,
} satisfies Prisma.ReceiptFindManyArgs;

export const skuItemsMatch = (needle: {
  contains: string;
  mode: 'insensitive';
}) => ({
  items: {
    some: {
      OR: [
        { article: needle },
        { skuName: needle },
        { productSnapshot: needle },
      ],
    },
  },
});
export const searchFilter = (value?: string) =>
  value ? { contains: value, mode: 'insensitive' as const } : undefined;
export const range = ({ dateFrom, dateTo }: Filter) => ({
  gte: dateFrom ? new Date(dateFrom) : undefined,
  lte: dateTo ? new Date(dateTo) : undefined,
});
type Page = Pick<Filter, 'page' | 'pageSize'>;
export const windowed = ({ page, pageSize }: Page) => ({
  skip: (page - 1) * pageSize,
  take: pageSize,
});
const scope = (filter: Filter) => ({
  ...windowed(filter),
  orderBy: [
    { operation: { effectiveDate: filter.sort } },
    { operationId: filter.sort },
  ],
});
export const result = <T>(
  items: T[],
  total: number,
  { page, pageSize }: Page,
) => ({
  items,
  total,
  page,
  pageSize,
});
const operation = {
  select: {
    effectiveDate: true,
    createdAt: true,
    actor: { select: { displayName: true } },
    reversedBy: { select: { operationId: true, number: true } },
  },
} as const;
const stamp = (row: {
  effectiveDate: Date;
  createdAt: Date;
  actor: { displayName: string };
  reversedBy: { operationId: string; number: string } | null;
}) => ({
  effectiveDate: row.effectiveDate.toISOString().slice(0, 10),
  createdAt: row.createdAt.toISOString(),
  actor: row.actor.displayName,
  reversedBy: row.reversedBy,
});
const snapshot = { isolationLevel: 'RepeatableRead' } as const;

export async function listShipments(
  db: PrismaClient,
  filter: z.infer<typeof shipmentsQuery> & { buyer?: string },
  withCounts = false,
) {
  const needle = searchFilter(filter.search);
  const where: Prisma.ShipmentWhereInput = {
    customerId: filter.customerId,
    customerSnapshot: searchFilter(filter.buyer),
    status: filter.status,
    operation: { effectiveDate: range(filter), reversedBy: null },
    items: filter.batchId
      ? {
          some: {
            OR: [
              { batchId: filter.batchId },
              { stockProductId: filter.batchId },
            ],
          },
        }
      : undefined,
    OR: needle
      ? [
          { number: needle },
          { customerSnapshot: needle },
          skuItemsMatch(needle),
        ]
      : undefined,
  };
  const [rows, total, events, counts] = await db.$transaction(async (tx) => {
    const rows = await tx.shipment.findMany({
      where,
      ...scope(filter),
      include: { operation, items: { orderBy: { batchSnapshot: 'asc' } } },
    });
    const events = await tx.auditLog.findMany({
      where: {
        entityType: 'delivery',
        entityId: { in: rows.map((r) => r.operationId) },
      },
      select: {
        id: true,
        entityId: true,
        action: true,
        createdAt: true,
        actor: { select: { displayName: true } },
        safeDetails: true,
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    if (!withCounts)
      return [
        rows,
        await tx.shipment.count({ where }),
        events,
        undefined,
      ] as const;
    const groups = await tx.shipment.groupBy({
      by: ['status'],
      where: { ...where, status: undefined },
      _count: true,
    });
    const counts = { SHIPPED: 0, DELIVERED: 0 };
    for (const group of groups) counts[group.status] = group._count;
    return [
      rows,
      filter.status ? counts[filter.status] : counts.SHIPPED + counts.DELIVERED,
      events,
      counts,
    ] as const;
  }, snapshot);
  return {
    ...(counts ? { counts } : {}),
    ...result(
      rows.map(({ operation: op, items, ...row }) => ({
        ...row,
        ...stamp(op),
        totalWeight: items
          .reduce((sum, x) => sum.add(x.weight), new Prisma.Decimal(0))
          .toFixed(3),
        delivery: events
          .filter((e) => e.entityId === row.operationId)
          .map((e) => ({
            id: e.id,
            at: e.createdAt,
            actor: e.actor?.displayName,
            action: e.action,
            reason: (e.safeDetails as { reason?: string })?.reason,
          })),
        items: items.map((item) => ({
          ...item,
          weight: item.weight.toFixed(3),
        })),
      })),
      total,
      filter,
    ),
  };
}

export async function listWriteOffs(
  db: PrismaClient,
  filter: Filter,
  kind?: 'RAW' | 'PRODUCT',
) {
  const needle = searchFilter(filter.search);
  const where: Prisma.WriteOffWhereInput = {
    batch: { kind },
    batchId: filter.batchId,
    operation: { effectiveDate: range(filter), reversedBy: null },
    OR: needle
      ? [
          { number: needle },
          { batchSnapshot: needle },
          { reason: needle },
          { batch: { materialType: { name: needle } } },
          { batch: { productType: { name: needle } } },
        ]
      : undefined,
  };
  const [rows, total] = await db.$transaction(
    [
      db.writeOff.findMany({
        where,
        ...scope(filter),
        include: { operation, batch: { select: { kind: true } } },
      }),
      db.writeOff.count({ where }),
    ],
    snapshot,
  );
  return result(
    rows.map(({ operation: op, batch, ...row }) => ({
      ...row,
      ...stamp(op),
      kind: batch.kind,
      weight: row.weight.toFixed(3),
    })),
    total,
    filter,
  );
}

const numbers = {
  packDocument: { select: { number: true, reason: true } },
  receipt: { select: { batchSnapshot: true } },
  ovenLoads: {
    orderBy: { batchId: 'asc' },
    select: { source: { select: { number: true } } },
  },
  production: { select: { number: true, ovenId: true } },
  shipment: { select: { number: true } },
  writeOff: { select: { number: true, reason: true, isDefect: true } },
  correction: {
    select: {
      number: true,
      reason: true,
      originalOperationId: true,
      replacementOperationId: true,
    },
  },
} as const;
export { numbers };
export function documentNumber(
  op: Prisma.OperationGetPayload<{ select: typeof numbers }>,
) {
  return (
    op.packDocument?.number ??
    (op.ovenLoads.map((l) => l.source.number).join(', ') || undefined) ??
    op.receipt?.batchSnapshot ??
    op.production?.number ??
    op.shipment?.number ??
    op.writeOff?.number ??
    op.correction?.number ??
    ''
  );
}

export async function listOperations(
  db: PrismaClient,
  filter: z.infer<typeof operationsQuery>,
) {
  const needle = searchFilter(filter.search);
  const where: Prisma.OperationWhereInput = {
    id: filter.operationId,
    ...(filter.activeOnly
      ? { reversedBy: null, kind: { not: 'CORRECTION' as const } }
      : {}),
    effectiveDate: range(filter),
    movements: filter.batchId
      ? { some: { batchId: filter.batchId } }
      : { some: {} },
    OR: needle
      ? [
          { ovenLoads: { some: { source: { number: needle } } } },
          { ovenLoads: { some: { materialSnapshot: needle } } },
          { receipt: { batchSnapshot: needle } },
          { receipt: { supplierSnapshot: needle } },
          { receipt: { materialSnapshot: needle } },
          { shipment: { customerSnapshot: needle } },
          {
            shipment: skuItemsMatch(needle),
          },
          { production: { outputs: { some: { productSnapshot: needle } } } },
          { writeOff: { batchSnapshot: needle } },
          { production: { number: needle } },
          { production: { inputs: { some: { batchSnapshot: needle } } } },
          { shipment: { number: needle } },
          { packDocument: { number: needle } },
          { writeOff: { number: needle } },
          { correction: { number: needle } },
        ]
      : undefined,
  };
  const [rows, total] = await db.$transaction(
    [
      db.operation.findMany({
        where,
        ...windowed(filter),
        orderBy: [
          { effectiveDate: filter.sort },
          { createdAt: filter.sort },
          { id: filter.sort },
        ],
        select: { id: true, kind: true, ...numbers, ...operation.select },
      }),
      db.operation.count({ where }),
    ],
    snapshot,
  );
  return result(
    rows.map((row) => ({
      id: row.id,
      operationId: row.id,
      kind: row.kind,
      isDefect: row.writeOff?.isDefect,
      packing: !!row.packDocument,
      drying: !!(row.ovenLoads.length || row.production?.ovenId),
      number: documentNumber(row),
      ...stamp(row),
      correction: row.correction,
    })),
    total,
    filter,
  );
}

export async function listAudit(
  db: PrismaClient,
  filter: z.infer<typeof auditQuery>,
) {
  const { dateFrom, dateTo, actorId, action, search, sort } = filter;
  const end = dateTo
    ? new Date(new Date(`${dateTo}T00:00:00+03:00`).getTime() + 86400000)
    : undefined;
  const where: Prisma.AuditLogWhereInput = {
    actorId,
    action: action ?? searchFilter(search),
    createdAt: {
      gte: dateFrom ? new Date(`${dateFrom}T00:00:00+03:00`) : undefined,
      lt: end,
    },
  };
  const [rows, total] = await db.$transaction(
    [
      db.auditLog.findMany({
        where,
        ...windowed(filter),
        orderBy: [{ createdAt: sort }, { id: sort }],
        include: { actor: { select: { displayName: true } } },
      }),
      db.auditLog.count({ where }),
    ],
    snapshot,
  );
  return result(rows, total, filter);
}
