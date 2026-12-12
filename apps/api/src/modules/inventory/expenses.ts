import { Prisma } from '@prisma/client';
import { ApiError, missing } from '../../lib/http.js';
import type { Document } from './contracts.js';
import { parseWeight } from './domain/ledger.js';

type Expense = Extract<Document, { kind: 'SHIPMENT' | 'WRITE_OFF' }>;
export async function prepareExpense(
  db: Prisma.TransactionClient,
  command: Expense,
  operation: { id: string; effectiveDate: Date },
  number: string,
) {
  const rows =
    command.kind === 'SHIPMENT' ? command.payload.items : [command.payload];
  const batches = await db.batch.findMany({
    where: {
      id: { in: rows.map((row) => row.batchId) },
      kind: command.kind === 'SHIPMENT' ? 'PRODUCT' : undefined,
    },
    include: { balance: true, outputs: { select: { productSnapshot: true } } },
  });
  const byId = new Map(batches.map((batch) => [batch.id, batch]));
  const lines = rows.map((row) => {
    const batch = byId.get(row.batchId);
    if (!batch) throw missing();
    if (batch.effectiveDate > operation.effectiveDate) {
      throw new ApiError(
        409,
        'INVALID_BATCH_DATE',
        'Дата операции раньше даты возникновения партии',
      );
    }
    if (!batch.balance)
      throw new ApiError(
        503,
        'STOCK_INCONSISTENT',
        'Остаток партии требует проверки',
      );
    return { row, batch, previous: batch.balance.quantity };
  });
  if (command.kind === 'SHIPMENT') {
    const { customerId } = command.payload;
    await db.$queryRaw`SELECT id FROM customers WHERE id = ${customerId}::uuid FOR SHARE`;
    const customer = await db.customer.findUnique({
      where: { id: customerId },
    });
    if (!customer?.active)
      throw new ApiError(
        409,
        'DIRECTORY_UNAVAILABLE',
        'Выберите активного получателя',
      );
    await db.shipment.create({
      data: {
        operationId: operation.id,
        number,
        customerId,
        customerSnapshot: customer.name,
        items: {
          create: lines.map(({ row, batch }) => ({
            batchId: batch.id,
            weight: new Prisma.Decimal(row.weight),
            batchSnapshot: batch.number,
            productSnapshot: batch.outputs?.productSnapshot ?? batch.number,
          })),
        },
      },
    });
  } else {
    const line = lines[0]!;
    await db.writeOff.create({
      data: {
        operationId: operation.id,
        number,
        reason: command.payload.reason,
        batchId: line.batch.id,
        batchSnapshot: line.batch.number,
        weight: new Prisma.Decimal(line.row.weight),
      },
    });
  }
  return {
    number,
    changes: lines.map(({ row, batch, previous }) => ({
      batchId: batch.id,
      number: batch.number,
      batchDate: batch.effectiveDate,
      delta: -parseWeight(row.weight),
      previous,
    })),
  };
}
