import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import Excel from 'exceljs';
import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { normalize } from '../../lib/http.js';
import { parseWeight } from '../inventory/domain/ledger.js';

const folder = process.argv[2];
const apply = process.argv[3] === '--apply';
const db = new PrismaClient();
const issues: string[] = [];
type Entry = { name: string; row: number; note?: string };
type Item = Entry & {
  code: string;
  article: string;
  packGrams: number;
  group: string;
  brand?: string;
};
const key = (s: string) => normalize(s).replace(/\s+/g, ' ');
const nameKey = (s: string) =>
  key(s)
    .replace(/(?:сырь[её]|зам\.)/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
async function rows(file: string) {
  const reader = new Excel.stream.xlsx.WorkbookReader(
    join(folder!, file + '.xlsx'),
    {},
  );
  const result = new Map<number, string[]>();
  let sheets = 0;
  for await (const sheet of reader) {
    if (++sheets > 1) throw Error(file);
    for await (const row of sheet) {
      if (!row.hasValues) continue;
      if (row.number > 20000 || row.cellCount > 40) throw Error(file);
      const cells = Array.from({ length: row.cellCount }, (_, n) => {
        const value = row.getCell(n + 1).value;
        if (value == null) return '';
        if (typeof value === 'string') return value.trim();
        if (
          typeof value === 'number' &&
          (file !== 'НОМЕНКЛАТУРА СУХОЕ' || ![3, 4].includes(n))
        )
          return String(value);
        throw Error(file + ' ' + row.number);
      });
      result.set(row.number, cells);
    }
  }
  return result;
}
async function names(file: string, header: string) {
  const list = await rows(file);
  if (list.get(1)?.[0] !== header) throw Error(file);
  const found = new Map<string, Entry>();
  for (const [row, cells] of list) {
    if (row === 1) continue;
    const name = cells[0];
    if (
      !name ||
      name.length > 120 ||
      cells.slice(file === 'СЫРЬЕ' ? 2 : 1).some(Boolean)
    ) {
      issues.push(file + ' ' + row + ': проверить поля');
      continue;
    }
    if (found.has(key(name))) {
      issues.push(file + ' ' + row + ': дубль');
      continue;
    }
    found.set(key(name), { name, row, note: cells[1] });
  }
  return [...found.values()];
}
async function catalog() {
  const source = await rows('НОМЕНКЛАТУРА СУХОЕ');
  const header = source.get(6);
  if (
    header?.[3] !== 'Код ТМЦ' ||
    header[4] !== 'Артикул ТМЦ' ||
    header[5] !== 'Вес нетто пачки' ||
    !header[1]?.includes('Наименование ТМЦ')
  )
    throw Error('header');
  let group = '';
  const groups = new Map<string, Entry>(),
    items: Item[] = [];
  const seen = new Map<string, number>(),
    bad = new Set<number>();
  for (const [row, cells] of source) {
    if (row <= 6) continue;
    const [, section, name, code, article, weight] = cells;
    if (section && !name) {
      group = section === 'Итого:' ? '' : section;
      if (group) {
        if (groups.has(key(group))) issues.push('Группа ' + row + ': повтор');
        groups.set(key(group), { name: group, row });
      }
      continue;
    }
    for (const field of [
      article && 'article:' + article,
      code && 'code:' + code,
    ]) {
      if (!field) continue;
      const old = seen.get(field);
      if (old) {
        bad.add(old);
        bad.add(row);
        issues.push(
          'Номенклатура ' + old + ', ' + row + ': дубль ' + field.split(':')[0],
        );
      }
      seen.set(field, row);
    }
    if (!group || section || !name || !article || !code || !weight) {
      issues.push('Номенклатура ' + row + ': отсутствует поле или группа');
      continue;
    }
    let packGrams;
    try {
      packGrams = Number(parseWeight(weight.replace(',', '.')));
      if (packGrams > 2147483647) throw Error();
    } catch {
      issues.push('Номенклатура ' + row + ': проверьте вес');
      continue;
    }
    const declared = [
      ...name
        .replace(/\([^()]*до\s*\d{2}\.\d{2}\.\d{4}\)/giu, '')
        .matchAll(/(\d+(?:[.,]\d+)?)\s*(кг|г)(?![а-яё])/giu),
    ];
    if (
      declared.some(
        (m) =>
          Number(m[1]!.replace(',', '.')) *
            (m[2]!.toLowerCase() === 'кг' ? 1000 : 1) !==
          packGrams,
      )
    ) {
      issues.push(
        'Номенклатура ' + row + ': вес в названии отличается от веса пачки',
      );
      continue;
    }
    const brand = name.match(/"([^"]+)"/u)?.[1];
    items.push({ name, row, code, article, packGrams, group, brand });
  }
  return { groups, items: items.filter((x) => !bad.has(x.row)) };
}

async function run() {
  if (!folder || process.argv.length > 4 || (process.argv[3] && !apply))
    throw Error('arguments');
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    !/^\/bobik_[a-z0-9_]*(import|test|demo)$/.test(url.pathname) ||
    url.search ||
    process.env.NODE_ENV === 'production'
  )
    throw Error('database');
  const config = await readFile(join(folder, 'mapping.json'), 'utf8')
    .then((s) =>
      z
        .strictObject({
          materials: z.record(z.string(), z.string()).default({}),
          suppliers: z.array(z.string()).default([]),
          brands: z.record(z.string(), z.string().min(1)).default({}),
        })
        .parse(JSON.parse(s)),
    )
    .catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
      return {
        materials: {} as Record<string, string>,
        suppliers: [] as string[],
        brands: {} as Record<string, string>,
      };
    });
  const raw = await names('СЫРЬЕ', 'Полное наименование'),
    partners = await names('Контрагенты', 'Наименование'),
    buyers = await names('покупатели', 'Контрагент');
  const { groups, items } = await catalog();
  if (
    Object.entries(config.materials).some(
      ([name, group]) =>
        !raw.some((x) => x.name === name) || !groups.has(key(group)),
    ) ||
    Object.keys(config.brands).some(
      (code) => !items.some((x) => x.code === code),
    )
  )
    throw Error('mapping');
  const supplierKeys = new Set(config.suppliers.map(key));
  for (const name of supplierKeys)
    if (!partners.some((x) => key(x.name) === name)) throw Error('supplier');
  const stats = {
    raw: raw.length,
    groups: groups.size,
    items: items.length,
    partners: partners.length,
    buyers: buyers.length,
    suppliers: supplierKeys.size,
    linked: 0,
    created: 0,
    updated: 0,
  };
  const brandRows: number[] = [];
  await db.$transaction(
    async (tx) => {
      if (!apply) await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const [target] = await tx.$queryRaw<
        { db: string }[]
      >`SELECT current_database() AS db`;
      if ('/' + target?.db !== url.pathname) throw Error('target');
      const products = new Map<string, string>();
      for (const { name } of groups.values()) {
        const data = { name, nameNormalized: normalize(name) };
        let product = await tx.productType.findUnique({
          where: { nameNormalized: data.nameNormalized },
        });
        if (!product) {
          stats.created++;
          if (apply) product = await tx.productType.create({ data });
        }
        products.set(key(name), product?.id ?? '');
      }
      for (const { name, note, row } of raw) {
        const mapped = Object.hasOwn(config.materials, name)
          ? config.materials[name]
          : undefined;
        const productTypeId = products.get(
          mapped ? key(mapped) : nameKey(name),
        );
        if (productTypeId === undefined)
          issues.push('Сырьё ' + row + ': требуется соответствие');
        const nameNormalized = normalize(name);
        const current = await tx.materialType.findUnique({
          where: { nameNormalized },
        });
        if (
          current?.productTypeId &&
          productTypeId !== undefined &&
          current.productTypeId !== productTypeId
        ) {
          issues.push('Сырьё ' + row + ': уже связано иначе');
          continue;
        }
        if (productTypeId !== undefined) stats.linked++;
        if (!current) {
          stats.created++;
          if (apply)
            await tx.materialType.create({
              data: { name, nameNormalized, note, productTypeId },
            });
        } else if (!current.productTypeId && productTypeId !== undefined) {
          stats.updated++;
          if (apply)
            await tx.materialType.update({
              where: { id: current.id },
              data: { productTypeId },
            });
        }
      }
      for (const {
        name,
        article,
        code,
        packGrams,
        group,
        brand,
        row,
      } of items) {
        const data = {
          name,
          article,
          code,
          packGrams,
          brand:
            (Object.hasOwn(config.brands, code)
              ? config.brands[code]
              : undefined) ??
            brand ??
            null,
          productTypeId: products.get(key(group))!,
        };
        if (!data.brand) brandRows.push(row);
        const current = await tx.sku.findMany({
          where: { OR: [{ code }, { article }] },
        });
        if (current.length) {
          const old = current[0]!;
          if (
            current.length !== 1 ||
            Object.entries(data).some(
              ([field, v]) =>
                old[field as keyof typeof data] !== v &&
                !(field === 'brand' && old.brand === null),
            )
          ) {
            issues.push('Номенклатура ' + row + ': конфликт с каталогом');
            continue;
          }
          if (data.brand && !old.brand) {
            stats.updated++;
            if (apply)
              await tx.sku.update({
                where: { id: old.id },
                data: { brand: data.brand },
              });
          }
        } else {
          stats.created++;
          if (apply) await tx.sku.create({ data });
        }
      }
      for (const { name } of new Map(
        [...partners, ...buyers].map((x) => [key(x.name), x]),
      ).values()) {
        const data = { name, nameNormalized: normalize(name) };
        const current = await tx.partner.findUnique({
          where: { nameNormalized: data.nameNormalized },
          include: { supplier: true, customer: true },
        });
        if (!current) {
          stats.created++;
          if (apply) await tx.partner.create({ data });
        }
        if (supplierKeys.has(key(name)) && !current?.supplier) {
          stats.created++;
          if (apply) await tx.supplier.create({ data });
        }
        if (
          buyers.some((x) => key(x.name) === key(name)) &&
          !current?.customer
        ) {
          stats.created++;
          if (apply) await tx.customer.create({ data });
        }
      }
      if (apply && (stats.created || stats.updated))
        await tx.auditLog.create({
          data: {
            action: 'DIRECTORY_IMPORT',
            entityType: 'catalog',
            requestId: crypto.randomUUID(),
            safeDetails: stats,
          },
        });
    },
    { isolationLevel: 'Serializable', timeout: 60000 },
  );
  console.log(
    JSON.stringify({
      apply,
      stats,
      issues,
      brandRows,
      unclassified: partners
        .filter(
          (x) =>
            !supplierKeys.has(key(x.name)) &&
            !buyers.some((y) => key(y.name) === key(x.name)),
        )
        .map((x) => x.row),
    }),
  );
}
try {
  await run();
} catch (e) {
  console.error(
    'Импорт остановлен. Проверьте локальную БД, структуру, типы ячеек и mapping.json.',
    e instanceof Error &&
      /^(СЫРЬЕ|НОМЕНКЛАТУРА СУХОЕ|Контрагенты|покупатели|header|mapping|supplier|arguments|database|target)( \d+)?$/.test(
        e.message,
      )
      ? e.message
      : '',
  );
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
