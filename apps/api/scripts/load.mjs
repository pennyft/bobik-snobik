import { URL } from 'node:url';
import { setInterval, clearInterval } from 'node:timers';
// Run against a dedicated disposable cluster only. All stock writes go through the API.
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import { setTimeout as wait } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import {
  stockVersion,
  skuVersion,
} from '../dist/modules/inventory/expenses.js';
import { buildServer } from '../dist/app/server.js';
import {
  temporaryPassword,
  hashPassword,
} from '../dist/modules/auth/password.js';
import { roleLinks } from '../dist/modules/users/routes.js';
const [mode] = process.argv.slice(2);
const url = new URL(process.env.LOAD_DATABASE_URL);
if (
  url.hostname !== '127.0.0.1' ||
  url.pathname !== '/bobik_load_test' ||
  url.search ||
  process.env.NODE_ENV === 'production' ||
  !['init', 'populate', 'measure', 'probe'].includes(mode)
)
  throw Error('Isolated local load DB required');
url.searchParams.set('connection_limit', '5');
const db = new PrismaClient({ datasourceUrl: url.href });
const origin = 'https://load.invalid';
const app = buildServer(undefined, {
  prisma: db,
  auth: { origins: [origin], secureCookies: true },
});
const sessions = [];
const report = (phase, data) =>
  process.stderr.write(JSON.stringify({ phase, ...data }) + '\n');
async function call(i, path, payload) {
  const res = await app.inject({
    method: payload ? 'POST' : 'GET',
    url: '/api/v1/' + path,
    headers: {
      origin,
      ...sessions[i],
      ...(payload ? { 'idempotency-key': randomUUID() } : {}),
    },
    payload,
  });
  if (res.statusCode >= 400)
    throw Error(path + ' ' + res.statusCode + ' ' + res.json().error?.code);
  return res;
}
async function scenario() {
  const [info] = await db.$queryRaw`SELECT current_database() AS name`;
  if (info.name !== 'bobik_load_test') throw Error('wrong database');
  const count = await db.stockMovement.count();
  if (mode === 'init' && count) throw Error('need empty database');
  for (let i = 0; i < 20; i++) {
    const password = temporaryPassword(),
      login = 'bench-' + randomUUID();
    await db.user.create({
      data: {
        loginNormalized: login,
        displayName: 'Load ' + i,
        passwordHash: await hashPassword(password),
        mustChangePassword: false,
        roles: { create: roleLinks(['P', 'S', 'A']) },
      },
    });
    const res = await call(i, 'auth/login', { login, password });
    sessions[i] = { cookie: res.headers['set-cookie'].split(';')[0] };
    sessions[i]['x-csrf-token'] = (await call(i, 'auth/csrf')).json().csrfToken;
  }
  const entry = async (table) => (await table.findFirstOrThrow()).id;
  const customerId = (
    await db.customer.findFirstOrThrow({
      where: { name: { not: 'Load export' } },
    })
  ).id;
  const sample = (
    await db.customer.upsert({
      where: { nameNormalized: 'load export' },
      update: { name: 'Load export' },
      create: { name: 'Load export', nameNormalized: 'load export' },
    })
  ).id;
  const shipment = (i, batches, customer = customerId) =>
    call(i, 'shipments', {
      customerId: customer,
      items: batches.map((b) => ({
        skuId: b.id,
        packs: 1,
        version: stockVersion(b),
      })),
    });
  if (mode === 'init') {
    const materialTypeId = await entry(db.materialType),
      supplierId = await entry(db.supplier),
      productTypeId = await entry(db.productType);
    await db.materialType.update({
      where: { id: materialTypeId },
      data: { productTypeId },
    });
    await db.sku.createMany({
      data: Array.from({ length: 1000 }, (_, n) => ({
        productTypeId,
        code: 'load-' + n,
        article: 'load-' + n,
        name: 'load-' + n,
        packGrams: 1,
      })),
    });
    const raw = (
      await call(0, 'receipts', {
        materialTypeId,
        supplierId,
        weight: '30000.000',
      })
    ).json().balances[0].batchId;
    for (let i = 0; i < 1000; i++) {
      const load = await call(i % 20, 'oven-loads', {
        batchId: raw,
        weight: '20.000',
      });
      await call(i % 20, 'drying', {
        ovenId: load.json().balances[1].batchId,
        productTypeId,
        weight: '19.000',
      });
    }
    const skus = await db.sku.findMany({
      where: { productTypeId, code: { startsWith: 'load-' } },
    });
    for (let j = 0; j < skus.length; j += 100)
      await call(0, 'packing', {
        items: skus.slice(j, j + 100).map((s) => ({
          skuId: s.id,
          productTypeId,
          packs: 10000,
          version: skuVersion(s),
        })),
      });
  } else {
    const products = await db.sku.findMany({
      where: { code: { startsWith: 'load-' } },
      orderBy: { article: 'asc' },
    });
    if (products.length !== 1000) throw Error('init first');
    const block = (i) => products.slice(i * 100, i * 100 + 100);
    if (mode === 'populate') {
      let sampleRows = await db.shipmentItem.count({
        where: { shipment: { customerId: sample } },
      });
      for (let n = count; n < 100000; n += 1000) {
        await Promise.all(
          Array.from({ length: 10 }, (_, i) =>
            shipment(i, block(i), sampleRows < 10000 ? sample : customerId),
          ),
        );
        sampleRows += 1000;
        if (n % 10000 < 1000) report('progress', { n });
      }
    } else {
      const stats = {};
      async function timed(phase, f) {
        const start = performance.now();
        await f();
        (stats[phase] ??= []).push(performance.now() - start);
      }
      const users = sessions.map((_, i) => i);
      for (let j = 0; j < (mode === 'probe' ? 2 : 10); j++) {
        const start = performance.now();
        await Promise.all(
          users.map((i) =>
            i < 5
              ? timed('write', () => shipment(i, products.slice(i, i + 1)))
              : timed('read', () =>
                  call(i, 'batches?kind=PRODUCT&available=true'),
                ),
          ),
        );
        await wait(Math.max(0, 1000 - performance.now() + start));
      }
      for (let i = 0; i < 5; i++)
        await timed('shipment100', () => shipment(i, block(i)));
      for (const [phase, values] of Object.entries(stats)) {
        values.sort((a, b) => a - b);
        report(phase, {
          samples: values.length,
          p95: Math.round(values[Math.ceil(0.95 * values.length) - 1]),
        });
      }
      if (mode === 'measure') {
        for (const format of ['xlsx', 'pdf']) {
          const start = performance.now();
          let lag = 0,
            last = start;
          const timer = setInterval(() => {
            const now = performance.now();
            lag = Math.max(lag, now - last - 50);
            last = now;
          }, 50);
          timer.unref();
          await Promise.all(
            [0, 1].map(async (i) => {
              const res = await call(
                i,
                'reports/shipments/export?format=' +
                  format +
                  '&customerId=' +
                  sample,
              );
              if (!res.rawPayload.length) throw Error('Empty file');
            }),
          );
          await wait(60);
          clearInterval(timer);
          report('pair-' + format, {
            ms: Math.round(performance.now() - start - 60),
            rss: process.memoryUsage().rss,
            peakKiB: process.resourceUsage().maxRSS,
            lag: Math.round(lag),
          });
        }
      }
    }
  }
  report('done', { movements: await db.stockMovement.count() });
}
try {
  await scenario();
} finally {
  await app.close();
  await db.$disconnect();
}
