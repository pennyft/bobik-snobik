import { expect, it } from 'vitest';
import {
  weightSchema,
  normalizeWeightInput,
  kg,
  packingGrams,
} from './weight.js';
it('считает обе потери один раз, до грамма', () => {
  expect(packingGrams(100, 200, 5, '2.001')).toEqual({
    good: 20000n,
    loss: 2501n,
    used: 22501n,
  });
  expect(
    packingGrams(500, 100, 0, '0').used + packingGrams(100, 200, 0, '2').used,
  ).toBe(72000n);
});
it('вычисляет расход без потери точности до проверки предела хранения', () => {
  expect(packingGrams(2147483647, 2147483647, 0, '0.001').used).toBe(
    4611686014132420610n,
  );
});
it('accepts exact positive decimal strings', () => {
  for (const value of ['0.001', '1', '999999999999.999'])
    expect(weightSchema.safeParse(value).success).toBe(true);
});
it('rejects invalid weights without rounding', () => {
  for (const value of [
    '0',
    '0.000',
    '-1',
    '1.0001',
    '1e3',
    '1000000000000',
    '1,2',
    'NaN',
    1,
  ])
    expect(weightSchema.safeParse(value).success).toBe(false);
});
it('normalizes decimal comma only at input boundary', () => {
  expect(normalizeWeightInput(' 1,250 ')).toBe('1.250');
});

it('formats exact kilograms without insignificant zeros', () => {
  expect(
    ['1500.000', '68.750', '54.475', '100.000', '0.125', '-0.001'].map(kg),
  ).toEqual([
    '1\u202f500 кг',
    '68,75 кг',
    '54,475 кг',
    '100 кг',
    '0,125 кг',
    '-0,001 кг',
  ]);
});
