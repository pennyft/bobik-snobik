import { createHash } from 'node:crypto';
export const skuVersion = (sku: {
  id: string;
  article: string;
  name: string;
  packGrams: number;
  productTypeId: string;
}) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        sku.id,
        sku.article,
        sku.name,
        sku.packGrams,
        sku.productTypeId,
      ]),
    )
    .digest('hex');
import { Prisma } from '@prisma/client';
import { ApiError, missing } from '../../lib/http.js';
import type { Document } from './contracts.js';
import { parseWeight, formatGrams, MAX_GRAMS } from './domain/ledger.js';

export const stockVersion = (
  sku: Parameters<typeof skuVersion>[0] & { active: boolean },
) =>
  createHash('sha256')
    .update(skuVersion(sku) + String(sku.active))
    .digest('hex');
type Expense = Extract<Document, { kind: 'SHIPMENT' | 'WRITE_OFF' }>;
type Packs = Extract<Document, { kind: 'SHIPMENT' }>['payload']['items'];

export async function loadSkus(
  db: Prisma.TransactionClient,
  items: Packs,
  mode: 'SHIPMENT' | 'PACKING' | 'PACK_WRITE_OFF' = 'SHIPMENT',
) {
  const ids = items.map((item) => item.skuId);
  const locking = Prisma.sql`FOR UPDATE OF s FOR SHARE OF p`;
  await db.$queryRaw`SELECT s.id FROM skus s JOIN product_types p ON p.id=s.product_type_id WHERE s.id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))}) ORDER BY s.id ${locking}`;
  const skus = await db.sku.findMany({
    where: {
      id: { in: ids },
      ...(mode !== 'PACKING'
        ? {}
        : { active: true, productType: { active: true } }),
    },
    include: { productType: true, stock: { select: { id: true } } },
  });
  if (skus.length !== ids.length)
    throw new ApiError(
      409,
      'DIRECTORY_UNAVAILABLE',
      'Товар или вид продукции больше недоступен. Выберите действующий товар заново.',
    );
  const byId = new Map(skus.map((sku) => [sku.id, sku]));
  return items.map(({ skuId, packs, version }) => {
    const sku = byId.get(skuId)!;
    if (version !== (mode === 'PACKING' ? skuVersion(sku) : stockVersion(sku)))
      throw new ApiError(
        409,
        'SKU_CHANGED',
        'Товар или фасовка изменились. Выберите товар заново и проверьте вес.',
      );
    const grams = BigInt(packs) * BigInt(sku.packGrams);
    if (grams > MAX_GRAMS)
      throw new ApiError(400, 'WEIGHT_LIMIT', 'Превышен предел веса позиции');
    return {
      productTypeId: sku.productTypeId,
      brand: sku.brand,
      packedId: sku.stock?.id,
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

    const stocks = await db.batch.findMany({
      where: {
        id: { in: lines.flatMap((l) => (l.packedId ? [l.packedId] : [])) },
        kind: 'PACKED',
      },
      include: { balance: true },
    });
    const byId = new Map(stocks.map((b) => [b.skuId, b]));
    const changes = lines.map(({ snapshot, grams }) => {
      const b = byId.get(snapshot.skuId);
      const balance = b?.balance;
      if (!b || !balance?.packs || balance.packs < BigInt(snapshot.packs))
        throw new ApiError(
          409,
          'INSUFFICIENT_PACKS',
          'Недостаточно готовых пачек по артикулу ' +
            snapshot.article +
            '. Обновите остатки.',
        );
      if (
        balance.packs * BigInt(snapshot.packGrams) !==
        parseWeight(balance.quantity.toFixed(3))
      )
        throw new ApiError(
          503,
          'STOCK_INCONSISTENT',
          'Вес и количество пачек расходятся.',
        );
      return {
        batchId: b.id,
        batchDate: b.effectiveDate,
        number: snapshot.article,
        previous: balance.quantity,
        previousPacks: balance.packs,
        deltaPacks: -BigInt(snapshot.packs),
        delta: -grams,
      };
    });
    const items = lines.map(({ snapshot }, j) => ({
      ...snapshot,
      stockProductId: snapshot.batchId,
      batchId: changes[j]!.batchId,
    }));
    await db.shipment.create({
      data: {
        operationId: operation.id,
        stockModel: 'PACKED',
        number,
        customerId,
        customerSnapshot: customer.name,
        items: { create: items },
      },
    });
    return { number, changes, customer: customer.name, items };
  } else
    totals.set(command.payload.batchId, parseWeight(command.payload.weight));
  const batches = await db.batch.findMany({
    where: {
      id: { in: [...totals.keys()] },
      kind: { in: ['RAW', 'PRODUCT'] },
      balance: { isNot: null },
    },
    include: { balance: true },
  });
  if (batches.length !== totals.size) {
    throw missing();
  }
  if (command.kind === 'WRITE_OFF') {
    const batch = batches[0]!;
    await db.writeOff.create({
      data: {
        operationId: operation.id,
        number,
        isDefect: command.payload.isDefect,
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
