import type { Prisma, PrismaClient, RoleCode } from '@prisma/client';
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
    operation: { effectiveDate: range(filter) },
    items: filter.batchId ? { some: { batchId: filter.batchId } } : undefined,
    OR: filter.search
      ? [
          { number: numberFilter(filter.search) },
          { customerSnapshot: numberFilter(filter.search) },
        ]
      : undefined,
  };
  const [rows, total] = await db.$transaction(
    [
      db.shipment.findMany({
        where,
        ...scope(filter),
        include: { operation, items: { orderBy: { batchSnapshot: 'asc' } } },
      }),
      db.shipment.count({ where }),
    ],
    snapshot,
  );
  return result(
    rows.map(({ operation: op, items, ...row }) => ({
      ...row,
      ...stamp(op),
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
    operation: { effectiveDate: range(filter) },
    OR: filter.search
      ? [
          { number: numberFilter(filter.search) },
          { batchSnapshot: numberFilter(filter.search) },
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
  receipt: { select: { batchSnapshot: true } },
  production: { select: { number: true } },
  shipment: { select: { number: true } },
  writeOff: { select: { number: true, reason: true } },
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
    effectiveDate: range(filter),
    movements: filter.batchId
      ? { some: { batchId: filter.batchId } }
      : { some: {} },
    OR: needle
      ? [
          { receipt: { batchSnapshot: needle } },
          { production: { number: needle } },
          { shipment: { number: needle } },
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
