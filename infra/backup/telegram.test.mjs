import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { randomBytes, createHash, createCipheriv } from 'node:crypto';
import { tmpdir } from 'node:os';
import {
  mkdtemp,
  writeFile,
  readFile,
  access,
  truncate,
  rm,
} from 'node:fs/promises';
import { join } from 'node:path';
import { command, tick, archives, telegram } from './telegram.mts';

const chat = 123;
const msg = (text, id = chat) => ({
  message: {
    text,
    from: { id, is_bot: false },
    chat: { id, type: 'private' },
    date: Math.floor(Date.now() / 1000),
  },
});
async function prompt(config, id = chat) {
  let data;
  const original = config.call;
  config.call = async (method, body) => {
    if (method === 'sendMessage')
      data = body.reply_markup.inline_keyboard[0][0].callback_data;
    return original(method, body);
  };
  try {
    await command(config, msg('/backup', id));
  } finally {
    config.call = original;
  }
  return {
    callback_query: {
      id: 'test',
      from: { id, is_bot: false },
      message: { chat: { id, type: 'private' } },
      data,
    },
  };
}
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'bobik-bot-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const events = [];
  const config = {
    queue: dir,
    dir,
    db: 'bobik',
    ids: [chat],
    call: async (method, data) => {
      events.push({ method, data });
    },
    probe: async () => ({ web: true, certificate: true }),
  };
  const monitor = async (alarms = []) =>
    writeFile(
      join(dir, '.monitor.json'),
      JSON.stringify({
        time: Date.now(),
        alarms,
        metrics: {
          readyAt: Date.now(),
          ledgerAt: Date.now(),
          ledger: true,
          cpuPct: 32,
          freeMemoryPct: 61,
          backupHours: 1,
        },
      }),
    );
  await monitor();
  const archive = async (scheduled = false, createdAt = Date.now()) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', randomBytes(32), iv);
    const bytes = Buffer.concat([
      iv,
      cipher.update('synthetic test data'),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    const name = 'bobik-' + createdAt + '-0123456789.backup';
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const file = join(dir, name);
    await writeFile(file, bytes);
    await writeFile(file + '.json', JSON.stringify({ sha256, scheduled }));
    return { name, file, bytes };
  };
  return { config, events, dir, archive, monitor };
}
test('Reject unauthorized IDs, group chats, mismatched sender and bot messages for all commands', async (t) => {
  const { config, events, dir } = await fixture(t);
  for (const text of [
    '/backup',
    '/backups',
    '/status',
    '/server',
    '/health',
    '/help',
  ]) {
    const { message } = msg(text);
    for (const q of [
      msg(text, 777),
      { message: { ...message, chat: { id: chat, type: 'group' } } },
      { message: { ...message, from: { id: 2, is_bot: false } } },
      { message: { ...message, from: { id: chat, is_bot: true } } },
    ]) {
      await command(config, q);
    }
  }
  assert.deepEqual(events, []);
  await assert.rejects(access(join(dir, 'backup')));
});
test('No shell, restore, arbitrary paths or stale backup requests', async (t) => {
  const { config, events, dir } = await fixture(t);
  for (const text of [
    '/restore',
    '/backups ../../test',
    '/backup; exit',
    '/help',
  ])
    await command(config, msg(text));
  const old = msg('/backup');
  old.message.date = 0;
  await command(config, old);
  assert.equal(events.length, 5);
  assert.ok(events.every((x) => x.method === 'sendMessage'));
  await assert.rejects(access(join(dir, 'backup')));
});
test('Concurrent requests produce a single job and wait for the actual result', async (t) => {
  const { config, events, dir } = await fixture(t);
  const confirm = await prompt(config);
  await assert.rejects(access(join(dir, 'backup')));
  await command(config, {
    callback_query: {
      ...confirm.callback_query,
      from: { id: 999, is_bot: false },
    },
  });
  await assert.rejects(access(join(dir, 'backup')));
  await Promise.all([command(config, confirm), command(config, confirm)]);
  assert.equal(
    events.filter((e) => e.data.text?.includes('Запрос принят')).length,
    1,
  );
  const { id } = JSON.parse(await readFile(join(dir, 'backup'), 'utf8'));
  await tick(config, {});
  assert.equal(events.filter((e) => e.method === 'sendMessage').length, 3);
  await writeFile(
    join(dir, '.telegram-result.json'),
    JSON.stringify({ id, status: 'failed' }),
  );
  await tick(config, {});
  assert.match(events.at(-1).data.text, /Ошибка/);
  await assert.rejects(access(join(dir, 'backup')));
});
test('Send only verified archives from the managed database, detect changes', async (t) => {
  const { config, events, dir, archive } = await fixture(t);
  const { file, bytes } = await archive(
    false,
    Date.parse('2026-12-28T22:15:00Z'),
  );
  await writeFile(
    join(dir, 'bobik-1234567891234-1234567890.backup'),
    randomBytes(60),
  );
  assert.equal((await archives(dir, 'bobik')).length, 1);
  assert.equal((await archives(dir, 'other')).length, 0);
  await command(config, msg('/backups'));
  assert.match(events[0].data.text, /0123456789/);
  await command(config, msg('/backups 0123456789'));
  const document = events.at(-1);
  assert.equal(document.method, 'sendDocument');
  assert.equal(
    document.data.get('caption'),
    `Резервная копия · проверена · ${bytes.length}\u00a0Б\nСоздана 29.12.2026, 01:15:00 (Минск)`,
  );
  assert.deepEqual(
    Buffer.from(await document.data.get('document').arrayBuffer()),
    bytes,
  );
  await writeFile(file, randomBytes(bytes.length));
  await command(config, msg('/backups 0123456789'));
  assert.match(events.at(-1).data.text, /не совпала/);
  await truncate(file, 49000001);
  await command(config, msg('/backups 0123456789'));
  assert.match(events.at(-1).data.text, /BACKUP_DIR/);
  assert.equal(events.filter((e) => e.method === 'sendDocument').length, 1);
});
test('Scheduled delivery failure keeps the external copy and reports the fallback once', async (t) => {
  const { config, events, archive } = await fixture(t);
  const { file, bytes } = await archive(
    true,
    Date.parse('2026-12-30T01:15:00Z'),
  );
  const call = config.call;
  config.call = async (method, data) => {
    if (method === 'sendDocument') throw Error('mock error');
    return call(method, data);
  };
  const state = {};
  await tick(config, state);
  await tick(config, state);
  assert.equal(events.length, 1);
  assert.match(events[0].data.text, /доставка не подтверждена/i);
  config.call = call;
  state.recipients[chat].attempt = 0;
  await tick(config, state);
  assert.equal(events.at(-1).method, 'sendDocument');
  assert.match(
    events.at(-1).data.get('caption'),
    /^Плановая копия.*\nСоздана 30\.12\.2026, 04:15:00 \(Минск\)$/,
  );
  assert.deepEqual(await readFile(file), bytes);
});
test('Service health, alarm deduplication, recovery and offline Telegram', async (t) => {
  const { config, events, monitor } = await fixture(t);
  for (const text of ['/status', '/server', '/health'])
    await command(config, msg(text));
  assert.match(
    events[0].data.text,
    /В норме · сайт, HTTPS, API, PostgreSQL, очередь, сверка учёта, бот/,
  );
  assert.match(events[1].data.text, /CPU: 32%/);
  assert.match(events[0].data.text, /нет подтверждённой копии/);
  assert.match(events[1].data.text, /61%/);
  assert.match(events[2].data.text, /Сверка журнала: OK/);
  const state = {};
  await monitor(['ledger', 'database']);
  await command(config, msg('/status'));
  assert.match(events.at(-1).data.text, /⚠️ Требует внимания/);
  assert.doesNotMatch(
    events.at(-1).data.text,
    /В норме · [^\n]*(?:PostgreSQL|сверка учёта)/,
  );
  await assert.rejects(
    tick(
      {
        ...config,
        call: async () => {
          throw Error('offline');
        },
      },
      state,
    ),
  );
  await tick(config, state);
  await tick(config, state);
  assert.equal(events.length, 5);
  assert.match(events.at(-1).data.text, /PostgreSQL/);
  await monitor();
  await tick(config, state);
  assert.match(events.at(-1).data.text, /Восстановлено/);
  await tick(config, state);
  assert.equal(events.length, 6);
});
test('Missing snapshots do not clear alarms, one blocked chat does not prevent another delivery', async (t) => {
  const { config, events, monitor, dir } = await fixture(t);
  const call = config.call;
  config.ids.unshift(456);
  config.call = async (method, data) => {
    if (data.chat_id === 456) throw Error('blocked');
    return call(method, data);
  };
  const state = {};
  await monitor(['database']);
  await assert.rejects(tick(config, state));
  assert.match(events[0].data.text, /PostgreSQL/);
  await rm(join(dir, '.monitor.json'));
  await assert.rejects(tick(config, state));
  assert.doesNotMatch(events[1].data.text, /Восстановлено/);
  await monitor();
  await tick(config, state);
  assert.match(events[2].data.text, /Восстановлено: PostgreSQL/);
});
test('Refuse Telegram redirects and failed API responses', async () => {
  const call = telegram('123:' + 'x'.repeat(32), async (_url, options) => {
    assert.equal(options.redirect, 'error');
    return new globalThis.Response('{"ok":false}');
  });
  await assert.rejects(call('sendMessage', {}), /Telegram refused/);
});

test('A corrupt queue file cannot block the next backup', async (t) => {
  const { config, dir } = await fixture(t);
  const path = join(dir, 'backup');
  for (const bad of ['', '{"id":', 'null', '{}']) {
    await writeFile(path, bad);
    await tick(config, {});
    await assert.rejects(access(path), { code: 'ENOENT' });
  }
  await command(config, await prompt(config));
  assert.equal(JSON.parse(await readFile(path, 'utf8')).chat, chat);
});
test('An unreachable owner does not block other backup requests', async (t) => {
  const { config, dir, archive } = await fixture(t);
  config.ids.push(456);
  await command(config, await prompt(config));
  const path = join(dir, 'backup');
  const { id } = JSON.parse(await readFile(path, 'utf8'));
  const { name } = await archive();
  await writeFile(
    join(dir, '.telegram-result.json'),
    JSON.stringify({ id, status: 'ok', archive: name }),
  );
  config.call = async () => {
    throw Error('unavailable');
  };
  await assert.rejects(tick(config, {}), /Delivery unavailable/);
  config.call = async () => {};
  await command(config, await prompt(config, 456));
  assert.equal(JSON.parse(await readFile(path, 'utf8')).chat, 456);
});

test('Five-minute snapshots stay fresh and scheduled failures are visible', async (t) => {
  const { config, events, dir } = await fixture(t);
  const file = join(dir, '.monitor.json');
  const snapshot = JSON.parse(await readFile(file, 'utf8'));
  snapshot.time -= 6 * 60000;
  await writeFile(file, JSON.stringify(snapshot));
  await writeFile(join(dir, '.daily-failed.json'), 'true');
  await command(config, msg('/health'));
  assert.match(events.at(-1).data.text, /Ошибка ежедневного резервирования/);
  await command(config, msg('/server'));
  assert.match(events.at(-1).data.text, /CPU: 32%/);
  snapshot.time -= 5 * 60000;
  await writeFile(file, JSON.stringify(snapshot));
  await command(config, msg('/status'));
  assert.match(events.at(-1).data.text, /Нет свежих данных/);
});

test('Start menu and report navigation', async (t) => {
  const { config, events } = await fixture(t);
  await command(config, msg('/start'));
  const buttons = events.at(-1).data.reply_markup.inline_keyboard.flat();
  assert.equal(buttons.length, 6);
  await command(config, {
    callback_query: {
      id: '1',
      from: { id: chat, is_bot: false },
      message: { chat: { id: chat, type: 'private' } },
      data: 'server',
    },
  });
  assert.match(events.at(-1).data.text, /CPU/);
  assert.equal(
    events.at(-1).data.reply_markup.inline_keyboard[0][0].callback_data,
    'server',
  );
});

test('Daily report and cloud confirmation are persisted per owner', async (t) => {
  const { config, events, dir } = await fixture(t);
  config.reportTime = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Minsk',
    timeStyle: 'short',
  }).format(new Date());
  await writeFile(join(dir, '.cloud-success.json'), JSON.stringify(Date.now()));
  const state = {};
  await tick(config, state);
  await tick(config, JSON.parse(JSON.stringify(state)));
  assert.equal(
    events.filter((e) => e.data.text?.startsWith('Утренний отчёт')).length,
    1,
  );
  const morning = events.find((e) => e.data.text?.startsWith('Утренний отчёт'))
    .data.text;
  assert.match(morning, /^Утренний отчёт · \d{2}\.\d{2}\.\d{4}\n🟢/);
  assert.match(morning, /Google Drive · \d/);
  assert.equal(events.filter((e) => e.data.text?.startsWith('☁')).length, 1);
  config.reportTime = 'off';
  await tick(config, {});
  assert.equal(
    events.filter((e) => e.data.text?.startsWith('Утренний отчёт')).length,
    1,
  );
});

test('Server shows measured capacity and shares one filesystem for database and backups', async (t) => {
  const { config, events, dir } = await fixture(t);
  const file = join(dir, '.monitor.json'),
    snapshot = JSON.parse(await readFile(file, 'utf8'));
  Object.assign(snapshot.metrics, {
    cores: 4,
    load5: 2,
    memoryTotal: 8 * 2 ** 30,
    memoryFree: 4 * 2 ** 30,
    diskTotal: 60 * 2 ** 30,
    diskFree: 15 * 2 ** 30,
    diskDevice: 2,
    backupDiskDevice: 2,
  });
  await writeFile(file, JSON.stringify(snapshot));
  await command(config, msg('/server'));
  assert.match(
    events.at(-1).data.text,
    /Занято 48,32\sГБ из 64,42\sГБ \(75%\)/,
  );
  assert.match(events.at(-1).data.text, /Свободно 16,11\sГБ/);
  assert.match(events.at(-1).data.text, /Копии на том же разделе/);
  assert.match(events.at(-1).data.text, /ядер: 4/);
});

test('Archive list uses decimal units for small and large files', async (t) => {
  const { config, events, archive } = await fixture(t);
  const { file } = await archive();
  for (const [bytes, size] of [
    [131300, /131,3\sКБ/],
    [1000000, /1\sМБ/],
  ]) {
    await truncate(file, bytes);
    await command(config, msg('/backups'));
    assert.match(events.at(-1).data.text, size);
  }
});
