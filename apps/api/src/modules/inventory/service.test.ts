import { expect, it } from 'vitest';
import { businessDay } from './service.js';
import { productionBody, receiptBody } from './contracts.js';

const id = 'e13bab07-442a-4702-86f5-e15ec0251a10';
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
