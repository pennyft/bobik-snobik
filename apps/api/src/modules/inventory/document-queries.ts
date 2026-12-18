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
const numberFilter = (value?: string) =>
  value ? { contains: value, mode: 'insensitive' as const } : undefined;
const range = ({ dateFrom, dateTo }: Filter) => ({
  gte: dateFrom ? new Date(dateFrom) : undefined,
  lte: dateTo ? new Date(dateTo) : undefined,
});
const scope = ({ page, pageSize, sort }: Filter) => ({
  skip: (page - 1) * pageSize,
  take: pageSize,
  orderBy: [{ operation: { effectiveDate: sort } }, { operationId: sort }],
});
const result = <T>(items: T[], total: number, { page, pageSize }: Filter) => ({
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
  filter: z.infer<typeof shipmentsQuery>,
) {
  const where: Prisma.ShipmentWhereInput = {
    customerId: filter.customerId,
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
    OR: filter.search
      ? [
          { number: numberFilter(filter.search) },
          { customerSnapshot: numberFilter(filter.search) },
          {
            items: {
              some: {
                OR: [
                  { article: numberFilter(filter.search) },
                  { skuName: numberFilter(filter.search) },
                  { productSnapshot: numberFilter(filter.search) },
                ],
              },
            },
          },
        ]
      : undefined,
  };
  const [rows, total, events] = await db.$transaction(async (tx) => {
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
    return [rows, await tx.shipment.count({ where }), events] as const;
  }, snapshot);
  return result(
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
      items: items.map((item) => ({ ...item, weight: item.weight.toFixed(3) })),
    })),
    total,
    filter,
  );
}

export async function listWriteOffs(
  db: PrismaClient,
  filter: Filter,
  kind?: 'RAW' | 'PRODUCT',
) {
  const where: Prisma.WriteOffWhereInput = {
    batch: { kind },
    batchId: filter.batchId,
    operation: { effectiveDate: range(filter), reversedBy: null },
    OR: filter.search
      ? [
          { number: numberFilter(filter.search) },
          { batchSnapshot: numberFilter(filter.search) },
          { reason: numberFilter(filter.search) },
          { batch: { materialType: { name: numberFilter(filter.search) } } },
          { batch: { productType: { name: numberFilter(filter.search) } } },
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
  ovenLoad: { select: { source: { select: { number: true } } } },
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
    op.ovenLoad?.source.number ??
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
  const needle = numberFilter(filter.search);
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
          { ovenLoad: { source: { number: needle } } },
          { ovenLoad: { materialSnapshot: needle } },
          { receipt: { batchSnapshot: needle } },
          { receipt: { supplierSnapshot: needle } },
          { receipt: { materialSnapshot: needle } },
          { shipment: { customerSnapshot: needle } },
          {
            shipment: {
              items: {
                some: {
                  OR: [
                    { article: needle },
                    { skuName: needle },
                    { productSnapshot: needle },
                  ],
                },
              },
            },
          },
          { production: { outputs: { some: { productSnapshot: needle } } } },
          { writeOff: { batchSnapshot: needle } },
          { production: { number: needle } },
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
        skip: scope(filter).skip,
        take: filter.pageSize,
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
      drying: !!(row.ovenLoad || row.production?.ovenId),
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
    action: action ?? numberFilter(search),
    createdAt: {
      gte: dateFrom ? new Date(`${dateFrom}T00:00:00+03:00`) : undefined,
      lt: end,
    },
  };
  const [rows, total] = await db.$transaction(
    [
      db.auditLog.findMany({
        where,
        skip: scope(filter).skip,
        take: filter.pageSize,
        orderBy: [{ createdAt: sort }, { id: sort }],
        include: { actor: { select: { displayName: true } } },
      }),
      db.auditLog.count({ where }),
    ],
    snapshot,
  );
  return result(rows, total, filter);
}
