import { Prisma, type PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { ApiError } from '../../lib/http.js';
import { businessDay } from '../inventory/service.js';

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
const kindName = Prisma.sql`CASE b.kind WHEN 'RAW' THEN 'Сырьё' ELSE 'Продукция' END`;
const doc = Prisma.sql`coalesce(r.batch_snapshot, p.number, s.number, w.number, c.number)`;
const joins = Prisma.sql`LEFT JOIN receipts r ON r.operation_id=o.id LEFT JOIN production_runs p ON p.operation_id=o.id
 LEFT JOIN shipments s ON s.operation_id=o.id LEFT JOIN write_offs w ON w.operation_id=o.id
 LEFT JOIN corrections c ON c.operation_id=o.id`;
function selection(type: Type, q: Filter, until: string) {
  const batch = q.batchId
    ? Prisma.sql`AND b.id=${q.batchId}::uuid`
    : Prisma.empty;
  const kind = q.kind
    ? Prisma.sql`AND b.kind=${q.kind}::"BatchKind"`
    : Prisma.empty;
  const from = q.dateFrom
    ? Prisma.sql`AND m.effective_date >= ${q.dateFrom}::date`
    : Prisma.empty;
  if (type === 'balances')
    return Prisma.sql`SELECT b.id::text AS id,b.number AS batch,
    ${kindName} AS category,coalesce(r.material_snapshot,p.product_snapshot,mt.name,pt.name) AS name,
    sum(m.delta) AS amount FROM stock_movements m JOIN batches b ON b.id=m.batch_id
    LEFT JOIN receipts r ON r.batch_id=b.id LEFT JOIN production_outputs p ON p.batch_id=b.id
    LEFT JOIN material_types mt ON mt.id=b.material_type_id LEFT JOIN product_types pt ON pt.id=b.product_type_id
    WHERE m.effective_date <= ${until}::date ${batch} ${kind} GROUP BY b.id,r.material_snapshot,p.product_snapshot,mt.name,pt.name`;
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
  if (type === 'batch-movement')
    return Prisma.sql`SELECT m.id::text AS id, m.effective_date::text AS date,
    b.number AS batch, ${doc} AS document, o.kind::text AS action, u.display_name AS actor,
    coalesce(c.reason,w.reason,'') AS detail, m.delta AS amount,m.created_at AS ordering
    ${common} WHERE ${dateFilter}`;
  if (type === 'shipments')
    return Prisma.sql`SELECT m.id::text AS id, m.effective_date::text AS date,b.number AS batch,
    ${doc} AS document,u.display_name AS actor,coalesce(s.customer_snapshot,original.customer_snapshot) AS recipient,
    coalesce(item.product_snapshot,original_item.product_snapshot) AS name, -m.delta AS amount, m.created_at AS ordering
    ${common} LEFT JOIN shipments original ON original.operation_id=c.original_operation_id
    LEFT JOIN shipment_items item ON item.shipment_id=s.operation_id AND item.batch_id=b.id
    LEFT JOIN shipment_items original_item ON original_item.shipment_id=original.operation_id AND original_item.batch_id=b.id
    WHERE (s.operation_id IS NOT NULL OR original.operation_id IS NOT NULL) AND ${dateFilter}
    ${q.customerId ? Prisma.sql`AND coalesce(s.customer_id,original.customer_id)=${q.customerId}::uuid` : Prisma.empty}`;
  return Prisma.sql`SELECT m.id::text AS id,m.effective_date::text AS date,b.number AS batch,${kindName} AS category,
    ${doc} AS document,u.display_name AS actor,coalesce(c.reason,w.reason) AS detail,-m.delta AS amount,m.created_at AS ordering
    ${common} LEFT JOIN write_offs original ON original.operation_id=c.original_operation_id
    WHERE (w.operation_id IS NOT NULL OR original.operation_id IS NOT NULL) AND ${dateFilter}`;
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
const fields: Record<Type, string[]> = {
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
export const reportTitles: Record<Type, string> = {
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
  const dateTo = q.dateTo ?? businessDay(new Date());
  const src = selection(type, q, dateTo);
  const order =
    type === 'balances'
      ? Prisma.sql`batch,id`
      : type === 'audit'
        ? Prisma.sql`stamp DESC,id`
        : Prisma.sql`date,ordering,id`;
  return db.$transaction(
    async (tx) => {
      const select =
        type === 'audit'
          ? Prisma.sql`SELECT a.*, l.created_at AS stamp FROM (${src}) a JOIN audit_logs l ON l.id::text=a.id`
          : src;
      const [summary] = await tx.$queryRaw<
        { total: number; amount: Prisma.Decimal | null }[]
      >`SELECT count(*)::int AS total,
      ${type === 'audit' ? Prisma.sql`NULL` : Prisma.sql`sum(amount)`} AS amount FROM (${src}) report`;
      const total = summary?.total ?? 0;
      if (exporting && total > 10000)
        throw new ApiError(
          400,
          'EXPORT_LIMIT',
          'Для экспорта выберите до 10 000 строк',
        );
      const rows = await tx.$queryRaw<
        Row[]
      >`SELECT * FROM (${select}) report ORDER BY ${order}
      OFFSET ${exporting ? 0 : (q.page - 1) * q.pageSize} LIMIT ${exporting ? 10000 : q.pageSize}`;
      const groups =
        type === 'shipments'
          ? await tx.$queryRaw<
              { recipient: string; amount: Prisma.Decimal }[]
            >`SELECT recipient,sum(amount) AS amount FROM (${src}) report GROUP BY recipient ORDER BY recipient`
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
        columns: fields[type].map((key) => titles[key]!),
        rows: rows.map((row) => ({
          id: format(row.id),
          cells: fields[type].map((key) =>
            key === 'action'
              ? (actions[format(row[key])] ?? format(row[key]))
              : format(row[key]),
          ),
        })),
        weight:
          type === 'audit'
            ? undefined
            : (summary?.amount?.toFixed(3) ?? '0.000'),
        groups: groups.map((row) => ({
          name: row.recipient,
          weight: row.amount.toFixed(3),
        })),
      };
    },
    { isolationLevel: 'RepeatableRead', timeout: 15000 },
  );
}
