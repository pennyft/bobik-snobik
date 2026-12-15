import { Prisma } from '@prisma/client';
import { ApiError, missing } from '../../lib/http.js';
import type { Document } from './contracts.js';
import { parseWeight, formatGrams, MAX_GRAMS } from './domain/ledger.js';

type Expense = Extract<Document, { kind: 'SHIPMENT' | 'WRITE_OFF' }>;
type Packs = Extract<Document, { kind: 'SHIPMENT' }>['payload']['items'];

export async function loadSkus(db: Prisma.TransactionClient, items: Packs) {
  const ids = items.map((item) => item.skuId);
  await db.$queryRaw`SELECT s.id FROM skus s JOIN product_types p ON p.id=s.product_type_id WHERE s.id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))}) ORDER BY s.id FOR SHARE OF s,p`;
  const skus = await db.sku.findMany({
    where: { id: { in: ids }, active: true, productType: { active: true } },
    include: { productType: true },
  });
  if (skus.length !== ids.length)
    throw new ApiError(
      409,
      'DIRECTORY_UNAVAILABLE',
      'Выберите действующие товары',
    );
  const byId = new Map(skus.map((sku) => [sku.id, sku]));
  return items.map(({ skuId, packs }) => {
    const sku = byId.get(skuId)!;
    const grams = BigInt(packs) * BigInt(sku.packGrams);
    if (grams > MAX_GRAMS)
      throw new ApiError(400, 'WEIGHT_LIMIT', 'Превышен предел веса отгрузки');
    return {
      productTypeId: sku.productTypeId,
      grams,
      snapshot: {
        skuId,
        packs,
        packGrams: sku.packGrams,
        skuName: sku.name,
        article: sku.article,
        weight: new Prisma.Decimal(formatGrams(grams)),
        batchId: sku.productTypeId,
        batchSnapshot: sku.productType.name,
        productSnapshot: sku.productType.name,
      },
    };
  });
}

export async function prepareExpense(
  db: Prisma.TransactionClient,
  command: Expense,
  operation: { id: string; effectiveDate: Date },
  number: string,
  lines: Awaited<ReturnType<typeof loadSkus>>,
) {
  const totals = new Map<string, bigint>();
  if (command.kind === 'SHIPMENT') {
    const { customerId } = command.payload;
    await db.$queryRaw`SELECT id FROM customers WHERE id=${customerId}::uuid FOR SHARE`;
    const customer = await db.customer.findUnique({
      where: { id: customerId },
    });
    if (!customer?.active)
      throw new ApiError(
        409,
        'DIRECTORY_UNAVAILABLE',
        'Выберите активного получателя',
      );

    for (const row of lines)
      totals.set(
        row.productTypeId,
        (totals.get(row.productTypeId) ?? 0n) + row.grams,
      );
    await db.shipment.create({
      data: {
        operationId: operation.id,
        number,
        customerId,
        customerSnapshot: customer.name,
        items: { create: lines.map((row) => row.snapshot) },
      },
    });
  } else
    totals.set(command.payload.batchId, parseWeight(command.payload.weight));
  const batches = await db.batch.findMany({
    where: { id: { in: [...totals.keys()] }, balance: { isNot: null } },
    include: { balance: true },
  });
  if (batches.length !== totals.size) {
    if (command.kind === 'SHIPMENT')
      throw new ApiError(
        409,
        'INSUFFICIENT_STOCK',
        'Недостаточный остаток продукции',
      );
    throw missing();
  }
  if (command.kind === 'WRITE_OFF') {
    const batch = batches[0]!;
    await db.writeOff.create({
      data: {
        operationId: operation.id,
        number,
        reason: command.payload.reason,
        batchId: batch.id,
        batchSnapshot: batch.number,
        weight: new Prisma.Decimal(command.payload.weight),
      },
    });
  }
  return {
    number,
    changes: batches.map((batch) => ({
      batchId: batch.id,
      number: batch.number,
      batchDate: batch.effectiveDate,
      delta: -totals.get(batch.id)!,
      previous: batch.balance!.quantity,
    })),
  };
}
