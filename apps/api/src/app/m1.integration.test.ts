import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword, temporaryPassword } from '../modules/auth/password.js';
import { roleLinks } from '../modules/users/routes.js';
import { buildServer } from './server.js';

const url = process.env.TEST_DATABASE_URL;
const runtimeUrl = process.env.TEST_RUNTIME_DATABASE_URL;
if (!url || !runtimeUrl)
  throw new Error(
    'TEST_DATABASE_URL and TEST_RUNTIME_DATABASE_URL are required',
  );
const db = new PrismaClient({ datasourceUrl: url });
const runtime = new PrismaClient({ datasourceUrl: runtimeUrl });
const origin = 'https://bobik.integration.test';
const app = buildServer(undefined, {
  prisma: runtime,
  auth: { origins: [origin], secureCookies: true },
});
const password = temporaryPassword();
const login = `m1-${randomUUID()}`;
let adminId: string;
const staffIds: string[] = [];
const directoryIds: string[] = [];
const batches: string[] = [];
const operations: string[] = [];
const prefix = '/api/v1';
type Session = { cookie: string; csrf: string };
type Method = 'GET' | 'POST' | 'PATCH';

const request = (
  method: Method,
  path: string,
  session?: Session,
  payload?: object,
  requestOrigin = origin,
) =>
  app.inject({
    method,
    url: prefix + path,
    headers: {
      origin: requestOrigin,
      ...(session
        ? { cookie: session.cookie, 'x-csrf-token': session.csrf }
        : {}),
    },
    payload,
  });

async function loginAs(username: string, secret: string): Promise<Session> {
  const res = await request('POST', '/auth/login', undefined, {
    login: username,
    password: secret,
  });
  expect(res.statusCode).toBe(200);
  const setCookie = String(res.headers['set-cookie']);
  expect(setCookie).toContain('; HttpOnly; SameSite=Lax;');
  expect(setCookie).toContain('; Secure');
  const cookie = setCookie.split(';')[0] ?? '';
  const csrf = await app.inject({
    url: prefix + '/auth/csrf',
    headers: { cookie },
  });
  expect(csrf.statusCode).toBe(200);
  return { cookie, csrf: csrf.json().csrfToken };
}

beforeAll(async () => {
  const user = await db.user.create({
    data: {
      loginNormalized: login,
      displayName: 'Тестовый администратор',
      passwordHash: await hashPassword(password),
      mustChangePassword: false,
      roles: { create: roleLinks(['A']) },
    },
  });
  adminId = user.id;
});

afterAll(async () => {
  const userIds = [adminId, ...staffIds].filter(Boolean);
  await app.close();
  await runtime.$disconnect();
  await db.$transaction([
    db.stockBalance.deleteMany({ where: { batchId: { in: batches } } }),
    db.stockMovement.deleteMany({ where: { operationId: { in: operations } } }),
    db.productionInput.deleteMany({ where: { runId: { in: operations } } }),
    db.productionOutput.deleteMany({ where: { runId: { in: operations } } }),
    db.productionRun.deleteMany({ where: { operationId: { in: operations } } }),
    db.operation.deleteMany({ where: { id: { in: operations } } }),
    db.batch.deleteMany({ where: { id: { in: batches } } }),
    db.materialType.deleteMany({ where: { id: { in: directoryIds } } }),
    db.productType.deleteMany({ where: { id: { in: directoryIds } } }),
    db.session.deleteMany({ where: { userId: { in: userIds } } }),
    db.auditLog.deleteMany({ where: { actorId: { in: userIds } } }),
    db.userRole.deleteMany({ where: { userId: { in: userIds } } }),
    db.user.deleteMany({ where: { id: { in: userIds } } }),
  ]);
  await db.$disconnect();
});

describe.sequential('M1 на PostgreSQL', () => {
  let admin: Session;
  let employee: Session;
  let userId: string;
  let directoryId: string;
  const username = `staff-${randomUUID()}`;
  const newPass = temporaryPassword();

  it('проверяет права runtime на добавление аудита и защиту журнала', async () => {
    const [permissions] = await runtime.$queryRaw<
      { append: boolean; edit: boolean; remove: boolean; post: boolean }[]
    >`
      SELECT has_table_privilege(current_user, 'audit_logs', 'INSERT') AS append,
             has_table_privilege(current_user, 'audit_logs', 'UPDATE') AS edit,
             has_table_privilege(current_user, 'stock_movements', 'DELETE') AS remove,
             has_table_privilege(current_user, 'stock_movements', 'INSERT') AS post
    `;
    expect(permissions).toEqual({
      append: true,
      edit: false,
      remove: false,
      post: true,
    });
  });

  it('описывает пути, схемы запросов и защиту сессии в OpenAPI', async () => {
    const document = (await request('GET', '/openapi.json')).json();
    expect(Object.keys(document.paths)).toEqual(
      expect.arrayContaining([
        '/api/v1/auth/login',
        '/api/v1/users/{id}',
        '/api/v1/directories/{type}',
      ]),
    );
    expect(document.paths['/api/v1/auth/login'].post).toMatchObject({
      security: [],
      requestBody: {
        content: {
          'application/json': { schema: { required: ['login', 'password'] } },
        },
      },
    });
    expect(document.paths['/api/v1/users/{id}'].patch.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'id', in: 'path', required: true }),
        expect.objectContaining({
          name: 'X-CSRF-Token',
          in: 'header',
          required: true,
        }),
      ]),
    );
  });

  it('хранит хеш токена, проверяет Origin и возвращает единообразный отказ', async () => {
    const foreign = await request(
      'POST',
      '/auth/login',
      undefined,
      { login, password },
      'https://foreign.test',
    );
    expect(foreign.statusCode).toBe(403);
    const known = await request('POST', '/auth/login', undefined, {
      login,
      password: 'wrong',
    });
    const unknown = await request('POST', '/auth/login', undefined, {
      login: 'nonexistent',
      password: 'wrong',
    });
    expect(known.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(known.json().error.message).toBe(unknown.json().error.message);
    admin = await loginAs(login.toUpperCase(), password);
    const stored = await db.session.findFirstOrThrow({
      where: { userId: adminId },
    });
    expect(stored.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(admin.cookie).not.toContain(stored.tokenHash);
    const me = await request('GET', '/auth/me', admin);
    expect(me.headers['cache-control']).toBe('no-store');
    expect(me.json()).not.toHaveProperty('user.passwordHash');
  });

  it('не блокирует последовательные успешные входы', async () => {
    for (let i = 0; i < 11; i++) await loginAs(login, password);
  });
  it('ограничивает перебор паролей по логину', async () => {
    const name = `unknown-${randomUUID()}`;
    for (let i = 0; i < 10; i++) {
      expect(
        (
          await request('POST', '/auth/login', undefined, {
            login: name,
            password: 'wrong',
          })
        ).statusCode,
      ).toBe(401);
    }
    expect(
      (
        await request('POST', '/auth/login', undefined, {
          login: name,
          password: 'wrong',
        })
      ).statusCode,
    ).toBe(429);
  });

  it('защищает последнего администратора и проверяет CSRF', async () => {
    expect(
      (
        await request(
          'PATCH',
          `/users/${adminId}`,
          { ...admin, csrf: 'bad' },
          { active: false },
        )
      ).statusCode,
    ).toBe(403);
    expect(
      (await request('PATCH', `/users/${adminId}`, admin, { active: false }))
        .statusCode,
    ).toBe(409);
    expect(
      (await request('PATCH', `/users/${adminId}`, admin, { roles: ['P'] }))
        .statusCode,
    ).toBe(409);
  });

  it('создаёт сотрудника с несколькими ролями и заставляет сменить пароль', async () => {
    const payload = {
      login: username,
      displayName: 'Тестовый сотрудник',
      roles: ['P', 'S'],
    };
    const created = await request('POST', '/users', admin, payload);
    expect(created.statusCode).toBe(201);
    const { user, temporaryPassword: initial } = created.json();
    userId = user.id;
    staffIds.push(userId);
    expect(
      (
        await request('POST', '/users', admin, {
          ...payload,
          login: username.toUpperCase(),
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (await request('POST', '/users', admin, { ...payload, roles: [] }))
        .statusCode,
    ).toBe(400);
    const first = await loginAs(username, initial);
    const second = await loginAs(username, initial);
    expect(
      (await request('GET', '/directories/customers', first)).json().error.code,
    ).toBe('PASSWORD_CHANGE_REQUIRED');
    const changed = await request('POST', '/auth/change-password', first, {
      oldPassword: initial,
      newPassword: newPass,
    });
    expect(changed.statusCode).toBe(204);
    expect(String(changed.headers['set-cookie']).startsWith(first.cookie)).toBe(
      false,
    );
    expect((await request('GET', '/auth/me', first)).statusCode).toBe(401);
    expect((await request('GET', '/auth/me', second)).statusCode).toBe(401);
    employee = await loginAs(username, newPass);
    expect((await request('GET', '/auth/me', employee)).json().roles).toEqual([
      'P',
      'S',
    ]);
  });

  it('объединяет права и запрещает прямые вызовы администратора и неизвестные справочники', async () => {
    expect(
      (await request('GET', '/directories/customers', employee)).statusCode,
    ).toBe(200);
    expect(
      (await request('GET', '/directories/material-types', employee))
        .statusCode,
    ).toBe(200);
    expect((await request('GET', '/users', employee)).statusCode).toBe(403);
    expect(
      (
        await request('POST', '/directories/customers', employee, {
          name: 'Запрещено',
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await request('GET', '/directories/unknown', admin)).statusCode,
    ).toBe(400);
    const changed = await request('PATCH', `/users/${userId}`, admin, {
      roles: ['S'],
    });
    expect(changed.statusCode).toBe(200);
    expect((await request('GET', '/auth/me', employee)).statusCode).toBe(401);
    employee = await loginAs(username, newPass);
    expect(
      (await request('GET', '/directories/material-types', employee))
        .statusCode,
    ).toBe(403);
  });

  it('создаёт, ищет и архивирует справочники с нормализованной уникальностью', async () => {
    const name = `Сырьё ${randomUUID()}`;
    const created = await request(
      'POST',
      '/directories/material-types',
      admin,
      { name },
    );
    expect(created.statusCode).toBe(201);
    directoryId = created.json().id;
    directoryIds.push(directoryId);
    expect(
      (
        await request('POST', '/directories/material-types', admin, {
          name: name.toUpperCase(),
        })
      ).statusCode,
    ).toBe(409);
    const patched = await request(
      'PATCH',
      `/directories/material-types/${directoryId}`,
      admin,
      { name: `${name} архив`, active: false },
    );
    expect(patched.json().active).toBe(false);
    const update = await db.auditLog.findFirstOrThrow({
      where: { entityId: directoryId, action: 'DIRECTORY_UPDATED' },
    });
    expect(update.safeDetails).toEqual({
      before: { name, active: true },
      after: { name: name + ' архив', active: false },
    });
    const found = await request(
      'GET',
      `/directories/material-types?pageSize=1&search=${encodeURIComponent(name)}`,
      admin,
    );
    expect(found.json()).toMatchObject({
      total: 1,
      items: [{ id: directoryId, active: false }],
    });
  });

  it('проверяет idle и абсолютное истечение сессий', async () => {
    const idle = await loginAs(username, newPass);
    await db.session.updateMany({
      where: { userId },
      data: { lastSeenAt: new Date(Date.now() - 13 * 3600_000) },
    });
    expect((await request('GET', '/auth/me', idle)).statusCode).toBe(401);
    const expired = await loginAs(username, newPass);
    await db.session.updateMany({
      where: { userId },
      data: { expiresAt: new Date(0) },
    });
    expect((await request('GET', '/auth/me', expired)).statusCode).toBe(401);
  });

  it('отзывает сессии при выходе, сбросе пароля и блокировке, аудит не содержит пароль', async () => {
    const initial = await loginAs(username, newPass);
    expect((await request('POST', '/auth/logout', initial)).statusCode).toBe(
      204,
    );
    expect((await request('GET', '/auth/me', initial)).statusCode).toBe(401);
    const previous = await loginAs(username, newPass);
    const reset = await request(
      'POST',
      `/users/${userId}/reset-password`,
      admin,
    );
    expect(reset.statusCode).toBe(200);
    expect((await request('GET', '/auth/me', previous)).statusCode).toBe(401);
    const temporary = reset.json().temporaryPassword;
    const issued = await loginAs(username, temporary);
    expect(
      (await request('PATCH', `/users/${userId}`, admin, { active: false }))
        .statusCode,
    ).toBe(200);
    expect((await request('GET', '/auth/me', issued)).statusCode).toBe(401);
    expect(
      (
        await request('POST', '/auth/login', undefined, {
          login: username,
          password: temporary,
        })
      ).statusCode,
    ).toBe(401);
    const log = await db.auditLog.findMany({ where: { entityId: userId } });
    expect(log.map((row) => row.action)).toContain('PASSWORD_RESET');
    expect(JSON.stringify(log)).not.toContain(temporary);
  });

  it('сохраняет граммы и трассировку, запрещает неверный вид партии и сохраняет ссылки', async () => {
    const effectiveDate = new Date('2026-12-12');
    const productType = await db.productType.create({
      data: { name: login, nameNormalized: login },
    });
    directoryIds.push(productType.id);
    await expect(
      db.batch.create({
        data: {
          number: randomUUID(),
          kind: 'PRODUCT',
          effectiveDate,
          materialTypeId: directoryId,
        },
      }),
    ).rejects.toThrow();
    const raw = await db.batch.create({
      data: {
        number: randomUUID(),
        kind: 'RAW',
        effectiveDate,
        materialTypeId: directoryId,
      },
    });
    const product = await db.batch.create({
      data: {
        number: randomUUID(),
        id: productType.id,
        kind: 'PRODUCT',
        effectiveDate,
        productTypeId: productType.id,
      },
    });
    batches.push(raw.id, product.id);
    const operation = await db.operation.create({
      data: { kind: 'PRODUCTION', effectiveDate, actorId: adminId },
    });
    operations.push(operation.id);
    await db.productionRun.create({
      data: { operationId: operation.id, number: randomUUID() },
    });
    await expect(
      db.productionInput.create({
        data: {
          runId: operation.id,
          batchId: product.id,
          weight: '0.001',
          batchSnapshot: product.number,
        },
      }),
    ).rejects.toThrow();
    await db.productionInput.create({
      data: {
        runId: operation.id,
        batchId: raw.id,
        weight: '1.003',
        batchSnapshot: raw.number,
      },
    });
    await db.productionOutput.create({
      data: {
        runId: operation.id,
        batchId: product.id,
        weight: '0.001',
        batchSnapshot: product.number,
        productSnapshot: productType.name,
      },
    });
    const lineage = await db.productionRun.findUniqueOrThrow({
      where: { operationId: operation.id },
      include: {
        inputs: { include: { batch: true } },
        outputs: { include: { batch: true } },
      },
    });
    expect(lineage.inputs[0]?.batch.id).toBe(raw.id);
    expect(lineage.outputs[0]?.weight.toFixed(3)).toBe('0.001');
    await expect(
      db.stockBalance.create({ data: { batchId: raw.id, quantity: '-0.001' } }),
    ).rejects.toThrow();
    await expect(
      db.stockMovement.create({
        data: {
          operationId: operation.id,
          batchId: raw.id,
          delta: '0',
          effectiveDate,
        },
      }),
    ).rejects.toThrow();
    await expect(
      db.materialType.delete({ where: { id: directoryId } }),
    ).rejects.toThrow();
  });

  it('сохраняет активного администратора при конкурентной блокировке', async () => {
    const name = `admin-${randomUUID()}`;
    const secret = temporaryPassword();
    const second = await db.user.create({
      data: {
        loginNormalized: name,
        displayName: 'Второй администратор',
        mustChangePassword: false,
        passwordHash: await hashPassword(secret),
        roles: { create: roleLinks(['A']) },
      },
    });
    staffIds.push(second.id);
    const otherAdmin = await loginAs(name, secret);
    const results = await Promise.all([
      request('PATCH', `/users/${second.id}`, admin, { active: false }),
      request('PATCH', `/users/${adminId}`, otherAdmin, { active: false }),
    ]);
    expect(results.map((result) => result.statusCode).sort()).toEqual([
      200, 401,
    ]);
    expect(
      await db.user.count({
        where: {
          id: { in: [adminId, second.id] },
          active: true,
        },
      }),
    ).toBe(1);
  });
});
