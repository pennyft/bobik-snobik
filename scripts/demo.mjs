import { createRequire } from 'node:module';
import process from 'node:process';
import console from 'node:console';
import { URL } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import { execSync } from 'node:child_process';
const origin = process.env.DEMO_ORIGIN ?? 'http://127.0.0.1:5173';
const local = (url) => ['127.0.0.1', 'localhost'].includes(url.hostname);
async function api(path, body, session, posting = false) {
  const h = { Origin: origin };
  if (body) h['Content-Type'] = 'application/json';
  if (session?.cookie) h.Cookie = session.cookie;
  if (session?.csrf) h['X-CSRF-Token'] = session.csrf;
  if (posting) h['Idempotency-Key'] = randomUUID();
  const r = await globalThis.fetch(origin + '/api/v1' + path, {
    method: body ? 'POST' : 'GET',
    headers: h,
    body: body && JSON.stringify(body),
  });
  if (!r.ok)
    throw Error(
      path +
        ' HTTP ' +
        r.status +
        ' ' +
        ((await r.json().catch(() => null))?.error?.code ?? ''),
    );
  if (r.headers.has('set-cookie') && session)
    session.cookie = r.headers.get('set-cookie').split(';')[0];
  return r.status === 204 ? null : r.json();
}
async function activate(login, temp) {
  const s = {};
  const password = randomBytes(12).toString('base64url');
  await api('/auth/login', { login, password: temp }, s);
  s.csrf = (await api('/auth/csrf', null, s)).csrfToken;
  await api(
    '/auth/change-password',
    { oldPassword: temp, newPassword: password },
    s,
  );
  s.csrf = (await api('/auth/csrf', null, s)).csrfToken;
  console.log('ACCOUNT ' + login + ' ' + password);
  return s;
}
(async () => {
  const database = new URL(process.env.DATABASE_URL ?? '');
  if (
    !local(database) ||
    database.pathname !== '/bobik_demo' ||
    !local(new URL(origin)) ||
    process.env.NODE_ENV === 'production'
  ) {
    throw Error('Use an empty local bobik_demo database');
  }
  const health = await globalThis.fetch(origin + '/health/ready', {
    signal: globalThis.AbortSignal.timeout(3000),
  });
  if (!health.ok) throw Error('Start the demo with pnpm dev first');
  const bootstrap = execSync(
    'pnpm --silent --filter @bobik/api admin:create admin "Демо администратор"',
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  const temporary = bootstrap.match(/: ([A-Za-z0-9_-]{32})\s*$/)?.[1];
  if (!temporary)
    throw Error('Admin bootstrap did not return a temporary password');
  const a = await activate('admin', temporary);
  const act = {};
  for (const [login, role, name] of [
    ['production', 'P', 'Демо производство'],
    ['shipping', 'S', 'Демо отгрузки'],
  ]) {
    const u = await api(
      '/users',
      { login, displayName: name, roles: [role] },
      a,
    );
    act[role] = await activate(login, u.temporaryPassword);
  }
  async function ids(path, names) {
    const list = [];
    for (const name of names)
      list.push((await api('/directories/' + path, { name }, a)).id);
    return list;
  }
  const materials = [
    'Курица',
    'Говядина',
    'Индейка',
    'Рыба',
    'Кукуруза',
    'Овощная смесь',
  ];
  const p = await ids(
    'product-types',
    materials.map((name) => name + ' · сушка'),
  );
  const m = [];
  for (const [index, name] of materials.entries())
    m.push(
      (
        await api(
          '/directories/material-types',
          { name, productTypeId: p[index] },
          a,
        )
      ).id,
    );
  const { PrismaClient } = createRequire(
    new URL('../apps/api/package.json', import.meta.url),
  )('@prisma/client');
  const owner = new PrismaClient();
  const sku = [];
  try {
    for (const [index, productTypeId] of p.entries()) {
      const code = 'demo-00' + index;
      sku.push(
        (
          await owner.sku.create({
            data: {
              name: materials[index] + ' 250 г',
              code,
              article: code,
              productTypeId,
              packGrams: 250,
            },
          })
        ).id,
      );
    }
  } finally {
    await owner.$disconnect();
  }
  const s = await ids('suppliers', [
    'Демо · Птичий двор',
    'Демо · Мясной ряд',
    'Демо · Рыбная пристань',
    'Демо · Поле и огород',
  ]);
  const c = await ids('customers', [
    'Демо · Зоолавка «Лапа»',
    'Демо · Магазин «Хвост»',
    'Демо · Центр «Мокрый нос»',
  ]);
  const day = (offset) =>
    new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Minsk' }).format(
      new Date(Date.now() + offset * 86400000),
    );
  const historical = (kind, effectiveDate, details) =>
    api(
      '/admin/operations',
      { kind, payload: { ...details, effectiveDate } },
      a,
      true,
    );
  const earlierReceipt = await historical('RECEIPT', day(-12), {
    materialTypeId: m[3],
    supplierId: s[2],
    weight: '248.620',
  });
  async function dry(batchId, input, productTypeId, weight) {
    const load = await api(
      '/oven-loads',
      { batchId, weight: input },
      act.P,
      true,
    );
    return api(
      '/drying',
      { ovenId: load.balances[1].batchId, productTypeId, weight },
      act.P,
      true,
    );
  }
  async function packForSale(lines) {
    const query = '?skuIds=' + lines.map((x) => x.skuId).join(',');
    const { items } = await api('/skus' + query, null, act.P);
    await api(
      '/packing',
      {
        items: lines.map(({ skuId, packs }) => {
          const { version, productTypeId } = items.find((s) => s.id === skuId);
          return { skuId, version, productTypeId, packs: packs + 10 };
        }),
      },
      act.P,
      true,
    );
    const stock = await api('/packed-stock' + query, null, act.S);
    return lines.map((x) => ({
      ...x,
      version: stock.items.find((s) => s.id === x.skuId).version,
    }));
  }
  const earlierRun = await dry(
    earlierReceipt.balances[0].batchId,
    '175.480',
    p[3],
    '155.625',
  );
  const earlierBatch = earlierRun.balances[1];
  await api(
    '/shipments',
    {
      customerId: c[2],
      items: await packForSale([{ skuId: sku[3], packs: 290 }]),
    },
    act.S,
    true,
  );
  const initialWriteOff = await api(
    '/write-offs',
    {
      batchId: earlierBatch.batchId,
      weight: '3.200',
      reason: 'Повреждение упаковки',
    },
    act.S,
    true,
  );
  await api(
    '/corrections',
    {
      originalOperationId: initialWriteOff.operationId,
      reason: 'Уточнение веса после контрольного взвешивания',
      replacement: {
        kind: 'WRITE_OFF',
        payload: {
          batchId: earlierBatch.batchId,
          weight: '2.750',
          reason: 'Повреждение упаковки, вес подтверждён',
        },
      },
    },
    a,
    true,
  );
  const raw = [];
  for (const [i, j, w] of [
    [0, 0, '280.500'],
    [1, 1, '220.250'],
    [2, 0, '190.750'],
    [3, 2, '165.500'],
    [4, 3, '310.000'],
    [5, 3, '125.750'],
    [0, 0, '140.500'],
  ]) {
    raw.push(
      (
        await api(
          '/receipts',
          { materialTypeId: m[i], supplierId: s[j], weight: w },
          act.P,
          true,
        )
      ).balances[0],
    );
  }
  const out = [];
  for (const [i, j, w, y] of [
    [0, 0, '125', '89.750'],
    [1, 1, '120', '108.250'],
    [2, 2, '100', '71.500'],
    [3, 3, '95', '87.250'],
    [6, 0, '105', '75.500'],
  ]) {
    const r = await dry(raw[i].batchId, w, p[j], y);
    out.push(r.balances[1]);
  }
  for (const [i, rows] of [
    [0, [[0, '44.750']]],
    [
      1,
      [
        [1, '30'],
        [3, '18.500'],
      ],
    ],
    [
      2,
      [
        [2, '16.750'],
        [4, '8.250'],
      ],
    ],
  ]) {
    await api(
      '/shipments',
      {
        customerId: c[i],
        items: await packForSale(
          rows.map(([j, weight]) => ({
            skuId: sku[p.indexOf(out[j].batchId)],
            packs: Number(weight) * 4,
          })),
        ),
      },
      act.S,
      true,
    );
  }
  for (const [b, w, reason] of [
    [raw[4], '2.125', 'Повреждение упаковки при приёмке'],
    [out[1], '1.350', 'Повреждение упаковки при фасовке'],
    [out[2], '0.275', 'Образец для контроля качества'],
  ]) {
    await api(
      '/write-offs',
      { batchId: b.batchId, weight: w, reason },
      b === raw[4] ? act.P : act.S,
      true,
    );
  }
  const balances = await api('/reports/balances', null, a);
  const shipments = await api('/reports/shipments', null, a);
  const writeOffs = await api('/reports/write-offs', null, a);
  console.log(
    `DEMO: ${balances.total} партий, ${shipments.total} строк отгрузки, ${writeOffs.total} строк списания и сторно`,
  );
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
