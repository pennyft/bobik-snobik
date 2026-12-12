import { z } from 'zod';
import { weightSchema } from '@bobik/shared/weight';
import { pagination } from '../../lib/http.js';

export const receiptBody = z.strictObject({
  materialTypeId: z.uuid(),
  supplierId: z.uuid(),
  weight: weightSchema,
  effectiveDate: z.iso.date().optional(),
});
export const productionBody = z.strictObject({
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
export const batchStatus = z.enum([
  'RECEIVED',
  'IN_PROGRESS',
  'CONSUMED',
  'IN_STOCK',
  'DEPLETED',
]);
export const batchQuery = pagination.extend({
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
});
export const batchResponse = z.object({
  id: z.uuid(),
  kind: z.enum(['RAW', 'PRODUCT']),
  number: z.string(),
  name: z.string(),
  quantity: z.string(),
  status: batchStatus,
  effectiveDate: z.iso.date(),
});
