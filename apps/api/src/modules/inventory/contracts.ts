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
export const shipmentBody = z.strictObject({
  customerId: z.uuid(),
  items: z
    .array(
      z.strictObject({
        skuId: z.uuid(),
        packs: z.number().int().positive().max(2147483647),
      }),
    )
    .min(1)
    .max(100)
    .refine(
      (rows) =>
        new Set(rows.map((row) => row.skuId.toLowerCase())).size ===
        rows.length,
      'Товары не должны повторяться',
    ),
  effectiveDate: z.iso.date().optional(),
});
export const writeOffBody = z.strictObject({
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
export const correctionBody = z.strictObject({
  originalOperationId: z.uuid(),
  reason,
  effectiveDate: z.iso.date().optional(),
  previewVersion: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  replacement: documentBody.optional(),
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
export const operationsQuery = datesQuery.safeExtend({
  operationId: z.uuid().optional(),
});
export const shipmentsQuery = pagination
  .extend({
    dateFrom: z.iso.date().optional(),
    dateTo: z.iso.date().optional(),
    batchId: z.uuid().optional(),
    customerId: z.uuid().optional(),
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
    z.object({ batchId: z.uuid(), number: z.string(), quantity: z.string() }),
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
