import { expect, it } from 'vitest';
import {
  weightSchema,
  normalizeWeightInput,
  kg,
  packingGrams,
  wholePacks,
  dryingRates,
  dryingSummary,
} from './weight.js';
it('планирует только целые годные пачки с учётом других позиций и брака', () => {
  expect(wholePacks(28000n, 500)).toEqual({ packs: 56n, remainder: 0n });
  expect(wholePacks(20300n, 500)).toEqual({ packs: 40n, remainder: 300n });
  const other = packingGrams(100, 20, 1, '0.001');
  expect(wholePacks(28000n - other.used, 500)).toEqual({
    packs: 51n,
    remainder: 399n,
  });
  expect(wholePacks(499n, 500)).toEqual({ packs: 0n, remainder: 499n });
  expect(wholePacks(-1n, 500).packs).toBe(0n);
  expect(wholePacks(999999999999999n, 1).packs).toBe(2147483647n);
});
it('вычисляет усушку с точностью до грамма и округляет только отношение сумм', () => {
  expect(dryingSummary('200.000', '50')).toBe('Коэффициент 4,00× · Потеря 75%');
  expect(dryingSummary('0.001', '0.001')).toBe('Коэффициент 1,00× · Потеря 0%');
  expect(
    dryingRates(100000n + 150000n + 50000n, 25000n + 40000n + 13000n),
  ).toEqual({ coefficient: '3.85', percent: '74.00' });
  expect(dryingRates(201n, 200n)).toEqual({
    coefficient: '1.01',
    percent: '0.50',
  });
  expect(dryingRates(1n, 0n)).toBeUndefined();
  expect(dryingRates(0n, 0n)).toBeUndefined();
  expect(dryingRates(1n, 2n)).toBeUndefined();
});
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
