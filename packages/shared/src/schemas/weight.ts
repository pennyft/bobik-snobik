import { z } from 'zod';
// NUMERIC(15,3): at most 12 integer digits and 3 fractional digits.
export const weightSchema = z.string().regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,3})?$/).refine(value => /[1-9]/.test(value), 'Вес должен быть больше нуля');
export function normalizeWeightInput(value: string): string { return value.trim().replace(',', '.'); }
