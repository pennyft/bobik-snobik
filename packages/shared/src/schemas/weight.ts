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

// A plan never turns an unpacked remainder into a stock movement.
export function wholePacks(availableGrams: bigint, packGrams: number) {
  const available = availableGrams > 0n ? availableGrams : 0n;
  const unit = BigInt(packGrams);
  const count = unit > 0n ? available / unit : 0n;
  const packs = count > 2147483647n ? 2147483647n : count;
  return { packs, remainder: available - packs * unit };
}

export function productionWeightError(consumed: string, produced: string) {
  if (weightInGrams(produced) > weightInGrams(consumed))
    return 'Вес готовой продукции не может превышать вес израсходованного сырья';
}

export const dryingLabels = {
  coefficient: 'Коэффициент усушки',
  percent: 'Потеря при сушке, %',
};

// Round once, after summing all contributing weights in whole grams.
export function dryingRates(input: bigint, output: bigint) {
  if (output <= 0n || output > input) return;
  function ratio(n: bigint, d: bigint) {
    const scaled = (n * 100n + d / 2n) / d;
    return String(scaled / 100n) + '.' + String(scaled % 100n).padStart(2, '0');
  }
  return {
    coefficient: ratio(input, output),
    percent: ratio((input - output) * 100n, input),
  };
}

export function showDrying(label: string, value: string) {
  if (value === '—') return value;
  if (label === dryingLabels.coefficient) return value.replace('.', ',') + '×';
  if (label === dryingLabels.percent)
    return (
      value
        .replace(/\.00$/, '')
        .replace(/(\.\d)0$/, '$1')
        .replace('.', ',') + '%'
    );
  return value;
}

export function dryingSummary(input?: string, output?: string) {
  const rates =
    input && output && dryingRates(weightInGrams(input), weightInGrams(output));
  return rates
    ? 'Коэффициент ' +
        showDrying(dryingLabels.coefficient, rates.coefficient) +
        ' · Потеря ' +
        showDrying(dryingLabels.percent, rates.percent)
    : 'Коэффициент и процент потерь —';
}

export const kg = (value: string) => {
  const [whole, digits] = value.split('.');
  const fraction = digits?.replace(/0+$/, '') || undefined;
  return `${whole?.replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f')}${fraction === undefined ? '' : `,${fraction}`} кг`;
};
