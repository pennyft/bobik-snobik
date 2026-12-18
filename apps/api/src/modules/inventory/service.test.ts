import { expect, it } from 'vitest';
import { businessDay } from './service.js';
import {
  correctionBody,
  productionBody,
  receiptBody,
  shipmentBody,
  writeOffBody,
} from './contracts.js';

const id = 'e13bab07-442a-4702-86f5-e15ec0251a10';
it('validates reasons and merges duplicates and prevents oversized shipment items', () => {
  const item = { skuId: id, packs: 1, version: 'a'.repeat(64) };
  expect(
    shipmentBody.safeParse({ customerId: id, items: [item] }).success,
  ).toBe(true);
  expect(
    shipmentBody.parse({
      customerId: id,
      items: [item, { ...item, skuId: id.toUpperCase() }],
    }).items,
  ).toEqual([{ ...item, packs: 2 }]);
  expect(
    shipmentBody.safeParse({ customerId: id, items: Array(101).fill(item) })
      .success,
  ).toBe(false);
  expect(
    writeOffBody.safeParse({ batchId: id, weight: '0.001', reason: '   ' })
      .success,
  ).toBe(false);
  expect(
    correctionBody.safeParse({ originalOperationId: id, reason: ' '.repeat(6) })
      .success,
  ).toBe(false);
});
it('uses the Minsk business date across the UTC boundary', () => {
  expect(businessDay(new Date('2026-12-31T20:59:59.999Z'))).toBe('2026-12-31');
  expect(businessDay(new Date('2026-12-31T21:00:00.000Z'))).toBe('2027-01-01');
});

it('restricts production to one source and output and rejects excess precision', () => {
  const inputs = [{ batchId: id, weight: '0.001' }];
  const outputs = [{ productTypeId: id, weight: '500.125' }];
  expect(productionBody.safeParse({ inputs, outputs }).success).toBe(true);
  expect(
    productionBody.safeParse({ inputs: [...inputs, ...inputs], outputs })
      .success,
  ).toBe(false);
  expect(
    receiptBody.safeParse({
      materialTypeId: id,
      supplierId: id,
      weight: '0.0001',
    }).success,
  ).toBe(false);
  expect(
    receiptBody.safeParse({
      materialTypeId: id,
      supplierId: id,
      weight: '999999999999.999',
    }).success,
  ).toBe(true);
});
