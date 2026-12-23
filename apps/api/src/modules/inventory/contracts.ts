import { z } from 'zod';
import { weightSchema } from '@bobik/shared/weight';
import { pagination } from '../../lib/http.js';

const batchNumber = z.string().trim().min(1).max(120).optional();
export const receiptBody = z.strictObject({
  batchNumber,
  materialTypeId: z.uuid(),
  supplierId: z.uuid(),
  weight: weightSchema,
  effectiveDate: z.iso.date().optional(),
});
const ovenLine = z.strictObject({
  batchId: z.uuid(),
  weight: weightSchema,
});
const ovenItems = z
  .array(ovenLine)
  .min(1)
  .max(100)
  .refine(
    (rows) =>
      new Set(rows.map((r) => r.batchId.toLowerCase())).size === rows.length,
    'Одну партию укажите в документе один раз',
  );
export const ovenBody = z.union([
  ovenLine,
  z.strictObject({ items: ovenItems }),
]);
export const dryingBody = z.strictObject({
  ovenId: z.uuid(),
  inputWeight: weightSchema.optional(),
  productTypeId: z.uuid(),
  weight: weightSchema,
  batchNumber,
});
export type OvenBody = z.infer<typeof ovenBody>;
export type DryingBody = z.infer<typeof dryingBody>;
export const productionBody = z.strictObject({
  batchNumber,
  inputs: z.tuple([
    z.strictObject({ batchId: z.uuid(), weight: weightSchema }),
  ]),
  outputs: z.tuple([
    z.strictObject({ productTypeId: z.uuid(), weight: weightSchema }),
  ]),
  effectiveDate: z.iso.date().optional(),
});
export type ReceiptBody = z.infer<typeof receiptBody>;
export type ProductionBody = z.infer<typeof productionBody>;
export const reason = z.string().trim().min(1).max(500);
const packCount = z.number().int().positive().max(2147483647);
const version = z.string().regex(/^[a-f0-9]{64}$/);
const packItem = z.strictObject({
  skuId: z.uuid(),
  productTypeId: z.uuid(),
  version,
  packs: packCount,
  badPacks: z.number().int().min(0).max(2147483647).default(0),
  wasteKg: z
    .union([weightSchema, z.string().regex(/^0(?:\.0{1,3})?$/)])
    .default('0'),
});
export const packingBody = z
  .strictObject({
    effectiveDate: z.iso.date().optional(),
    items: z
      .array(packItem)
      .min(1)
      .max(100)
      .refine(
        (rows) =>
          new Set(rows.map((r) => r.skuId.toLowerCase())).size === rows.length,
        'Объедините строки одного товара',
      ),
    reason: reason.optional(),
  })
  .refine(
    (body) =>
      !!body.reason ||
      body.items.every((r) => !r.badPacks && !/[1-9]/.test(r.wasteKg)),
    'Укажите причину брака',
  );
export const packWriteOffBody = z.strictObject({
  skuId: z.uuid(),
  version,
  packs: packCount,
  reason,
});
export type PackingBody = z.infer<typeof packingBody>;
export type PackWriteOffBody = z.infer<typeof packWriteOffBody>;
export const shipmentBody = z.strictObject({
  customerId: z.uuid(),
  items: z
    .array(
      z.strictObject({
        skuId: z.uuid(),
        version: version.optional(),
        packs: packCount,
      }),
    )
    .min(1)
    .max(100)
    .refine(
      (rows) => rows.every((row) => row.version),
      'Выберите готовые пачки заново',
    )
    .transform((rows, ctx) => {
      const grouped = new Map<string, (typeof rows)[number]>();
      for (const line of rows) {
        const id = line.skuId.toLowerCase();
        const prev = grouped.get(id);
        const packs = (prev?.packs ?? 0) + line.packs;
        if (packs > 2147483647 || (prev && prev.version !== line.version)) {
          ctx.addIssue({
            code: 'custom',
            message: 'Проверьте количество и версию товара',
          });
          return z.NEVER;
        }
        grouped.set(id, { ...line, skuId: id, packs });
      }
      return [...grouped.values()];
    }),
  effectiveDate: z.iso.date().optional(),
});
export const writeOffBody = z.strictObject({
  isDefect: z.literal(true).optional(),
  batchId: z.uuid(),
  weight: weightSchema,
  reason,
  effectiveDate: z.iso.date().optional(),
});
export const documentBody = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('RECEIPT'), payload: receiptBody }),
  z.strictObject({ kind: z.literal('PRODUCTION'), payload: productionBody }),
  z.strictObject({ kind: z.literal('SHIPMENT'), payload: shipmentBody }),
  z.strictObject({ kind: z.literal('WRITE_OFF'), payload: writeOffBody }),
]);
const replacementBody = z.discriminatedUnion('kind', [
  ...documentBody.options,
  z.strictObject({
    kind: z.literal('OVEN_LOAD'),
    payload: z.union([
      ovenLine.extend({ effectiveDate: z.iso.date().optional() }),
      z.strictObject({
        items: ovenItems,
        effectiveDate: z.iso.date().optional(),
      }),
    ]),
  }),
  z.strictObject({
    kind: z.literal('PACKING'),
    payload: packingBody.safeExtend({ effectiveDate: z.iso.date().optional() }),
  }),
  z.strictObject({
    kind: z.literal('PACK_WRITE_OFF'),
    payload: packWriteOffBody.extend({
      effectiveDate: z.iso.date().optional(),
    }),
  }),
]);
export const correctionBody = z.strictObject({
  originalOperationId: z.uuid(),
  reason,
  effectiveDate: z.iso.date().optional(),
  previewVersion: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  replacement: replacementBody.optional(),
});
export type Document = z.infer<typeof documentBody>;
export type CorrectionBody = z.infer<typeof correctionBody>;
export const datesQuery = pagination
  .extend({
    dateFrom: z.iso.date().optional(),
    dateTo: z.iso.date().optional(),
    batchId: z.uuid().optional(),
  })
  .refine(
    (value) =>
      !value.dateFrom || !value.dateTo || value.dateFrom <= value.dateTo,
  );
export const ovenQuery = pagination.extend({
  ovenId: z.uuid().optional(),
  materialId: z.uuid().optional(),
  batchId: z.uuid().optional(),
});
export const operationsQuery = datesQuery.safeExtend({
  activeOnly: z.literal('true').optional(),
  operationId: z.uuid().optional(),
});
export const shipmentsQuery = pagination
  .extend({
    dateFrom: z.iso.date().optional(),
    dateTo: z.iso.date().optional(),
    batchId: z.uuid().optional(),
    customerId: z.uuid().optional(),
    status: z.enum(['SHIPPED', 'DELIVERED']).optional(),
  })
  .refine(
    (value) =>
      !value.dateFrom || !value.dateTo || value.dateFrom <= value.dateTo,
  );
export const auditQuery = pagination
  .extend({
    dateFrom: z.iso.date().optional(),
    dateTo: z.iso.date().optional(),
    actorId: z.uuid().optional(),
    action: z.string().max(80).optional(),
  })
  .refine(
    (value) =>
      !value.dateFrom || !value.dateTo || value.dateFrom <= value.dateTo,
  );
export const batchStatus = z.enum([
  'RECEIVED',
  'IN_PROGRESS',
  'CONSUMED',
  'IN_STOCK',
  'DEPLETED',
  'SHIPPED',
]);
export const batchQuery = pagination.extend({
  batchId: z.uuid().optional(),
  materialId: z.uuid().optional(),
  number: z.string().max(120).optional(),
  kind: z.enum(['RAW', 'PRODUCT']).optional(),
  status: batchStatus.optional(),
  available: z.enum(['true', 'false']).optional(),
});
export const operationResponse = z.object({
  operationId: z.uuid(),
  number: z.string(),
  balances: z.array(
    z.object({
      batchId: z.uuid(),
      number: z.string(),
      quantity: z.string(),
      packs: z.string().optional(),
    }),
  ),
  originalOperationId: z.uuid().optional(),
  replacementOperationId: z.uuid().optional(),
});
export const batchResponse = z.object({
  materialId: z.uuid().nullable(),
  productId: z.uuid().nullable(),
  productName: z.string().nullable(),
  id: z.uuid(),
  kind: z.enum(['RAW', 'PRODUCT']),
  number: z.string(),
  name: z.string(),
  quantity: z.string(),
  status: batchStatus,
  effectiveDate: z.iso.date(),
});
