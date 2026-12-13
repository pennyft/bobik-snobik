import console from 'node:console';
const { fetch, AbortSignal } = globalThis;
import { execFileSync } from 'node:child_process';
import { statfs, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { freemem, totalmem, loadavg, availableParallelism } from 'node:os';
import process from 'node:process';

const { BACKUP_DIR, PGDATABASE, DATA_VOLUME, READY_URL } = process.env;
const alarms = [];
const metrics = {};
async function check(key, probe) {
  try {
    if (!(await probe())) alarms.push(key);
  } catch {
    alarms.push(key);
  }
}
await check('readiness', async () => {
  const response = await fetch(READY_URL, {
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  return response.ok && (await response.json()).status === 'ok';
});
for (const [name, path] of [
  ['disk', DATA_VOLUME],
  ['backupDisk', BACKUP_DIR],
]) {
  await check(name, async () => {
    const fs = await statfs(path);
    metrics[name] = Math.round((100 * fs.bavail) / fs.blocks);
    return fs.bavail >= fs.blocks * 0.2;
  });
}
await check('backup', async () => {
  if (!/^[a-zA-Z0-9_]+$/.test(PGDATABASE ?? '')) return false;
  const file = (await readdir(BACKUP_DIR))
    .filter((f) =>
      new RegExp('^' + PGDATABASE + '-[0-9]{13}-[a-f0-9]{10}[.]backup$').test(
        f,
      ),
    )
    .sort()
    .at(-1);
  if (!file) return false;
  const info = await stat(join(BACKUP_DIR, file));
  metrics.backupHours = Math.floor((Date.now() - info.mtimeMs) / 3600000);
  return info.size > 28 && metrics.backupHours >= 0 && metrics.backupHours < 26;
});
await check('outbox', async () => {
  const sql =
    "select count(*) from notification_outbox where status in ('SENDING','PENDING') and next_attempt_at<now()-interval '10 minutes'";
  metrics.overdue = Number(
    execFileSync(
      'psql',
      ['-X', '-w', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql],
      { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim(),
  );
  return metrics.overdue === 0;
});
metrics.freeMemoryPct = Math.round((freemem() / totalmem()) * 100);
metrics.load5 = loadavg()[1];
if (metrics.freeMemoryPct < 5) alarms.push('memory');
if (metrics.load5 > availableParallelism()) alarms.push('load');
console.log(
  JSON.stringify({ time: new Date().toISOString(), metrics, alarms }),
);
if (alarms.length) process.exitCode = 1;
