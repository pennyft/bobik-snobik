import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildServer } from '../../app/server.js';
import { hashPassword, temporaryPassword } from '../auth/password.js';
import { roleLinks } from '../users/routes.js';
import type { RoleCode } from '@prisma/client';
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

const ship = (...items: { batchId: string; weight: string }[]) => ({
  customerId,
  items: items.map((x) => ({
    skuId: x.batchId,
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
async function output(weight = '500', effectiveDate?: string) {
  await createPair();
  if (effectiveDate) {
    const raw = await posted(
      await post('/admin/operations', admin, {
        kind: 'RECEIPT',
        payload: { ...receipt('3000'), effectiveDate },
      }),
    );
    const run = await posted(
      await post('/admin/operations', admin, {
        kind: 'PRODUCTION',
        payload: {
          ...production(raw.balances[0]!.batchId, '3000', weight),
          effectiveDate,
        },
      }),
    );
    return {
      ...run,
      batchId: run.balances[1]!.batchId,
      receiptId: raw.operationId,
    };
  }
  const raw = await receive('3000');
  const run = await posted(
    await post(
      '/production',
      producer,
      production(raw.batchId, '3000', weight),
    ),
  );
  return {
    ...run,
    batchId: run.balances[1]!.batchId,
    receiptId: raw.operationId,
  };
}

it('проверяет вес выпуска с точностью до грамма во всех способах проведения', async () => {
  const raw = await receive('1.005');
  const smaller = await posted(
    await post(
      '/production',
      producer,
      production(raw.batchId, '0.002', '0.001'),
    ),
  );
  expect(await stock(smaller.balances[1]!.batchId)).toBe('0.001');
  const equal = await posted(
    await post(
      '/production',
      producer,
      production(raw.batchId, '0.003', '0.003'),
    ),
  );
  expect(await stock(equal.balances[1]!.batchId)).toBe('0.004');
  expect(await stock(raw.batchId)).toBe('1.000');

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
    await post(
      '/production',
      producer,
      production(raw.batchId, '0.999', '1.000'),
    ),
    await post('/admin/operations', admin, {
      kind: 'PRODUCTION',
      payload: { ...invalid, effectiveDate: day(-3) },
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
  const insufficient = await post(
    '/production',
    producer,
    production(raw.batchId, '1.001', '1.000'),
  );
  expect(insufficient.statusCode).toBe(409);
  expect(insufficient.json().error.code).toBe('INSUFFICIENT_STOCK');
  expect(await db.stockMovement.count()).toBe(movements);
  expect(await db.operation.count()).toBe(operations);
  expect(await stock(raw.batchId)).toBe('1.000');
  expect(await stock(backdated.batchId)).toBe('500.000');
});

it('сверяет исторические остатки, отгрузки, списания и движение с журналом и ограничивает доступ к отчётам', async () => {
  const run = await output('500.123', day(-3));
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
    await backdate(
      'PRODUCTION',
      production(raw.batchId, '2000.023', '500.004'),
      -29,
    )
  ).balances[1]!;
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
  ).toEqual([0, 2, 1, 3, 2]);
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
      ).toBe(true);
  }
  expect(report.sections[1].weight).toBeUndefined();
  expect(report.sections[4].weight).toBeUndefined();
  expect(
    report.sections[3].rows.some((row: { cells: string[] }) =>
      row.cells.includes('-5.001'),
    ),
  ).toBe(true);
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
});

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
  expect(receipt.total).toBe(2);
  expect(receipt.metrics[0].weight).toBe('0.000');
  expect(production.total).toBe(4);
  expect(
    production.metrics.map((metric: { weight: string }) => metric.weight),
  ).toEqual(['0.000', '0.000']);
  expect(
    production.rows.filter((row: { cells: string[] }) =>
      row.cells.includes('Сторно'),
    ),
  ).toHaveLength(2);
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
  const run = (
    await posted(
      await post('/production', producer, production(raw.batchId, '10', '5')),
    )
  ).balances[1]!.batchId;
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
  expect(result.rows[0].cells).toContain('Отгрузка');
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
    await posted(
      await post('/production', producer, {
        ...production(id, input, output),
        batchNumber,
      }),
    );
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
  expect(
    (await post('/production', producer, production(batch, '2', '1')))
      .statusCode,
  ).toBe(409);
  expect(await stock(batch)).toBe('2.000');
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
  const run = { ...production(raw, '2', '1.501'), batchNumber: '012' };
  expect((await post('/production', producer, run)).statusCode).toBe(409);
  run.outputs[0]!.productTypeId = first;
  const results = await Promise.all(
    [producer, admin].map((x) => post('/production', x, run).then(posted)),
  );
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
  const items = [
    { skuId: sku.id, packs: 2 },
    { skuId: first, packs: 2 },
  ];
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
  ).toBe(1);
  await db.sku.update({
    where: { id: sku.id },
    data: { name: 'Другой', packGrams: 600 },
  });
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
  ).toBe(400);
  expect(
    (await post('/shipments', sales, ship(lineA, { ...lineB, weight: '999' })))
      .statusCode,
  ).toBe(409);
  expect(await stock(a.batchId)).toBe('450.003');
  expect(await stock(b.batchId)).toBe('330.007');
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

it('конкурентные отгрузка и списание делят общий остаток без перерасхода', async () => {
  const a = await output('300');
  const results = await Promise.all([
    post('/shipments', sales, ship({ batchId: a.batchId, weight: '200' })),
    post('/write-offs', sales, writeOff(a.batchId, '200')),
  ]);
  expect(results.map((row) => row.statusCode).sort()).toEqual([201, 409]);
  expect(await stock(a.batchId)).toBe('100.000');
  expect(
    (
      await db.stockMovement.aggregate({
        where: { batchId: a.batchId },
        _sum: { delta: true },
      })
    )._sum.delta?.toFixed(3),
  ).toBe('100.000');
});

it('загружает исходные документы только для A, отклоняет неизменённую отгрузку и устаревший просмотр', async () => {
  const a = await output('500', day(-2)),
    b = await output();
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
  await posted(await post('/write-offs', sales, writeOff(b.batchId, '1')));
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
  expect(await stock(a.batchId)).toBe('0.001');
  expect(await stock(b.batchId)).toBe('497.000');
  expect((await get(original.operationId)).statusCode).toBe(409);
});
it('проводит полный цикл и сохраняет аудит первоначального списания, сторно и замены', async () => {
  const a = await output();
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
  ).toEqual(['PRODUCTION', 'SHIPMENT', 'WRITE_OFF', 'CORRECTION', 'WRITE_OFF']);
  expect(
    (await route('GET', `/batches/${a.batchId}/history`, sales))
      .json()
      .items.map((item: { kind: string }) => item.kind),
  ).toEqual(['SHIPMENT', 'WRITE_OFF', 'CORRECTION', 'WRITE_OFF']);
  const audit = await route(
    'GET',
    `/audit?action=CORRECTION_POSTED&actorId=${adminId}`,
    admin,
  );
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
  expect(await stock(a.batchId)).toBe('500.000');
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
    kind: 'WRITE_OFF',
    payload: { ...writeOff(a.batchId, '200'), effectiveDate: day(-3) },
  };
  expect(
    (await post('/admin/operations', admin, backdated)).json().error.code,
  ).toBe('INSUFFICIENT_STOCK');
  expect(await stock(a.batchId)).toBe('500.000');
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
  expect((await post('/write-offs', sales, backdated.payload)).statusCode).toBe(
    400,
  );
});

it('отклоняет сторно зависимых партий и разграничивает историю и проведение', async () => {
  const a = await output();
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
  ).toBe('SHIPPED');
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
  ).toEqual(['PRODUCTION']);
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
    production(batchId, '0.002', '0.001'),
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
  await createPair();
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
