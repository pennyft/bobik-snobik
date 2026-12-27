import { URL } from 'node:url';
import { Buffer } from 'node:buffer';
import console from 'node:console';
import {
  randomBytes,
  createCipheriv,
  createDecipheriv,
  createHash,
} from 'node:crypto';
import { createWriteStream, createReadStream, constants } from 'node:fs';
import { snapshot, readStatus } from './status.mjs';
import {
  open,
  readFile,
  mkdtemp,
  rm,
  rename,
  readdir,
  unlink,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { spawn, execFileSync } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { once } from 'node:events';
import { Writable } from 'node:stream';
const {
  PGDATABASE: db,
  BACKUP_DIR: dir,
  BACKUP_KEY_FILE: keyFile,
} = process.env;
const [mode, file, target] = process.argv.slice(2);
const run = (tool, args) =>
  execFileSync(tool, args, { stdio: ['ignore', 'inherit', 'inherit'] });
function reconcile(name) {
  run('psql', [
    '-X',
    '-w',
    '-d',
    name,
    '-f',
    fileURLToPath(new URL('./reconcile.sql', import.meta.url)),
  ]);
}
async function backup(key) {
  if (!dir) throw Error('Set BACKUP_DIR');
  const name = join(
    dir,
    db + '-' + Date.now() + '-' + randomBytes(5).toString('hex') + '.backup',
  );
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key, iv);
  const output = createWriteStream(name + '.tmp', { flags: 'wx', mode: 0o600 });
  output.write(iv);
  const child = spawn(
    'pg_dump',
    ['-w', '-Fc', '--no-owner', '--no-acl', '-d', db],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const [[code]] = await Promise.all([
    once(child, 'close'),
    pipeline(child.stdout, cipher, output, { end: false }),
  ]);
  if (code !== 0) {
    output.destroy();
    throw Error('pg_dump failed');
  }
  output.end(cipher.getAuthTag());
  await once(output, 'close');
  await decrypt(
    name + '.tmp',
    key,
    () =>
      new Writable({
        write(_data, _encoding, done) {
          done();
        },
      }),
  );
  // Only attested, completed archives on the read-only mount may be sent.
  const hash = createHash('sha256');
  await pipeline(createReadStream(name + '.tmp'), hash);
  await snapshot(name + '.json', {
    sha256: hash.digest('hex'),
    scheduled: mode === 'daily',
  });
  await rename(name + '.tmp', name);
  console.log(name);
  return name.slice(dir.length + 1);
}
async function requested(key) {
  const handle = await open(
    '/requests/backup',
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  let id;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > 256) throw Error('Bad request');
    id = JSON.parse(await handle.readFile('utf8')).id;
  } finally {
    await handle.close();
  }
  if (typeof id !== 'string' || !/^\d{13}-[a-f0-9]{32}$/.test(id))
    throw Error('Bad request');
  const result = join(dir, '.telegram-result.json');
  if ((await readStatus(result))?.id === id) return;
  const age = Date.now() - Number(id.slice(0, 13));
  if (age < 0 || age > 300000) throw Error('Expired request');
  await snapshot(result, { id, status: 'running' });
  try {
    const archive = await backup(key);
    await snapshot(result, { id, status: 'ok', archive });
  } catch {
    await snapshot(result, { id, status: 'failed' });
    throw Error('Backup failed');
  }
}
// Explicit maintenance command, restricted to managed names in a dedicated directory.
async function retain() {
  const files = (await readdir(dir))
    .filter((f) =>
      new RegExp('^' + db + '-[0-9]{13}-[a-f0-9]{10}[.]backup$').test(f),
    )
    .sort()
    .reverse();
  const days = new Set(),
    weeks = new Set();
  for (const f of files) {
    const day = Math.floor(
      Number(f.slice(db.length + 1, db.length + 14)) / 86400000,
    );
    const week = Math.floor((day + 3) / 7);
    if (days.size < 7 && !days.has(day)) {
      days.add(day);
      continue;
    }
    if (!days.has(day) && weeks.size < 4 && !weeks.has(week)) {
      weeks.add(week);
      continue;
    }
    await unlink(join(dir, f));
    await rm(join(dir, f + '.json'), { force: true });
  }
}
async function decrypt(file, key, sink) {
  const input = await open(file, 'r');
  try {
    const { size } = await input.stat();
    if (size < 29) throw Error('Incomplete archive');
    const iv = Buffer.alloc(12),
      tag = Buffer.alloc(16);
    await input.read(iv, 0, 12, 0);
    await input.read(tag, 0, 16, size - 16);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    await pipeline(
      input.createReadStream({ start: 12, end: size - 17, autoClose: false }),
      decipher,
      sink(),
    );
  } finally {
    await input.close();
  }
}
async function restore(key) {
  if (!/^bobik_restore_[a-z0-9_]{1,32}$/.test(target ?? '') || db === target)
    throw Error('Require new bobik_restore_* target');
  const temp = await mkdtemp(join(tmpdir(), 'bobik-'));
  const dump = join(temp, 'verified.dump');
  try {
    await decrypt(file, key, () =>
      createWriteStream(dump, { flags: 'wx', mode: 0o600 }),
    );
    run('createdb', ['-w', '-T', 'template0', target]);
    run('pg_restore', [
      '-w',
      '--single-transaction',
      '--no-owner',
      '--no-acl',
      '-d',
      target,
      dump,
    ]);
    reconcile(target);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
async function main() {
  if (!/^[a-zA-Z0-9_]+$/.test(db ?? '')) throw Error('Set PGDATABASE');
  if (mode === 'check') return reconcile(db);
  if (mode === 'retain') return retain();
  const hex = (await readFile(keyFile, 'utf8')).trim();
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw Error('Require a 32-byte hex key');
  const key = Buffer.from(hex, 'hex');
  if (mode === 'backup') return backup(key);
  if (mode === 'requested') return requested(key);
  if (mode === 'daily') {
    await backup(key);
    reconcile(db);
    return retain();
  }
  if (mode === 'restore') return restore(key);
  throw Error('Use backup, restore, check or retain');
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
