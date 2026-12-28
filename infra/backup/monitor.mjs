import console from 'node:console';
const { fetch, AbortSignal } = globalThis;
import { execFileSync } from 'node:child_process';
import { statfs, stat, readdir, lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { totalmem, loadavg, availableParallelism, uptime, cpus } from 'node:os';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { snapshot, readStatus } from './status.mjs';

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
    metrics[name + 'Total'] = fs.blocks * fs.bsize;
    metrics[name + 'Free'] = fs.bavail * fs.bsize;
    metrics[name + 'Device'] = (await stat(path)).dev;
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
  const info = await lstat(join(BACKUP_DIR, file));
  if (!info.isFile()) return false;
  metrics.backupHours = Math.floor((Date.now() - info.mtimeMs) / 3600000);
  return info.size > 28 && metrics.backupHours >= 0 && metrics.backupHours < 26;
});
await check('outbox', async () => {
  metrics.database = false;
  const sql =
    "select count(*) from notification_outbox where status in ('SENDING','PENDING') and next_attempt_at<now()-interval '10 minutes'";
  metrics.overdue = Number(
    execFileSync(
      'psql',
      ['-X', '-w', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql],
      { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim(),
  );
  metrics.database = Number.isFinite(metrics.overdue);
  return metrics.overdue === 0;
});
if (!metrics.database) alarms.push('database');
await check('memory', async () => {
  const available = /^MemAvailable:\s+(\d+) kB/m.exec(
    await readFile('/proc/meminfo', 'utf8'),
  );
  if (!available) return false;
  metrics.memoryTotal = totalmem();
  metrics.memoryFree = Number(available[1]) * 1024;
  metrics.freeMemoryPct = Math.round(
    (Number(available[1]) * 102400) / totalmem(),
  );
  return metrics.freeMemoryPct >= 5;
});
metrics.cores = availableParallelism();
metrics.load5 = loadavg()[1];
if (metrics.load5 > availableParallelism()) alarms.push('load');
metrics.uptimeHours = Math.floor(uptime() / 3600);
if (process.argv[2] === 'snapshot') {
  const file = join(BACKUP_DIR, '.monitor.json');
  const previous = (await readStatus(file))?.metrics ?? {};
  metrics.readyAt = alarms.includes('readiness')
    ? previous.readyAt
    : Date.now();
  const times = cpus().map((c) => c.times);
  metrics.idle = times.reduce((sum, t) => sum + t.idle, 0);
  metrics.total = times.reduce(
    (sum, t) => sum + Object.values(t).reduce((a, b) => a + b, 0),
    0,
  );
  if (metrics.total > previous.total && metrics.idle >= previous.idle) {
    metrics.cpuPct = Math.round(
      100 *
        (1 - (metrics.idle - previous.idle) / (metrics.total - previous.total)),
    );
    if (metrics.cpuPct >= 90) alarms.push('cpu');
  }
  metrics.ledgerAt = previous.ledgerAt;
  metrics.ledger = previous.ledger;
  if (
    !metrics.ledgerAt ||
    Date.now() - metrics.ledgerAt >= 900000 ||
    !metrics.ledger
  ) {
    metrics.ledgerAt = Date.now();
    try {
      execFileSync(
        'psql',
        [
          '-X',
          '-w',
          '-f',
          fileURLToPath(new globalThis.URL('./reconcile.sql', import.meta.url)),
        ],
        { timeout: 60000, stdio: 'ignore' },
      );
      metrics.ledger = true;
    } catch {
      metrics.ledger = false;
    }
  }
  if (!metrics.ledger) alarms.push('ledger');
  await snapshot(file, { time: Date.now(), metrics, alarms });
}
console.log(
  JSON.stringify({ time: new Date().toISOString(), metrics, alarms }),
);
if (alarms.length) process.exitCode = 1;
