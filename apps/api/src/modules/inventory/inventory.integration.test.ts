import { randomUUID } from 'node:crypto';
import { PrismaClient, type RoleCode } from '@prisma/client';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildServer } from '../../app/server.js';
import { hashPassword, temporaryPassword } from '../auth/password.js';
import { roleLinks } from '../users/routes.js';
import { businessDay } from './service.js';
import Fastify from 'fastify';
import { registerErrors } from '../../lib/http.js';
import { createAuth } from '../auth/session.js';
import { registerPush } from '../push/routes.js';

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
let producer: Session, colleague: Session, sales: Session;
let materialId: string, supplierId: string, productId: string, adminId: string;
let admin: Session, customerId: string;
const users: string[] = [];
const day = (offset: number) =>
  businessDay(new Date(Date.now() + offset * 86400000));

it('разрешает подписку только администратору и отзывает её при выходе с устройства', async () => {
  const push = Fastify();
  registerErrors(push);
  registerPush(
    push,
    runtime,
    createAuth(runtime, { origins: [origin], secureCookies: true }),
    {
      subject: 'mailto:push@example.invalid',
      publicKey: 'integration',
      privateKey: 'integration',
    },
  );
  const endpoint = `https://fcm.googleapis.com/fcm/send/${randomUUID()}`;
  const device = (await actor('A', '-push')).session;
  const key = Buffer.alloc(65, 4).toString('base64url');
  const authKey = Buffer.alloc(16, 1).toString('base64url');
  const subscribe = (session: Session, address = endpoint) =>
    push.inject({
      method: 'POST',
      url: '/push/subscriptions',
      headers: { cookie: session.cookie, 'x-csrf-token': session.csrf, origin },
      payload: { endpoint: address, p256dh: key, auth: authKey },
    });
  try {
    expect((await subscribe(producer)).statusCode).toBe(403);
    expect(
      (await subscribe(device, 'https://127.0.0.1/private')).statusCode,
    ).toBe(400);
    const status = async (session: Session) =>
      await push.inject({
        method: 'POST',
        url: '/push/status',
        headers: {
          cookie: session.cookie,
          'x-csrf-token': session.csrf,
          origin,
        },
        payload: { endpoint },
      });
    expect((await subscribe(device)).statusCode).toBe(204);
    expect((await status(device)).json().active).toBe(true);
    expect((await status(admin)).json().active).toBe(false);
    expect((await status(producer)).statusCode).toBe(403);
    expect((await subscribe(admin)).statusCode).toBe(403);
    expect(
      (await db.pushSubscription.findUniqueOrThrow({ where: { endpoint } }))
        .active,
    ).toBe(true);
    expect(
      (await route('POST', '/auth/logout', device, { endpoint })).statusCode,
    ).toBe(204);
    expect(
      (await db.pushSubscription.findUniqueOrThrow({ where: { endpoint } }))
        .active,
    ).toBe(false);
  } finally {
    await push.close();
  }
});

import { skuVersion, stockVersion } from './expenses.js';
const versions = new Map<string, string>();
async function supply(
  items: { skuId: string; packs: number }[],
  effectiveDate?: string,
) {
  const rows = await Promise.all(
    items.map(async (x) => {
      const sku = await db.sku.findUniqueOrThrow({ where: { id: x.skuId } });
      versions.set(sku.id, stockVersion(sku));
      return {
        ...x,
        productTypeId: sku.productTypeId,
        version: skuVersion(sku),
      };
    }),
  );
  return posted(
    await post('/packing', effectiveDate ? admin : producer, {
      items: rows,
      effectiveDate,
    }),
  );
}
const supplyGrams = (skuId: string, packs: number, effectiveDate?: string) =>
  supply([{ skuId, packs }], effectiveDate);
const ship = (...items: { batchId: string; weight: string }[]) => ({
  customerId,
  items: items.map((x) => ({
    skuId: x.batchId,
    version: versions.get(x.batchId.toLowerCase()),
    packs: Math.round(Number(x.weight) * 1000),
  })),
});
const writeOff = (
  batchId: string,
  weight: string,
  reason = 'Контроль качества',
) => ({ batchId, weight, reason });
const post = (
  path: string,
  session: Session,
  payload: object,
  key = randomUUID(),
) => route('POST', path, session, payload, key);
const stock = async (batchId: string) =>
  (
    await db.stockBalance.findUniqueOrThrow({ where: { batchId } })
  ).quantity.toFixed(3);
async function posted(response: Awaited<ReturnType<typeof post>>) {
  expect(response.statusCode, response.body).toBe(201);
  return response.json<Posted>();
}
// Fixture for already posted V1.1 documents. No legacy production endpoint is enabled.
async function legacyRun(
  batchId: string,
  input: string,
  output: string,
  date: string,
  number = 'Г-архив',
) {
  return db.$transaction(async (tx) => {
    const effectiveDate = new Date(date);
    const source = await tx.batch.findUniqueOrThrow({ where: { id: batchId } });
    const product = await tx.productType.findUniqueOrThrow({
      where: { id: productId },
    });
    const op = await tx.operation.create({
      data: { kind: 'PRODUCTION', actorId: adminId, effectiveDate },
    });
    const createdAt = op.createdAt;
    await tx.batch.create({
      data: {
        id: productId,
        productTypeId: productId,
        kind: 'PRODUCT',
        number: product.name,
        effectiveDate,
        createdAt,
      },
    });
    await tx.productionRun.create({
      data: {
        operationId: op.id,
        number,
        inputs: {
          create: { batchId, batchSnapshot: source.number, weight: input },
        },
        outputs: {
          create: {
            batchId: productId,
            productSnapshot: product.name,
            batchSnapshot: number,
            weight: output,
          },
        },
      },
    });
    await tx.stockMovement.createMany({
      data: [
        { batchId, delta: '-' + input },
        { batchId: productId, delta: output },
      ].map((line) => ({
        ...line,
        createdAt,
        effectiveDate,
        operationId: op.id,
      })),
    });
    await tx.stockBalance.update({
      where: { batchId },
      data: { quantity: { decrement: input }, updatedAt: createdAt },
    });
    await tx.stockBalance.create({
      data: { batchId: productId, quantity: output, updatedAt: createdAt },
    });
    return {
      operationId: op.id,
      number,
      balances: [
        {
          batchId,
          number: source.number,
          quantity: await tx.stockBalance
            .findUniqueOrThrow({ where: { batchId } })
            .then((b) => b.quantity.toFixed(3)),
        },
        { batchId: productId, number: product.name, quantity: output },
      ],
    };
  });
}
const loadOven = (batchId: string, weight: string, session = producer) =>
  post('/oven-loads', session, { batchId, weight }).then(posted);
async function dry(
  batchId: string,
  input: string,
  weight: string,
  batchNumber?: string,
  session = producer,
  target = productId,
) {
  const load = await loadOven(batchId, input, session);
  return posted(
    await post('/drying', session, {
      ovenId: load.balances[1]!.batchId,
      productTypeId: target,
      weight,
      batchNumber,
    }),
  );
}

async function output(weight = '500', effectiveDate?: string) {
  await createPair();
  if (effectiveDate) {
    const raw = await posted(
      await post('/admin/operations', admin, {
        kind: 'RECEIPT',
        payload: { ...receipt('3000'), effectiveDate },
      }),
    );
    const run = await legacyRun(
      raw.balances[0]!.batchId,
      '3000',
      weight,
      effectiveDate,
    );
    return {
      ...run,
      batchId: run.balances[1]!.batchId,
      receiptId: raw.operationId,
    };
  }
  const raw = await receive('3000');
  const run = await dry(raw.batchId, '3000', weight);
  return {
    ...run,
    batchId: run.balances[1]!.batchId,
    receiptId: raw.operationId,
  };
}

it('проверяет вес выпуска с точностью до грамма во всех способах проведения', async () => {
  const raw = await receive('1.005');
  const smaller = await dry(raw.batchId, '0.002', '0.001');
  expect(await stock(smaller.balances[1]!.batchId)).toBe('0.001');
  const equal = await dry(raw.batchId, '0.003', '0.003');
  expect(await stock(equal.balances[1]!.batchId)).toBe('0.004');
  expect(await stock(raw.batchId)).toBe('1.000');

  const target = productId;
  const ovenId = (await loadOven(raw.batchId, '0.999')).balances[1]!.batchId;
  const backdated = await output('500', day(-4));
  const oldRaw = backdated.balances[0]!.batchId;
  const invalid = production(oldRaw, '3000', '3000.001');
  const correction = {
    originalOperationId: backdated.operationId,
    reason: 'Уточнение веса',
    replacement: { kind: 'PRODUCTION', payload: invalid },
  };
  const movements = await db.stockMovement.count();
  const operations = await db.operation.count();
  for (const response of [
    await post('/drying', producer, {
      ovenId,
      productTypeId: target,
      weight: '1.000',
    }),
    await post('/corrections/preview', admin, correction),
    await post('/corrections', admin, correction),
  ]) {
    expect(response.statusCode, response.body).toBe(400);
    expect(response.json().error.message).toBe(
      'Вес готовой продукции не может превышать вес израсходованного сырья',
    );
  }
  for (const body of [
    production(raw.batchId, '0', '0.001'),
    production(raw.batchId, '0.001', '0'),
  ])
    expect((await post('/production', producer, body)).statusCode).toBe(400);
  expect(
    (
      await post('/admin/operations', admin, {
        kind: 'PRODUCTION',
        payload: { ...invalid, effectiveDate: day(-3) },
      })
    ).json().error.code,
  ).toBe('DRYING_REQUIRED');
  const insufficient = await post('/oven-loads', producer, {
    batchId: raw.batchId,
    weight: '1.001',
  });
  expect(insufficient.statusCode).toBe(409);
  expect(insufficient.json().error.code).toBe('INSUFFICIENT_STOCK');
  expect(await db.stockMovement.count()).toBe(movements);
  expect(await db.operation.count()).toBe(operations);
  expect(await stock(raw.batchId)).toBe('0.001');
  expect(await stock(ovenId)).toBe('0.999');
  expect(await stock(backdated.batchId)).toBe('500.000');
});

it('сверяет исторические остатки, отгрузки, списания и движение с журналом и ограничивает доступ к отчётам', async () => {
  const run = await output('500.123', day(-3));
  await supplyGrams(run.batchId, 200002, day(-2));
  const shipment = {
    ...ship({ batchId: run.batchId, weight: '200.002' }),
    effectiveDate: day(-2),
  };
  await posted(
    await post('/admin/operations', admin, {
      kind: 'SHIPMENT',
      payload: shipment,
    }),
  );
  await posted(
    await post('/write-offs', sales, writeOff(run.batchId, '5.001')),
  );
  const report = async (type: string, query = '') => {
    const response = await route(
      'GET',
      `/reports/${type}?batchId=${run.batchId}${query}`,
      admin,
    );
    expect(response.statusCode, response.body).toBe(200);
    return response.json();
  };
  expect((await report('balances', `&dateTo=${day(-3)}`)).weight).toBe(
    '500.123',
  );
  expect((await report('balances')).weight).toBe('295.120');
  expect((await report('batch-movement')).total).toBe(3);
  const shipments = await report(
    'shipments',
    `&dateFrom=${day(-2)}&dateTo=${day(-2)}`,
  );
  expect(shipments.weight).toBe('200.002');
  expect(shipments.groups).toEqual([
    { name: expect.any(String), weight: '200.002' },
  ]);
  expect((await report('write-offs')).weight).toBe('5.001');
  for (const path of [
    '/reports/balances',
    '/reports/balances/export?format=pdf',
    '/audit/actors',
  ])
    expect((await route('GET', path, producer)).statusCode).toBe(403);
});

it('собирает пять разделов, разделяет показатели в сводке и экспортирует те же строки', async () => {
  await createPair();
  const backdate = (kind: string, payload: object, offset: number) =>
    post('/admin/operations', admin, {
      kind,
      payload: { ...payload, effectiveDate: day(offset) },
    }).then(posted);
  const raw = (await backdate('RECEIPT', receipt('3000.123'), -30))
    .balances[0]!;
  const finished = (
    await legacyRun(raw.batchId, '2000.023', '500.004', day(-29))
  ).balances[1]!;
  await supplyGrams(finished.batchId, 200002, day(-28));
  await backdate(
    'SHIPMENT',
    ship({ batchId: finished.batchId, weight: '200.002' }),
    -28,
  );
  await backdate('WRITE_OFF', writeOff(raw.batchId, '7.003'), -27);
  const written = await backdate(
    'WRITE_OFF',
    writeOff(finished.batchId, '5.001'),
    -27,
  );
  await posted(
    await post('/corrections', admin, {
      originalOperationId: written.operationId,
      effectiveDate: day(-26),
      reason: 'Контрольное взвешивание',
    }),
  );
  await backdate('WRITE_OFF', writeOff(finished.batchId, '1.002'), -25);
  const before = await stock(finished.batchId);
  expect(before).toBe('299.000');
  const base = `dateFrom=${day(-29)}&dateTo=${day(-26)}&sections=receipts,production,shipments,write-offs,balances`;
  const response = await route('GET', `/reports/combined?${base}`, admin);
  expect(response.statusCode, response.body).toBe(200);
  const report = response.json();
  expect(
    report.sections.map((section: { total: number }) => section.total),
  ).toEqual([0, 2, 1, 1, 2]);
  expect(
    report.sections.map((section: { metrics: { weight: string }[] }) =>
      section.metrics.map((metric) => metric.weight),
    ),
  ).toEqual([
    ['0.000'],
    ['2000.023', '500.004'],
    ['200.002'],
    ['7.003', '0.000'],
    ['993.097', '300.002'],
  ]);
  for (const [index, type] of [
    [3, 'write-offs'],
    [4, 'balances'],
  ] as const) {
    const single = (
      await route(
        'GET',
        '/reports/' + type + '?dateFrom=' + day(-29) + '&dateTo=' + day(-26),
        admin,
      )
    ).json();
    expect(single.metrics).toEqual(report.sections[index].metrics);
    expect(single.weight).toBeUndefined();
    if (index === 3)
      expect(
        single.rows.some((row: { cells: string[] }) =>
          row.cells.includes('Сторно'),
        ),
      ).toBe(false);
  }
  expect(report.sections[1].weight).toBeUndefined();
  expect(report.sections[4].weight).toBeUndefined();
  expect(
    report.sections[3].rows.some((row: { cells: string[] }) =>
      row.cells.includes('-5.001'),
    ),
  ).toBe(false);
  expect(await stock(finished.batchId)).toBe(before);
  const spreadsheet = await route(
    'GET',
    `/reports/combined/export?${base}&format=xlsx`,
    admin,
  );
  expect(spreadsheet.statusCode).toBe(200);
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(new Uint8Array(spreadsheet.rawPayload).buffer);
  expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([
    'Сводка',
    'Приёмка сырья',
    'Производство',
    'Отгрузки за период',
    'Списания за период',
    'Остатки на дату',
  ]);
  const productionSheet = workbook.getWorksheet('Производство');
  expect([
    productionSheet?.getCell('H4').value,
    productionSheet?.getCell('H5').value,
  ]).toEqual(expect.arrayContaining([2000.023, 500.004]));
  const pdf = await route(
    'GET',
    `/reports/combined/export?${base}&format=pdf`,
    admin,
  );
  expect(pdf.statusCode).toBe(200);
  expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  expect(
    pdf.rawPayload.toString('latin1').match(/\/Type \/Page\b/g),
  ).toHaveLength(5);
  expect(await stock(finished.batchId)).toBe(before);
}, 20_000);

it('проверяет фильтры отдельных разделов, пустые отчёты и права администратора', async () => {
  const run = await output('125.011', day(-18));
  const period = `dateFrom=${day(-18)}&dateTo=${day(-18)}`;
  const preview = async (filters: string) => {
    const response = await route(
      'GET',
      `/reports/combined?${period}&${filters}`,
      admin,
    );
    expect(response.statusCode, response.body).toBe(200);
    return response.json().sections[0];
  };
  const receipt = await preview(`sections=receipts&supplierId=${supplierId}`);
  expect(receipt.metrics[0].weight).toBe('3000.000');
  expect(
    (await preview(`sections=receipts&supplierId=${randomUUID()}`)).total,
  ).toBe(0);
  expect(
    (
      await preview(
        `sections=production&productTypeId=${productId}&batchId=${run.batchId}`,
      )
    ).total,
  ).toBe(2);
  expect(
    (await preview(`sections=production&productTypeId=${randomUUID()}`)).total,
  ).toBe(0);
  await supplyGrams(run.batchId, 10001, day(-18));
  await posted(
    await post('/admin/operations', admin, {
      kind: 'SHIPMENT',
      payload: {
        ...ship({ batchId: run.batchId, weight: '10.001' }),
        effectiveDate: day(-18),
      },
    }),
  );
  expect(
    (
      await preview(
        `sections=shipments&customerId=${customerId}&batchId=${run.batchId}`,
      )
    ).metrics[0].weight,
  ).toBe('10.001');
  expect(
    (await preview(`sections=shipments&customerId=${randomUUID()}`)).total,
  ).toBe(0);
  for (const session of [producer, sales]) {
    expect(
      (
        await route(
          'GET',
          `/reports/combined?${period}&sections=balances`,
          session,
        )
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await route(
          'GET',
          `/reports/combined/export?${period}&sections=balances&format=pdf`,
          session,
        )
      ).statusCode,
    ).toBe(403);
  }
  for (const query of [
    `${period}&sections=`,
    `${period}&sections=balances,balances`,
    `${period}&sections=audit`,
    `dateFrom=${day(-17)}&dateTo=${day(-18)}&sections=balances`,
  ])
    expect(
      (await route('GET', `/reports/combined?${query}`, admin)).statusCode,
    ).toBe(400);
});

it('учитывает сторно приёмки и производства в их разделах без смешения показателей', async () => {
  const run = await output('105.015', day(-15));
  await posted(
    await post('/corrections', admin, {
      originalOperationId: run.operationId,
      effectiveDate: day(-14),
      reason: 'Сторно выпуска',
    }),
  );
  await posted(
    await post('/corrections', admin, {
      originalOperationId: run.receiptId,
      effectiveDate: day(-13),
      reason: 'Сторно приёмки',
    }),
  );
  const period = `dateFrom=${day(-15)}&dateTo=${day(-13)}`;
  const preview = await route(
    'GET',
    `/reports/combined?${period}&sections=production,receipts`,
    admin,
  );
  expect(preview.statusCode, preview.body).toBe(200);
  const [receipt, production] = preview.json().sections;
  expect(receipt.total).toBe(0);
  expect(receipt.metrics[0].weight).toBe('0.000');
  expect(production.total).toBe(0);
  expect(
    production.metrics.map((metric: { weight: string }) => metric.weight),
  ).toEqual(['0.000', '0.000']);
  expect(
    production.rows.filter((row: { cells: string[] }) =>
      row.cells.includes('Сторно'),
    ),
  ).toHaveLength(0);
  const file = await route(
    'GET',
    `/reports/combined/export?${period}&sections=receipts&format=xlsx`,
    admin,
  );
  expect(file.statusCode).toBe(200);
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(new Uint8Array(file.rawPayload).buffer);
  expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([
    'Сводка',
    'Приёмка сырья',
  ]);
});

it('выдаёт XLSX и PDF с одинаковым фильтром и регистрирует формирование файлов в аудите', async () => {
  const run = await output();
  const reason = '=HYPERLINK("https://example.invalid")';
  await posted(
    await post('/write-offs', sales, writeOff(run.batchId, '12.125', reason)),
  );
  const base = `/reports/write-offs/export?batchId=${run.batchId}&format=`;
  const spreadsheet = await route('GET', `${base}xlsx`, admin);
  expect(spreadsheet.statusCode, spreadsheet.body.slice(0, 250)).toBe(200);
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(new Uint8Array(spreadsheet.rawPayload).buffer);
  expect(workbook.worksheets[0]?.getCell('H4').value).toBe('Списание');
  expect(workbook.worksheets[0]?.getCell('F4').value).toBe(reason);
  expect(workbook.worksheets[0]?.getCell('G4').value).toBe(12.125);
  const pdf = await route('GET', `${base}pdf`, admin);
  expect(pdf.statusCode, pdf.body.slice(0, 250)).toBe(200);
  expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  const records = await route(
    'GET',
    '/reports/audit?action=REPORT_EXPORTED&pageSize=10',
    admin,
  );
  expect(records.statusCode, records.body).toBe(200);
  expect(
    records.json().rows.map((entry: { cells: string[] }) => entry.cells[4]),
  ).toEqual(
    expect.arrayContaining([
      expect.stringContaining('"format": "pdf"'),
      expect.stringContaining('"format": "xlsx"'),
    ]),
  );
});

it('сохраняет итоги получателя после переименования', async () => {
  const raw = await receive('10');
  const run = (await dry(raw.batchId, '10', '5')).balances[1]!.batchId;
  await supplyGrams(run, 2001);
  await posted(
    await post('/shipments', sales, ship({ batchId: run, weight: '1.000' })),
  );
  const name = 'Новый ' + tag;
  await db.customer.update({ where: { id: customerId }, data: { name } });
  await posted(
    await post('/shipments', sales, ship({ batchId: run, weight: '1.001' })),
  );
  const result = (
    await route('GET', '/reports/shipments?batchId=' + run, admin)
  ).json();
  expect(result.groups).toEqual([{ name, weight: '2.001' }]);
  expect(result.rows[0].cells).toContain('Отгружено');
  expect(result.columns).toContain('Доставка');
});
it('рабочий склад показывает доступную часть отдельно от печи и сохраняет историю', async () => {
  await createPair();
  const batchNumber = 'QA-' + materialId.slice(0, 8);
  const id = (
    await posted(
      await post('/receipts', producer, { ...receipt('500'), batchNumber }),
    )
  ).balances[0]!.batchId;
  const groups = async (history = false) =>
    (
      await route(
        'GET',
        '/raw-stock?search=' + batchNumber + '&includeZero=' + history,
        producer,
      )
    ).json();
  const rows = async () =>
    (
      await route(
        'GET',
        '/batches?kind=RAW&available=true&materialId=' + materialId,
        producer,
      )
    ).json();
  await loadOven(id, '200');
  expect((await groups()).items).toMatchObject([
    { quantity: '300.000', count: 1 },
  ]);
  expect((await rows()).items).toMatchObject([
    { id, inOven: true, quantity: '300.000' },
  ]);
  await loadOven(id, '300');
  expect((await groups()).total).toBe(0);
  expect((await rows()).total).toBe(0);
  expect((await groups(true)).items).toMatchObject([
    { quantity: '0.000', count: 1 },
  ]);
  expect(
    (await route('GET', '/oven-loads?batchId=' + id, producer)).json(),
  ).toMatchObject({ total: 2, weight: '500.000' });
});
it('308: два поступления вымени, два выпуска, списание из общего остатка и история', async () => {
  await createPair();
  await db.materialType.update({
    where: { id: materialId },
    data: { name: 'Вымя сырое' },
  });
  await db.productType.update({
    where: { id: productId },
    data: { name: 'Вымя сушёное' },
  });
  const receive = async (weight: string) =>
    (
      await posted(
        await post('/receipts', producer, {
          ...receipt(weight),
          batchNumber: '308',
        }),
      )
    ).balances[0]!.batchId;
  const id = await receive('500');
  expect(await receive('200')).toBe(id);
  expect(await stock(id)).toBe('700.000');
  const groups = await route('GET', '/raw-stock?search=308', producer);
  expect(groups.json().items).toContainEqual(
    expect.objectContaining({ id: materialId, quantity: '700.000' }),
  );
  const batches = await route(
    'GET',
    '/batches?kind=RAW&materialId=' + materialId + '&number=308',
    producer,
  );
  expect(batches.json().items).toMatchObject([
    { id, productId, productName: 'Вымя сушёное' },
  ]);
  for (const [input, output, batchNumber] of [
    ['400', '100', '101'],
    ['200', '50', '102'],
  ] as const)
    await dry(id, input, output, batchNumber);
  expect(await stock(id)).toBe('100.000');
  expect(await stock(productId)).toBe('150.000');
  await posted(await post('/write-offs', sales, writeOff(productId, '10')));
  expect(await stock(productId)).toBe('140.000');
  const renamed = await route(
    'PATCH',
    '/directories/material-types/' + materialId,
    admin,
    { name: tag + '-renamed' },
  );
  expect(renamed.statusCode).toBe(200);
  expect(
    (await route('GET', '/production?batchId=' + productId, producer)).json()
      .items[0].inputs[0].material,
  ).toBe('Вымя сырое');
  expect(
    (await route('GET', '/batches/' + id, producer)).json().receipts,
  ).toHaveLength(2);
  expect(
    (await route('GET', '/production?batchId=' + productId, producer)).json()
      .total,
  ).toBe(2);
  for (const [key, total] of [
    [id, 4],
    [productId, 3],
  ] as const)
    expect(
      (await route('GET', '/batches/' + key + '/history', admin)).json().total,
    ).toBe(total);
});
it('управление номенклатурой без бренда, архив и соответствия доступны администратору', async () => {
  await createPair();
  const data = {
    article: randomUUID(),
    code: randomUUID(),
    brand: null,
    name: 'Сушка',
    packGrams: 125,
    active: true,
    productTypeId: productId,
  };
  expect((await route('POST', '/admin/skus', producer, data)).statusCode).toBe(
    403,
  );
  const created = await route('POST', '/admin/skus', admin, data);
  expect(created.json(), created.body).toMatchObject(data);
  const path = '/admin/skus/' + created.json().id;
  expect(
    (await route('PATCH', path, admin, { ...data, active: false })).json()
      .active,
  ).toBe(false);
  expect(
    (await route('GET', '/admin/skus?search=' + data.article, admin)).json()
      .total,
  ).toBe(1);
  const batch = (await posted(await post('/receipts', producer, receipt('2'))))
    .balances[0]!.batchId;
  const unlink = await route(
    'PATCH',
    '/directories/material-types/' + materialId,
    admin,
    { productTypeId: null },
  );
  expect(unlink.json(), unlink.body).toMatchObject({ productTypeId: null });
  const ovenId = (await loadOven(batch, '2')).balances[1]!.batchId;
  const finish = { ovenId, weight: '1' };
  expect((await post('/drying', producer, finish)).statusCode).toBe(400);
  const pathProduct = '/directories/product-types/' + productId;
  await route('PATCH', pathProduct, admin, { active: false });
  const body = { ...finish, productTypeId: productId };
  expect((await post('/drying', producer, body)).json().error.code).toBe(
    'DIRECTORY_UNAVAILABLE',
  );
  expect(await stock(ovenId)).toBe('2.000');
  await route('PATCH', pathProduct, admin, { active: true });
  await posted(await post('/drying', producer, body));
  expect(await stock(productId)).toBe('1.000');
  expect(await stock(ovenId)).toBe('0.000');
  expect(
    (await db.materialType.findUniqueOrThrow({ where: { id: materialId } }))
      .productTypeId,
  ).toBeNull();
  expect(await stock(batch)).toBe('0.000');
});
it('выбор при сушке и исправлении меняет выход конкретной загрузки, сохраняя подсказку для сырья', async () => {
  await createPair();
  const { batchId } = await receive('4');
  const material = materialId;
  const linked = productId;
  await createPair();
  const run = await dry(batchId, '2', '1.501');
  expect(await stock(productId)).toBe('1.501');
  const { ovenId } = await db.productionRun.findUniqueOrThrow({
    where: { operationId: run.operationId },
  });
  await amend(run.operationId, 'PRODUCTION', {
    inputs: [{ batchId: ovenId, weight: '2' }],
    outputs: [{ productTypeId: linked, weight: '1.501' }],
  });
  expect(await stock(productId)).toBe('0.000');
  expect(await stock(linked)).toBe('1.501');
  expect(await stock(batchId)).toBe('2.000');
  expect(
    (await db.materialType.findUniqueOrThrow({ where: { id: material } }))
      .productTypeId,
  ).toBe(linked);
});
it('пополняет партию по составному ключу и суммирует выпуск без распределения по партиям', async () => {
  await createPair();
  const number = '001';
  const data = { ...receipt('3'), batchNumber: number };
  const [a, b] = await Promise.all(
    [producer, colleague].map((x) => post('/receipts', x, data).then(posted)),
  );
  if (!a || !b) throw Error('Missing receipt');
  const raw = a.balances[0]!.batchId;
  expect(b.balances[0]!.batchId).toBe(raw);
  expect(await stock(raw)).toBe('6.000');
  expect(await db.receipt.count({ where: { batchId: raw } })).toBe(2);
  const first = productId;
  await createPair();
  const other = await posted(
    await post('/receipts', admin, { ...receipt('2'), batchNumber: number }),
  );
  expect(other.balances[0]!.batchId).not.toBe(raw);
  const aLoad = await loadOven(raw, '2');
  const finish = {
    ovenId: aLoad.balances[1]!.batchId,
    productTypeId: productId,
    weight: '1.501',
    batchNumber: '012',
  };
  expect(
    (
      await post('/drying', producer, {
        ...finish,
        productTypeId: randomUUID(),
      })
    ).json().error.code,
  ).toBe('DIRECTORY_UNAVAILABLE');
  const results = await Promise.all([
    post('/drying', producer, { ...finish, productTypeId: first }).then(posted),
    dry(raw, '2', '1.501', '012', admin, first),
  ]);
  expect(results.map((x) => x.balances[1]!.batchId)).toEqual([first, first]);
  expect(await stock(first)).toBe('3.002');
  expect(
    (await post('/write-offs', producer, writeOff(first, '1'))).statusCode,
  ).toBe(403);
  expect(
    (await post('/write-offs', sales, writeOff(raw, '1'))).statusCode,
  ).toBe(403);
  await posted(await post('/write-offs', producer, writeOff(raw, '1')));
  await posted(await post('/write-offs', sales, writeOff(first, '2')));
  const sku = await db.sku.create({
    data: {
      name: 'Тест',
      article: '00' + tag,
      code: tag,
      productTypeId: first,
      packGrams: 500,
    },
  });
  const prepared = [
    { skuId: sku.id, packs: 2 },
    { skuId: first, packs: 2 },
  ];
  await supply(prepared);
  const items = prepared.map((x) => ({ ...x, version: versions.get(x.skuId) }));
  expect(
    (
      await post('/shipments', sales, {
        customerId,
        items: [{ ...items[0], weight: '0.001' }],
      })
    ).statusCode,
  ).toBe(400);
  const sent = await posted(
    await post('/shipments', sales, { customerId, items }),
  );
  expect(await stock(first)).toBe('0.000');
  expect(
    await db.stockMovement.count({ where: { operationId: sent.operationId } }),
  ).toBe(2);
  await db.sku.update({
    where: { id: sku.id },
    data: { name: 'Другой', packGrams: 600 },
  });
  const refused = await post('/corrections', admin, {
    originalOperationId: sent.operationId,
    reason: 'Несовместимая фасовка',
  });
  expect(refused.json().error.code).toBe('INCOMPATIBLE_SKU');
  expect((await ready(sku.id))?.packs ?? '0').toBe('0');
  expect(
    await db.shipmentItem.findFirst({
      where: { shipmentId: sent.operationId, skuId: sku.id },
    }),
  ).toMatchObject({
    skuName: 'Тест',
    packGrams: 500,
    packs: 2,
    article: '00' + tag,
  });
  expect(
    (await post('/write-offs', admin, writeOff(first, '0.001'))).statusCode,
  ).toBe(409);
});
it('отгружает несколько товаров атомарно, исключает дубли и повторное проведение', async () => {
  const a = await output('450.003');
  const b = await output('330.007');
  await supplyGrams(a.batchId, 200002);
  await supplyGrams(b.batchId, 100001);
  const lineA = { batchId: a.batchId, weight: '200.002' };
  const lineB = { batchId: b.batchId, weight: '100.001' };
  expect(
    (
      await post(
        '/shipments',
        sales,
        ship(lineA, { ...lineA, batchId: lineA.batchId.toUpperCase() }),
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (await post('/shipments', sales, ship(lineA, { ...lineB, weight: '999' })))
      .statusCode,
  ).toBe(409);
  expect((await ready(a.batchId))?.packs).toBe('200002');
  expect((await ready(b.batchId))?.packs).toBe('100001');
  const key = randomUUID();
  const first = await posted(
    await post('/shipments', sales, ship(lineA, lineB), key),
  );
  expect(await stock(a.batchId)).toBe('250.001');
  expect(await stock(b.batchId)).toBe('230.006');
  const replay = await posted(
    await post('/shipments', sales, ship(lineB, lineA), key),
  );
  expect(first).toEqual(replay);
  expect(
    (await route('GET', `/operations/by-key/${key}`, sales)).json(),
  ).toEqual(first);
  expect(
    await db.shipmentItem.count({ where: { shipmentId: first.operationId } }),
  ).toBe(2);
  expect(
    await db.notificationOutbox.count({
      where: { operationId: first.operationId, type: 'SHIPMENT_POSTED' },
    }),
  ).toBe(1);
  const list = await route(
    'GET',
    `/shipments?customerId=${customerId}&search=${encodeURIComponent(first.number)}`,
    sales,
  );
  expect(list.json().items).toHaveLength(1);
});

async function packSku(grams: number, packs: number) {
  const article = '000' + randomUUID();
  const data = {
    article,
    code: article,
    name: 'Лакомство ' + grams,
    brand: 'Тест',
    productTypeId: productId,
    packGrams: grams,
    active: true,
  };
  const created = await route('POST', '/admin/skus', admin, data);
  const skuId = created.json().id as string;
  const version = (await route('GET', '/skus?skuIds=' + skuId, producer)).json()
    .items[0].version as string;
  return { data, item: { skuId, version, productTypeId: productId, packs } };
}
const ready = async (skuId: string) =>
  (await route('GET', '/packed-stock?skuId=' + skuId, sales)).json()
    .items[0] as { packs: string; weight: string; version: string } | undefined;
it('Фасовка: контрольный цикл 500 → 400 → 150, две позиции, два вида потерь', async () => {
  await createPair();
  await db.materialType.update({
    where: { id: materialId },
    data: { name: 'Вымя сырое' },
  });
  const raw = await receive('500');
  const run = await dry(raw.batchId, '400', '150');
  expect(await stock(raw.batchId)).toBe('100.000');
  expect(await stock(run.balances[0]!.batchId)).toBe('0.000');
  expect(await stock(productId)).toBe('150.000');
  const { item: a, data } = await packSku(100, 200),
    { item: b } = await packSku(500, 100);
  const payload = { items: [{ ...a, wasteKg: '2' }, b], reason: 'Крошка' };
  expect((await post('/packing', sales, payload)).statusCode).toBe(403);
  expect(
    (await route('POST', '/packing/preview', sales, payload)).statusCode,
  ).toBe(403);
  expect(
    (await route('POST', '/packing/preview', producer, payload)).statusCode,
  ).toBe(200);
  expect(await ready(a.skuId)).toBeUndefined();
  expect(await stock(productId)).toBe('150.000');
  const key = randomUUID();
  const pack = await posted(await post('/packing', producer, payload, key));
  expect(
    await posted(
      await post(
        '/packing',
        producer,
        { ...payload, items: [...payload.items].reverse() },
        key,
      ),
    ),
  ).toEqual(pack);
  expect(
    await db.stockMovement.count({ where: { operationId: pack.operationId } }),
  ).toBe(3);
  expect(await stock(productId)).toBe('78.000');
  const first = await ready(a.skuId);
  expect(first).toMatchObject({ packs: '200', weight: '20.000' });
  expect(await ready(b.skuId)).toMatchObject({
    packs: '100',
    weight: '50.000',
  });
  const write = {
    skuId: a.skuId,
    packs: 5,
    version: first!.version,
    reason: 'Разрыв упаковки',
  };
  const token = randomUUID();
  const scrap = await posted(
    await post('/pack-write-offs', sales, write, token),
  );
  expect(
    await posted(await post('/pack-write-offs', sales, write, token)),
  ).toEqual(scrap);
  expect(
    (await route('GET', '/operations/by-key/' + token, sales)).statusCode,
  ).toBe(200);
  expect(await ready(a.skuId)).toMatchObject({
    packs: '195',
    weight: '19.500',
  });
  expect(await ready(b.skuId)).toMatchObject({
    packs: '100',
    weight: '50.000',
  });
  expect(await stock(productId)).toBe('78.000');
  const history = (
    await route('GET', '/packing?search=' + data.article, producer)
  ).json();
  expect(history.total).toBe(2);
  expect(history.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        number: pack.number,
        goodKg: '70.000',
        usedKg: '72.000',
        lossKg: '2.000',
      }),
      expect.objectContaining({
        number: scrap.number,
        usedKg: '0.000',
        lossKg: '0.500',
      }),
    ]),
  );
  expect(
    (await route('GET', '/packing?search=' + data.article, sales)).json().total,
  ).toBe(1);
  expect(
    (await post('/pack-write-offs', admin, { ...write, packs: 196 }))
      .statusCode,
  ).toBe(409);
  expect(
    await db.auditLog.count({
      where: { entityId: { in: [pack.operationId, scrap.operationId] } },
    }),
  ).toBe(2);
  expect(
    (
      await post('/corrections', admin, {
        originalOperationId: pack.operationId,
        reason: 'Проверка',
      })
    ).statusCode,
  ).toBe(409);
  const sale = {
    customerId,
    items: [
      { skuId: a.skuId, packs: 100, version: first!.version },
      { skuId: b.skuId, packs: 20, version: (await ready(b.skuId))!.version },
    ],
  };
  const sent = await posted(await post('/shipments', sales, sale));
  const verify = async (q: number, q2: number) => {
    expect((await ready(a.skuId))!.packs).toBe(String(q));
    expect((await ready(b.skuId))!.packs).toBe(String(q2));
    expect(await stock(productId)).toBe('78.000');
  };
  await verify(95, 80);
  const query =
    'dateFrom=' +
    day(0) +
    '&dateTo=' +
    day(0) +
    '&productTypeId=' +
    productId +
    '&sections=oven,production,packing,shipments,write-offs,balances';
  const previewReport = async () => {
    const res = await route('GET', '/reports/combined?' + query, admin);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().productDefects).toBe('2.500');
    return res.json().sections;
  };
  const sections = await previewReport();
  expect(sections[0].metrics).toContainEqual({
    name: 'Выгружено (исходный вес)',
    weight: '400.000',
  });
  expect(sections[1].metrics).toContainEqual({
    name: 'Потеря при сушке',
    weight: '250.000',
  });
  expect(sections[1].dryingMetrics).toMatchObject([
    { value: '2.67' },
    { value: '62.50' },
  ]);
  for (const [drying, name] of [
    ['coefficient', 'Коэффициент усушки'],
    ['percent', 'Потеря при сушке, %'],
  ] as const) {
    const selected = (
      await route(
        'GET',
        '/reports/combined?' + query + '&drying=' + drying,
        admin,
      )
    ).json().sections[1];
    expect(selected.dryingMetrics).toMatchObject([{ name }]);
    expect(selected.columns.at(-1)).toBe(name);
    expect(selected.columns).toHaveLength(11);
  }
  expect(sections[2].metrics.map((x: { weight: string }) => x.weight)).toEqual([
    '70.000',
    '0.000',
    '2.000',
    '72.000',
  ]);
  expect(sections[3].weight).toBe('20.000');
  expect(sections[4].metrics).toContainEqual({
    name: 'Брак готовых пачек',
    weight: '0.500',
  });
  expect(sections[5].metrics).toContainEqual({
    name: 'Готовая продукция',
    weight: '49.500',
  });
  expect(sections[5].metrics).toContainEqual({
    name: 'Продукция',
    weight: '78.000',
  });
  const { default: Excel } = await import('exceljs');
  const book = new Excel.Workbook();
  for (const format of ['xlsx', 'pdf']) {
    const res = await route(
      'GET',
      '/reports/combined/export?' + query + '&format=' + format,
      admin,
    );
    expect(res.statusCode, res.rawPayload.subarray(0, 165).toString()).toBe(
      200,
    );
    if (format === 'pdf') {
      expect(res.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
      continue;
    }
    await book.xlsx.load(new Uint8Array(res.rawPayload).buffer);
    expect(book.worksheets).toHaveLength(7);
    const productionSheet = book.getWorksheet('Производство')!;
    expect(productionSheet.getCell('K3').value).toBe('Коэффициент усушки');
    expect(productionSheet.getCell('L3').value).toBe('Потеря при сушке, %');
    expect(productionSheet.getColumn(1).values).toContain(
      'Усушка по продукции',
    );
    expect(productionSheet.getColumn(5).values).toContain(2.67);
    expect(productionSheet.getColumn(6).values).toContain(0.625);
    const summaryValues = book.getWorksheet('Сводка')!.getColumn(5).values;
    expect(summaryValues).toContain(2.67);
    expect(summaryValues).toContain(0.625);
    const outputRows = productionSheet
      .getRows(4, sections[1].total)!
      .filter((row) => row.getCell('I').value !== null);
    expect(outputRows.length).toBeGreaterThan(0);
    for (const row of outputRows) {
      expect(typeof row.getCell('K').value).toBe('number');
      expect(row.getCell('L').numFmt).toBe('0.00%');
    }
    const packed = book.getWorksheet('Фасовка')!;
    expect(packed.getCell('F4').value).toMatch(/^000/);
    for (const col of ['G', 'H', 'I', 'J', 'K', 'L', 'M'])
      expect(typeof packed.getCell(col + '4').value).toBe('number');
    expect(
      Number(packed.getCell('M4').value) + Number(packed.getCell('M5').value),
    ).toBe(72);
    expect(book.worksheets[4]!.getCell('J4').value).toBe(20);
    expect(book.worksheets[4]!.getCell('J5').value).toBeNull();
  }
  const delivery = '/shipments/' + sent.operationId + '/delivery';
  expect(
    (await route('POST', delivery, sales, { status: 'DELIVERED', revision: 0 }))
      .statusCode,
  ).toBe(200);
  await verify(95, 80);
  expect(
    (
      await route('POST', delivery, admin, {
        status: 'SHIPPED',
        revision: 1,
        reason: 'Контроль',
      })
    ).statusCode,
  ).toBe(200);
  await verify(95, 80);
  const updated = await amend(sent.operationId, 'SHIPMENT', {
    ...sale,
    items: sale.items.map((x, j) => ({ ...x, packs: j ? 15 : 90 })),
  });
  await verify(105, 85);
  const fixedSections = await previewReport();
  expect(fixedSections[3].weight).toBe('16.500');
  expect(fixedSections[3].total).toBe(2);
  expect(fixedSections[5].metrics).toContainEqual({
    name: 'Готовая продукция',
    weight: '53.000',
  });
  const changed = await db.correction.findUniqueOrThrow({
    where: { operationId: updated.operationId },
  });
  expect(changed.originalOperationId).toBe(sent.operationId);
  await amend(changed.replacementOperationId!);
  await verify(195, 100);
  expect((await previewReport())[3].total).toBe(0);
  await amend(scrap.operationId);
  expect((await ready(a.skuId))!.packs).toBe('200');
  const stockRow = await db.batch.findUniqueOrThrow({
    where: { skuId: a.skuId },
  });
  expect(
    (await post('/write-offs', admin, writeOff(stockRow.id, '1'))).statusCode,
  ).toBe(404);
  await expect(
    runtime.packDocument.delete({ where: { operationId: pack.operationId } }),
  ).rejects.toThrow();
});
it('Фасовка: брак до оприходования, архив, блокировка веса, снимки и смена веса при нуле', async () => {
  await output('22', day(-2));
  const { item, data } = await packSku(100, 200);
  const body = {
    items: [{ ...item, badPacks: 5 }],
    reason: 'Нарушена герметичность',
  };
  const packed = await posted(await post('/packing', admin, body));
  expect(await stock(productId)).toBe('1.500');
  expect(await ready(item.skuId)).toMatchObject({
    packs: '200',
    weight: '20.000',
  });
  const path = '/admin/skus/' + item.skuId;
  expect(
    (await route('PATCH', path, admin, { ...data, packGrams: 500 })).statusCode,
  ).toBe(409);
  await expect(
    db.sku.update({ where: { id: item.skuId }, data: { packGrams: 500 } }),
  ).rejects.toThrow();
  expect(
    (
      await route('PATCH', path, admin, {
        ...data,
        name: 'Архив',
        active: false,
      })
    ).statusCode,
  ).toBe(200);
  const current = await ready(item.skuId);
  expect(current?.packs).toBe('200');
  const archivedSale = (version: string) =>
    post('/shipments', sales, {
      customerId,
      items: [{ skuId: item.skuId, version, packs: 1 }],
    });
  expect((await archivedSale(item.version)).statusCode).toBe(409);
  const archived = await posted(await archivedSale(current!.version));
  await amend(archived.operationId);
  expect((await post('/packing', producer, body)).statusCode).toBe(409);
  await posted(
    await post('/pack-write-offs', producer, {
      skuId: item.skuId,
      packs: 200,
      reason: 'Утилизация',
      version: current!.version,
    }),
  );
  expect(await stock(productId)).toBe('1.500');
  expect(
    (await route('PATCH', path, admin, { ...data, packGrams: 500 })).statusCode,
  ).toBe(200);
  expect((await post('/packing', producer, body)).json().error.code).toBe(
    'SKU_CHANGED',
  );
  const original = (
    await route('GET', '/packing?search=' + packed.number, admin)
  ).json().items[0];
  expect(original).toMatchObject({
    goodKg: '20.000',
    usedKg: '20.500',
    lossKg: '0.500',
    items: [
      { skuName: data.name, brand: data.brand, packGrams: 100, badPacks: 5 },
    ],
  });
  const version = (
    await route('GET', '/skus?skuIds=' + item.skuId, producer)
  ).json().items[0].version;
  const backdated = await post('/packing', admin, {
    items: [{ ...item, packs: 1, version }],
    effectiveDate: day(-1),
  });
  expect(backdated.json().error.code).toBe('INCOMPATIBLE_SKU');
  expect(await stock(productId)).toBe('1.500');
  await posted(
    await post('/packing', producer, {
      items: [{ ...item, packs: 1, version }],
    }),
  );
  expect(await ready(item.skuId)).toMatchObject({
    packs: '1',
    weight: '0.500',
  });
});
it('Фасовка: разные товары конкурируют за один вид, ошибка сверки откатывает весь документ', async () => {
  await output('10');
  const { item: a } = await packSku(100, 60);
  const { item: b } = await packSku(500, 12);
  const original = await db.stockMovement.count();
  await db.stockBalance.update({
    where: { batchId: productId },
    data: { quantity: '11.000' },
  });
  try {
    const failed = await post('/packing', producer, {
      items: [a, { ...b, packs: 1 }],
    });
    expect(failed.json().error.code).toBe('STOCK_INCONSISTENT');
    expect(
      await db.packLine.count({ where: { skuId: { in: [a.skuId, b.skuId] } } }),
    ).toBe(0);
    expect(
      await db.batch.count({ where: { skuId: { in: [a.skuId, b.skuId] } } }),
    ).toBe(0);
    expect(await db.stockMovement.count()).toBe(original);
  } finally {
    await db.stockBalance.update({
      where: { batchId: productId },
      data: { quantity: '10.000' },
    });
  }
  const result = await Promise.all([
    post('/packing', producer, { items: [a] }),
    post('/packing', colleague, { items: [b] }),
  ]);
  expect(result.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  expect(await stock(productId)).toBe('4.000');
  const rows = await Promise.all([ready(a.skuId), ready(b.skuId)]);
  expect(rows.filter(Boolean)).toHaveLength(1);
  expect(rows.find(Boolean)?.weight).toBe('6.000');
});

it('Фасовка: проверка строк, совокупного расхода, причин, отката и конкуренции', async () => {
  await output('10');
  const { item } = await packSku(100, 60),
    { item: b } = await packSku(500, 9);
  for (const extra of [
    { packs: -1 },
    { packs: 1.5 },
    { badPacks: -1 },
    { badPacks: 1 },
    { wasteKg: '0.001' },
    { wasteKg: '-1' },
    { packGrams: 1 },
  ])
    expect(
      (await post('/packing', producer, { items: [{ ...item, ...extra }] }))
        .statusCode,
    ).toBe(400);
  expect(
    (
      await post('/packing', producer, {
        items: [{ ...item, productTypeId: randomUUID() }],
      })
    ).json().error.code,
  ).toBe('PRODUCT_MAPPING');
  expect(
    (await post('/packing', producer, { items: [item, b] })).statusCode,
  ).toBe(409);
  expect(await ready(item.skuId)).toBeUndefined();
  expect(await db.batch.count({ where: { skuId: item.skuId } })).toBe(0);
  const attempts = await Promise.all([
    post('/packing', producer, { items: [item] }),
    post('/packing', colleague, { items: [item] }),
  ]);
  expect(attempts.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  expect(await stock(productId)).toBe('4.000');
  const version = (await ready(item.skuId))!.version;
  const defect = { skuId: item.skuId, version, packs: 40, reason: 'Брак' };
  for (const bad of [{ packs: 1.5 }, { packs: -1 }, { reason: ' ' }])
    expect(
      (await post('/pack-write-offs', sales, { ...defect, ...bad })).statusCode,
    ).toBe(400);
  const race = await Promise.all(
    [producer, sales].map((s) => post('/pack-write-offs', s, defect)),
  );
  expect(race.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  expect((await ready(item.skuId))?.packs).toBe('20');
  expect(await stock(productId)).toBe('4.000');
  await posted(
    await post('/write-offs', sales, {
      ...writeOff(productId, '0.005', 'Брак сушёной продукции'),
      isDefect: true,
    }),
  );
  expect(await stock(productId)).toBe('3.995');
  expect((await ready(item.skuId))?.packs).toBe('20');
});

it('V1.2: независимые загрузки и откат завершения при расхождении журнала', async () => {
  await createPair();
  const raw = await receive('4.002');
  const loads = await Promise.all(
    [producer, colleague].map((session) =>
      loadOven(raw.batchId, '2.001', session),
    ),
  );
  const [first, second] = loads.map((load) => load.balances[1]!.batchId);
  expect(first).not.toBe(second);
  const finish = (ovenId: string) =>
    post('/drying', producer, {
      ovenId,
      productTypeId: productId,
      weight: '1.001',
    });
  await posted(await finish(first!));
  expect(await stock(second!)).toBe('2.001');
  const before = await db.stockMovement.count();
  await db.stockBalance.update({
    where: { batchId: productId },
    data: { quantity: '2.000' },
  });
  try {
    expect((await finish(second!)).json().error.code).toBe(
      'STOCK_INCONSISTENT',
    );
    expect(
      await db.productionRun.findFirst({ where: { ovenId: second! } }),
    ).toBeNull();
    expect(await db.stockMovement.count()).toBe(before);
    expect(await stock(second!)).toBe('2.001');
  } finally {
    await db.stockBalance.update({
      where: { batchId: productId },
      data: { quantity: '1.001' },
    });
  }
  await posted(await finish(second!));
  expect(await stock(productId)).toBe('2.002');
  expect(await stock(raw.batchId)).toBe('0.000');
});
it('Усушка по двум товарам одной загрузки не смешивает выход и потери', async () => {
  await createPair();
  const batchId = (
    await posted(await post('/receipts', producer, receipt('300')))
  ).balances[0]!.batchId;
  const ovenId = (await loadOven(batchId, '300')).balances[1]!.batchId;
  const name = tag + randomUUID();
  const second = await db.productType.create({
    data: { name, nameNormalized: name },
  });
  products.push(second.id);
  for (const [productTypeId, inputWeight, weight] of [
    [productId, '200', '50'],
    [second.id, '100', '50'],
  ] as const)
    await posted(
      await post('/drying', producer, {
        ovenId,
        productTypeId,
        inputWeight,
        weight,
      }),
    );
  const query =
    '/reports/combined?dateFrom=' +
    day(-1) +
    '&dateTo=' +
    day(0) +
    '&sections=production&batchId=' +
    batchId;
  const report = (await route('GET', query, admin)).json().sections[0];
  expect(report.dryingByProduct).toHaveLength(2);
  expect(report.dryingByProduct).toContainEqual(
    expect.objectContaining({
      id: productId,
      values: ['4.00', '75.00'],
      loss: '150.000',
    }),
  );
  expect(report.dryingByProduct).toContainEqual(
    expect.objectContaining({
      id: second.id,
      values: ['2.00', '50.00'],
      loss: '50.000',
    }),
  );
  expect(report.dryingMetrics).toMatchObject([
    { value: '3.00' },
    { value: '66.67' },
  ]);
});
it('Частичная выгрузка №3: остатки, повтор, отчёт, исправление и отмена', async () => {
  await createPair();
  const batchId = (
    await posted(
      await post('/receipts', producer, {
        ...receipt('500'),
        batchNumber: '3',
      }),
    )
  ).balances[0]!.batchId;
  const load = await loadOven(batchId, '300');
  const ovenId = load.balances[1]!.batchId;
  const list = async () =>
    (
      await route(
        'GET',
        '/oven-loads?materialId=' + materialId + '&search=3',
        producer,
      )
    ).json();
  expect((await route('GET', '/oven-loads/materials', sales)).statusCode).toBe(
    403,
  );
  expect(await list()).toMatchObject({
    total: 1,
    weight: '300.000',
    items: [{ id: ovenId, number: '3', loadedWeight: '300.000' }],
  });
  const issue = (inputWeight: string, weight: string, key = randomUUID()) =>
    post(
      '/drying',
      producer,
      { ovenId, productTypeId: productId, inputWeight, weight },
      key,
    );
  const balances = async () =>
    Promise.all([batchId, ovenId, productId].map(stock));
  const reports = async () =>
    (
      await route(
        'GET',
        '/reports/combined?dateFrom=' +
          day(-1) +
          '&dateTo=' +
          day(0) +
          '&sections=oven,production&batchId=' +
          batchId,
        admin,
      )
    ).json().sections;
  const key = randomUUID();
  const first = await posted(await issue('100', '25', key));
  expect((await reports())[1].dryingByProduct).toMatchObject([
    {
      id: productId,
      input: '100.000',
      output: '25.000',
      loss: '75.000',
      values: ['4.00', '75.00'],
    },
  ]);
  expect((await reports())[1].dryingMetrics).toMatchObject([
    { value: '4.00' },
    { value: '75.00' },
  ]);
  expect(await posted(await issue('100.000', '25', key))).toEqual(first);
  expect((await issue('101', '25', key)).statusCode).toBe(409);
  expect((await issue('0', '1')).statusCode).toBe(400);
  expect((await issue('1', '1.001')).statusCode).toBe(400);
  expect((await issue('200.001', '1')).statusCode).toBe(409);
  expect(
    (
      await post('/corrections', admin, {
        originalOperationId: load.operationId,
        reason: 'Проверка связи',
      })
    ).statusCode,
  ).toBe(409);
  expect(await balances()).toEqual(['200.000', '200.000', '25.000']);
  expect(await list()).toMatchObject({
    total: 1,
    weight: '200.000',
    items: [{ weight: '200.000' }],
  });
  expect((await reports())[0]).toMatchObject({
    metrics: [{ weight: '200.000' }, { weight: '100.000' }],
  });
  await posted(await issue('150', '40'));
  expect(await balances()).toEqual(['200.000', '50.000', '65.000']);
  const last = await posted(await issue('50', '13'));
  expect(await balances()).toEqual(['200.000', '0.000', '78.000']);
  expect((await reports())[1].dryingMetrics).toMatchObject([
    { value: '3.85' },
    { value: '74.00' },
  ]);
  expect(await list()).toMatchObject({ total: 0, weight: '0.000' });
  expect((await reports())[1].metrics).toMatchObject([
    { weight: '300.000' },
    { weight: '78.000' },
    { weight: '222.000' },
  ]);
  expect(await db.stockMovement.count({ where: { batchId: ovenId } })).toBe(4);
  const changed = await amend(
    last.operationId,
    'PRODUCTION',
    production(ovenId, '49.999', '13'),
  );
  expect(await balances()).toEqual(['200.000', '0.001', '78.000']);
  await amend(changed.replacementOperationId);
  expect(await balances()).toEqual(['200.000', '50.000', '65.000']);
  expect((await reports())[1].total).toBe(4);
  expect((await reports())[1].dryingMetrics).toMatchObject([
    { value: '3.85' },
    { value: '74.00' },
  ]);
  expect((await reports())[1].metrics).toMatchObject([
    { weight: '250.000' },
    { weight: '65.000' },
    { weight: '185.000' },
  ]);
});
it('Несколько партий в документе, две загрузки одного номера и конкурирующие выгрузки', async () => {
  await createPair();
  const a = await receive('300'),
    b = await receive('200');
  const items = [
    { batchId: a.batchId, weight: '100' },
    { batchId: b.batchId, weight: '80' },
  ];
  const multi = (items: { batchId: string; weight: string }[]) =>
    post('/oven-loads', producer, { items });
  expect((await multi([...items, items[0]!])).statusCode).toBe(400);
  expect(
    (await multi([...items.slice(0, 1), { batchId: b.batchId, weight: '201' }]))
      .statusCode,
  ).toBe(409);
  expect(await stock(a.batchId)).toBe('300.000');
  const first = await posted(await multi(items));
  const changed = await amend(first.operationId, 'OVEN_LOAD', {
    items: [items[0], { batchId: b.batchId, weight: '90' }],
  });
  const second = await loadOven(a.batchId, '100');
  const list = (
    await route('GET', '/oven-loads?materialId=' + materialId, producer)
  ).json();
  expect(list).toMatchObject({ total: 3, weight: '290.000' });
  const loads = await db.ovenLoad.findMany({
    where: { operationId: changed.replacementOperationId },
  });
  expect(loads).toHaveLength(2);
  const { ovenId } = loads.find((row) => row.batchId === a.batchId)!;
  const issue = () =>
    post('/drying', producer, {
      ovenId,
      productTypeId: productId,
      inputWeight: '60',
      weight: '20',
    });
  expect(
    (await Promise.all([issue(), issue()])).map((r) => r.statusCode).sort(),
  ).toEqual([201, 409]);
  expect(await stock(ovenId)).toBe('40.000');
  expect(await stock(second.balances[1]!.batchId)).toBe('100.000');
  expect(
    await stock(loads.find((row) => row.batchId === b.batchId)!.ovenId),
  ).toBe('90.000');
  expect(
    (
      await post('/corrections', admin, {
        originalOperationId: changed.replacementOperationId,
        reason: 'Зависимая выгрузка',
      })
    ).json().error.code,
  ).toBe('LOAD_CLOSED');
  expect(await stock(productId)).toBe('20.000');
});
it('V1.2: 308, полное закрытие, повтор, роли, гонка, зависимости и сверка отчётов', async () => {
  await createPair();
  await db.materialType.update({
    where: { id: materialId },
    data: { name: 'Вымя сырое' },
  });
  await db.productType.update({
    where: { id: productId },
    data: { name: 'Вымя сушёное' },
  });
  const receiptDoc = await posted(
    await post('/receipts', producer, {
      ...receipt('500'),
      batchNumber: '308',
    }),
  );
  const batchId = receiptDoc.balances[0]!.batchId;
  const body = { batchId, weight: '200' };
  for (const weight of ['0', '-1', '0.0001'])
    expect(
      (await post('/oven-loads', producer, { batchId, weight })).statusCode,
    ).toBe(400);
  expect((await post('/oven-loads', sales, body)).statusCode).toBe(403);
  expect((await route('GET', '/oven-loads', sales)).statusCode).toBe(403);
  for (const actor of [producer, admin])
    expect(
      (
        await post('/production', actor, production(batchId, '200', '50'))
      ).json().error.code,
    ).toBe('DRYING_REQUIRED');
  const key = randomUUID();
  const [a, b] = await Promise.all(
    ['200', '200.000'].map((weight) =>
      post('/oven-loads', producer, { batchId, weight }, key).then(posted),
    ),
  );
  expect(a).toEqual(b);
  const ovenId = a!.balances[1]!.batchId;
  const active = async () =>
    (await route('GET', '/oven-loads?batchId=' + batchId, producer)).json();
  expect(await active()).toMatchObject({
    total: 1,
    weight: '200.000',
    items: [
      { id: ovenId, batchId, number: '308', name: 'Вымя сырое', productId },
    ],
  });
  expect(await stock(batchId)).toBe('300.000');
  expect(await stock(ovenId)).toBe('200.000');
  expect(
    await db.stockBalance.findUnique({ where: { batchId: productId } }),
  ).toBeNull();
  expect(
    (await post('/oven-loads', admin, { batchId, weight: '300.001' }))
      .statusCode,
  ).toBe(409);
  expect(
    (await post('/write-offs', admin, writeOff(ovenId, '1'))).statusCode,
  ).toBe(404);
  const finish = {
    ovenId,
    weight: '50',
    productTypeId: productId,
    batchNumber: '308-С',
  };
  expect((await post('/drying', sales, finish)).statusCode).toBe(403);
  expect(
    (await post('/drying', admin, { ...finish, weight: '200.001' })).json()
      .error.code,
  ).toBe('PRODUCTION_WEIGHT_EXCEEDED');
  expect(
    (await post('/drying', admin, { ...finish, input: '10' })).statusCode,
  ).toBe(400);
  expect(
    (await route('GET', '/reports/balances?batchId=' + ovenId, admin)).json()
      .weight,
  ).toBe('200.000');
  const attempts = await Promise.all(
    [admin, producer].map(async (session) => {
      const id = randomUUID();
      return {
        id,
        session,
        response: await post('/drying', session, finish, id),
      };
    }),
  );
  expect(attempts.map((x) => x.response.statusCode).sort()).toEqual([201, 409]);
  const winner = attempts.find((x) => x.response.statusCode === 201)!;
  const run = await posted(winner.response);
  expect(
    await posted(await post('/drying', winner.session, finish, winner.id)),
  ).toEqual(run);
  expect((await post('/drying', producer, finish)).json().error.code).toBe(
    'LOAD_CLOSED',
  );
  for (const originalOperationId of [a!.operationId]) {
    const data = { originalOperationId, reason: 'Проверка защиты' };
    for (const url of ['/corrections/preview', '/corrections'])
      expect((await post(url, admin, data)).json().error.code).toBe(
        'LOAD_CLOSED',
      );
  }
  expect(await active()).toMatchObject({ total: 0, weight: '0.000' });
  expect(await stock(batchId)).toBe('300.000');
  expect(await stock(ovenId)).toBe('0.000');
  expect(await stock(productId)).toBe('50.000');
  expect(await db.stockMovement.count({ where: { batchId: ovenId } })).toBe(2);
  expect(
    await db.auditLog.count({
      where: { entityId: a!.operationId, action: 'OVEN_LOAD_POSTED' },
    }),
  ).toBe(1);
  expect(
    (await route('GET', '/production?batchId=' + batchId, producer)).json()
      .items[0],
  ).toMatchObject({
    ovenId,
    load: { operationId: a!.operationId },
    inputs: [{ batchId, weight: '200.000' }],
  });
  expect(
    (
      await route(
        'GET',
        '/reports/combined?dateFrom=' +
          day(-1) +
          '&dateTo=' +
          day(0) +
          '&sections=production&batchId=' +
          batchId,
        admin,
      )
    )
      .json()
      .sections[0].metrics.map((m: { weight: string }) => m.weight),
  ).toEqual(['200.000', '50.000', '150.000']);
  await expect(
    runtime.ovenLoad.delete({ where: { ovenId } }),
  ).rejects.toThrow();
});
it('V1.1: пополнение, выпуск, доставка, исправление двух фасовок, журнал и экспорт', async () => {
  await createPair();
  async function correct(
    originalOperationId: string,
    kind: string,
    payload: object,
  ) {
    const body = {
      originalOperationId,
      reason: 'Контрольное уточнение',
      replacement: { kind, payload },
    };
    const preview = await route('POST', '/corrections/preview', admin, body);
    expect(preview.statusCode, preview.body).toBe(200);
    return posted(
      await post('/corrections', admin, {
        ...body,
        previewVersion: preview.json().previewVersion,
      }),
    );
  }
  const receiveBody = { ...receipt('500'), batchNumber: 'QA-308' };
  const first = await posted(await post('/receipts', producer, receiveBody));
  const second = await posted(
    await post('/receipts', producer, { ...receiveBody, weight: '199' }),
  );
  await correct(second.operationId, 'RECEIPT', {
    ...receiveBody,
    weight: '200',
  });
  const raw = first.balances[0]!.batchId;
  expect(await stock(raw)).toBe('700.000');
  const run = await legacyRun(raw, '600', '149', day(0), 'QA-412');
  await correct(run.operationId, 'PRODUCTION', {
    ...production(raw, '600', '150'),
    batchNumber: 'QA-412',
  });
  expect(await stock(raw)).toBe('100.000');
  const unversioned = await Promise.all(
    [100, 500].map(async (grams) => {
      const article = '000' + randomUUID();
      const sku = await db.sku.create({
        data: {
          name: 'Сушёное вымя ' + grams,
          article,
          code: article,
          productTypeId: productId,
          packGrams: grams,
        },
      });
      return { skuId: sku.id, packs: grams === 100 ? 200 : 100 };
    }),
  );
  await supply(unversioned);
  const items = unversioned.map((x) => ({
    ...x,
    version: versions.get(x.skuId),
  }));
  const shipment = await posted(
    await post('/shipments', sales, { customerId, items }),
  );
  const url = '/shipments/' + shipment.operationId + '/delivery';
  expect(
    (await route('POST', url, sales, { status: 'DELIVERED', revision: 0 }))
      .statusCode,
  ).toBe(200);
  expect(
    (
      await route('POST', url, admin, {
        status: 'SHIPPED',
        revision: 1,
        reason: 'Уточнение',
      })
    ).statusCode,
  ).toBe(200);
  items[0]!.packs = 150;
  const correction = await correct(shipment.operationId, 'SHIPMENT', {
    customerId,
    items,
  });
  expect(await stock(productId)).toBe('80.000');
  expect((await ready(items[0]!.skuId))!.packs).toBe('50');
  const link = await db.correction.findUniqueOrThrow({
    where: { operationId: correction.operationId },
  });
  expect(link.originalOperationId).toBe(shipment.operationId);
  const history = '/admin/operations/' + shipment.operationId + '/history';
  for (const account of [sales, producer]) {
    expect((await route('GET', history, account)).statusCode).toBe(403);
  }
  const archived = await route('GET', history, admin);
  expect(archived.statusCode).toBe(200);
  expect(archived.json().document.payload.items).toEqual(
    expect.arrayContaining([
      { skuId: items[0]!.skuId, packs: 200 },
      { skuId: items[1]!.skuId, packs: 100 },
    ]),
  );
  expect(
    await db.auditLog.count({
      where: { entityId: correction.operationId, action: 'CORRECTION_POSTED' },
    }),
  ).toBe(1);
  const journal = (
    await route(
      'GET',
      '/shipments?batchId=' +
        productId +
        '&search=' +
        encodeURIComponent('СУШЁНОЕ'),
      sales,
    )
  ).json();
  expect(
    journal.items.map((x: { operationId: string }) => x.operationId),
  ).toEqual([link.replacementOperationId]);
  const path = '/reports/shipments',
    query = '?batchId=' + productId;
  const report = (await route('GET', path + query, admin)).json();
  expect(report.weight).toBe('65.000');
  expect(
    report.rows.map((x: { cells: string[] }) => x.cells[9]).sort(),
  ).toEqual(['65.000', '—']);
  const excel = await route(
    'GET',
    path + '/export' + query + '&format=xlsx',
    admin,
  );
  const { default: Excel } = await import('exceljs');
  const book = new Excel.Workbook();
  await book.xlsx.load(new Uint8Array(excel.rawPayload).buffer);
  const sheet = book.worksheets[0]!;
  expect([sheet.getCell('I4').value, sheet.getCell('I5').value].sort()).toEqual(
    [15, 50],
  );
  expect(sheet.getCell('J4').value).toBe(65);
  expect(sheet.getCell('J5').value).toBeNull();
  expect(sheet.getCell('F4').value).toMatch(/^000/);
  expect(sheet.getCell('A4').value).toBeInstanceOf(Date);
  const pdf = await route(
    'GET',
    path + '/export' + query + '&format=pdf',
    admin,
  );
  expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  expect(
    (await route('GET', '/reports/balances' + query, admin)).json().weight,
  ).toBe('80.000');
});
it('150 кг вымени: две фасовки, доставка, повтор, отзыв и защита общего остатка', async () => {
  const { batchId } = await output('150');
  await db.productType.update({
    where: { id: batchId },
    data: { name: 'Вымя сушёное' },
  });
  const items = await Promise.all(
    [100, 500].map(async (packGrams, index) => {
      const article = randomUUID();
      const sku = await db.sku.create({
        data: {
          productTypeId: batchId,
          name: 'Вымя ' + packGrams,
          article,
          code: article,
          packGrams,
        },
      });
      const response = await route(
        'GET',
        '/skus?productTypeId=' + batchId + '&search=' + article,
        sales,
      );
      expect(response.json().total).toBe(1);
      return {
        skuId: sku.id,
        packs: index ? 100 : 200,
        version: response.json().items[0].version,
      };
    }),
  );
  await posted(
    await post('/packing', producer, {
      items: items.map((x) => ({ ...x, productTypeId: batchId })),
    }),
  );
  for (const row of items) row.version = (await ready(row.skuId))!.version;
  const body = { customerId, items };
  const check = await route('POST', '/shipments/check', sales, body);
  expect(check.json(), check.body).toMatchObject({
    balances: [
      { quantity: '0.000', packs: '0' },
      { quantity: '0.000', packs: '0' },
    ],
  });
  for (const packs of [-1, 0, 1.2])
    expect(
      (
        await post('/shipments', sales, {
          customerId,
          items: [{ ...items[0], packs }],
        })
      ).statusCode,
    ).toBe(400);
  const sent = await posted(await post('/shipments', sales, body));
  const id = sent.operationId;
  const path = '/shipments/' + id + '/delivery';
  const journal = async (status: string) =>
    (
      await route(
        'GET',
        '/shipments?status=' +
          status +
          '&search=' +
          encodeURIComponent(sent.number),
        sales,
      )
    ).json();
  const rows = await journal('SHIPPED');
  expect(rows.total).toBe(1);
  expect(
    rows.items[0].items.map((r: { weight: string }) => r.weight).sort(),
  ).toEqual(['20.000', '50.000']);
  expect(await stock(batchId)).toBe('80.000');
  const confirm = { status: 'DELIVERED', revision: 0 };
  expect((await route('POST', path, producer, confirm)).statusCode).toBe(403);
  const results = await Promise.all(
    [sales, sales].map((u) => route('POST', path, u, confirm)),
  );
  for (const r of results) expect(r.statusCode, r.body).toBe(200);
  expect((await journal('DELIVERED')).items[0].delivery).toMatchObject([
    {
      action: 'DELIVERY_CONFIRMED',
      actor: expect.any(String),
      at: expect.any(String),
    },
  ]);
  expect(await stock(batchId)).toBe('80.000');
  const cancel = { originalOperationId: id, reason: 'Проверка' };
  expect((await post('/corrections', sales, cancel)).statusCode).toBe(403);
  expect(
    (await route('POST', '/corrections/preview', admin, cancel)).statusCode,
  ).toBe(409);
  const revoke = {
    status: 'SHIPPED',
    revision: 1,
    reason: 'Ошибочное подтверждение',
  };
  expect((await route('POST', path, sales, revoke)).statusCode).toBe(403);
  expect(
    (await route('POST', path, admin, { ...revoke, reason: ' ' })).statusCode,
  ).toBe(400);
  expect((await route('POST', path, admin, revoke)).statusCode).toBe(200);
  expect((await route('POST', path, sales, confirm)).statusCode).toBe(409);
  expect((await journal('SHIPPED')).items[0].delivery).toMatchObject([
    { action: 'DELIVERY_CONFIRMED' },
    { action: 'DELIVERY_REVOKED', reason: revoke.reason },
  ]);
  expect(
    (
      await post('/shipments', sales, {
        customerId,
        items: [{ ...items[0], packs: 301 }, items[1]],
      })
    ).statusCode,
  ).toBe(409);
  expect(await stock(batchId)).toBe('80.000');
  expect(await db.stockMovement.count({ where: { batchId } })).toBe(2);
  const where = { id: items[0]!.skuId };
  for (const data of [{ packGrams: 99 }, { active: false }]) {
    await db.sku.update({ where, data });
    expect((await post('/shipments', sales, body)).statusCode).toBe(409);
  }
  expect(await stock(batchId)).toBe('80.000');
});
async function amend(
  originalOperationId: string,
  kind?: string,
  payload?: object,
) {
  const body = {
    originalOperationId,
    reason: 'Контроль исправления',
    replacement: kind ? { kind, payload } : undefined,
  };
  const check = await route('POST', '/corrections/preview', admin, body);
  expect(check.statusCode, check.body).toBe(200);
  const postedDoc = await posted(
    await post('/corrections', admin, {
      ...body,
      previewVersion: check.json().previewVersion,
    }),
  );
  return postedDoc as Posted & { replacementOperationId: string };
}
it('Исправления V1.2: печь, выпуск после фасовки, брак и возврат по цепочке', async () => {
  await createPair();
  const raw = await receive('100');
  const initial = await loadOven(raw.batchId, '80');
  const changed = await amend(initial.operationId, 'OVEN_LOAD', {
    batchId: raw.batchId,
    weight: '90',
  });
  expect(await stock(raw.batchId)).toBe('10.000');
  const ovenId = (
    await db.ovenLoad.findFirstOrThrow({
      where: { operationId: changed.replacementOperationId },
    })
  ).ovenId;
  const drying = { ovenId, productTypeId: productId, weight: '50' };
  const finished = await posted(await post('/drying', producer, drying));
  const { item } = await packSku(100, 200);
  const packed = await posted(
    await post('/packing', producer, { items: [item] }),
  );
  const replace = (weight: string) => ({
    inputs: [{ batchId: ovenId, weight: '90' }],
    outputs: [{ productTypeId: productId, weight }],
  });
  expect(
    (
      await post('/corrections', admin, {
        originalOperationId: finished.operationId,
        reason: 'Ошибка',
        replacement: { kind: 'PRODUCTION', payload: replace('19') },
      })
    ).statusCode,
  ).toBe(409);
  const next = await amend(finished.operationId, 'PRODUCTION', replace('45'));
  expect(await stock(productId)).toBe('25.000');
  const ver = (await ready(item.skuId))!.version;
  const lost = await posted(
    await post('/pack-write-offs', sales, {
      skuId: item.skuId,
      packs: 10,
      version: ver,
      reason: 'Брак',
    }),
  );
  const corrected = await amend(packed.operationId, 'PACKING', {
    items: [{ ...item, packs: 180, badPacks: 2, wasteKg: '1' }],
    reason: 'Крошка',
  });
  expect(await stock(productId)).toBe('25.800');
  expect((await ready(item.skuId))!.packs).toBe('170');
  const loss = await amend(lost.operationId, 'PACK_WRITE_OFF', {
    skuId: item.skuId,
    packs: 5,
    version: ver,
    reason: 'Брак',
  });
  await amend(loss.replacementOperationId);
  const dryDefect = await posted(
    await post('/write-offs', admin, {
      ...writeOff(productId, '2'),
      isDefect: true,
    }),
  );
  const fixed = await amend(dryDefect.operationId, 'WRITE_OFF', {
    ...writeOff(productId, '1'),
    isDefect: true,
  });
  await amend(fixed.replacementOperationId);
  await amend(corrected.replacementOperationId);
  expect(await stock(productId)).toBe('45.000');
  await amend(next.replacementOperationId);
  expect(await stock(ovenId)).toBe('90.000');
  const again = await posted(await post('/drying', producer, drying));
  await amend(again.operationId);
  await amend(changed.replacementOperationId);
  expect(await stock(raw.batchId)).toBe('100.000');
  expect(await stock(ovenId)).toBe('0.000');
  expect((await post('/drying', producer, drying)).statusCode).toBe(409);
});
async function sellable(packs = 100) {
  await output('100');
  const { item } = await packSku(100, packs);
  await posted(await post('/packing', producer, { items: [item] }));
  return {
    skuId: item.skuId,
    version: (await ready(item.skuId))!.version,
    packs,
  };
}
it('Готовые пачки: агрегация повторов, отказ старому клиенту и конкурентный расход', async () => {
  const item = await sellable();
  const line = { ...item, packs: 51 };
  const body = { customerId, items: [line, line] };
  const old = { customerId, items: [{ skuId: item.skuId, packs: 1 }] };
  expect((await post('/shipments', sales, old)).statusCode).toBe(400);
  expect(
    (
      await post('/admin/operations', admin, {
        kind: 'SHIPMENT',
        payload: { ...old, effectiveDate: day(-1) },
      })
    ).statusCode,
  ).toBe(400);
  expect((await post('/shipments', producer, body)).statusCode).toBe(403);
  expect((await post('/shipments', sales, body)).statusCode).toBe(409);
  expect((await ready(item.skuId))!.packs).toBe('100');
  const split = { customerId, items: [line, { ...line, packs: 9 }] };
  const key = randomUUID();
  const race = await Promise.all(
    [sales, admin].map((user) => post('/shipments', user, split, key)),
  );
  expect(race.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  const winner = race[0]!.statusCode === 201 ? sales : admin;
  const sent = await posted(await post('/shipments', winner, split, key));
  expect((await ready(item.skuId))!.packs).toBe('40');
  expect(await stock(productId)).toBe('90.000');
  const doc = await db.shipment.findUniqueOrThrow({
    where: { operationId: sent.operationId },
    include: { items: true },
  });
  expect(doc).toMatchObject({ stockModel: 'PACKED', items: [{ packs: 60 }] });
  const conflict = await Promise.all([
    post('/shipments', sales, { customerId, items: [{ ...line, packs: 30 }] }),
    post('/pack-write-offs', producer, { ...line, packs: 30, reason: 'Брак' }),
  ]);
  expect(conflict.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  expect((await ready(item.skuId))!.packs).toBe('10');
  expect(await stock(productId)).toBe('90.000');
});
it('Исправление отгрузки конкурирует с новым расходом тех же пачек', async () => {
  const item = await sellable();
  const body = (packs: number) => ({ customerId, items: [{ ...item, packs }] });
  const sale = await posted(await post('/shipments', sales, body(60)));
  const fix = {
    originalOperationId: sale.operationId,
    reason: 'Сверка',
    replacement: { kind: 'SHIPMENT', payload: body(90) },
  };
  const preview = await route('POST', '/corrections/preview', admin, fix);
  expect(preview.statusCode, preview.body).toBe(200);
  const results = await Promise.all([
    post('/corrections', admin, {
      ...fix,
      previewVersion: preview.json().previewVersion,
    }),
    post('/shipments', sales, body(30)),
  ]);
  expect(results.map((x) => x.statusCode).sort()).toEqual([201, 409]);
  expect((await ready(item.skuId))!.packs).toBe('10');
  expect(await stock(productId)).toBe('90.000');
});
it('Брак сырья исправляется и отменяется отдельно от брака продукции', async () => {
  await createPair();
  const raw = await receive('5');
  const defect = (kg: string) => ({
    ...writeOff(raw.batchId, kg),
    isDefect: true,
  });
  const lost = await posted(await post('/write-offs', producer, defect('2')));
  const fixed = await amend(lost.operationId, 'WRITE_OFF', defect('1'));
  expect(await stock(raw.batchId)).toBe('4.000');
  const report = await route(
    'GET',
    '/reports/combined?dateFrom=' +
      day(0) +
      '&dateTo=' +
      day(0) +
      '&sections=packing,write-offs',
    admin,
  );
  expect(report.json().sections[1].metrics).toContainEqual({
    name: 'Брак сырья',
    weight: '1.000',
  });
  await amend(fixed.replacementOperationId);
  expect(await stock(raw.batchId)).toBe('5.000');
});
it('доставка и отмена одного документа взаимоисключающие', async () => {
  const { batchId } = await output('10');
  await supplyGrams(batchId, 10000);
  const { operationId } = await posted(
    await post('/shipments', sales, ship({ batchId, weight: '3' })),
  );
  const command = {
    originalOperationId: operationId,
    reason: 'Проверка одновременной отмены',
  };
  const preview = await route('POST', '/corrections/preview', admin, command);
  expect(preview.statusCode, preview.body).toBe(200);
  const [cancel, delivery] = await Promise.all([
    post('/corrections', admin, {
      ...command,
      previewVersion: preview.json().previewVersion,
    }),
    route('POST', '/shipments/' + operationId + '/delivery', sales, {
      status: 'DELIVERED',
      revision: 0,
    }),
  ]);
  expect([
    [201, 409],
    [409, 200],
  ]).toContainEqual([cancel.statusCode, delivery.statusCode]);
  expect((await ready(batchId))?.weight).toBe(
    cancel.statusCode === 201 ? '10.000' : '7.000',
  );
});
it('две конкурентные отгрузки не могут израсходовать один запас дважды', async () => {
  const { batchId } = await output('5');
  await supplyGrams(batchId, 5000);
  const results = await Promise.all(
    [admin, sales].map((user) =>
      post('/shipments', user, ship({ batchId, weight: '3' })),
    ),
  );
  expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  expect((await ready(batchId))?.weight).toBe('2.000');
});
it('конкурентные отгрузка и списание делят общий остаток без перерасхода', async () => {
  const a = await output('300');
  const packed = await supplyGrams(a.batchId, 300000);
  const results = await Promise.all([
    post('/shipments', sales, ship({ batchId: a.batchId, weight: '200' })),
    post('/pack-write-offs', sales, {
      skuId: a.batchId,
      packs: 200000,
      version: versions.get(a.batchId),
      reason: 'Брак',
    }),
  ]);
  expect(results.map((row) => row.statusCode).sort()).toEqual([201, 409]);
  expect((await ready(a.batchId))?.weight).toBe('100.000');
  expect(
    (
      await db.stockMovement.aggregate({
        where: { batchId: packed.balances[0]!.batchId },
        _sum: { delta: true },
      })
    )._sum.delta?.toFixed(3),
  ).toBe('100.000');
});

it('загружает исходные документы только для A, отклоняет неизменённую отгрузку и устаревший просмотр', async () => {
  const a = await output('500', day(-2)),
    b = await output();
  await supplyGrams(a.batchId, 500000);
  await supplyGrams(b.batchId, 500000);
  const get = (id: string, user = admin) =>
    route('GET', '/admin/operations/' + id, user);
  const raw = await posted(await post('/receipts', producer, receipt('12')));
  expect((await get(raw.operationId)).json().document.payload).toMatchObject(
    receipt('12.000'),
  );
  expect((await get(a.operationId)).json().document.payload).toMatchObject({
    effectiveDate: day(-2),
    outputs: [{ weight: '500.000' }],
  });
  const items = [
    { batchId: a.batchId, weight: '500' },
    { batchId: b.batchId, weight: '2' },
  ];
  const original = await posted(
    await post('/shipments', sales, ship(...items)),
  );
  expect((await get(original.operationId, sales)).statusCode).toBe(403);
  expect((await get(original.operationId, producer)).statusCode).toBe(403);
  const source = (await get(original.operationId)).json();
  expect(source.document.payload.items).toHaveLength(2);
  const body = {
    originalOperationId: original.operationId,
    reason: 'Уточнение',
    replacement: { kind: 'SHIPMENT', payload: ship(...items.reverse()) },
  };
  expect((await post('/corrections', admin, body)).json().error.code).toBe(
    'NO_CHANGES',
  );
  items[1]!.weight = '499.999';
  body.replacement.payload = ship(...items);
  const preview = await post('/corrections/preview', admin, body);
  expect(preview.statusCode, preview.body).toBe(200);
  await posted(
    await post('/pack-write-offs', sales, {
      skuId: b.batchId,
      packs: 1000,
      version: versions.get(b.batchId),
      reason: 'Списание',
    }),
  );
  const stale = await post('/corrections', admin, {
    ...body,
    previewVersion: preview.json().previewVersion,
  });
  expect(stale.json().error.code).toBe('STALE_PREVIEW');
  expect(await stock(a.batchId)).toBe('0.000');
  const fresh = await post('/corrections/preview', admin, body);
  await posted(
    await post('/corrections', admin, {
      ...body,
      previewVersion: fresh.json().previewVersion,
    }),
  );
  expect((await ready(a.batchId))?.weight).toBe('0.001');
  expect((await ready(b.batchId))?.weight).toBe('497.000');
  expect((await get(original.operationId)).statusCode).toBe(409);
});
it('проводит полный цикл и сохраняет аудит первоначального списания, сторно и замены', async () => {
  const a = await output();
  await supplyGrams(a.batchId, 200000);
  await posted(
    await post(
      '/shipments',
      sales,
      ship({ batchId: a.batchId, weight: '200' }),
    ),
  );
  expect(
    (
      await post(
        '/shipments',
        sales,
        ship({ batchId: a.batchId, weight: '400' }),
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (await post('/write-offs', sales, writeOff(a.batchId, '5', '  ')))
      .statusCode,
  ).toBe(400);
  const original = await posted(
    await post('/write-offs', sales, writeOff(a.batchId, '5')),
  );
  expect(await stock(a.batchId)).toBe('295.000');
  const correction = {
    originalOperationId: original.operationId,
    reason: 'Уточнение результата взвешивания',
    replacement: {
      kind: 'WRITE_OFF',
      payload: writeOff(a.batchId, '3', 'Уточнённый вес'),
    },
  };
  const preview = await post('/corrections/preview', admin, correction);
  expect(preview.statusCode, preview.body).toBe(200);
  expect(preview.json()).toMatchObject({
    preview: true,
    balances: [{ quantity: '297.000' }],
  });
  expect(await stock(a.batchId)).toBe('295.000');
  expect(
    await db.correction.count({
      where: { originalOperationId: original.operationId },
    }),
  ).toBe(0);
  const bad = {
    ...correction,
    replacement: { kind: 'WRITE_OFF', payload: writeOff(a.batchId, '999') },
  };
  expect((await post('/corrections', admin, bad)).statusCode).toBe(409);
  expect(await stock(a.batchId)).toBe('295.000');
  const key = randomUUID();
  const applied = await posted(
    await post('/corrections', admin, correction, key),
  );
  expect(
    await posted(await post('/corrections', admin, correction, key)),
  ).toEqual(applied);
  expect(
    (await post('/corrections', admin, correction)).json().error.code,
  ).toBe('ALREADY_REVERSED');
  expect(await stock(a.batchId)).toBe('297.000');
  const persisted = await db.correction.findUniqueOrThrow({
    where: { operationId: applied.operationId },
  });
  expect(persisted.replacementOperationId).toBeTruthy();
  expect(
    await db.stockMovement.count({
      where: { operationId: original.operationId },
    }),
  ).toBe(1);
  expect(
    (await route('GET', `/batches/${a.batchId}/history`, admin))
      .json()
      .items.map((item: { kind: string }) => item.kind),
  ).toEqual(['PRODUCTION', 'PACKING', 'WRITE_OFF', 'CORRECTION', 'WRITE_OFF']);
  expect(
    (await route('GET', `/batches/${a.batchId}/history`, sales))
      .json()
      .items.map((item: { kind: string }) => item.kind),
  ).toEqual(['WRITE_OFF', 'CORRECTION', 'WRITE_OFF']);
  const audit = await route(
    'GET',
    `/audit?action=CORRECTION_POSTED&actorId=${adminId}&sort=desc&pageSize=1`,
    admin,
  );
  expect(audit.statusCode).toBe(200);
  expect(
    await db.auditLog.count({
      where: { entityId: applied.operationId, action: 'CORRECTION_POSTED' },
    }),
  ).toBe(1);
  expect(audit.json().items).toContainEqual(
    expect.objectContaining({
      entityId: applied.operationId,
      safeDetails: expect.objectContaining({
        reason: correction.reason,
        originalOperationId: original.operationId,
      }),
    }),
  );
});

it('проверяет префиксные остатки при задней дате даже при положительном текущем остатке', async () => {
  const a = await output('500', day(-4));
  await supplyGrams(a.batchId, 500000, day(-4));
  const shipment = await posted(
    await post('/admin/operations', admin, {
      kind: 'SHIPMENT',
      payload: {
        ...ship({ batchId: a.batchId, weight: '400' }),
        effectiveDate: day(-2),
      },
    }),
  );
  const correction = await posted(
    await post('/corrections', admin, {
      originalOperationId: shipment.operationId,
      reason: 'Возврат ошибочно проведённой операции',
      effectiveDate: day(-1),
    }),
  );
  expect((await ready(a.batchId))?.weight).toBe('500.000');
  expect(
    (
      await db.operation.findUniqueOrThrow({
        where: { id: correction.operationId },
      })
    ).effectiveDate
      .toISOString()
      .slice(0, 10),
  ).toBe(day(-1));
  const backdated = {
    kind: 'SHIPMENT',
    payload: {
      ...ship({ batchId: a.batchId, weight: '200' }),
      effectiveDate: day(-3),
    },
  };
  expect(
    (await post('/admin/operations', admin, backdated)).json().error.code,
  ).toBe('INSUFFICIENT_STOCK');
  expect((await ready(a.batchId))?.weight).toBe('500.000');
  expect(
    (
      await post('/admin/operations', admin, {
        kind: 'WRITE_OFF',
        payload: { ...writeOff(a.batchId, '1'), effectiveDate: day(-5) },
      })
    ).json().error.code,
  ).toBe('INVALID_BATCH_DATE');
  expect(
    (
      await post('/admin/operations', admin, {
        kind: 'WRITE_OFF',
        payload: { ...writeOff(a.batchId, '1'), effectiveDate: day(1) },
      })
    ).statusCode,
  ).toBe(400);
  expect((await post('/shipments', sales, backdated.payload)).statusCode).toBe(
    400,
  );
});

it('отклоняет сторно зависимых партий и разграничивает историю и проведение', async () => {
  const a = await output('500', day(-1));
  await supplyGrams(a.batchId, 500000);
  const correction = {
    originalOperationId: a.receiptId,
    reason: 'Проверка зависимой партии',
  };
  expect(
    (await post('/corrections', admin, correction)).json().error.code,
  ).toBe('INSUFFICIENT_STOCK');
  await posted(
    await post(
      '/shipments',
      sales,
      ship({ batchId: a.batchId, weight: '500' }),
    ),
  );
  expect(
    (await route('GET', `/batches/${a.batchId}`, sales)).json().status,
  ).toBe('DEPLETED');
  expect(
    (
      await post('/corrections', admin, {
        ...correction,
        originalOperationId: a.operationId,
      })
    ).json().error.code,
  ).toBe('INSUFFICIENT_STOCK');
  expect(
    (await post('/corrections', admin, { ...correction, reason: ' ' }))
      .statusCode,
  ).toBe(400);
  expect(
    (await post('/corrections/preview', producer, correction)).statusCode,
  ).toBe(403);
  expect(
    (
      await post('/admin/operations', producer, {
        kind: 'RECEIPT',
        payload: receipt('1'),
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await post(
        '/shipments',
        producer,
        ship({ batchId: a.batchId, weight: '1' }),
      )
    ).statusCode,
  ).toBe(403);
  expect((await route('GET', '/shipments', producer)).statusCode).toBe(403);
  expect((await route('GET', '/write-offs', sales)).statusCode).toBe(200);
  expect((await route('GET', '/audit', sales)).statusCode).toBe(403);
  expect(
    (await route('GET', `/batches/${a.batchId}/history`, producer))
      .json()
      .items.map((item: { kind: string }) => item.kind),
  ).toEqual(['PRODUCTION', 'PACKING']);
});
const route = (
  method: 'GET' | 'POST' | 'PATCH',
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
const materials: string[] = [],
  products: string[] = [];
async function createPair() {
  const name = tag + randomUUID();
  productId = (
    await db.productType.create({ data: { name, nameNormalized: name } })
  ).id;
  products.push(productId);
  materialId = (
    await db.materialType.create({
      data: { name, nameNormalized: name, productTypeId: productId },
    })
  ).id;
  materials.push(materialId);
  await db.sku.create({
    data: {
      id: productId,
      productTypeId: productId,
      article: name,
      code: name,
      name,
      packGrams: 1,
    },
  });
}
beforeAll(async () => {
  await createPair();
  supplierId = (
    await db.supplier.create({
      data: { name: `Поставщик ${tag}`, nameNormalized: tag },
    })
  ).id;
  producer = (await actor('P', 'a')).session;
  colleague = (await actor('P', 'b')).session;
  sales = (await actor('S')).session;
  const administrator = await actor('A');
  adminId = administrator.id;
  admin = administrator.session;
  customerId = (
    await db.customer.create({
      data: { name: `Получатель ${tag}`, nameNormalized: tag },
    })
  ).id;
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
          { sku: { productTypeId: { in: products } } },
          { inOven: { operationId: { in: ids } } },
          { materialTypeId: { in: materials } },
          { productTypeId: { in: products } },
        ],
      },
      select: { id: true },
    })
  ).map((row) => row.id);
  await db.$transaction([
    db.notificationOutbox.deleteMany({ where: { operationId: { in: ids } } }),
    db.pushSubscription.deleteMany({ where: { userId: { in: users } } }),
    db.packLine.deleteMany({ where: { operationId: { in: ids } } }),
    db.packDocument.deleteMany({ where: { operationId: { in: ids } } }),
    db.stockMovement.deleteMany({ where: { operationId: { in: ids } } }),
    db.correction.deleteMany({ where: { operationId: { in: ids } } }),
    db.shipmentItem.deleteMany({ where: { shipmentId: { in: ids } } }),
    db.shipment.deleteMany({ where: { operationId: { in: ids } } }),
    db.writeOff.deleteMany({ where: { operationId: { in: ids } } }),
    db.customer.deleteMany({
      where: { id: { in: customerId ? [customerId] : [] } },
    }),
    db.stockBalance.deleteMany({ where: { batchId: { in: batches } } }),
    db.receipt.deleteMany({ where: { operationId: { in: ids } } }),
    db.productionInput.deleteMany({ where: { runId: { in: ids } } }),
    db.productionOutput.deleteMany({ where: { runId: { in: ids } } }),
    db.productionRun.deleteMany({ where: { operationId: { in: ids } } }),
    db.ovenLoad.deleteMany({ where: { operationId: { in: ids } } }),
    db.operation.deleteMany({ where: { id: { in: ids } } }),
    db.batch.deleteMany({ where: { id: { in: batches } } }),
    db.materialType.deleteMany({
      where: { id: { in: materials } },
    }),
    db.supplier.deleteMany({
      where: { id: { in: supplierId ? [supplierId] : [] } },
    }),
    db.sku.deleteMany({ where: { productTypeId: { in: products } } }),
    db.productType.deleteMany({
      where: { id: { in: products } },
    }),
    db.idempotencyKey.deleteMany({ where: { userId: { in: users } } }),
    db.session.deleteMany({ where: { userId: { in: users } } }),
    db.auditLog.deleteMany({ where: { actorId: { in: users } } }),
    db.userRole.deleteMany({ where: { userId: { in: users } } }),
    db.user.deleteMany({ where: { id: { in: users } } }),
  ]);
  await db.$disconnect();
});

it('руководитель имеет отдельную роль без доступа к операциям, справочникам и отчётам', async () => {
  const manager = await actor('M', '1');
  const second = await actor('M', '2');
  for (const user of [manager, second]) {
    expect((await route('GET', '/auth/me', user.session)).json().roles).toEqual(
      ['M'],
    );
    expect(
      (await route('GET', '/overview/stock?stage=raw', user.session))
        .statusCode,
    ).toBe(200);
  }
  for (const code of ['P', 'S', 'A']) {
    expect(
      (
        await route('PATCH', '/users/' + manager.id, admin, {
          roles: ['M', code],
        })
      ).statusCode,
    ).toBe(400);
  }
  expect(
    (
      await route('POST', '/users', admin, {
        login: 'invalid-m',
        displayName: 'Проверка',
        roles: ['M', 'A'],
      })
    ).statusCode,
  ).toBe(400);
  for (const path of [
    '/users',
    '/directories/material-types',
    '/audit',
    '/production',
    '/receipts',
    '/raw-stock',
    '/batches',
    '/oven-loads',
    '/write-offs',
    '/packing',
    '/packed-stock',
    '/skus',
    '/shipments',
    '/admin/operations',
    '/reports/balances',
    '/reports/balances/export?format=pdf',
  ]) {
    expect((await route('GET', path, manager.session)).statusCode, path).toBe(
      403,
    );
  }
  expect(
    (await post('/receipts', manager.session, receipt('1'))).statusCode,
  ).toBe(403);
  expect(
    (await route('GET', '/overview/stock?stage=raw', producer)).statusCode,
  ).toBe(403);
  expect((await route('GET', '/overview/shipments', sales)).statusCode).toBe(
    403,
  );
  expect(
    (await route('GET', '/overview/stock?stage=unknown', manager.session))
      .statusCode,
  ).toBe(400);
  expect(
    (await route('PATCH', '/users/' + manager.id, admin, { roles: ['P'] }))
      .statusCode,
  ).toBe(200);
  expect(
    (await route('GET', '/overview/stock?stage=raw', manager.session))
      .statusCode,
  ).toBe(401);
});

it('сводка руководителя объединяет партии, учитывает частичную сушку, фасовку и доставку', async () => {
  await createPair();
  const { session } = await actor('M', '3');
  const { name } = await db.materialType.findUniqueOrThrow({
    where: { id: materialId },
  });
  const overview = async (path: string) => {
    const response = await route('GET', '/overview/' + path, session);
    expect(response.statusCode, response.body).toBe(200);
    return response.json().items;
  };
  const summary = (stage: string, zero = false) =>
    overview(
      'stock?stage=' + stage + '&search=' + name + '&includeZero=' + zero,
    );
  for (const stage of ['raw', 'oven', 'dried', 'packed']) {
    expect(await summary(stage)).toEqual([]);
    expect(await summary(stage, true)).toMatchObject([
      { name, weight: stage === 'packed' ? '0.000' : '0' },
    ]);
  }
  const postedTime = async (item: Posted) =>
    (
      await db.operation.findUniqueOrThrow({ where: { id: item.operationId } })
    ).createdAt.toISOString();
  const raw = await receive('10.001');
  const receiptTime = await postedTime(await receive('1'));
  const load = await loadOven(raw.batchId, '5');
  const ovenTime = await postedTime(await loadOven(raw.batchId, '1'));
  const dryTime = await postedTime(
    await posted(
      await post('/drying', producer, {
        ovenId: load.balances[1]!.batchId,
        productTypeId: productId,
        inputWeight: '2',
        weight: '0.777',
      }),
    ),
  );
  const packTime = await postedTime(await supplyGrams(productId, 200));
  const body = ship({ batchId: productId, weight: '0.123' });
  const customer = await db.customer.findUniqueOrThrow({
    where: { id: customerId },
  });
  const sent = await posted(await post('/shipments', sales, body));
  for (const [stage, weight, lastAddedAt] of [
    ['raw', '5.001', receiptTime],
    ['oven', '4.000', ovenTime],
    ['dried', '0.577', dryTime],
    ['packed', '0.077', packTime],
  ] as const) {
    const page = (
      await route(
        'GET',
        '/overview/stock?stage=' + stage + '&search=' + name,
        session,
      )
    ).json();
    expect(page.totalWeight).toBe(weight);
    const packs =
      stage === 'packed' ? { article: name, packGrams: 1, packs: '77' } : {};
    if (stage === 'packed') expect(page.totalPacks).toBe('77');
    expect(page.items).toEqual([
      {
        name,
        weight,
        lastAddedAt,
        ...packs,
        ...(stage === 'dried'
          ? { drying: { input: '2.000', output: '0.777' } }
          : {}),
        ...(stage === 'oven' ? { oldestLoadAt: await postedTime(load) } : {}),
      },
    ]);
  }
  for (const stage of ['raw', 'oven', 'dried', 'packed']) {
    const stockPage = async (size: number) =>
      (
        await route(
          'GET',
          '/overview/stock?includeZero=true&stage=' +
            stage +
            '&pageSize=' +
            size,
          session,
        )
      ).json();
    const all = await stockPage(100);
    const first = await stockPage(1);
    expect(first.items).toHaveLength(1);
    expect(first.totalWeight).toEqual(all.totalWeight);
    if (stage === 'packed') expect(first.totalPacks).toEqual(all.totalPacks);
  }
  await posted(
    await post('/drying', producer, {
      ovenId: load.balances[1]!.batchId,
      productTypeId: productId,
      inputWeight: '3',
      weight: '2.001',
    }),
  );
  expect(await summary('dried')).toMatchObject([
    { weight: '2.578', drying: { input: '5.000', output: '2.778' } },
  ]);
  const orders = 'shipments?search=' + name;
  expect(
    await overview(
      orders + '&buyer=' + tag + '&status=SHIPPED&dateFrom=' + day(0),
    ),
  ).toEqual([
    {
      number: sent.number,
      customerSnapshot: customer.name,
      createdAt: await postedTime(sent),
      deliveredAt: null,
      status: 'SHIPPED',
      effectiveDate: day(0),
      totalWeight: '0.123',
      items: [
        {
          article: name,
          skuName: name,
          productSnapshot: name,
          packGrams: 1,
          packs: 123,
          weight: '0.123',
        },
      ],
    },
  ]);
  for (const filter of [
    'buyer=unknown',
    'status=DELIVERED',
    'dateTo=' + day(-1),
  ])
    expect(await overview(orders + '&' + filter)).toEqual([]);
  const delivery = '/shipments/' + sent.operationId + '/delivery';
  const acknowledgement = { status: 'DELIVERED', revision: 0 };
  const before = await db.stockMovement.count();
  expect(
    (await route('POST', delivery, session, acknowledgement)).statusCode,
  ).toBe(403);
  expect((await post('/shipments', session, body)).statusCode).toBe(403);
  expect(
    (await post('/oven-loads', session, { batchId: raw.batchId, weight: '1' }))
      .statusCode,
  ).toBe(403);
  expect(
    (
      await post('/corrections', session, {
        originalOperationId: sent.operationId,
        reason: 'Проверка',
      })
    ).statusCode,
  ).toBe(403);
  expect(await db.stockMovement.count()).toBe(before);
  expect(
    (await route('POST', delivery, sales, acknowledgement)).statusCode,
  ).toBe(200);
  const filtered = (
    await route('GET', '/overview/' + orders + '&status=SHIPPED', session)
  ).json();
  expect(filtered).toMatchObject({
    total: 0,
    counts: { SHIPPED: 0, DELIVERED: 1 },
  });
  expect(await overview(orders + '&status=DELIVERED')).toMatchObject([
    {
      number: sent.number,
      status: 'DELIVERED',
      deliveredAt: expect.any(String),
    },
  ]);
});
it('не проводит документ при смене аккаунта вкладки', async () => {
  const before = await db.operation.count();
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/receipts',
    payload: receipt('1'),
    headers: {
      origin,
      cookie: producer.cookie,
      'x-csrf-token': producer.csrf,
      'x-bobik-account': adminId,
      'idempotency-key': randomUUID(),
    },
  });
  expect(response.statusCode).toBe(409);
  expect(response.json().error.code).toBe('ACCOUNT_CHANGED');
  expect(await db.operation.count()).toBe(before);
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
    (await route('POST', '/receipts', sales, receipt('1'), randomUUID()))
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
      '/oven-loads',
      producer,
      { batchId, weight: '200.000' },
      randomUUID(),
    ),
    route(
      'POST',
      '/oven-loads',
      colleague,
      { batchId, weight: '200.000' },
      randomUUID(),
    ),
  ]);
  expect(calls.map((response) => response.statusCode).sort()).toEqual([
    201, 409,
  ]);
  expect(
    calls.find((response) => response.statusCode === 409)?.json().error.code,
  ).toBe('INSUFFICIENT_STOCK');
  expect(await db.ovenLoad.count({ where: { batchId } })).toBe(1);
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
    '/oven-loads',
    producer,
    { batchId, weight: '0.002' },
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
      '/oven-loads',
      producer,
      { batchId, weight: '1' },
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
        '/oven-loads',
        producer,
        { batchId, weight: '1' },
        key,
      )
    ).statusCode,
  ).toBe(201);
});

it('выпускает, связывает партии, записывает аудит и outbox без утечки для отгрузок', async () => {
  await createPair();
  const raw = await receive('3.003');
  const run = await dry(raw.batchId, '3.003', '0.125');
  const finished = run.balances[1]!;
  expect(finished.quantity).toBe('0.125');
  expect(
    (await route('GET', `/batches/${finished.batchId}`, admin)).json().sources,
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
    (await route('GET', `/production?batchId=${raw.batchId}`, admin)).json()
      .total,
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
