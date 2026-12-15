import { createHash, randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { productionWeightError } from '@bobik/shared/weight';
import type { FastifyRequest } from 'fastify';
import { ApiError, forbidden, missing, unauthorized } from '../../lib/http.js';
import { audit, rolesOf, type Auth } from '../auth/session.js';
import type {
  CorrectionBody,
  Document,
  ProductionBody,
  ReceiptBody,
} from './contracts.js';
import { formatGrams, parseWeight, validateHistory } from './domain/ledger.js';
import { numbers, documentNumber } from './document-queries.js';
import { prepareExpense, loadSkus } from './expenses.js';

type Db = Prisma.TransactionClient;
export type Command =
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

function canonical(command: Command): Command {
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
        replacement: replacement && normalizeDocument(replacement),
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

type Change = {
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
    ? await db.stockMovement.findMany({
        where: { batchId: { in: ids } },
        select: {
          batchId: true,
          id: true,
          operationId: true,
          effectiveDate: true,
          createdAt: true,
          delta: true,
        },
      })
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
    let quantity: bigint;
    try {
      quantity = validateHistory(
        existing.reduce(
          (first, e) => (e.effectiveDate < first ? e.effectiveDate : first),
          day(change.batchDate),
        ),
        [...existing, next],
      );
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
      effectiveDate: operation.effectiveDate,
      createdAt: operation.createdAt,
    });
    if (change.previous === undefined) {
      await db.stockBalance.create({
        data: {
          batchId: change.batchId,
          quantity: decimal(quantity),
          updatedAt: operation.createdAt,
        },
      });
    } else {
      await db.stockBalance.update({
        where: { batchId: change.batchId },
        data: { quantity: decimal(quantity), updatedAt: operation.createdAt },
      });
    }
    balances.push({
      batchId: change.batchId,
      number: change.number,
      quantity: formatGrams(quantity),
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

async function prepareProduction(
  db: Db,
  body: ProductionBody,
  effectiveDate: Date,
  createdAt: Date,
  operationId: string,
  preview: boolean,
) {
  const {
    inputs: [input],
    outputs: [output],
  } = body;
  const weightError = productionWeightError(input.weight, output.weight);
  if (weightError)
    throw new ApiError(400, 'PRODUCTION_WEIGHT_EXCEEDED', weightError);
  const source = await db.batch.findUnique({
    where: { id: input.batchId, kind: 'RAW' },
    include: { balance: true },
  });
  if (!source) throw missing();
  if (!source.balance)
    throw new ApiError(
      503,
      'STOCK_INCONSISTENT',
      'Остаток партии требует проверки',
    );
  const inputWeight = new Prisma.Decimal(input.weight);
  if (source.balance.quantity.lt(inputWeight)) throw insufficient();
  await db.$queryRaw`SELECT id FROM product_types WHERE id = ${output.productTypeId}::uuid FOR SHARE`;
  const product = await db.productType.findUnique({
    where: { id: output.productTypeId },
  });
  if (!product?.active)
    throw conflict('DIRECTORY_UNAVAILABLE', 'Выберите активный вид продукции');
  await db.$queryRaw`SELECT id FROM material_types WHERE id=${source.materialTypeId}::uuid FOR SHARE`;
  const material = await db.materialType.findUniqueOrThrow({
    where: { id: source.materialTypeId! },
  });
  if (material.productTypeId !== product.id)
    throw conflict(
      'PRODUCT_MAPPING',
      'Проверьте соответствие сырья и сушёной продукции в справочнике',
    );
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
      inputs: {
        create: {
          batchId: source.id,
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
        number: source.number,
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

function asDocument(
  command: Exclude<Command, { route: 'corrections' }>,
): Document {
  switch (command.route) {
    case 'receipts':
      return { kind: 'RECEIPT', payload: command.body };
    case 'production':
      return { kind: 'PRODUCTION', payload: command.body };
    case 'shipments':
      return { kind: 'SHIPMENT', payload: command.body };
    case 'write-offs':
      return { kind: 'WRITE_OFF', payload: command.body };
    case 'admin/operations':
      return command.body;
  }
}

async function touched(db: Db, document?: Document) {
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
  if (document.kind === 'SHIPMENT') return [];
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

async function outbox(db: Db, operationId: string, kind: Document['kind']) {
  if (kind === 'RECEIPT') return;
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
  document: Document,
  effectiveDate: Date,
): Promise<Posted> {
  const { db, userId, request, createdAt, preview } = context;
  const { kind, payload } = document;
  const operation = await db.operation.create({
    data: { actorId: userId, kind, effectiveDate, createdAt },
  });
  let prepared;
  if (kind === 'RECEIPT')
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
        ...(kind === 'WRITE_OFF' ? { reason: payload.reason } : {}),
      },
    );
    await outbox(db, operation.id, kind);
  }
  return { operationId: operation.id, number: prepared.number, balances };
}

async function loadOriginal(db: Db, id: string) {
  const original = await db.operation.findUnique({
    where: { id },
    include: {
      movements: { include: { batch: { include: { balance: true } } } },
      reversedBy: true,
      receipt: {
        include: { batch: { include: { materialType: true } }, supplier: true },
      },
      production: {
        include: {
          inputs: true,
          outputs: { include: { batch: { include: { productType: true } } } },
        },
      },
      shipment: {
        include: {
          items: { orderBy: { batchSnapshot: 'asc' } },
          customer: true,
        },
      },
      writeOff: { include: { batch: true } },
      correction: true,
    },
  });
  if (!original || !original.movements.length) throw missing();
  if (original.kind === 'CORRECTION' || original.reversedBy)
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
    labels[item.batchId] = item.batchSnapshot;
    return { batchId: item.batchId, weight: item.weight.toFixed(3) };
  }
  let document: Document;
  let batchKind;
  if (receipt && receipt.batch.materialType) {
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
    document = {
      kind: 'PRODUCTION',
      payload: {
        effectiveDate,
        batchNumber: production.number,
        inputs: [line(production.inputs[0]!)],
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
      payload: { effectiveDate, ...line(writeOff), reason: writeOff.reason },
    };
  } else
    throw conflict(
      'INVALID_SOURCE',
      'Невозможно восстановить состав документа',
    );
  return {
    legacy: shipment?.items.some((item) => !item.skuId),
    legacySummary: shipment?.items
      .map(
        (item) => item.batchSnapshot + ' · ' + item.weight.toFixed(3) + ' кг',
      )
      .join('; '),
    number: documentNumber(original),
    document,
    labels,
    inactive,
    batchKind,
  };
}
export async function correctionSource(db: Db, id: string) {
  return sourceData(await loadOriginal(db, id));
}

async function reverse(
  context: OperationContext,
  body: CorrectionBody,
  effectiveDate: Date,
): Promise<Posted> {
  const { db, userId, request, createdAt, preview } = context;
  const original = await loadOriginal(db, body.originalOperationId);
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
        'У старой отгрузки нет данных о пачках. Доступна только полная отмена.',
      );
    if (body.replacement.kind !== document.kind)
      throw conflict(
        'INVALID_REPLACEMENT',
        'Тип документа должен совпадать с исходным',
      );
    const replacement = normalizeDocument(body.replacement);
    replacement.payload.effectiveDate ??= day(effectiveDate);
    if (
      JSON.stringify(normalizeDocument(document)) ===
      JSON.stringify(replacement)
    )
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
    });
  }
  const reversal = await applyMovements(
    db,
    operation,
    [...changes.values()].filter((change) => change.delta !== 0n),
  ).catch(async (error: unknown) => {
    if (!(error instanceof ApiError) || error.code !== 'INSUFFICIENT_STOCK')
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
  const balances = [
    ...new Map(
      [...reversal, ...(replacement?.balances ?? [])].map((row) => [
        row.batchId,
        row,
      ]),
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
  if (preview && command.route !== 'corrections')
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
            if (command.route === 'write-offs') {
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
              : asDocument(command);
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
          const lines =
            document?.kind === 'SHIPMENT'
              ? await loadSkus(db, document.payload.items)
              : [];
          const ids = lines.length
            ? lines.map((line) => line.productTypeId)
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
                    command.route === 'admin/operations',
                  ),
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
          previewVersion: error.result.previewVersion,
          balances: error.result.balances,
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
