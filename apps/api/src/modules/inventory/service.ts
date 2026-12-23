import { createHash, randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { kg, productionWeightError, weightInGrams } from '@bobik/shared/weight';
import type { FastifyRequest } from 'fastify';
import { ApiError, forbidden, missing, unauthorized } from '../../lib/http.js';
import { audit, rolesOf, type Auth } from '../auth/session.js';
import type {
  PackingBody,
  PackWriteOffBody,
  CorrectionBody,
  OvenBody,
  DryingBody,
  Document,
  ProductionBody,
  ReceiptBody,
} from './contracts.js';
import { formatGrams, parseWeight, validateHistory } from './domain/ledger.js';
import { numbers, documentNumber, firstReceipt } from './document-queries.js';
import {
  prepareExpense,
  loadSkus,
  skuVersion,
  stockVersion,
} from './expenses.js';

import { preparePacking, packedKeys, type PackPosting } from './packing.js';
type Db = Prisma.TransactionClient;
type Posting =
  | PackPosting
  | Document
  | { kind: 'OVEN_LOAD'; payload: OvenBody & { effectiveDate?: string } };
export type Command =
  | { route: 'packing'; body: PackingBody }
  | { route: 'pack-write-offs'; body: PackWriteOffBody }
  | { route: 'oven-loads'; body: OvenBody }
  | { route: 'drying'; body: DryingBody }
  | { route: 'receipts'; body: ReceiptBody }
  | { route: 'production'; body: ProductionBody }
  | {
      route: 'shipments';
      body: Extract<Document, { kind: 'SHIPMENT' }>['payload'];
    }
  | {
      route: 'write-offs';
      body: Extract<Document, { kind: 'WRITE_OFF' }>['payload'];
    }
  | { route: 'admin/operations'; body: Document }
  | { route: 'corrections'; body: CorrectionBody };
const day = (date: Date) => date.toISOString().slice(0, 10);
const minsk = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Minsk',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
export const businessDay = (date: Date) => minsk.format(date);
const grams = (value: Prisma.Decimal) =>
  value.isNegative()
    ? -parseWeight(value.abs().toFixed(3))
    : value.isZero()
      ? 0n
      : parseWeight(value.toFixed(3));
const decimal = (value: bigint) => new Prisma.Decimal(formatGrams(value));
const conflict = (code: string, message: string) =>
  new ApiError(409, code, message);
const insufficient = () =>
  conflict(
    'INSUFFICIENT_STOCK',
    'Недостаточный остаток. Проверьте доступный вес и дату операции.',
  );

function loadRows(body: OvenBody) {
  return ('items' in body ? body.items : [body])
    .map(({ batchId, weight }) => ({
      batchId: batchId.toLowerCase(),
      weight: formatGrams(parseWeight(weight)),
    }))
    .sort((a, b) => a.batchId.localeCompare(b.batchId));
}
function normalizeLoad(body: OvenBody) {
  const rows = loadRows(body);
  return rows.length === 1 ? rows[0]! : { items: rows };
}

function canonical(command: Command): Command {
  if (command.route === 'packing')
    return {
      route: command.route,
      body: {
        effectiveDate: command.body.effectiveDate,
        items: command.body.items
          .map((x) => ({
            ...x,
            skuId: x.skuId.toLowerCase(),
            productTypeId: x.productTypeId.toLowerCase(),
            wasteKg: formatGrams(weightInGrams(x.wasteKg)),
          }))
          .sort((a, b) => a.skuId.localeCompare(b.skuId)),
        reason: command.body.reason,
      },
    };
  if (command.route === 'pack-write-offs')
    return {
      route: command.route,
      body: { ...command.body, skuId: command.body.skuId.toLowerCase() },
    };
  if (command.route === 'oven-loads')
    return {
      route: command.route,
      body: normalizeLoad(command.body),
    };
  if (command.route === 'drying')
    return {
      route: command.route,
      body: {
        ovenId: command.body.ovenId.toLowerCase(),
        inputWeight:
          command.body.inputWeight &&
          formatGrams(parseWeight(command.body.inputWeight)),
        productTypeId: command.body.productTypeId.toLowerCase(),
        weight: formatGrams(parseWeight(command.body.weight)),
        batchNumber: command.body.batchNumber,
      },
    };
  if (command.route === 'admin/operations')
    return { ...command, body: normalizeDocument(command.body) };
  if (command.route === 'corrections') {
    const { originalOperationId, reason, effectiveDate, replacement } =
      command.body;
    return {
      ...command,
      body: {
        originalOperationId: originalOperationId.toLowerCase(),
        reason,
        effectiveDate,
        previewVersion: command.body.previewVersion,
        replacement: replacement && normalizeReplacement(replacement),
      },
    };
  }
  if (command.route === 'shipments') {
    const { customerId, items, effectiveDate } = command.body;
    return {
      ...command,
      body: {
        customerId: customerId.toLowerCase(),
        effectiveDate,
        items: items
          .map((item) => ({
            skuId: item.skuId.toLowerCase(),
            version: item.version,
            packs: item.packs,
          }))
          .sort((left, right) => left.skuId.localeCompare(right.skuId)),
      },
    };
  }
  if (command.route === 'write-offs') {
    const { batchId, weight, reason, effectiveDate } = command.body;
    return {
      ...command,
      body: {
        batchId: batchId.toLowerCase(),
        weight: formatGrams(parseWeight(weight)),
        reason,
        isDefect: command.body.isDefect,
        effectiveDate,
      },
    };
  }
  if (command.route === 'receipts') {
    const { materialTypeId, supplierId, weight, effectiveDate } = command.body;
    return {
      route: command.route,
      body: {
        batchNumber: command.body.batchNumber,
        materialTypeId: materialTypeId.toLowerCase(),
        supplierId: supplierId.toLowerCase(),
        weight: formatGrams(parseWeight(weight)),
        effectiveDate,
      },
    };
  }
  const {
    inputs: [input],
    outputs: [output],
    effectiveDate,
  } = command.body;
  return {
    route: command.route,
    body: {
      batchNumber: command.body.batchNumber,
      inputs: [
        {
          batchId: input.batchId.toLowerCase(),
          weight: formatGrams(parseWeight(input.weight)),
        },
      ],
      outputs: [
        {
          productTypeId: output.productTypeId.toLowerCase(),
          weight: formatGrams(parseWeight(output.weight)),
        },
      ],
      effectiveDate,
    },
  };
}

function normalizeReplacement(doc: Posting): Posting {
  const effectiveDate = doc.payload.effectiveDate;
  switch (doc.kind) {
    case 'OVEN_LOAD':
      return {
        kind: doc.kind,
        payload: {
          ...normalizeLoad(doc.payload),
          effectiveDate,
        },
      };
    case 'PACKING':
      return {
        kind: doc.kind,
        payload: {
          ...(
            canonical({ route: 'packing', body: doc.payload }) as Extract<
              Command,
              { route: 'packing' }
            >
          ).body,
          effectiveDate,
        },
      };
    case 'PACK_WRITE_OFF':
      return {
        kind: doc.kind,
        payload: {
          ...doc.payload,
          skuId: doc.payload.skuId.toLowerCase(),
          effectiveDate,
        },
      };
    default:
      return normalizeDocument(doc);
  }
}
function businessFields(doc: Posting) {
  return JSON.stringify(normalizeReplacement(doc), (key, value: unknown) =>
    key === 'version' ? undefined : value,
  );
}
function normalizeDocument(document: Document): Document {
  switch (document.kind) {
    case 'RECEIPT':
      return {
        kind: document.kind,
        payload: (
          canonical({ route: 'receipts', body: document.payload }) as Extract<
            Command,
            { route: 'receipts' }
          >
        ).body,
      };
    case 'PRODUCTION':
      return {
        kind: document.kind,
        payload: (
          canonical({ route: 'production', body: document.payload }) as Extract<
            Command,
            { route: 'production' }
          >
        ).body,
      };
    case 'SHIPMENT':
      return {
        kind: document.kind,
        payload: (
          canonical({ route: 'shipments', body: document.payload }) as Extract<
            Command,
            { route: 'shipments' }
          >
        ).body,
      };
    case 'WRITE_OFF':
      return {
        kind: document.kind,
        payload: (
          canonical({ route: 'write-offs', body: document.payload }) as Extract<
            Command,
            { route: 'write-offs' }
          >
        ).body,
      };
  }
}

async function lockBatches(db: Db, ids: string[]) {
  if (!ids.length) return;
  const bound = Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));
  await db.$queryRaw`SELECT id FROM batches WHERE id IN (${bound}) ORDER BY id FOR UPDATE`;
  await db.$queryRaw`SELECT batch_id FROM stock_balances WHERE batch_id IN (${bound}) ORDER BY batch_id FOR UPDATE`;
}

const series = {
  PACKING: ['Ф', 'pack_number_seq'],
  PACK_WRITE_OFF: ['БП', 'pack_number_seq'],
  RAW: ['С', 'raw_batch_number_seq'],
  PRODUCT: ['Г', 'product_batch_number_seq'],
  SHIPMENT: ['О', 'shipment_number_seq'],
  WRITE_OFF: ['СП', 'write_off_number_seq'],
  CORRECTION: ['К', 'correction_number_seq'],
} as const;
async function batchNumber(
  db: Db,
  kind: keyof typeof series,
  preview: boolean,
) {
  if (preview)
    return `Предпросмотр ${series[kind][0]}-${randomUUID().slice(0, 12)}`;
  const [prefix, sequence] = series[kind];
  const [row] = await db.$queryRaw<
    { value: bigint }[]
  >`SELECT nextval(${sequence}::regclass) AS value`;
  return `${prefix}-${row!.value.toString().padStart(6, '0')}`;
}

export type Change = {
  deltaPacks?: bigint;
  previousPacks?: bigint;
  batchId: string;
  number: string;
  batchDate: Date;
  delta: bigint;
  previous?: Prisma.Decimal;
};
async function applyMovements(
  db: Db,
  operation: { id: string; effectiveDate: Date; createdAt: Date },
  changes: Change[],
) {
  const balances = [];
  const ids = changes
    .filter((change) => change.previous !== undefined)
    .map((change) => change.batchId);
  const rows = ids.length
    ? await db.$queryRaw<
        Array<{
          batchId: string;
          id: string;
          operationId: string;
          effectiveDate: Date;
          createdAt: Date;
          delta: Prisma.Decimal;
          deltaPacks: bigint | null;
        }>
      >`
SELECT m.batch_id AS "batchId",m.id,coalesce(o.id,m.operation_id) AS "operationId",
m.effective_date AS "effectiveDate",coalesce(o.created_at,m.created_at) AS "createdAt",
m.delta,m.delta_packs AS "deltaPacks"
FROM stock_movements m LEFT JOIN corrections c ON c.replacement_operation_id=m.operation_id
LEFT JOIN operations o ON o.id=c.operation_id AND o.effective_date=m.effective_date
WHERE m.batch_id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})`
    : [];
  const histories = new Map<string, typeof rows>();
  for (const row of rows) {
    const history = histories.get(row.batchId);
    if (history) history.push(row);
    else histories.set(row.batchId, [row]);
  }
  const movements: Prisma.StockMovementCreateManyInput[] = [];
  for (const change of changes) {
    const id = randomUUID();
    const next = {
      id,
      operationId: operation.id,
      effectiveDate: day(operation.effectiveDate),
      createdAt: operation.createdAt.toISOString(),
      delta: change.delta,
    };
    const existing = (histories.get(change.batchId) ?? []).map((entry) => ({
      ...entry,
      effectiveDate: day(entry.effectiveDate),
      createdAt: entry.createdAt.toISOString(),
      delta: grams(entry.delta),
    }));
    const current = change.previous === undefined ? 0n : grams(change.previous);
    if (existing.reduce((sum, entry) => sum + entry.delta, 0n) !== current) {
      throw new ApiError(
        503,
        'STOCK_INCONSISTENT',
        'Остаток партии требует проверки',
      );
    }
    if (
      change.delta < 0n &&
      existing.every((entry) => entry.effectiveDate > next.effectiveDate)
    )
      throw conflict(
        'INVALID_BATCH_DATE',
        'Дата операции раньше первого поступления',
      );
    if (current + change.delta < 0n) throw insufficient();
    // После смены фасовки при нуле нельзя переносить новый запас через
    // движения старой фасовки, даже если оба конечных остатка положительны.
    const packDelta = change.deltaPacks;
    if (
      packDelta !== undefined &&
      existing.some(
        (e) =>
          e.deltaPacks !== null &&
          e.effectiveDate > next.effectiveDate &&
          e.delta * packDelta !== change.delta * e.deltaPacks,
      )
    )
      throw conflict(
        'INCOMPATIBLE_SKU',
        'После выбранной даты были движения этого товара с другим весом упаковки. Проверьте дату.',
      );
    let quantity: bigint;
    let packs: bigint | undefined;
    try {
      const start = existing.reduce(
        (first, e) => (e.effectiveDate < first ? e.effectiveDate : first),
        day(change.batchDate),
      );
      quantity = validateHistory(start, [...existing, next]);
      if (change.deltaPacks !== undefined) {
        if (
          existing.some((e) => e.deltaPacks === null) ||
          existing.reduce((n, e) => n + e.deltaPacks!, 0n) !==
            change.previousPacks
        )
          throw Error('PACK_HISTORY');
        packs = validateHistory(start, [
          ...existing.map((e) => ({ ...e, delta: e.deltaPacks! })),
          { ...next, delta: change.deltaPacks },
        ]);
      }
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === 'INSUFFICIENT_HISTORICAL_STOCK'
      )
        throw insufficient();
      if (error instanceof Error && error.message === 'BALANCE_OVERFLOW')
        throw conflict('WEIGHT_LIMIT', 'Превышен предел веса партии');
      throw new ApiError(
        503,
        'STOCK_INCONSISTENT',
        'История партии требует проверки',
      );
    }
    movements.push({
      id,
      operationId: operation.id,
      batchId: change.batchId,
      delta: decimal(change.delta),
      deltaPacks: change.deltaPacks,
      effectiveDate: operation.effectiveDate,
      createdAt: operation.createdAt,
    });
    if (change.previous === undefined) {
      await db.stockBalance.create({
        data: {
          batchId: change.batchId,
          quantity: decimal(quantity),
          packs,
          updatedAt: operation.createdAt,
        },
      });
    } else {
      await db.stockBalance.update({
        where: { batchId: change.batchId },
        data: {
          quantity: decimal(quantity),
          packs,
          updatedAt: operation.createdAt,
        },
      });
    }
    balances.push({
      batchId: change.batchId,
      number: change.number,
      quantity: formatGrams(quantity),
      packs: packs?.toString(),
    });
  }
  await db.stockMovement.createMany({ data: movements });
  return balances;
}

async function prepareReceipt(
  db: Db,
  body: ReceiptBody,
  effectiveDate: Date,
  createdAt: Date,
  operationId: string,
  preview: boolean,
) {
  await db.$queryRaw`SELECT id FROM material_types WHERE id = ${body.materialTypeId}::uuid FOR SHARE`;
  await db.$queryRaw`SELECT id FROM suppliers WHERE id = ${body.supplierId}::uuid FOR SHARE`;
  const material = await db.materialType.findUnique({
    where: { id: body.materialTypeId },
  });
  const supplier = await db.supplier.findUnique({
    where: { id: body.supplierId },
  });
  if (!material?.active || !supplier?.active)
    throw conflict(
      'DIRECTORY_UNAVAILABLE',
      'Выберите активный вид сырья и поставщика',
    );
  let number = body.batchNumber;
  while (!number) {
    const candidate = await batchNumber(db, 'RAW', preview);
    const lock = material.id + ':' + candidate;
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock},0))`;
    if (
      !(await db.batch.findUnique({
        where: {
          materialTypeId_number: {
            materialTypeId: material.id,
            number: candidate,
          },
        },
      }))
    )
      number = candidate;
  }
  const prior = await db.batch.findUnique({
    where: { materialTypeId_number: { materialTypeId: material.id, number } },
    include: { balance: true },
  });
  if (prior && !prior.balance)
    throw conflict('STOCK_INCONSISTENT', 'Остаток сырья требует проверки');
  const weight = new Prisma.Decimal(body.weight);
  const batch =
    prior ??
    (await db.batch.create({
      data: {
        kind: 'RAW',
        number,
        materialTypeId: material.id,
        effectiveDate,
        createdAt,
      },
    }));
  await db.receipt.create({
    data: {
      operationId,
      batchId: batch.id,
      supplierId: supplier.id,
      weight,
      supplierSnapshot: supplier.name,
      materialSnapshot: material.name,
      batchSnapshot: number,
    },
  });
  return {
    number,
    changes: [
      {
        batchId: batch.id,
        number,
        batchDate: effectiveDate,
        previous: prior?.balance?.quantity,
        delta: grams(weight),
      },
    ],
  };
}

async function prepareLoad(
  db: Db,
  body: OvenBody,
  operation: { id: string; effectiveDate: Date; createdAt: Date },
) {
  const changes: Change[] = [];
  const numbers: string[] = [];
  for (const line of loadRows(body)) {
    const row = await prepareLoadLine(db, line, operation);
    numbers.push(row.number);
    changes.push(...row.changes);
  }
  return { number: numbers.join(', '), changes };
}

async function prepareLoadLine(
  db: Db,
  body: { batchId: string; weight: string },
  operation: { id: string; effectiveDate: Date; createdAt: Date },
) {
  const source = await db.batch.findUnique({
    where: { id: body.batchId, kind: 'RAW' },
    include: { balance: true, materialType: true },
  });
  if (!source?.materialType) throw missing();
  if (!source.balance)
    throw conflict('STOCK_INCONSISTENT', 'Остаток партии требует проверки');
  const weight = new Prisma.Decimal(body.weight);
  if (source.balance.quantity.lt(weight)) throw insufficient();
  const { effectiveDate, createdAt } = operation;
  const oven = await db.batch.create({
    data: { kind: 'OVEN', number: source.number, effectiveDate, createdAt },
  });
  await db.ovenLoad.create({
    data: {
      operationId: operation.id,
      ovenId: oven.id,
      batchId: source.id,
      materialSnapshot: source.materialType.name,
      weight,
    },
  });
  return {
    number: source.number,
    changes: [
      {
        batchId: source.id,
        number: source.number,
        batchDate: source.effectiveDate,
        delta: -grams(weight),
        previous: source.balance.quantity,
      },
      {
        batchId: oven.id,
        number: 'В печи · ' + source.number,
        batchDate: effectiveDate,
        delta: grams(weight),
      },
    ],
  };
}

async function prepareProduction(
  db: Db,
  body: ProductionBody,
  effectiveDate: Date,
  createdAt: Date,
  operationId: string,
  preview: boolean,
  fromOven: boolean,
) {
  const {
    inputs: [input],
    outputs: [output],
  } = body;
  const weightError = productionWeightError(input.weight, output.weight);
  if (weightError)
    throw new ApiError(400, 'PRODUCTION_WEIGHT_EXCEEDED', weightError);
  const source = await db.batch.findUnique({
    where: { id: input.batchId, kind: fromOven ? 'OVEN' : 'RAW' },
    include: {
      balance: true,
      inOven: {
        include: {
          source: true,
          operation: { select: { reversedBy: true } },
        },
      },
    },
  });
  if (!source) throw missing();
  if (!source.balance)
    throw new ApiError(
      503,
      'STOCK_INCONSISTENT',
      'Остаток партии требует проверки',
    );
  const load = source.inOven;
  if (
    fromOven &&
    (!load || load.operation.reversedBy || source.balance.quantity.isZero())
  )
    throw conflict(
      'LOAD_CLOSED',
      'Сушка уже завершена. Обновите список загрузок.',
    );
  const raw = load?.source ?? source;
  const inputWeight = new Prisma.Decimal(input.weight);
  if (load && source.balance.quantity.gt(load.weight))
    throw conflict('STOCK_INCONSISTENT', 'Остаток в печи требует проверки');
  if (source.balance.quantity.lt(inputWeight)) throw insufficient();
  await db.$queryRaw`SELECT id FROM product_types WHERE id = ${output.productTypeId}::uuid FOR SHARE`;
  const product = await db.productType.findUnique({
    where: { id: output.productTypeId },
  });
  if (!product?.active)
    throw conflict('DIRECTORY_UNAVAILABLE', 'Выберите активный вид продукции');
  // Only corrections of legacy direct releases require the original mapping.
  if (!fromOven) {
    await db.$queryRaw`SELECT id FROM material_types WHERE id=${raw.materialTypeId}::uuid FOR SHARE`;
    const material = await db.materialType.findUniqueOrThrow({
      where: { id: raw.materialTypeId! },
    });
    if (material.productTypeId !== product.id)
      throw conflict(
        'PRODUCT_MAPPING',
        'Проверьте соответствие сырья и сушёной продукции в справочнике',
      );
  }
  const number =
    body.batchNumber ?? (await batchNumber(db, 'PRODUCT', preview));
  const prior = await db.batch.findUnique({
    where: { id: product.id },
    include: { balance: true },
  });
  if (prior && !prior.balance)
    throw conflict('STOCK_INCONSISTENT', 'Остаток продукции требует проверки');
  const weight = new Prisma.Decimal(output.weight);
  const batch =
    prior ??
    (await db.batch.create({
      data: {
        id: product.id,
        kind: 'PRODUCT',
        number: product.name,
        productTypeId: product.id,
        effectiveDate,
        createdAt,
      },
    }));
  await db.productionRun.create({
    data: {
      operationId,
      number,
      ovenId: load?.ovenId,
      inputs: {
        create: {
          batchId: raw.id,
          weight: inputWeight,
          batchSnapshot: source.number,
        },
      },
      outputs: {
        create: {
          batchId: batch.id,
          weight,
          batchSnapshot: number,
          productSnapshot: product.name,
        },
      },
    },
  });
  return {
    number,
    changes: [
      {
        batchId: source.id,
        number: fromOven ? 'В печи · ' + source.number : source.number,
        batchDate: source.effectiveDate,
        delta: -grams(inputWeight),
        previous: source.balance.quantity,
      },
      {
        batchId: batch.id,
        number: product.name,
        batchDate: effectiveDate,
        previous: prior?.balance?.quantity,
        delta: grams(weight),
      },
    ],
  };
}
const roleForRoute = (route: Command['route']) =>
  route === 'corrections' || route === 'admin/operations'
    ? 'A'
    : route === 'shipments'
      ? 'S'
      : 'P';
export { roleForRoute };

async function asDocument(
  db: Db,
  command: Exclude<Command, { route: 'corrections' }>,
): Promise<Posting> {
  switch (command.route) {
    case 'packing':
      return { kind: 'PACKING', payload: command.body };
    case 'pack-write-offs':
      return { kind: 'PACK_WRITE_OFF', payload: command.body };
    case 'oven-loads':
      return { kind: 'OVEN_LOAD', payload: command.body };
    case 'drying': {
      const { ovenId, weight, productTypeId, batchNumber } = command.body;
      // Immutable amount, checked again against locked stock during posting.
      const load = await db.ovenLoad.findUnique({
        where: { ovenId },
        select: { weight: true },
      });
      if (!load) throw missing();
      return {
        kind: 'PRODUCTION',
        payload: {
          inputs: [
            {
              batchId: ovenId,
              weight: command.body.inputWeight ?? load.weight.toFixed(3),
            },
          ],
          outputs: [{ productTypeId, weight }],
          batchNumber,
        },
      };
    }
    case 'receipts':
      return { kind: 'RECEIPT', payload: command.body };
    case 'production':
      throw conflict(
        'DRYING_REQUIRED',
        'Для выпуска сначала отправьте сырьё в печь и завершите сушку.',
      );
    case 'shipments':
      return { kind: 'SHIPMENT', payload: command.body };
    case 'write-offs':
      return { kind: 'WRITE_OFF', payload: command.body };
    case 'admin/operations':
      if (command.body.kind === 'PRODUCTION')
        throw conflict(
          'DRYING_REQUIRED',
          'Для выпуска сначала отправьте сырьё в печь и завершите сушку.',
        );
      return command.body;
  }
}

async function touched(db: Db, document?: Posting) {
  if (!document) return [];
  if (document.kind === 'RECEIPT') {
    const { materialTypeId, batchNumber: number } = document.payload;
    if (!number) return [];
    const lock = materialTypeId + ':' + number;
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock},0))`;
    const row = await db.batch.findUnique({
      where: { materialTypeId_number: { materialTypeId, number } },
    });
    return row ? [row.id] : [];
  }
  if (document.kind === 'PRODUCTION') {
    const id = document.payload.outputs[0].productTypeId;
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id},0))`;
    return [document.payload.inputs[0].batchId, id];
  }
  if (
    document.kind === 'SHIPMENT' ||
    document.kind === 'PACKING' ||
    document.kind === 'PACK_WRITE_OFF'
  )
    return [];
  if (document.kind === 'OVEN_LOAD')
    return loadRows(document.payload).map((x) => x.batchId);
  return [document.payload.batchId];
}

function effective(
  value: string | undefined,
  today: string,
  admin: boolean,
  fallback = today,
) {
  const date = value ?? fallback;
  if (date > today || (!admin && date !== today)) {
    throw new ApiError(
      400,
      'INVALID_EFFECTIVE_DATE',
      admin
        ? 'Дата операции не может быть будущей'
        : 'Проведение доступно за текущий день по Минску',
    );
  }
  return new Date(date);
}

type OperationContext = {
  lines: Awaited<ReturnType<typeof loadSkus>>;
  db: Db;
  userId: string;
  request: FastifyRequest;
  today: string;
  createdAt: Date;
  preview: boolean;
};
type Posted = {
  previewVersion?: string;
  operationId: string;
  number: string;
  balances: { batchId: string; number: string; quantity: string }[];
  originalOperationId?: string;
  replacementOperationId?: string;
};
class PreviewResult {
  constructor(readonly result: Posted) {}
}

async function outbox(db: Db, operationId: string, kind: Posting['kind']) {
  if (
    kind === 'RECEIPT' ||
    kind === 'OVEN_LOAD' ||
    kind === 'PACKING' ||
    kind === 'PACK_WRITE_OFF'
  )
    return;
  const recipients = await db.user.findMany({
    where: {
      active: true,
      roles: { some: { role: { code: 'A' } } },
      subscriptions: { some: { active: true } },
    },
    select: { id: true },
  });
  if (recipients.length)
    await db.notificationOutbox.createMany({
      data: recipients.map(({ id }) => ({
        operationId,
        recipientUserId: id,
        type: `${kind}_POSTED`,
        status: 'PENDING',
        attempts: 0,
        payload: { operationId },
      })),
    });
}

async function documentPost(
  context: OperationContext,
  document: Posting,
  effectiveDate: Date,
  fromOven = false,
): Promise<Posted> {
  const { db, userId, request, createdAt, preview } = context;
  const { kind, payload } = document;
  const operation = await db.operation.create({
    data: { actorId: userId, kind, effectiveDate, createdAt },
  });
  let prepared;
  if (kind === 'PACKING' || kind === 'PACK_WRITE_OFF')
    prepared = await preparePacking(
      db,
      document,
      operation,
      await batchNumber(db, kind, preview),
      context.lines,
    );
  else if (kind === 'OVEN_LOAD')
    prepared = await prepareLoad(db, payload, operation);
  else if (kind === 'RECEIPT')
    prepared = await prepareReceipt(
      db,
      payload,
      effectiveDate,
      createdAt,
      operation.id,
      preview,
    );
  else if (kind === 'PRODUCTION')
    prepared = await prepareProduction(
      db,
      payload,
      effectiveDate,
      createdAt,
      operation.id,
      preview,
      fromOven,
    );
  else
    prepared = await prepareExpense(
      db,
      document,
      operation,
      await batchNumber(db, kind, preview),
      context.lines,
    );
  const balances = await applyMovements(db, operation, prepared.changes);
  if (!preview) {
    await audit(
      db,
      request,
      `${kind}_POSTED`,
      userId,
      'operation',
      operation.id,
      {
        number: prepared.number,
        effectiveDate: day(effectiveDate),
        balances,
        ...(kind === 'WRITE_OFF' ||
        kind === 'PACKING' ||
        kind === 'PACK_WRITE_OFF'
          ? { reason: payload.reason }
          : {}),
      },
    );
    await outbox(db, operation.id, kind);
  }
  return {
    operationId: operation.id,
    number: prepared.number,
    balances,
    ...(preview && 'customer' in prepared && 'items' in prepared
      ? { customer: prepared.customer, items: prepared.items }
      : {}),
  };
}

async function loadOriginal(db: Db, id: string, history = false) {
  const original = await db.operation.findUnique({
    where: { id },
    include: {
      movements: {
        include: {
          batch: {
            include: {
              balance: true,
              receipts: firstReceipt,
            },
          },
        },
      },
      reversedBy: true,
      ovenLoads: {
        orderBy: { batchId: 'asc' },
        include: {
          source: true,
          production: {
            where: { operation: { reversedBy: null } },
            select: { number: true },
          },
        },
      },
      packDocument: {
        include: {
          items: {
            include: {
              sku: true,
              packed: { include: { balance: true } },
              bulk: { include: { balance: true } },
            },
            orderBy: { skuId: 'asc' },
          },
        },
      },
      receipt: {
        include: { batch: { include: { materialType: true } }, supplier: true },
      },
      production: {
        include: {
          load: {
            select: {
              materialSnapshot: true,
              operation: { select: { createdAt: true } },
            },
          },
          inputs: true,
          outputs: { include: { batch: { include: { productType: true } } } },
        },
      },
      shipment: {
        include: {
          items: {
            orderBy: [{ batchSnapshot: 'asc' }, { id: 'asc' }],
            include: { sku: true, batch: { include: { balance: true } } },
          },
          customer: true,
        },
      },
      writeOff: { include: { batch: true } },
      correction: true,
    },
  });
  if (!original || !original.movements.length) throw missing();
  if (original.kind === 'CORRECTION' || (!history && original.reversedBy))
    throw conflict(
      'ALREADY_REVERSED',
      'Операция уже отменена или исправлена. Откройте актуальный документ в журнале.',
    );
  return original;
}

function sourceData(original: Awaited<ReturnType<typeof loadOriginal>>) {
  const { receipt, production, shipment, writeOff } = original;
  const effectiveDate = day(original.effectiveDate);
  const labels: Record<string, string> = {};
  const inactive: string[] = [];
  function entry(item: { id: string; active: boolean }, snapshot: string) {
    labels[item.id] = snapshot;
    if (!item.active) inactive.push(snapshot);
    return item.id;
  }
  function line(item: {
    batchId: string;
    batchSnapshot: string;
    weight: Prisma.Decimal;
  }) {
    const raw = original.movements.find((m) => m.batchId === item.batchId)
      ?.batch.receipts[0];
    labels[item.batchId] = raw
      ? raw.materialSnapshot + ' · ' + item.batchSnapshot
      : item.batchSnapshot;
    return { batchId: item.batchId, weight: item.weight.toFixed(3) };
  }
  let document: Posting;
  let batchKind;
  const packs = original.packDocument?.items.map((x) => {
    labels[x.skuId] =
      x.article + ' · ' + x.skuName + ' · ' + x.packGrams + ' г';
    labels[x.productId] = x.productSnapshot;
    return {
      skuId: x.skuId,
      productTypeId: x.productId,
      packs: x.goodPacks,
      badPacks: x.badPacks,
      wasteKg: x.wasteKg.toFixed(3),
      version:
        original.kind === 'PACK_WRITE_OFF'
          ? stockVersion(x.sku)
          : skuVersion(x.sku),
    };
  });
  if (original.ovenLoads.length) {
    const items = original.ovenLoads.map((l) => {
      labels[l.batchId] = l.materialSnapshot + ' · ' + l.source.number;
      return { batchId: l.batchId, weight: l.weight.toFixed(3) };
    });
    document = {
      kind: 'OVEN_LOAD',
      payload: { ...normalizeLoad({ items }), effectiveDate },
    };
  } else if (packs && original.packDocument) {
    const reason = original.packDocument.reason ?? undefined;
    const x = packs[0]!;
    document =
      original.kind === 'PACKING'
        ? { kind: 'PACKING', payload: { items: packs, reason, effectiveDate } }
        : {
            kind: 'PACK_WRITE_OFF',
            payload: {
              skuId: x.skuId,
              packs: x.badPacks,
              version: x.version,
              reason: reason!,
              effectiveDate,
            },
          };
  } else if (receipt && receipt.batch.materialType) {
    document = {
      kind: 'RECEIPT',
      payload: {
        effectiveDate,
        batchNumber: receipt.batchSnapshot,
        materialTypeId: entry(
          receipt.batch.materialType,
          receipt.materialSnapshot,
        ),
        supplierId: entry(receipt.supplier, receipt.supplierSnapshot),
        weight: receipt.weight.toFixed(3),
      },
    };
  } else if (
    production &&
    production.inputs.length === 1 &&
    production.outputs.length === 1 &&
    production.outputs[0]?.batch.productType
  ) {
    const output = production.outputs[0];
    if (production.ovenId && production.load)
      labels[production.ovenId] = [
        production.load.materialSnapshot,
        'партия ' + production.inputs[0]!.batchSnapshot,
        'загрузка ' +
          production.load.operation.createdAt.toLocaleString('ru-RU', {
            timeZone: 'Europe/Minsk',
          }),
      ].join(' · ');
    document = {
      kind: 'PRODUCTION',
      payload: {
        effectiveDate,
        batchNumber: production.number,
        inputs: [
          {
            ...line(production.inputs[0]!),
            ...(production.ovenId ? { batchId: production.ovenId } : {}),
          },
        ],
        outputs: [
          {
            productTypeId: entry(
              output.batch.productType!,
              output.productSnapshot,
            ),
            weight: output.weight.toFixed(3),
          },
        ],
      },
    };
  } else if (shipment) {
    document = {
      kind: 'SHIPMENT',
      payload: {
        effectiveDate,
        customerId: entry(shipment.customer, shipment.customerSnapshot),
        items: shipment.items.flatMap((item) => {
          if (!item.skuId || !item.packs) return [];
          labels[item.skuId] =
            item.article + ' · ' + item.skuName + ' · ' + item.packGrams + ' г';
          return [{ skuId: item.skuId, packs: item.packs }];
        }),
      },
    };
  } else if (writeOff) {
    batchKind = writeOff.batch.kind;
    document = {
      kind: 'WRITE_OFF',
      payload: {
        effectiveDate,
        ...line(writeOff),
        reason: writeOff.reason,
        isDefect: writeOff.isDefect ? true : undefined,
      },
    };
  } else
    throw conflict(
      'INVALID_SOURCE',
      'Невозможно восстановить состав документа',
    );
  return {
    loadMaterials: original.ovenLoads.map((l) => ({
      batchId: l.batchId,
      id: l.source.materialTypeId,
      name: l.materialSnapshot,
    })),
    raw: original.movements
      .filter((m) => m.batch.materialTypeId)
      .map((m) => ({
        id: m.batch.materialTypeId,
        name: m.batch.receipts[0]?.materialSnapshot,
      }))[0],
    ovenId: production?.ovenId,
    packLines: original.packDocument?.items.map((x) => ({
      grams: x.packGrams,
      quantity: x.bulk.balance?.quantity.toFixed(3) ?? '0',
      available: x.packed.balance?.packs?.toString() ?? '0',
    })),
    delivered: shipment?.status === 'DELIVERED',
    shipmentLines: shipment?.items.map((item) => {
      return {
        product: item.stockProductId ?? item.batchId,
        name: item.productSnapshot ?? item.batchSnapshot,
        quantity: item.batch.balance?.packs?.toString() ?? '0',
        grams: item.packGrams,
        version: item.sku ? stockVersion(item.sku) : undefined,
        changed: !item.sku || item.sku.packGrams !== item.packGrams,
      };
    }),
    legacy: shipment?.stockModel === 'BULK',
    legacySummary: shipment?.items
      .map((item) => item.batchSnapshot + ' · ' + kg(item.weight.toFixed(3)))
      .join('; '),
    number: documentNumber(original),
    document,
    labels,
    inactive,
    batchKind,
  };
}
export async function correctionSource(db: Db, id: string, history = false) {
  return sourceData(await loadOriginal(db, id, history));
}

async function reverse(
  context: OperationContext,
  body: CorrectionBody,
  effectiveDate: Date,
): Promise<Posted> {
  const { db, userId, request, createdAt, preview } = context;
  await db.$queryRaw`SELECT operation_id FROM shipments WHERE operation_id=${body.originalOperationId}::uuid FOR UPDATE`;
  const original = await loadOriginal(db, body.originalOperationId);
  const dependent = original.ovenLoads.flatMap((l) =>
    l.production.map((p) => p.number),
  );
  if (dependent.length)
    throw conflict(
      'LOAD_CLOSED',
      'Сначала отмените связанные выгрузки: ' + dependent.join(', ') + '.',
    );
  for (const x of [
    ...(original.packDocument?.items ?? []),
    ...(original.shipment?.stockModel === 'PACKED'
      ? original.shipment.items
      : []),
  ]) {
    if (
      !x.sku ||
      x.sku.packGrams !== x.packGrams ||
      x.sku.productTypeId !==
        ('productId' in x ? x.productId : x.stockProductId)
    )
      throw conflict(
        'INCOMPATIBLE_SKU',
        'Изменились вес или вид товара ' +
          x.article +
          '. Восстановите исходную фасовку при нулевом остатке.',
      );
  }
  if (original.shipment?.status === 'DELIVERED')
    throw conflict(
      'DELIVERED',
      'Сначала снимите подтверждение доставки в журнале отгрузок',
    );
  if (effectiveDate < original.effectiveDate)
    throw conflict(
      'INVALID_CORRECTION_DATE',
      'Дата отмены не может быть раньше исходной операции',
    );
  if (body.replacement) {
    const { document, legacy } = sourceData(original);
    if (legacy)
      throw conflict(
        'LEGACY_SHIPMENT',
        'Историческая отгрузка списывала сушёную массу. Доступна только полная отмена.',
      );
    if (body.replacement.kind !== document.kind)
      throw conflict(
        'INVALID_REPLACEMENT',
        'Тип документа должен совпадать с исходным',
      );
    const replacement = normalizeReplacement(body.replacement);
    replacement.payload.effectiveDate ??= day(effectiveDate);
    if (
      original.production?.ovenId &&
      (replacement.kind !== 'PRODUCTION' ||
        replacement.payload.inputs[0].batchId !== original.production.ovenId)
    )
      throw conflict('LOAD_CHANGED', 'Нельзя изменить исходную загрузку печи.');
    if (businessFields(document) === businessFields(replacement))
      throw conflict(
        'NO_CHANGES',
        'Измените данные документа. Одной причины для корректировки недостаточно.',
      );
  }
  const operation = await db.operation.create({
    data: { actorId: userId, kind: 'CORRECTION', effectiveDate, createdAt },
  });
  const changes = new Map<string, Change>();
  for (const row of original.movements) {
    const balance = row.batch.balance;
    if (!balance)
      throw new ApiError(
        503,
        'STOCK_INCONSISTENT',
        'Остаток партии требует проверки',
      );
    const previous = changes.get(row.batchId);
    changes.set(row.batchId, {
      batchId: row.batchId,
      number: row.batch.number,
      batchDate: row.batch.effectiveDate,
      previous: balance.quantity,
      delta: (previous?.delta ?? 0n) - grams(row.delta),
      ...(row.deltaPacks !== null
        ? { previousPacks: balance.packs!, deltaPacks: -row.deltaPacks }
        : {}),
    });
  }
  // Refund inputs before replacing, then withdraw the original outputs.
  // Validate the same-day reversal and replacement as one posting in the ledger.
  const reverseRows = async (rows: Change[]) =>
    !rows.length
      ? []
      : applyMovements(db, operation, rows).catch(async (error: unknown) => {
          if (
            !(error instanceof ApiError) ||
            error.code !== 'INSUFFICIENT_STOCK'
          )
            throw error;
          const affected = await db.operation.findMany({
            where: {
              id: { not: original.id },
              reversedBy: null,
              kind: { not: 'CORRECTION' },
              movements: {
                some: {
                  batchId: {
                    in: original.movements
                      .filter((m) => m.delta.isPositive())
                      .map((m) => m.batchId),
                  },
                  delta: { lt: 0 },
                },
              },
            },
            select: numbers,
            take: 10,
            orderBy: { createdAt: 'desc' },
          });
          if (!affected.length) throw error;
          throw conflict(
            'INSUFFICIENT_STOCK',
            'После отмены возникнет отрицательный остаток. Проверьте расходные документы по этому запасу: ' +
              affected.map(documentNumber).join(', '),
          );
        });
  const reversal = await reverseRows(
    [...changes.values()].filter((x) => x.delta > 0n),
  );
  const replacement =
    body.replacement &&
    (await documentPost(
      {
        ...context,
        createdAt: new Date(createdAt.getTime() + 1),
      },
      body.replacement,
      effective(
        body.replacement.payload.effectiveDate,
        context.today,
        true,
        day(effectiveDate),
      ),
      !!original.production?.ovenId,
    ));
  const number = await batchNumber(db, 'CORRECTION', preview);
  await db.correction.create({
    data: {
      operationId: operation.id,
      originalOperationId: original.id,
      replacementOperationId: replacement?.operationId,
      number,
      reason: body.reason,
    },
  });
  const debits = [...changes.values()].filter((x) => x.delta < 0n);
  if (replacement && debits.length) {
    const stocks = await db.stockBalance.findMany({
      where: { batchId: { in: debits.map((x) => x.batchId) } },
    });
    for (const x of debits) {
      const b = stocks.find((s) => s.batchId === x.batchId)!;
      x.previous = b.quantity;
      if (x.deltaPacks !== undefined) x.previousPacks = b.packs!;
    }
  }
  const withdrawn = await reverseRows(debits);
  const balances = [
    ...new Map(
      [...reversal, ...(replacement?.balances ?? []), ...withdrawn].map(
        (row) => [row.batchId, row],
      ),
    ).values(),
  ];
  if (!preview)
    await audit(
      db,
      request,
      'CORRECTION_POSTED',
      userId,
      'operation',
      operation.id,
      {
        number,
        effectiveDate: day(effectiveDate),
        reason: body.reason,
        originalOperationId: original.id,
        ...(replacement
          ? { replacementOperationId: replacement.operationId }
          : {}),
        balances,
      },
    );
  return {
    operationId: operation.id,
    number,
    balances,
    originalOperationId: original.id,
    replacementOperationId: replacement?.operationId,
  };
}

export async function postInventory(
  prisma: PrismaClient,
  auth: Auth,
  request: FastifyRequest,
  key: string | undefined,
  data: Command,
) {
  auth.origin(request);
  const command = canonical(data);
  const requestHash = createHash('sha256')
    .update(JSON.stringify(command.body))
    .digest('hex');
  const tokenHash = auth.requestHash(request);
  if (!tokenHash) throw unauthorized();
  const preview = key === undefined;
  if (
    preview &&
    !['corrections', 'packing', 'pack-write-offs', 'shipments'].includes(
      command.route,
    )
  )
    throw new Error('Invalid preview route');
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(
        async (db) => {
          await db.$queryRaw`SELECT u.id FROM users u JOIN sessions s ON s.user_id = u.id
          WHERE s.token_hash = ${tokenHash} FOR SHARE OF u`;
          const { userId, user } = await auth.session(request, {
            db,
            mutation: true,
          });
          const roles = rolesOf(user);
          if (!roles.includes('A')) {
            if (command.route === 'pack-write-offs') {
              if (!roles.includes('P') && !roles.includes('S'))
                throw forbidden();
            } else if (command.route === 'write-offs') {
              const target = await db.batch.findUnique({
                where: { id: command.body.batchId },
              });
              if (!target || !roles.includes(target.kind === 'RAW' ? 'P' : 'S'))
                throw forbidden();
            } else if (!roles.includes(roleForRoute(command.route)))
              throw forbidden();
          }
          const identity = key
            ? { userId, route: command.route, key }
            : undefined;
          if (identity) {
            const reserved = await db.idempotencyKey.createMany({
              data: { ...identity, requestHash },
              skipDuplicates: true,
            });
            if (!reserved.count) {
              const previous = await db.idempotencyKey.findUniqueOrThrow({
                where: { userId_route_key: identity },
              });
              if (previous.requestHash !== requestHash)
                throw conflict(
                  'IDEMPOTENCY_MISMATCH',
                  'Этот ключ уже использован с другими данными',
                );
              if (previous.responseStatus !== 201 || !previous.responseBody)
                throw conflict(
                  'OPERATION_PENDING',
                  'Повторите проверку операции с тем же ключом',
                );
              return previous.responseBody;
            }
          }

          const document =
            command.route === 'corrections'
              ? command.body.replacement
              : await asDocument(db, command);
          if (
            command.route === 'corrections' &&
            document &&
            (document.kind === 'RECEIPT' || document.kind === 'PRODUCTION') &&
            !document.payload.batchNumber
          ) {
            const original = await db.operation.findUnique({
              where: { id: command.body.originalOperationId },
              select: numbers,
            });
            if (original)
              document.payload.batchNumber = documentNumber(original);
          }
          if (command.route === 'corrections') {
            const incoming =
              document?.kind === 'PACK_WRITE_OFF'
                ? [document.payload.skuId]
                : document?.kind === 'PACKING' || document?.kind === 'SHIPMENT'
                  ? document.payload.items.map((x) => x.skuId)
                  : [];
            await db.$queryRaw`SELECT id FROM skus WHERE id IN(SELECT b.sku_id FROM stock_movements m JOIN batches b ON b.id=m.batch_id WHERE m.operation_id=${command.body.originalOperationId}::uuid) OR id=ANY(${incoming}::uuid[]) ORDER BY id FOR UPDATE`;
          }
          const lines =
            document?.kind === 'PACK_WRITE_OFF'
              ? await loadSkus(db, [document.payload], document.kind)
              : document?.kind === 'SHIPMENT' || document?.kind === 'PACKING'
                ? await loadSkus(db, document.payload.items, document.kind)
                : [];
          const ids = lines.length
            ? document?.kind === 'SHIPMENT'
              ? lines.flatMap((l) => (l.packedId ? [l.packedId] : []))
              : packedKeys(lines)
            : await touched(db, document);
          if (command.route === 'corrections') {
            const original = await db.stockMovement.findMany({
              where: { operationId: command.body.originalOperationId },
              select: { batchId: true },
            });
            ids.push(...original.map((row) => row.batchId));
          }
          await lockBatches(db, [...new Set(ids)]);
          const [clock] = await db.$queryRaw<
            { instant: Date }[]
          >`SELECT clock_timestamp() AS instant`;
          const latest = ids.length
            ? await db.stockMovement.findFirst({
                where: { batchId: { in: ids } },
                orderBy: { createdAt: 'desc' },
                select: { createdAt: true },
              })
            : null;
          const context = {
            lines,
            db,
            userId,
            request,
            today: businessDay(clock!.instant),
            preview,
            createdAt: new Date(
              Math.max(
                clock!.instant.getTime(),
                (latest?.createdAt.getTime() ?? 0) + 1,
              ),
            ),
          };
          if (
            command.route === 'admin/operations' &&
            (!command.body.payload.effectiveDate ||
              command.body.payload.effectiveDate >= context.today)
          ) {
            throw new ApiError(
              400,
              'INVALID_EFFECTIVE_DATE',
              'Укажите прошедшую хозяйственную дату по Минску',
            );
          }
          let version: string | undefined;
          if (
            command.route === 'corrections' &&
            (preview || command.body.previewVersion)
          ) {
            const balances = await db.stockBalance.findMany({
              where: { batchId: { in: ids } },
              orderBy: { batchId: 'asc' },
              select: { batchId: true, quantity: true, updatedAt: true },
            });
            version = createHash('sha256')
              .update(JSON.stringify([balances, lines.map((x) => x.snapshot)]))
              .digest('hex');
            if (!preview && version !== command.body.previewVersion)
              throw conflict(
                'STALE_PREVIEW',
                'Остатки изменились. Проверьте данные и подтвердите заново.',
              );
          }
          const result =
            command.route === 'corrections'
              ? await reverse(
                  context,
                  command.body,
                  effective(command.body.effectiveDate, context.today, true),
                )
              : await documentPost(
                  context,
                  document!,
                  effective(
                    document!.payload.effectiveDate,
                    context.today,
                    command.route === 'admin/operations' ||
                      (command.route === 'packing' && roles.includes('A')),
                  ),
                  command.route === 'drying',
                );
          if (!identity)
            throw new PreviewResult({ ...result, previewVersion: version });
          const responseBody = JSON.parse(
            JSON.stringify(result),
          ) as Prisma.InputJsonObject;
          await db.idempotencyKey.update({
            where: { userId_route_key: identity },
            data: { responseStatus: 201, responseBody },
          });
          return responseBody;
        },
        { isolationLevel: 'ReadCommitted', timeout: 15000 },
      );
    } catch (error) {
      if (error instanceof PreviewResult)
        return {
          preview: true,
          ...error.result,
        };
      const retryable =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === 'P2034' ||
          (error.code === 'P2010' &&
            ['40P01', '40001'].includes(String(error.meta?.code))));
      if (!retryable) throw error;
      if (attempt >= 2)
        throw conflict(
          'OPERATION_PENDING',
          'Повторите проверку операции с тем же ключом',
        );
    }
  }
}
