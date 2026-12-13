import { Buffer } from 'node:buffer';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

// Dedicated CI or explicitly local disposable cluster only. Never overwrite a database.
test('authenticated restore, projection drift and corrupt archive', () => {
  const { PGHOST, PGDATABASE } = process.env;
  assert.equal(PGHOST, '127.0.0.1');
  assert.match(PGDATABASE ?? '', /^bobik_(ci|load_test|e2e_[0-9a-f]{8})$/);
  const dir = mkdtempSync(join(tmpdir(), 'bobik-ci-'));
  const key = join(dir, 'backup.key');
  writeFileSync(key, randomBytes(32).toString('hex'), { mode: 0o600 });
  const env = { ...process.env, BACKUP_DIR: dir, BACKUP_KEY_FILE: key };
  const run = (db, cmd, ...args) =>
    execFileSync(cmd, args, {
      encoding: 'utf8',
      env: { ...env, PGDATABASE: db },
      stdio: 'pipe',
    }).trim();
  const sql = (db, query) =>
    run(db, 'psql', '-X', '-w', '-At', '-v', 'ON_ERROR_STOP=1', '-c', query);
  const ops = (db, ...args) =>
    run(db, process.execPath, 'infra/backup/backup.mjs', ...args);
  const target = 'bobik_restore_' + randomBytes(8).toString('hex');
  const summary = 'SELECT count(*),sum(delta) FROM stock_movements';
  const baseline = sql(PGDATABASE, summary);
  assert.ok(Number(baseline.split('|')[0]) > 0);
  const file = ops(PGDATABASE, 'backup');
  ops(PGDATABASE, 'restore', file, target);
  assert.equal(sql(target, summary), baseline);
  assert.throws(() => ops(PGDATABASE, 'restore', file, target));
  const damaged = readFileSync(file);
  damaged[20] ^= 1;
  const badFile = join(dir, 'bad.backup');
  writeFileSync(badFile, damaged);
  assert.throws(() => ops(PGDATABASE, 'restore', badFile, target + '_bad'));
  assert.equal(
    sql(
      PGDATABASE,
      "SELECT count(*) FROM pg_database WHERE datname='" + target + "_bad'",
    ),
    '0',
  );
  sql(
    target,
    'UPDATE stock_balances SET quantity=quantity+1 WHERE batch_id=(SELECT batch_id FROM stock_balances LIMIT 1)',
  );
  assert.throws(() => ops(target, 'check'), /ledger mismatch/);
  assert.match(ops(PGDATABASE, 'check'), /Ledger OK/);
});
test('retention affects only managed snapshots and readiness alarms are observable', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bobik-ops-'));
  const { PGDATABASE } = process.env;
  assert.equal(process.env.PGHOST, '127.0.0.1');
  assert.match(PGDATABASE ?? '', /^bobik_(ci|load_test|e2e_[0-9a-f]{8})$/);
  for (let day = 0; day < 60; day++)
    writeFileSync(
      join(
        dir,
        PGDATABASE + '-' + (Date.now() - day * 86400000) + '-0123456789.backup',
      ),
      Buffer.alloc(64),
    );
  writeFileSync(join(dir, 'unrelated.backup'), 'preserve');
  const server = createServer((_req, res) =>
    res.end(JSON.stringify({ status: 'ok' })),
  );
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const env = {
    ...process.env,
    BACKUP_DIR: dir,
    DATA_VOLUME: dir,
    READY_URL: 'http://127.0.0.1:' + server.address().port,
  };
  const invoke = (mode) =>
    promisify(execFile)(process.execPath, ['infra/backup/ops.mjs', mode], {
      env,
    });
  try {
    await invoke('retain');
    assert.equal(readdirSync(dir).length, 12);
    assert.equal(
      readFileSync(join(dir, 'unrelated.backup'), 'utf8'),
      'preserve',
    );
    const monitor = async () => {
      const result = await invoke('monitor').catch((error) => error);
      return JSON.parse(result.stdout);
    };
    const ok = await monitor();
    assert.ok(
      !ok.alarms.includes('readiness') && !ok.alarms.includes('backup'),
    );
    assert.equal(ok.metrics.overdue, 0);
    server.close();
    assert.ok((await monitor()).alarms.includes('readiness'));
  } finally {
    if (server.listening) server.close();
  }
});
