import { createHash, randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { FastifyRequest } from 'fastify';
import { ApiError, missing, unauthorized } from '../../lib/http.js';
import { audit, type Auth } from '../auth/session.js';
import type { ProductionBody, ReceiptBody } from './contracts.js';
import { formatGrams, parseWeight, validateHistory } from './domain/ledger.js';

type Db = Prisma.TransactionClient;
type Command =
  | { route: 'receipts'; body: ReceiptBody }
  | { route: 'production'; body: ProductionBody };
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
    'Недостаточно сырья для выпуска. Проверьте остаток.',
  );

function canonical(command: Command): Command {
  if (command.route === 'receipts') {
    const { materialTypeId, supplierId, weight, effectiveDate } = command.body;
    return {
      route: command.route,
      body: {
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

async function lockBatches(db: Db, ids: string[]) {
  if (!ids.length) return;
  const bound = Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));
  await db.$queryRaw`SELECT id FROM batches WHERE id IN (${bound}) ORDER BY id FOR UPDATE`;
  await db.$queryRaw`SELECT batch_id FROM stock_balances WHERE batch_id IN (${bound}) ORDER BY batch_id FOR UPDATE`;
}

async function batchNumber(db: Db, kind: 'RAW' | 'PRODUCT') {
  const row =
    kind === 'RAW'
      ? await db.$queryRaw<
          { value: bigint }[]
        >`SELECT nextval('raw_batch_number_seq') AS value`
      : await db.$queryRaw<
          { value: bigint }[]
        >`SELECT nextval('product_batch_number_seq') AS value`;
  return `${kind === 'RAW' ? 'С' : 'Г'}-${row[0]!.value.toString().padStart(6, '0')}`;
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
  for (const change of changes) {
    const id = randomUUID();
    const next = {
      id,
      operationId: operation.id,
      effectiveDate: day(operation.effectiveDate),
      createdAt: operation.createdAt.toISOString(),
      delta: change.delta,
    };
    const history =
      change.previous === undefined
        ? []
        : await db.stockMovement.findMany({
            where: { batchId: change.batchId },
            select: {
              id: true,
              operationId: true,
              effectiveDate: true,
              createdAt: true,
              delta: true,
            },
          });
    const existing = history.map((entry) => ({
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
    if (current + change.delta < 0n) throw insufficient();
    let quantity: bigint;
    try {
      quantity = validateHistory(day(change.batchDate), [...existing, next]);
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
    await db.stockMovement.create({
      data: {
        id,
        operationId: operation.id,
        batchId: change.batchId,
        delta: decimal(change.delta),
        effectiveDate: operation.effectiveDate,
        createdAt: operation.createdAt,
      },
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
  return balances;
}

async function prepareReceipt(
  db: Db,
  body: ReceiptBody,
  effectiveDate: Date,
  createdAt: Date,
  operationId: string,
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
  const number = await batchNumber(db, 'RAW');
  const weight = new Prisma.Decimal(body.weight);
  const batch = await db.batch.create({
    data: {
      kind: 'RAW',
      number,
      materialTypeId: material.id,
      effectiveDate,
      createdAt,
    },
  });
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
) {
  const {
    inputs: [input],
    outputs: [output],
  } = body;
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
  if (source.effectiveDate > effectiveDate)
    throw conflict(
      'INVALID_BATCH_DATE',
      'Дата выпуска раньше даты приёма сырья',
    );
  const inputWeight = new Prisma.Decimal(input.weight);
  if (source.balance.quantity.lt(inputWeight)) throw insufficient();
  await db.$queryRaw`SELECT id FROM product_types WHERE id = ${output.productTypeId}::uuid FOR SHARE`;
  const product = await db.productType.findUnique({
    where: { id: output.productTypeId },
  });
  if (!product?.active)
    throw conflict('DIRECTORY_UNAVAILABLE', 'Выберите активный вид продукции');
  const number = await batchNumber(db, 'PRODUCT');
  const weight = new Prisma.Decimal(output.weight);
  const batch = await db.batch.create({
    data: {
      kind: 'PRODUCT',
      number,
      productTypeId: product.id,
      effectiveDate,
      createdAt,
    },
  });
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
        number,
        batchDate: effectiveDate,
        delta: grams(weight),
      },
    ],
  };
}

export async function postInventory(
  prisma: PrismaClient,
  auth: Auth,
  request: FastifyRequest,
  key: string,
  data: Command,
) {
  auth.origin(request);
  const command = canonical(data);
  const requestHash = createHash('sha256')
    .update(JSON.stringify(command.body))
    .digest('hex');
  const tokenHash = auth.requestHash(request);
  if (!tokenHash) throw unauthorized();
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(
        async (db) => {
          // Lock the account before touching the session so permission changes cannot race posting.
          await db.$queryRaw`SELECT u.id FROM users u JOIN sessions s ON s.user_id = u.id
          WHERE s.token_hash = ${tokenHash} FOR SHARE OF u`;
          const { userId } = await auth.session(request, {
            db,
            role: 'P',
            mutation: true,
          });
          const identity = { userId, route: command.route, key };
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
          await lockBatches(
            db,
            command.route === 'production'
              ? [command.body.inputs[0].batchId]
              : [],
          );
          const [clock] = await db.$queryRaw<
            { instant: Date }[]
          >`SELECT clock_timestamp() AS instant`;
          const today = businessDay(clock!.instant);
          const latest =
            command.route === 'production'
              ? await db.stockMovement.findFirst({
                  where: { batchId: command.body.inputs[0].batchId },
                  orderBy: { createdAt: 'desc' },
                  select: { createdAt: true },
                })
              : null;
          // Preserve ledger order when PostgreSQL timestamps round to the same millisecond.
          const createdAt = new Date(
            Math.max(
              clock!.instant.getTime(),
              (latest?.createdAt.getTime() ?? 0) + 1,
            ),
          );
          if (
            command.body.effectiveDate &&
            command.body.effectiveDate !== today
          ) {
            throw new ApiError(
              400,
              'INVALID_EFFECTIVE_DATE',
              'Проведение доступно за текущий день по Минску',
            );
          }
          const effectiveDate = new Date(today);
          const kind = command.route === 'receipts' ? 'RECEIPT' : 'PRODUCTION';
          const operation = await db.operation.create({
            data: { actorId: userId, kind, effectiveDate, createdAt },
          });
          const prepared =
            command.route === 'receipts'
              ? await prepareReceipt(
                  db,
                  command.body,
                  effectiveDate,
                  createdAt,
                  operation.id,
                )
              : await prepareProduction(
                  db,
                  command.body,
                  effectiveDate,
                  createdAt,
                  operation.id,
                );
          const balances = await applyMovements(
            db,
            operation,
            prepared.changes,
          );
          const result = {
            operationId: operation.id,
            number: prepared.number,
            balances,
          };
          await audit(
            db,
            request,
            `${kind}_POSTED`,
            userId,
            'operation',
            operation.id,
            { number: prepared.number },
          );
          if (kind === 'PRODUCTION') {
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
                  operationId: operation.id,
                  recipientUserId: id,
                  type: 'PRODUCTION_POSTED',
                  status: 'PENDING',
                  attempts: 0,
                  payload: { operationId: operation.id },
                })),
              });
          }
          await db.idempotencyKey.update({
            where: { userId_route_key: identity },
            data: { responseStatus: 201, responseBody: result },
          });
          return result;
        },
        { isolationLevel: 'ReadCommitted', timeout: 10000 },
      );
    } catch (error) {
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
