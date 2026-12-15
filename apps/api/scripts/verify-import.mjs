// Run from apps/api with a fresh, migrated QA database and external XLSX files.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { URL } from 'node:url';
import { PrismaClient } from '@prisma/client';
import test from 'node:test';

test('preview is read-only and import is repeatable', async () => {
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.hostname, '127.0.0.1');
  assert.match(url.pathname, /^\/bobik_[a-z0-9_]+_import$/);
  assert.equal(url.search, '');
  assert.ok(process.argv[2]);
  const db = new PrismaClient();
  const run = (...flags) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          '--import',
          'tsx',
          'src/modules/directories/import.ts',
          process.argv[2],
          ...flags,
        ],
        { encoding: 'utf8' },
      ),
    );
  const counts = () =>
    db.$transaction([
      db.partner.count(),
      db.customer.count(),
      db.supplier.count(),
      db.productType.count(),
      db.materialType.count(),
      db.sku.count(),
      db.auditLog.count(),
      db.operation.count(),
    ]);
  try {
    const empty = await counts();
    assert.ok(empty.every((n) => n === 0));
    const preview = run();
    assert.deepEqual(await counts(), empty);
    const first = run('--apply');
    assert.ok(first.stats.created > 0);
    assert.deepEqual(first.stats, preview.stats);
    const saved = await counts();
    assert.equal(saved[5], first.stats.items);
    assert.equal(saved[7], 0);
    const repeat = run('--apply');
    assert.equal(repeat.stats.created, 0);
    assert.equal(repeat.stats.updated, 0);
    assert.deepEqual(await counts(), saved);
  } finally {
    await db.$disconnect();
  }
});
