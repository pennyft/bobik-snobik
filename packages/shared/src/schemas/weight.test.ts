import { expect, it } from 'vitest';
import { weightSchema, normalizeWeightInput } from './weight.js';
it('accepts exact positive decimal strings', () => { for (const value of ['0.001','1','999999999999.999']) expect(weightSchema.safeParse(value).success).toBe(true); });
it('rejects invalid weights without rounding', () => { for (const value of ['0','0.000','-1','1.0001','1e3','1000000000000','1,2','NaN',1]) expect(weightSchema.safeParse(value).success).toBe(false); });
it('normalizes decimal comma only at input boundary', () => { expect(normalizeWeightInput(' 1,250 ')).toBe('1.250'); });
