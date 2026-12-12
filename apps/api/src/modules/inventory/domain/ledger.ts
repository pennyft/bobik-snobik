/** Exact integer grams for pure validation only; persistence uses Prisma.Decimal kg. */
export const MAX_GRAMS = 999999999999999n;
export function parseWeight(value: string): bigint {
  if (!/^(?:0|[1-9]\d{0,11})(?:\.\d{1,3})?$/.test(value)) throw new Error('INVALID_WEIGHT');
  const [whole, fraction = ''] = value.split('.');
  const grams = BigInt(whole!) * 1000n + BigInt(fraction.padEnd(3, '0'));
  if (grams <= 0n) throw new Error('INVALID_WEIGHT');
  return grams;
}
export function formatGrams(value: bigint): string {
  const absolute = value < 0n ? -value : value;
  return `${value < 0n ? '-' : ''}${absolute / 1000n}.${(absolute % 1000n).toString().padStart(3, '0')}`;
}
export interface Movement { operationId: string; effectiveDate: string; createdAt: string; id: string; delta: bigint }
/** Input must contain the complete history for one locked batch, including proposed movements. */
export function validateHistory(batchDate: string, movements: readonly Movement[]): bigint {
  const groups = new Map<string, Movement>();
  for (const m of movements) {
    if (m.effectiveDate < batchDate || m.delta === 0n) throw new Error('INVALID_MOVEMENT');
    const old = groups.get(m.operationId);
    if (old && (old.effectiveDate !== m.effectiveDate || old.createdAt !== m.createdAt)) throw new Error('INCONSISTENT_OPERATION');
    groups.set(m.operationId, old ? {...old, id: old.id < m.id ? old.id : m.id, delta: old.delta + m.delta} : {...m});
  }
  const cmp = (a: string,b: string) => a < b ? -1 : a > b ? 1 : 0;
  const sorted = [...groups.values()].sort((a,b) => cmp(a.effectiveDate,b.effectiveDate) || cmp(a.createdAt,b.createdAt) || cmp(a.id,b.id));
  let balance = 0n;
  for (const m of sorted) {
    balance += m.delta;
    if (balance < 0n) throw new Error('INSUFFICIENT_HISTORICAL_STOCK');
    if (balance > MAX_GRAMS) throw new Error('BALANCE_OVERFLOW');
  }
  return balance;
}
