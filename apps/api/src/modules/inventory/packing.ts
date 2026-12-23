import { Prisma, type PrismaClient } from '@prisma/client';
import { ApiError, type pagination } from '../../lib/http.js';
import type { z } from 'zod';
import type { PackingBody, PackWriteOffBody } from './contracts.js';
import {
  result,
  searchFilter,
  skuItemsMatch,
  windowed,
} from './document-queries.js';
import type { Change } from './service.js';
import { stockVersion, type loadSkus } from './expenses.js';
import { formatGrams, MAX_GRAMS } from './domain/ledger.js';
import { weightInGrams, packingGrams } from '@bobik/shared/weight';

export type PackPosting =
  | { kind: 'PACKING'; payload: PackingBody & { effectiveDate?: string } }
  | {
      kind: 'PACK_WRITE_OFF';
      payload: PackWriteOffBody & { effectiveDate?: string };
    };

type Page = z.infer<typeof pagination>;
type Lines = Awaited<ReturnType<typeof loadSkus>>;

export const packedKeys = (lines: Lines) =>
  lines.flatMap((l) =>
    l.packedId ? [l.productTypeId, l.packedId] : [l.productTypeId],
  );

export async function preparePacking(
  db: Prisma.TransactionClient,
  doc: PackPosting,
  operation: { id: string; effectiveDate: Date; createdAt: Date },
  number: string,
  lines: Lines,
) {
  const batches = await db.batch.findMany({
    where: { id: { in: packedKeys(lines) } },
    include: { balance: true },
  });
  const byId = new Map(batches.map((b) => [b.id, b]));
  const changes: Change[] = [];
  const items: Prisma.PackLineUncheckedCreateWithoutDocumentInput[] = [];
  const use = new Map<string, bigint>();
  for (const [index, line] of lines.entries()) {
    const { skuId, article, packGrams, skuName, productSnapshot, packs } =
      line.snapshot;
    const row = doc.kind === 'PACKING' ? doc.payload.items[index] : undefined;
    if (row && row.productTypeId !== line.productTypeId)
      throw new ApiError(
        409,
        'PRODUCT_MAPPING',
        'Товар не соответствует выбранному виду сушёной продукции.',
      );
    const bulk = byId.get(line.productTypeId);
    if (!bulk?.balance || bulk.kind !== 'PRODUCT')
      throw new ApiError(
        409,
        'INSUFFICIENT_STOCK',
        'Нет остатка сушёной продукции.',
      );
    const badPacks = row ? row.badPacks : packs;
    const wasteKg = row?.wasteKg ?? '0';
    if (row) {
      const total =
        (use.get(bulk.id) ?? 0n) +
        packingGrams(packGrams, packs, badPacks, wasteKg).used;
      if (
        total > MAX_GRAMS ||
        total > weightInGrams(bulk.balance.quantity.toFixed(3))
      )
        throw new ApiError(
          409,
          'INSUFFICIENT_STOCK',
          'Недостаточно сушёной продукции «' +
            productSnapshot +
            '». Проверьте общий расход с учётом брака.',
        );
      use.set(bulk.id, total);
    }
    const previous = line.packedId ? byId.get(line.packedId) : undefined;
    if (
      line.packedId &&
      (!previous?.balance || previous.balance.packs === null)
    )
      throw new ApiError(
        503,
        'STOCK_INCONSISTENT',
        'Остаток готовых пачек требует проверки.',
      );
    if (!row && (!previous || BigInt(packs) > previous.balance!.packs!))
      throw new ApiError(
        409,
        'INSUFFICIENT_PACKS',
        'Недостаточно готовых пачек этого товара.',
      );
    const stock =
      previous ??
      (await db.batch.create({
        data: {
          kind: 'PACKED',
          skuId,
          number: article,
          effectiveDate: operation.effectiveDate,
          createdAt: operation.createdAt,
        },
      }));
    items.push({
      skuId,
      batchId: stock.id,
      productId: bulk.id,
      skuName,
      article,
      brand: line.brand,
      packGrams,
      productSnapshot,
      goodPacks: row ? packs : 0,
      badPacks,
      wasteKg,
    });
    changes.push({
      batchId: stock.id,
      batchDate: stock.effectiveDate,
      number: article,
      previous: previous?.balance?.quantity,
      previousPacks: previous?.balance?.packs ?? 0n,
      deltaPacks: BigInt(row ? packs : -packs),
      delta: row ? line.grams : -line.grams,
    });
  }
  for (const [batchId, grams] of use) {
    const bulk = byId.get(batchId)!;
    changes.push({
      batchId,
      number: bulk.number,
      batchDate: bulk.effectiveDate,
      previous: bulk.balance!.quantity,
      delta: -grams,
    });
  }
  await db.packDocument.create({
    data: {
      operationId: operation.id,
      number,
      reason: doc.payload.reason,
      items: { create: items },
    },
  });
  return { changes, number };
}

export async function packedStock(
  db: PrismaClient,
  q: Page & { skuId?: string; skuIds?: string },
  includeZero?: boolean,
) {
  const needle = searchFilter(q.search);
  const where: Prisma.SkuWhereInput = {
    id: q.skuIds ? { in: q.skuIds.split(',') } : q.skuId,
    AND: includeZero
      ? {
          OR: [{ active: true }, { stock: { balance: { packs: { gt: 0n } } } }],
        }
      : { stock: { balance: { packs: { gt: 0n } } } },
    OR: needle
      ? [{ article: needle }, { name: needle }, { brand: needle }]
      : undefined,
  };
  const overview = includeZero !== undefined;
  const { rows, total, sums } = await db.$transaction(
    async (tx) => {
      const rows = await tx.sku.findMany({
        where,
        include: {
          productType: true,
          stock: {
            include: {
              balance: true,
              movements: overview && {
                where: {
                  delta: { gt: 0 },
                  operation: { kind: 'PACKING', reversedBy: null },
                },
                orderBy: { createdAt: 'desc' },
                select: { createdAt: true },
                take: 1,
              },
            },
          },
        },
        orderBy: { article: q.sort },
        ...windowed(q),
      });
      const total = await tx.sku.count({ where });
      const sums = overview
        ? await tx.stockBalance.aggregate({
            where: { batch: { sku: where } },
            _sum: { quantity: true, packs: true },
          })
        : undefined;
      return { rows, total, sums };
    },
    { isolationLevel: 'RepeatableRead' },
  );
  const page = result(
    rows.map((s) => {
      const stock = s.stock?.balance;
      if (
        !stock
          ? !includeZero || !!s.stock
          : stock.packs === null ||
            (!includeZero && stock.packs === 0n) ||
            stock.packs * BigInt(s.packGrams) !==
              weightInGrams(stock.quantity.toFixed(3))
      )
        throw new ApiError(
          503,
          'STOCK_INCONSISTENT',
          'Остаток готовых пачек требует проверки.',
        );
      return {
        id: s.id,
        article: s.article,
        name: s.name,
        brand: s.brand,
        active: s.active,
        product: s.productType.name,
        packGrams: s.packGrams,
        packs: stock?.packs?.toString() ?? '0',
        weight: stock?.quantity.toFixed(3) ?? '0.000',
        version: stockVersion(s),
        ...(overview
          ? {
              lastAddedAt:
                s.stock?.movements?.[0]?.createdAt.toISOString() ?? null,
            }
          : {}),
      };
    }),
    total,
    q,
  );
  return sums
    ? {
        ...page,
        totalWeight: sums._sum.quantity?.toFixed(3) ?? '0.000',
        totalPacks: sums._sum.packs?.toString() ?? '0',
      }
    : page;
}

export async function packingHistory(
  db: PrismaClient,
  q: Page,
  writeOffsOnly: boolean,
) {
  const needle = searchFilter(q.search);
  const where: Prisma.PackDocumentWhereInput = {
    operation: {
      reversedBy: null,
      ...(writeOffsOnly ? { kind: 'PACK_WRITE_OFF' as const } : {}),
    },
    OR: needle ? [{ number: needle }, skuItemsMatch(needle)] : undefined,
  };
  const [rows, total] = await db.$transaction(
    [
      db.packDocument.findMany({
        where,
        include: {
          operation: { include: { actor: { select: { displayName: true } } } },
          items: { orderBy: { article: 'asc' } },
        },
        orderBy: [
          { operation: { createdAt: q.sort } },
          { operationId: q.sort },
        ],
        ...windowed(q),
      }),
      db.packDocument.count({ where }),
    ],
    { isolationLevel: 'RepeatableRead' },
  );
  const items = rows.map(({ operation, number, reason, items }) => {
    let good = 0n,
      loss = 0n;
    for (const line of items) {
      good += BigInt(line.goodPacks) * BigInt(line.packGrams);
      loss +=
        BigInt(line.badPacks) * BigInt(line.packGrams) +
        weightInGrams(line.wasteKg.toFixed(3));
    }
    return {
      id: operation.id,
      number,
      reason,
      kind: operation.kind,
      actor: operation.actor.displayName,
      createdAt: operation.createdAt,
      goodKg: formatGrams(good),
      lossKg: formatGrams(loss),
      usedKg: formatGrams(operation.kind === 'PACKING' ? good + loss : 0n),
      items: items.map((row) => ({ ...row, wasteKg: row.wasteKg.toFixed(3) })),
    };
  });
  return result(items, total, q);
}
