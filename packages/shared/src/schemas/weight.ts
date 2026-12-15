import { z } from 'zod';
// NUMERIC(15,3): at most 12 integer digits and 3 fractional digits.
export const weightSchema = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,3})?$/)
  .refine((value) => /[1-9]/.test(value), 'Вес должен быть больше нуля');
export function normalizeWeightInput(value: string): string {
  return value.trim().replace(',', '.');
}

// Convert a weight already accepted by weightSchema without rounding.
export function weightInGrams(value: string): bigint {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole!) * 1000n + BigInt(fraction.padEnd(3, '0'));
}

// Inputs are validated whole counts and a normalized decimal kg string.
export function packingGrams(
  packGrams: number,
  packs: number,
  badPacks: number,
  wasteKg: string,
) {
  const unit = BigInt(packGrams);
  const good = BigInt(packs) * unit;
  const loss = BigInt(badPacks) * unit + weightInGrams(wasteKg);
  return { good, loss, used: good + loss };
}

export function productionWeightError(consumed: string, produced: string) {
  if (weightInGrams(produced) > weightInGrams(consumed))
    return 'Вес готовой продукции не может превышать вес израсходованного сырья';
}

export const kg = (value: string) => {
  const [whole, digits] = value.split('.');
  const fraction = digits?.replace(/0+$/, '') || undefined;
  return `${whole?.replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f')}${fraction === undefined ? '' : `,${fraction}`} кг`;
};
