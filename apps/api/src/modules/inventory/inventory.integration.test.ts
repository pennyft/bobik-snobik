import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildServer } from '../../app/server.js';
import { hashPassword, temporaryPassword } from '../auth/password.js';
import { roleLinks } from '../users/routes.js';
import type { RoleCode } from '@prisma/client';

const ownerUrl = process.env.TEST_DATABASE_URL;
const runtimeUrl = process.env.TEST_RUNTIME_DATABASE_URL;
if (!ownerUrl || !runtimeUrl)
  throw new Error('Both test connection URLs are required');
const db = new PrismaClient({ datasourceUrl: ownerUrl });
const runtime = new PrismaClient({ datasourceUrl: runtimeUrl });
const origin = 'https://inventory.integration.test';
const app = buildServer(undefined, {
  prisma: runtime,
  auth: { origins: [origin], secureCookies: true },
});
const tag = randomUUID();
type Session = { cookie: string; csrf: string };
type Posted = {
  operationId: string;
  number: string;
  balances: { batchId: string; number: string; quantity: string }[];
};
let producer: Session, colleague: Session, sales: Session, accountant: Session;
let materialId: string, supplierId: string, productId: string, adminId: string;
const users: string[] = [];
const route = (
  method: 'GET' | 'POST',
  path: string,
  session: Session,
  body?: object,
  key?: string,
) =>
  app.inject({
    method,
    url: `/api/v1${path}`,
    payload: body,
    headers: {
      origin,
      cookie: session.cookie,
      'x-csrf-token': session.csrf,
      ...(key ? { 'idempotency-key': key } : {}),
    },
  });
const receipt = (weight: string) => ({
  materialTypeId: materialId,
  supplierId,
  weight,
});
const production = (batchId: string, weight: string, output = '0.125') => ({
  inputs: [{ batchId, weight }],
  outputs: [{ productTypeId: productId, weight: output }],
});
async function receive(weight: string) {
  const response = await route(
    'POST',
    '/receipts',
    producer,
    receipt(weight),
    randomUUID(),
  );
  expect(response.statusCode, response.body).toBe(201);
  const result = response.json<Posted>();
  return { ...result, batchId: result.balances[0]!.batchId };
}
async function actor(role: RoleCode, suffix = '') {
  const password = temporaryPassword();
  const login = `${role.toLowerCase()}-${tag}${suffix}`;
  const user = await db.user.create({
    data: {
      loginNormalized: login,
      displayName: `Тест ${role}${suffix}`,
      passwordHash: await hashPassword(password),
      mustChangePassword: false,
      roles: { create: roleLinks([role]) },
    },
  });
  users.push(user.id);
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { origin },
    payload: { login, password },
  });
  expect(response.statusCode).toBe(200);
  const cookie = String(response.headers['set-cookie']).split(';')[0]!;
  const csrf = (
    await app.inject({ url: '/api/v1/auth/csrf', headers: { cookie } })
  ).json<{ csrfToken: string }>().csrfToken;
  return { id: user.id, session: { cookie, csrf } };
}
beforeAll(async () => {
  materialId = (
    await db.materialType.create({
      data: { name: `Сырьё ${tag}`, nameNormalized: tag },
    })
  ).id;
  supplierId = (
    await db.supplier.create({
      data: { name: `Поставщик ${tag}`, nameNormalized: tag },
    })
  ).id;
  productId = (
    await db.productType.create({
      data: { name: `Продукт ${tag}`, nameNormalized: tag },
    })
  ).id;
  producer = (await actor('P', 'a')).session;
  colleague = (await actor('P', 'b')).session;
  sales = (await actor('S')).session;
  accountant = (await actor('B')).session;
  adminId = (await actor('A')).id;
  await db.pushSubscription.create({
    data: {
      userId: adminId,
      endpoint: `https://push.invalid/${tag}`,
      p256dh: 'test',
      auth: 'test',
    },
  });
});
afterAll(async () => {
  await app.close();
  await runtime.$disconnect();
  const ids = (
    await db.operation.findMany({
      where: { actorId: { in: users } },
      select: { id: true },
    })
  ).map((row) => row.id);
  const batches = (
    await db.batch.findMany({
      where: {
        OR: [
          ...(materialId ? [{ materialTypeId: materialId }] : []),
          ...(productId ? [{ productTypeId: productId }] : []),
        ],
      },
      select: { id: true },
    })
  ).map((row) => row.id);
  await db.$transaction([
    db.notificationOutbox.deleteMany({ where: { operationId: { in: ids } } }),
    db.pushSubscription.deleteMany({ where: { userId: { in: users } } }),
    db.stockMovement.deleteMany({ where: { operationId: { in: ids } } }),
    db.stockBalance.deleteMany({ where: { batchId: { in: batches } } }),
    db.receipt.deleteMany({ where: { operationId: { in: ids } } }),
    db.productionInput.deleteMany({ where: { runId: { in: ids } } }),
    db.productionOutput.deleteMany({ where: { runId: { in: ids } } }),
    db.productionRun.deleteMany({ where: { operationId: { in: ids } } }),
    db.operation.deleteMany({ where: { id: { in: ids } } }),
    db.batch.deleteMany({ where: { id: { in: batches } } }),
    db.materialType.deleteMany({
      where: { id: { in: materialId ? [materialId] : [] } },
    }),
    db.supplier.deleteMany({
      where: { id: { in: supplierId ? [supplierId] : [] } },
    }),
    db.productType.deleteMany({
      where: { id: { in: productId ? [productId] : [] } },
    }),
    db.idempotencyKey.deleteMany({ where: { userId: { in: users } } }),
    db.session.deleteMany({ where: { userId: { in: users } } }),
    db.auditLog.deleteMany({ where: { actorId: { in: users } } }),
    db.userRole.deleteMany({ where: { userId: { in: users } } }),
    db.user.deleteMany({ where: { id: { in: users } } }),
  ]);
  await db.$disconnect();
});

it('принимает сырьё с точностью до грамма и рассчитывает остаток из журнала', async () => {
  const row = await receive('300.001');
  expect(row.number).toMatch(/^С-\d{6,}$/);
  expect(row.balances[0]?.quantity).toBe('300.001');
  const list = await route(
    'GET',
    `/batches?kind=RAW&search=${tag}&status=RECEIVED`,
    producer,
  );
  expect(list.statusCode, list.body).toBe(200);
  expect(list.json().items).toContainEqual(
    expect.objectContaining({ id: row.batchId, quantity: '300.001' }),
  );
  const movement = await db.stockMovement.findFirstOrThrow({
    where: { operationId: row.operationId },
  });
  expect(movement.delta.toFixed(3)).toBe('300.001');
  expect(
    await db.auditLog.count({
      where: { entityId: row.operationId, action: 'RECEIPT_POSTED' },
    }),
  ).toBe(1);
});

it('отклоняет роль чтения, архивный справочник, дату и вес вне контракта', async () => {
  expect(
    (await route('POST', '/receipts', accountant, receipt('1'), randomUUID()))
      .statusCode,
  ).toBe(403);
  expect(
    (
      await route(
        'POST',
        '/receipts',
        producer,
        receipt('1.0001'),
        randomUUID(),
      )
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await route(
        'POST',
        '/receipts',
        producer,
        { ...receipt('1'), effectiveDate: '2000-01-01' },
        randomUUID(),
      )
    ).statusCode,
  ).toBe(400);
  expect(
    (await route('POST', '/receipts', producer, receipt('1'))).statusCode,
  ).toBe(400);
  await db.supplier.update({
    where: { id: supplierId },
    data: { active: false },
  });
  try {
    expect(
      (
        await route('POST', '/receipts', producer, receipt('1'), randomUUID())
      ).json().error.code,
    ).toBe('DIRECTORY_UNAVAILABLE');
  } finally {
    await db.supplier.update({
      where: { id: supplierId },
      data: { active: true },
    });
  }
});

it('одновременный повтор нормализованного запроса проводит один раз, результат принадлежит автору', async () => {
  const key = randomUUID();
  const calls = await Promise.all([
    route('POST', '/receipts', producer, receipt('2.000'), key),
    route('POST', '/receipts', producer, receipt('2'), key),
  ]);
  expect(calls.map((response) => response.statusCode)).toEqual([201, 201]);
  expect(calls[0]!.json()).toEqual(calls[1]!.json());
  const { operationId } = calls[0]!.json<Posted>();
  expect(await db.stockMovement.count({ where: { operationId } })).toBe(1);
  expect(
    (await route('POST', '/receipts', producer, receipt('3'), key)).json().error
      .code,
  ).toBe('IDEMPOTENCY_MISMATCH');
  expect(
    (await route('GET', `/operations/by-key/${key}`, producer)).json(),
  ).toEqual(calls[0]!.json());
  expect(
    (await route('GET', `/operations/by-key/${key}`, colleague)).statusCode,
  ).toBe(404);
});

it('двое сотрудников конкурируют за сырьё, из двух расходов проходит один', async () => {
  const { batchId } = await receive('300.000');
  const calls = await Promise.all([
    route(
      'POST',
      '/production',
      producer,
      production(batchId, '200.000'),
      randomUUID(),
    ),
    route(
      'POST',
      '/production',
      colleague,
      production(batchId, '200.000'),
      randomUUID(),
    ),
  ]);
  expect(calls.map((response) => response.statusCode).sort()).toEqual([
    201, 409,
  ]);
  expect(
    calls.find((response) => response.statusCode === 409)?.json().error.code,
  ).toBe('INSUFFICIENT_STOCK');
  expect(await db.productionInput.count({ where: { batchId } })).toBe(1);
  const balance = await db.stockBalance.findUniqueOrThrow({
    where: { batchId },
  });
  const ledger = await db.stockMovement.aggregate({
    where: { batchId },
    _sum: { delta: true },
  });
  expect(balance.quantity.toFixed(3)).toBe('100.000');
  expect(balance.quantity.equals(ledger._sum.delta!)).toBe(true);
});

it('недостаточный остаток отклоняет операцию целиком', async () => {
  const { batchId } = await receive('0.001');
  const key = randomUUID();
  const response = await route(
    'POST',
    '/production',
    producer,
    production(batchId, '0.002'),
    key,
  );
  expect(response.statusCode).toBe(409);
  expect(await db.idempotencyKey.count({ where: { key } })).toBe(0);
  expect(await db.productionInput.count({ where: { batchId } })).toBe(0);
  expect(await db.stockMovement.count({ where: { batchId } })).toBe(1);
});

it('откатывает уже подготовленные документы и номер результата при обнаружении расхождения журнала', async () => {
  const { batchId } = await receive('3');
  await db.stockBalance.update({
    where: { batchId },
    data: { quantity: '4.000' },
  });
  const key = randomUUID();
  const before = await db.batch.count({ where: { productTypeId: productId } });
  try {
    const response = await route(
      'POST',
      '/production',
      producer,
      production(batchId, '1'),
      key,
    );
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('STOCK_INCONSISTENT');
    expect(await db.productionInput.count({ where: { batchId } })).toBe(0);
    expect(await db.batch.count({ where: { productTypeId: productId } })).toBe(
      before,
    );
    expect(await db.idempotencyKey.count({ where: { key } })).toBe(0);
  } finally {
    await db.stockBalance.update({
      where: { batchId },
      data: { quantity: '3.000' },
    });
  }
  expect(
    (
      await route(
        'POST',
        '/production',
        producer,
        production(batchId, '1'),
        key,
      )
    ).statusCode,
  ).toBe(201);
});

it('выпускает, связывает партии, записывает аудит и outbox без утечки для отгрузок', async () => {
  const raw = await receive('3.003');
  const response = await route(
    'POST',
    '/production',
    producer,
    production(raw.batchId, '3.003'),
    randomUUID(),
  );
  expect(response.statusCode, response.body).toBe(201);
  const run = response.json<Posted>();
  const finished = run.balances.find((row) => row.number.startsWith('Г-'))!;
  expect(finished.quantity).toBe('0.125');
  expect(
    (await route('GET', `/batches/${finished.batchId}`, accountant)).json()
      .sources,
  ).toEqual([
    expect.objectContaining({ batchId: raw.batchId, weight: '3.003' }),
  ]);
  const traced = (
    await route('GET', `/batches/${raw.batchId}`, producer)
  ).json();
  expect(traced.status).toBe('CONSUMED');
  expect(traced.products).toEqual([
    expect.objectContaining({ batchId: finished.batchId }),
  ]);
  expect(
    (await route('GET', `/batches/${raw.batchId}/history`, producer))
      .json()
      .items.map((x: { delta: string }) => x.delta),
  ).toEqual(['3.003', '-3.003']);
  expect(
    (
      await route('GET', `/production?batchId=${raw.batchId}`, accountant)
    ).json().total,
  ).toBe(1);
  expect(
    (await route('GET', `/batches/${raw.batchId}`, sales)).statusCode,
  ).toBe(404);
  expect((await route('GET', '/batches?kind=RAW', sales)).statusCode).toBe(403);
  expect((await route('GET', '/production', sales)).statusCode).toBe(403);
  expect(
    (await route('GET', `/batches/${finished.batchId}`, sales)).json(),
  ).not.toHaveProperty('sources');
  expect(
    (await route('GET', `/batches/${finished.batchId}/history`, sales)).json()
      .total,
  ).toBe(0);
  expect(
    await db.auditLog.count({
      where: { entityId: run.operationId, action: 'PRODUCTION_POSTED' },
    }),
  ).toBe(1);
  expect(
    await db.notificationOutbox.count({
      where: { operationId: run.operationId, recipientUserId: adminId },
    }),
  ).toBe(1);
  await expect(
    runtime.stockMovement.deleteMany({
      where: { operationId: run.operationId },
    }),
  ).rejects.toThrow();
  await expect(
    runtime.batch.update({
      where: { id: finished.batchId },
      data: { id: finished.batchId },
    }),
  ).rejects.toThrow();
});
