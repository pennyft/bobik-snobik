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
    ['accounting', 'B', 'Демо бухгалтерия'],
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
  const m = await ids('material-types', [
    'Курица',
    'Говядина',
    'Индейка',
    'Рыба',
    'Кукуруза',
    'Овощная смесь',
  ]);
  const p = await ids('product-types', [
    'Сухой корм для собак',
    'Влажный корм для собак',
    'Сухой корм для кошек',
    'Влажный корм для кошек',
  ]);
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
  const earlierRun = await historical('PRODUCTION', day(-10), {
    inputs: [
      { batchId: earlierReceipt.balances[0].batchId, weight: '175.480' },
    ],
    outputs: [{ productTypeId: p[3], weight: '155.625' }],
  });
  const earlierBatch = earlierRun.balances.find((batch) =>
    batch.number.startsWith('Г-'),
  );
  await historical('SHIPMENT', day(-8), {
    customerId: c[2],
    items: [{ batchId: earlierBatch.batchId, weight: '72.500' }],
  });
  const initialWriteOff = await historical('WRITE_OFF', day(-7), {
    batchId: earlierBatch.batchId,
    weight: '3.200',
    reason: 'Повреждение упаковки',
  });
  await api(
    '/corrections',
    {
      originalOperationId: initialWriteOff.operationId,
      effectiveDate: day(-6),
      reason: 'Уточнение веса после контрольного взвешивания',
      replacement: {
        kind: 'WRITE_OFF',
        payload: {
          batchId: earlierBatch.batchId,
          weight: '2.750',
          effectiveDate: day(-6),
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
    const r = await api(
      '/production',
      {
        inputs: [{ batchId: raw[i].batchId, weight: w }],
        outputs: [{ productTypeId: p[j], weight: y }],
      },
      act.P,
      true,
    );
    out.push(r.balances.find((b) => b.number.startsWith('Г-')));
  }
  for (const [i, rows] of [
    [
      0,
      [
        [0, '24.500'],
        [4, '20.250'],
      ],
    ],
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
        items: rows.map(([j, weight]) => ({ batchId: out[j].batchId, weight })),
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
      act.P,
      true,
    );
  }
  const balances = await api('/reports/balances', null, act.B);
  const shipments = await api('/reports/shipments', null, act.B);
  const writeOffs = await api('/reports/write-offs', null, act.B);
  console.log(
    `DEMO: ${balances.total} партий, ${shipments.total} строк отгрузки, ${writeOffs.total} строк списания и сторно`,
  );
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
