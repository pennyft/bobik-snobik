import { Prisma, type PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { ApiError } from '../../lib/http.js';
import { businessDay } from '../inventory/service.js';

export const combinedSections = [
  'receipts',
  'production',
  'shipments',
  'write-offs',
  'balances',
] as const;
const sectionType = z.enum(combinedSections);
export const reportType = z.enum([
  'balances',
  'batch-movement',
  'shipments',
  'write-offs',
  'audit',
]);
export const reportQuery = z
  .strictObject({
    dateFrom: z.iso.date().optional(),
    dateTo: z.iso.date().optional(),
    batchId: z.uuid().optional(),
    customerId: z.uuid().optional(),
    actorId: z.uuid().optional(),
    action: z.string().trim().max(80).optional(),
    kind: z.enum(['RAW', 'PRODUCT']).optional(),
    page: z.coerce.number().int().min(1).max(100000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .refine((q) => !q.dateFrom || !q.dateTo || q.dateFrom <= q.dateTo);
export type Filter = z.infer<typeof reportQuery>;
type Type = z.infer<typeof reportType>;
type Section = z.infer<typeof sectionType>;
type DataType = Type | Section;
export const combinedQuery = z
  .strictObject({
    sections: z
      .string()
      .max(60)
      .refine((value) => {
        const sections = value.split(',');
        return (
          new Set(sections).size === sections.length &&
          sections.every((section) => sectionType.safeParse(section).success)
        );
      }, 'Выберите один или несколько разделов'),
    dateFrom: z.iso.date(),
    dateTo: z.iso.date(),
    productTypeId: z.uuid().optional(),
    batchId: z.uuid().optional(),
    supplierId: z.uuid().optional(),
    customerId: z.uuid().optional(),
  })
  .refine(
    (q) => q.dateFrom <= q.dateTo,
    'Дата окончания должна быть не раньше даты начала',
  );
type CombinedFilter = z.infer<typeof combinedQuery>;
type SectionFilter = Filter &
  Pick<CombinedFilter, 'productTypeId' | 'supplierId'>;
const exportLimit = 10000;
const kindName = Prisma.sql`CASE b.kind WHEN 'RAW' THEN 'Сырьё' ELSE 'Продукция' END`;
const doc = Prisma.sql`coalesce(r.batch_snapshot, p.number, s.number, w.number, c.number)`;
const joins = Prisma.sql`LEFT JOIN receipts r ON r.operation_id=o.id LEFT JOIN production_runs p ON p.operation_id=o.id
 LEFT JOIN shipments s ON s.operation_id=o.id LEFT JOIN write_offs w ON w.operation_id=o.id
 LEFT JOIN corrections c ON c.operation_id=o.id`;
function selection(type: DataType, q: SectionFilter, until: string) {
  const batch = q.batchId
    ? Prisma.sql`AND b.id=${q.batchId}::uuid`
    : Prisma.empty;
  const kind = q.kind
    ? Prisma.sql`AND b.kind=${q.kind}::"BatchKind"`
    : Prisma.empty;
  const product = q.productTypeId
    ? Prisma.sql`AND b.product_type_id=${q.productTypeId}::uuid`
    : Prisma.empty;
  const from = q.dateFrom
    ? Prisma.sql`AND m.effective_date >= ${q.dateFrom}::date`
    : Prisma.empty;
  if (type === 'balances')
    return Prisma.sql`SELECT b.id::text AS id,b.number AS batch,
    ${kindName} AS category,coalesce(first_receipt.material_snapshot,first_output.product_snapshot,mt.name,pt.name) AS name,
    sum(m.delta) AS amount FROM stock_movements m JOIN batches b ON b.id=m.batch_id
    LEFT JOIN LATERAL (SELECT material_snapshot FROM receipts t JOIN operations o ON t.operation_id=o.id WHERE t.batch_id=b.id AND o.effective_date<=${until}::date ORDER BY o.effective_date,o.created_at,o.id LIMIT 1) first_receipt ON true
    LEFT JOIN LATERAL (SELECT product_snapshot FROM production_outputs t JOIN operations o ON t.run_id=o.id WHERE t.batch_id=b.id AND o.effective_date<=${until}::date ORDER BY o.effective_date,o.created_at,o.id LIMIT 1) first_output ON true
    LEFT JOIN material_types mt ON mt.id=b.material_type_id LEFT JOIN product_types pt ON pt.id=b.product_type_id
    WHERE m.effective_date <= ${until}::date ${batch} ${kind} ${product} GROUP BY b.id,mt.name,pt.name,first_receipt.material_snapshot,first_output.product_snapshot`;
  if (type === 'audit')
    return Prisma.sql`SELECT a.id::text AS id,
    to_char(a.created_at AT TIME ZONE 'Europe/Minsk','DD.MM.YYYY HH24:MI:SS') AS date,
    coalesce(u.display_name,'—') AS actor,a.action,a.entity_type AS entity,a.safe_details::text AS detail
    FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id
    WHERE a.created_at < ((${until}::date+1)::timestamp AT TIME ZONE 'Europe/Minsk')
    ${q.dateFrom ? Prisma.sql`AND a.created_at >= (${q.dateFrom}::date::timestamp AT TIME ZONE 'Europe/Minsk')` : Prisma.empty}
    ${q.actorId ? Prisma.sql`AND a.actor_id=${q.actorId}::uuid` : Prisma.empty}
    ${q.action ? Prisma.sql`AND a.action=${q.action}` : Prisma.empty}`;
  const common = Prisma.sql`FROM stock_movements m JOIN operations o ON o.id=m.operation_id JOIN users u ON u.id=o.actor_id
    JOIN batches b ON b.id=m.batch_id ${joins}`;
  const dateFilter = Prisma.sql`m.effective_date <= ${until}::date ${from} ${batch} ${kind}`;
  const range = Prisma.sql`m.effective_date <= ${until}::date ${from}`;
  if (type === 'receipts')
    return Prisma.sql`SELECT m.id::text AS id, m.effective_date::text AS date, b.number AS batch,
    coalesce(r.material_snapshot, original.material_snapshot) AS name,
    coalesce(r.supplier_snapshot, original.supplier_snapshot) AS supplier,
    ${doc} AS document,o.kind::text AS action,u.display_name AS actor,m.delta AS amount,m.created_at AS ordering
    ${common} LEFT JOIN receipts original ON original.operation_id=c.original_operation_id
    WHERE (r.operation_id IS NOT NULL OR original.operation_id IS NOT NULL) AND ${dateFilter}
    ${q.supplierId ? Prisma.sql`AND coalesce(r.supplier_id,original.supplier_id)=${q.supplierId}::uuid` : Prisma.empty}`;
  if (type === 'production')
    return Prisma.sql`SELECT m.id::text AS id, m.effective_date::text AS date, coalesce(output.batch_snapshot,b.number) AS batch,
    coalesce(raw.material_snapshot, output.product_snapshot) AS name,
    CASE b.kind WHEN 'RAW' THEN 'Расход сырья' ELSE 'Выпуск продукции' END AS category,
    ${doc} AS document,o.kind::text AS action,u.display_name AS actor,
    CASE b.kind WHEN 'RAW' THEN -m.delta ELSE m.delta END AS amount,m.created_at AS ordering
    ${common} LEFT JOIN production_runs original ON original.operation_id=c.original_operation_id
    LEFT JOIN (SELECT batch_id,min(material_snapshot) material_snapshot FROM receipts GROUP BY batch_id) raw ON raw.batch_id=b.id
    LEFT JOIN production_outputs output ON output.batch_id=b.id AND output.run_id=coalesce(p.operation_id,original.operation_id)
    WHERE (p.operation_id IS NOT NULL OR original.operation_id IS NOT NULL) AND ${range}
    ${
      q.batchId
        ? Prisma.sql`AND EXISTS (SELECT 1 FROM stock_movements related
      WHERE related.operation_id=m.operation_id AND related.batch_id=${q.batchId}::uuid)`
        : Prisma.empty
    }
    ${
      q.productTypeId
        ? Prisma.sql`AND EXISTS (SELECT 1 FROM production_outputs related
      JOIN batches produced ON produced.id=related.batch_id
      WHERE related.run_id=coalesce(p.operation_id,original.operation_id)
      AND produced.product_type_id=${q.productTypeId}::uuid)`
        : Prisma.empty
    }`;
  if (type === 'batch-movement')
    return Prisma.sql`SELECT m.id::text AS id, m.effective_date::text AS date,
    b.number AS batch, ${doc} AS document, o.kind::text AS action, u.display_name AS actor,
    coalesce(c.reason,w.reason,'') AS detail, m.delta AS amount,m.created_at AS ordering
    ${common} WHERE ${dateFilter}`;
  if (type === 'shipments')
    return Prisma.sql`SELECT m.id::text||':'||item.id::text AS id, m.effective_date::text AS date,item.batch_snapshot AS batch,
    ${doc} AS document,o.kind::text AS action,u.display_name AS actor,coalesce(s.customer_snapshot,original.customer_snapshot) AS recipient,coalesce(s.customer_id,original.customer_id) AS recipient_id,
    coalesce(item.sku_name,item.product_snapshot) AS name, CASE WHEN c.operation_id IS NULL THEN item.weight ELSE -item.weight END AS amount, m.created_at AS ordering
    ${common} LEFT JOIN shipments original ON original.operation_id=c.original_operation_id
    JOIN shipment_items item ON item.shipment_id=coalesce(s.operation_id,original.operation_id) AND item.batch_id=b.id
 AND (m.legacy_batch_id IS NULL OR m.legacy_batch_id=item.legacy_batch_id)
    WHERE (s.operation_id IS NOT NULL OR original.operation_id IS NOT NULL) AND ${dateFilter} ${product}
    ${q.customerId ? Prisma.sql`AND coalesce(s.customer_id,original.customer_id)=${q.customerId}::uuid` : Prisma.empty}`;
  return Prisma.sql`SELECT m.id::text AS id,m.effective_date::text AS date,b.number AS batch,${kindName} AS category,
    ${doc} AS document,o.kind::text AS action,u.display_name AS actor,coalesce(c.reason,w.reason) AS detail,-m.delta AS amount,m.created_at AS ordering
    ${common} LEFT JOIN write_offs original ON original.operation_id=c.original_operation_id
    WHERE (w.operation_id IS NOT NULL OR original.operation_id IS NOT NULL) AND ${dateFilter} ${product}`;
}

const titles: Record<string, string> = {
  date: 'Дата',
  batch: 'Партия',
  category: 'Тип партии',
  name: 'Наименование',
  document: 'Документ',
  action: 'Действие',
  actor: 'Сотрудник',
  detail: 'Детали',
  recipient: 'Получатель',
  supplier: 'Поставщик',
  entity: 'Объект',
  amount: 'Вес, кг',
};
const actions: Record<string, string> = {
  RECEIPT: 'Приём',
  PRODUCTION: 'Выпуск',
  SHIPMENT: 'Отгрузка',
  WRITE_OFF: 'Списание',
  CORRECTION: 'Сторно',
};
const fields: Record<DataType, string[]> = {
  receipts: [
    'date',
    'document',
    'action',
    'batch',
    'name',
    'supplier',
    'actor',
    'amount',
  ],
  production: [
    'date',
    'document',
    'action',
    'category',
    'batch',
    'name',
    'actor',
    'amount',
  ],
  balances: ['batch', 'category', 'name', 'amount'],
  'batch-movement': [
    'date',
    'batch',
    'document',
    'action',
    'actor',
    'detail',
    'amount',
  ],
  shipments: [
    'date',
    'document',
    'recipient',
    'batch',
    'name',
    'actor',
    'amount',
  ],
  'write-offs': [
    'date',
    'document',
    'batch',
    'category',
    'actor',
    'detail',
    'amount',
  ],
  audit: ['date', 'actor', 'action', 'entity', 'detail'],
};
const reportTitles: Record<DataType, string> = {
  receipts: 'Приёмка сырья',
  production: 'Производство',
  balances: 'Остатки на дату',
  'batch-movement': 'Движение партии',
  shipments: 'Отгрузки за период',
  'write-offs': 'Списания за период',
  audit: 'Аудит',
};
type Row = Record<string, string | Prisma.Decimal | null>;
export async function loadReport(
  db: PrismaClient,
  type: Type,
  q: Filter,
  exporting = false,
) {
  if (type === 'batch-movement' && !q.batchId)
    throw new ApiError(400, 'BATCH_REQUIRED', 'Выберите партию');
  return db.$transaction(
    (tx) =>
      readSection(
        tx,
        type,
        q,
        q.dateTo ?? businessDay(new Date()),
        exporting ? exportLimit : undefined,
      ),
    { isolationLevel: 'RepeatableRead', timeout: 15000 },
  );
}

export function loadCombinedReport(
  db: PrismaClient,
  q: CombinedFilter,
  exporting = false,
) {
  const selected = q.sections.split(',');
  return db.$transaction(
    async (tx) => {
      const sections = [];
      let remaining = exportLimit;
      for (const type of combinedSections) {
        if (!selected.includes(type)) continue;
        const report = await readSection(
          tx,
          type,
          { ...q, page: 1, pageSize: 25 },
          q.dateTo,
          exporting ? remaining : undefined,
          true,
        );
        sections.push({ ...report, type });
        remaining -= report.total;
      }
      return { dateFrom: q.dateFrom, dateTo: q.dateTo, sections };
    },
    { isolationLevel: 'RepeatableRead', timeout: 15000 },
  );
}

async function readSection(
  tx: Prisma.TransactionClient,
  type: DataType,
  q: SectionFilter,
  dateTo: string,
  limit?: number,
  combined = false,
) {
  const src = selection(type, q, dateTo);
  const order =
    type === 'balances'
      ? Prisma.sql`batch,id`
      : type === 'audit'
        ? Prisma.sql`stamp DESC,id`
        : Prisma.sql`date,ordering,id`;
  const split =
    type === 'production' ||
    ((type === 'balances' || type === 'write-offs') &&
      (combined || (!q.kind && !q.batchId)));
  const select =
    type === 'audit'
      ? Prisma.sql`SELECT a.*, l.created_at AS stamp FROM (${src}) a JOIN audit_logs l ON l.id::text=a.id`
      : src;
  const [summary] = await tx.$queryRaw<
    { total: number; amount: Prisma.Decimal | null }[]
  >`SELECT count(*)::int AS total,
      ${type === 'audit' || split ? Prisma.sql`NULL` : Prisma.sql`sum(amount)`} AS amount FROM (${src}) report`;
  const total = summary?.total ?? 0;
  if (limit !== undefined && total > limit)
    throw new ApiError(
      400,
      'EXPORT_LIMIT',
      'Для экспорта выберите до 10 000 строк',
    );
  const rows = await tx.$queryRaw<
    Row[]
  >`SELECT * FROM (${select}) report ORDER BY ${order}
      OFFSET ${limit === undefined ? (q.page - 1) * q.pageSize : 0} LIMIT ${limit ?? q.pageSize}`;
  const categories = split
    ? await tx.$queryRaw<
        { category: string; amount: Prisma.Decimal }[]
      >`SELECT category,sum(amount) AS amount FROM (${src}) report GROUP BY category`
    : [];
  const labels =
    type === 'production'
      ? ['Расход сырья', 'Выпуск продукции']
      : q.productTypeId
        ? ['Продукция']
        : ['Сырьё', 'Продукция'];
  // Preserve standalone spreadsheet column positions.
  const keys =
    type === 'shipments' || type === 'write-offs'
      ? combined
        ? ['date', 'action', ...fields[type].slice(1)]
        : [...fields[type], 'action']
      : fields[type];
  const groups =
    type === 'shipments'
      ? await tx.$queryRaw<
          { recipient: string; amount: Prisma.Decimal }[]
        >`SELECT (array_agg(recipient ORDER BY ordering DESC,id))[1] AS recipient,sum(amount) AS amount FROM (${src}) report GROUP BY recipient_id ORDER BY recipient,recipient_id`
      : [];
  const format = (v: Row[string] | undefined) =>
    Prisma.Decimal.isDecimal(v) ? v.toFixed(3) : String(v ?? '—');
  return {
    title: reportTitles[type],
    dateFrom: type === 'balances' ? undefined : q.dateFrom,
    dateTo,
    total,
    page: q.page,
    pageSize: q.pageSize,
    columns: keys.map((key) => titles[key]!),
    rows: rows.map((row) => ({
      id: format(row.id),
      cells: keys.map((key) =>
        key === 'action'
          ? (actions[format(row[key])] ?? format(row[key]))
          : format(row[key]),
      ),
    })),
    weight:
      type === 'audit' || split
        ? undefined
        : (summary?.amount?.toFixed(3) ?? '0.000'),
    groups: groups.map((row) => ({
      name: row.recipient,
      weight: row.amount.toFixed(3),
    })),
    ...(combined || split
      ? {
          metrics: split
            ? labels.map((name) => ({
                name,
                weight:
                  categories
                    .find((row) => row.category === name)
                    ?.amount.toFixed(3) ?? '0.000',
              }))
            : [
                {
                  name:
                    type === 'receipts'
                      ? 'Приёмка сырья'
                      : 'Отгружено продукции',
                  weight: summary?.amount?.toFixed(3) ?? '0.000',
                },
              ],
        }
      : {}),
  };
}
