import process from 'node:process';
import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import {
  link,
  open,
  readFile,
  readdir,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { get } from 'node:https';
import { Buffer } from 'node:buffer';

const { fetch, AbortSignal, FormData, Blob } = globalThis;
const sizes = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const when = (n: number) =>
  new Date(n).toLocaleString('ru-RU', { timeZone: 'Europe/Minsk' });
const labels: Record<string, string> = {
  web: 'HTTPS сайта',
  certificate: 'Сертификат HTTPS (менее 14 дней или ошибка)',
  monitor: 'Проверки сервера или внешний носитель недоступны',
  readiness: 'Готовность API',
  database: 'PostgreSQL',
  disk: 'Диск БД',
  backupDisk: 'Диск копий',
  backup: 'Нет свежей копии',
  outbox: 'Очередь уведомлений',
  ledger: 'Сверка журнала',
  memory: 'Память',
  cpu: 'CPU',
  daily: 'Ошибка ежедневного резервирования',
  cloud: 'Ошибка выгрузки в Google Drive',
  load: 'Нагрузка',
};
const help =
  '/status — состояние системы\n/server — ресурсы сервера\n/health — проверки и журнал\n/backup — создать зашифрованную копию\n/backups — список копий\n/backups <код> — получить копию\n/help — команды';
type Call = (
  method: string,
  data: Record<string, unknown> | InstanceType<typeof FormData>,
) => Promise<unknown>;
type Update = {
  update_id: number;
  message?: {
    text?: string;
    date: number;
    from?: { id: number; is_bot: boolean };
    chat?: { id: number; type: string };
  };
};
type Queue = { id: string; chat: number };
type Archive = {
  id: string;
  name: string;
  size: number;
  sha256: string;
  scheduled: boolean;
};
type Snapshot = {
  time: number;
  alarms: string[];
  metrics: Record<string, number | boolean>;
};
type Recipient = {
  alarms?: string[];
  sent?: string;
  oversized?: string;
  attempt?: number;
};
type State = { offset?: number; recipients?: Record<number, Recipient> };
type Site = { web: boolean; certificate: boolean | null };
type Config = {
  queue: string;
  dir: string;
  db: string;
  ids: number[];
  call: Call;
  probe: () => Promise<Site>;
};

export function telegram(token: string, request = fetch): Call {
  if (!/^\d+:[a-zA-Z0-9_-]{20,}$/.test(token))
    throw Error('Telegram configuration');
  return async (method, data) => {
    const form = data instanceof FormData;
    const res = await request(
      'https://api.telegram.org/bot' + token + '/' + method,
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(method === 'sendDocument' ? 120000 : 35000),
        headers: form ? {} : { 'content-type': 'application/json' },
        body: form ? data : JSON.stringify(data),
      },
    );
    if (!res.ok) throw Error('Telegram unavailable');
    const payload = (await res.json()) as { ok: boolean; result: unknown };
    if (!payload.ok) throw Error('Telegram refused');
    return payload.result;
  };
}
function checkSite(domain: string): Promise<Site> {
  return new Promise((resolve) => {
    const req = get(
      {
        hostname: domain,
        path: '/',
        agent: false,
        signal: AbortSignal.timeout(6000),
      },
      (res) => {
        const socket = res.socket;
        const expires =
          'getPeerCertificate' in socket &&
          typeof socket.getPeerCertificate === 'function'
            ? Date.parse(socket.getPeerCertificate()?.valid_to)
            : NaN;
        res.resume();
        resolve({
          web: res.statusCode === 200,
          certificate: Number.isFinite(expires)
            ? expires - Date.now() > 14 * 86400000
            : null,
        });
      },
    );
    req.on('error', (error: NodeJS.ErrnoException) => {
      const invalidCertificate = /CERT|SELF_SIGNED|ISSUER|VERIFY_LEAF/.test(
        error.code ?? '',
      );
      resolve({ web: false, certificate: invalidCertificate ? false : null });
    });
  });
}
async function json<T>(file: string) {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}
async function persist(path: string, value: unknown) {
  const temp = path + '.' + randomBytes(8).toString('hex') + '.tmp';
  await writeFile(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
  await rename(temp, path);
}
export async function enqueue(queue: string, chat: number) {
  const item: Queue = {
    id: Date.now() + '-' + randomBytes(16).toString('hex'),
    chat,
  };
  // Publish only a complete file. Unlike rename, link cannot replace a pending job.
  const temp = join(queue, item.id + '.tmp');
  try {
    await writeFile(temp, JSON.stringify(item), { flag: 'wx', mode: 0o600 });
    await link(temp, join(queue, 'backup'));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  } finally {
    await unlink(temp).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}
export async function archives(dir: string, db: string) {
  if (!/^[a-zA-Z0-9_]+$/.test(db)) throw Error('Database name');
  const pattern = new RegExp('^' + db + '-[0-9]{13}-([a-f0-9]{10})[.]backup$');
  const entries: Archive[] = [];
  for (const item of (await readdir(dir, { withFileTypes: true })).sort(
    (a, b) => b.name.localeCompare(a.name),
  )) {
    const name = item.name;
    const id = pattern.exec(name)?.[1];
    if (!id || !item.isFile()) continue;
    try {
      const file = await open(
        join(dir, name),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size < 29) continue;
        const manifest = await json<Pick<Archive, 'sha256' | 'scheduled'>>(
          join(dir, name + '.json'),
        );
        if (!manifest || !/^[a-f0-9]{64}$/.test(manifest.sha256)) continue;
        entries.push({
          id,
          name,
          size: info.size,
          sha256: manifest.sha256,
          scheduled: manifest.scheduled === true,
        });
      } finally {
        await file.close();
      }
    } catch {
      continue;
    }
    if (entries.length === 11) break;
  }
  return entries;
}
async function inspect(c: Config) {
  const site = await c.probe();
  const snapshot = await json<Snapshot>(join(c.dir, '.monitor.json')).catch(
    () => undefined,
  );
  const fresh =
    snapshot &&
    Date.now() - snapshot.time >= 0 &&
    Date.now() - snapshot.time < 10 * 60000;
  const warnings = fresh ? [...snapshot.alarms] : ['monitor'];
  const cloud = await json<number>(join(c.dir, '.cloud-success.json')).catch(
    () => undefined,
  );
  for (const job of ['daily', 'cloud']) {
    if (await json<boolean>(join(c.dir, '.' + job + '-failed.json')))
      warnings.push(job);
  }
  if (!site.web) warnings.push('web');
  if (site.certificate === false) warnings.push('certificate');
  const m = fresh ? snapshot.metrics : {};
  const metric = (name: string, unit = '%') =>
    typeof m[name] === 'number' ? m[name] + unit : 'нет данных';
  const status = (key: string) => (warnings.includes(key) ? 'ошибка' : 'OK');
  const checks =
    warnings.map((k) => labels[k] ?? 'Ошибка проверки').join(', ') || 'OK';
  return {
    warnings,
    server:
      'CPU: ' +
      metric('cpuPct') +
      ' · нагрузка 5 мин: ' +
      metric('load5', '') +
      '\nRAM свободно: ' +
      metric('freeMemoryPct') +
      '\nСвободно на диске БД: ' +
      metric('disk') +
      ' · копий: ' +
      metric('backupDisk') +
      '\nUptime: ' +
      metric('uptimeHours', ' ч'),
    status:
      'Веб: ' +
      status('web') +
      ' · HTTPS: ' +
      (site.certificate === null
        ? 'не удалось проверить'
        : status('certificate')) +
      '\n' +
      (fresh
        ? 'API: ' +
          status('readiness') +
          ' · PostgreSQL: ' +
          status('database') +
          '\nОчередь: ' +
          status('outbox') +
          ' · копия: ' +
          status('backup') +
          ' (' +
          metric('backupHours', ' ч назад') +
          ')'
        : 'Нет свежих данных мониторинга') +
      '\nНезависимый облачный архив: ' +
      (cloud
        ? 'Google Drive · последняя выгрузка ' + when(cloud)
        : 'нет подтверждённой копии') +
      '\nБот: доступен',
    health:
      'Проверки: ' +
      checks +
      '\nПоследний ответ API: ' +
      (typeof m.readyAt === 'number' ? when(m.readyAt) : 'нет данных') +
      '\nСверка журнала: ' +
      (fresh ? status('ledger') : 'нет данных') +
      (typeof m.ledgerAt === 'number' ? ' · ' + when(m.ledgerAt) : ''),
  };
}
export function changes(before: string[], current: string[]) {
  return [
    ...current
      .filter((k) => !before.includes(k))
      .map((k) => 'Внимание: ' + labels[k]),
    ...before
      .filter((k) => !current.includes(k))
      .map((k) => 'Восстановлено: ' + labels[k]),
  ];
}

async function send(c: Config, chat: number, text: string) {
  if (c.ids.includes(chat))
    await c.call('sendMessage', { chat_id: chat, text, protect_content: true });
}
async function deliver(c: Config, chat: number, entry: Archive) {
  if (!c.ids.includes(chat)) return;
  const path = join(c.dir, entry.name);
  const fallback = 'Архив сохранён в BACKUP_DIR/' + entry.name;
  if (entry.size > 49000000)
    return send(c, chat, 'Файл превышает лимит отправки. ' + fallback);
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  let bytes: Buffer<ArrayBuffer>;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size !== entry.size)
      throw Error('Invalid archive');
    bytes = Buffer.alloc(info.size);
    let pos = 0;
    while (pos < info.size) {
      const { bytesRead } = await file.read(bytes, pos, info.size - pos, pos);
      if (!bytesRead) throw Error('Short read');
      pos += bytesRead;
    }
  } finally {
    await file.close();
  }
  if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256)
    return send(c, chat, 'Контрольная сумма не совпала. Отправка остановлена.');
  const form = new FormData();
  form.set('chat_id', String(chat));
  form.set('protect_content', 'true');
  form.set('document', new Blob([bytes]), entry.name);
  try {
    await c.call('sendDocument', form);
    return true;
  } catch {
    await send(c, chat, 'Доставка не подтверждена. ' + fallback);
  }
}
export async function command(c: Config, u: Update) {
  const m = u.message,
    chat = m?.chat?.id;
  if (
    !chat ||
    m?.chat?.type !== 'private' ||
    m.from?.is_bot !== false ||
    m.from.id !== chat ||
    !c.ids.includes(chat) ||
    !m.text
  )
    return;
  const text = m.text.trim();
  if (text === '/backup') {
    if (
      !Number.isSafeInteger(m.date) ||
      Math.abs(Date.now() / 1000 - m.date) > 300
    )
      return send(c, chat, 'Запрос устарел. Повторите /backup.');
    return send(
      c,
      chat,
      (await enqueue(c.queue, chat))
        ? 'Запрос принят. Дождитесь результата.'
        : 'Копия уже запрошена. Дождитесь результата.',
    );
  }
  if (text === '/backups' || /^\/backups [0-9a-f]{10}$/.test(text)) {
    const list = await archives(c.dir, c.db);
    if (text === '/backups')
      return send(
        c,
        chat,
        list
          .map(
            (a) =>
              when(Number(a.name.slice(c.db.length + 1, c.db.length + 14))) +
              ' · ' +
              sizes.format(a.size / 1048576) +
              ' МиБ · зашифровано\n/backups ' +
              a.id,
          )
          .join('\n') || 'Нет копий с контрольной суммой.',
      );
    const match = list.find((a) => a.id === text.slice(9));
    return match ? deliver(c, chat, match) : send(c, chat, 'Копия недоступна.');
  }
  if (text === '/health' || text === '/server' || text === '/status') {
    const report = await inspect(c);
    return send(
      c,
      chat,
      text === '/health'
        ? report.health
        : text === '/server'
          ? report.server
          : report.status,
    );
  }
  return send(c, chat, help);
}

async function completeRequest(c: Config) {
  const file = join(c.queue, 'backup');
  const req = await json<Queue>(file).catch((error: unknown) => {
    if (error instanceof SyntaxError) return null;
    throw error;
  });
  if (req === undefined) return;
  if (
    !req ||
    typeof req.id !== 'string' ||
    !/^\d{13}-[a-f0-9]{32}$/.test(req.id) ||
    !Number.isSafeInteger(req.chat) ||
    !c.ids.includes(req.chat)
  ) {
    await unlink(file);
    return;
  }
  const result = await json<{ id: string; status: string; archive?: string }>(
    join(c.dir, '.telegram-result.json'),
  );
  const status = result?.id === req.id ? result.status : undefined;
  if (
    status !== 'ok' &&
    status !== 'failed' &&
    Date.now() - Number(req.id.slice(0, 13)) <= 1800000
  )
    return;
  // Notification failure must not keep a finished job in the queue.
  await unlink(file);
  if (status === 'ok') {
    const archive = (await archives(c.dir, c.db)).find(
      (a) => a.name === result?.archive,
    );
    if (archive) await deliver(c, req.chat, archive);
    else
      await send(
        c,
        req.chat,
        'Копия создана, но файл недоступен для отправки.',
      );
  } else if (status === 'failed')
    await send(c, req.chat, 'Ошибка создания резервной копии.');
  else
    await send(
      c,
      req.chat,
      'Нет подтверждения от планировщика. Проверьте /backups.',
    );
}
export async function tick(c: Config, state: State) {
  let failed = false;
  try {
    await completeRequest(c);
  } catch {
    failed = true;
  }
  const { warnings } = await inspect(c);
  const latest = (await archives(c.dir, c.db).catch(() => [])).find(
    (a) => a.scheduled,
  );
  const recipients = (state.recipients ??= {});
  for (const id of c.ids) {
    const recipient = (recipients[id] ??= {});
    const previous = recipient.alarms ?? [];
    const current = warnings.includes('monitor')
      ? [
          ...warnings,
          ...previous.filter(
            (k) => !['monitor', 'web', 'certificate'].includes(k),
          ),
        ]
      : warnings;
    const alerts = changes(previous, current);
    try {
      if (alerts.length) {
        await send(c, id, alerts.join('\n'));
        recipient.alarms = current;
      }
      if (
        latest &&
        latest.name !== recipient.sent &&
        latest.name !== recipient.oversized &&
        Date.now() - (recipient.attempt ?? 0) > 300000
      ) {
        recipient.attempt = Date.now();
        if (await deliver(c, id, latest)) recipient.sent = latest.name;
        else if (latest.size > 49000000) recipient.oversized = latest.name;
      }
    } catch {
      failed = true;
    }
  }
  if (failed) throw Error('Delivery unavailable');
}

async function run() {
  const {
    TELEGRAM_ALLOWED_IDS = '',
    TELEGRAM_BOT_TOKEN = '',
    DOMAIN = '',
    BOT_QUEUE = '',
    BACKUP_DIR = '',
    PGDATABASE = '',
  } = process.env;
  const ids = [
    ...new Set(TELEGRAM_ALLOWED_IDS.split(',').map((x) => x.trim())),
  ];
  if (
    !ids.every(
      (s) => /^[1-9]\d*$/.test(s) && Number.isSafeInteger(Number(s)),
    ) ||
    !DOMAIN ||
    !BOT_QUEUE ||
    !BACKUP_DIR
  )
    throw Error('Configuration');
  const c: Config = {
    queue: BOT_QUEUE,
    dir: BACKUP_DIR,
    db: PGDATABASE,
    ids: ids.map(Number),
    call: telegram(TELEGRAM_BOT_TOKEN),
    probe: () => checkSite(DOMAIN),
  };
  const path = join(c.queue, 'state.json');
  const state = (await json<State>(path)) ?? {};
  let next = 0;
  for (;;) {
    if (Date.now() >= next) {
      next = Date.now() + 60000;
      try {
        await tick(c, state);
      } catch {
        process.stderr.write('Telegram monitor unavailable\n');
      }
      await persist(path, state);
    }
    try {
      const updates = (await c.call('getUpdates', {
        offset: state.offset,
        timeout: 20,
        limit: 20,
        allowed_updates: ['message'],
      })) as Update[];
      for (const u of updates) {
        if (!Number.isSafeInteger(u.update_id)) continue;
        state.offset = u.update_id + 1;
        await persist(path, state);
        try {
          await command(c, u);
        } catch {
          process.stderr.write('Telegram command unavailable\n');
          const m = u.message;
          if (
            m?.chat?.type === 'private' &&
            m.from?.id === m.chat.id &&
            !m.from.is_bot
          )
            await send(
              c,
              m.chat.id,
              'Не удалось выполнить запрос. Проверьте /health.',
            );
        }
      }
    } catch {
      process.stderr.write('Telegram polling unavailable\n');
      await delay(15000);
    }
  }
}
if (import.meta.main)
  run().catch(() => {
    process.stderr.write('Telegram configuration unavailable\n');
    process.exitCode = 1;
  });
