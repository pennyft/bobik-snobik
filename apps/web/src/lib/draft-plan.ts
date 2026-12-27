import {
  kg,
  normalizeWeightInput,
  weightSchema,
  weightInGrams,
} from '@bobik/shared/weight';
import type { Draft, Option, DraftFields } from './drafts';

export type Load = {
  reserved?: string;
  operationId: string;
  id: string;
  batchId: string;
  number: string;
  name: string;
  materialId: string;
  weight: string;
  loadedWeight: string;
  actor: string;
  createdAt: string;
  productId: string | null;
  productName: string | null;
};
export type Balance = { batchId: string; number: string; quantity: string };
export const decimal = (g: bigint) =>
  String(g / 1000n) + '.' + String(g % 1000n).padStart(3, '0');
export const mass = (grams: bigint) => kg(decimal(grams));
function grams(value: string | null) {
  const result = weightSchema.safeParse(normalizeWeightInput(value ?? ''));
  return result.success ? weightInGrams(result.data) : 0n;
}
const units = (s: string | null) =>
  s && /^\d{1,10}$/.test(s) ? BigInt(s) : 0n;
export function savedLoad(f: URLSearchParams): Load | undefined {
  try {
    const l = JSON.parse(f.get('load') ?? 'null') as Load | null;
    if (
      l &&
      l.id === f.get('ovenId') &&
      grams(l.weight) > 0n &&
      Number.isFinite(Date.parse(l.createdAt))
    )
      return l;
  } catch {
    /* старый снимок без данных загрузки */
  }
}
export const local = (id: string) => id.startsWith('local:');
export const sourceId = (id: string) =>
  local(id) ? id.split(':')[1] : undefined;
function lines(f: URLSearchParams) {
  return f.getAll('ovenRow').map((key) => (key === '0' ? '' : '-' + key));
}
export function consumption(mode: string, fields: DraftFields) {
  const f = new URLSearchParams(fields);
  const used = new Map<string, bigint>();
  function add(id: string | null, n: bigint) {
    if (id) used.set(id, (used.get(id) ?? 0n) + n);
  }
  if (mode === 'production')
    for (const suffix of lines(f))
      add(f.get('batch' + suffix), grams(f.get('weight' + suffix)));
  if (mode === 'drying')
    add(
      f.get('ovenId'),
      grams(
        f.get('unload') === 'all'
          ? (savedLoad(f)?.weight ?? null)
          : f.get('inputWeight'),
      ),
    );
  if (mode === 'write-offs') add(f.get('batch'), grams(f.get('weight')));
  if (mode === 'pack-write-offs') add(f.get('sku'), units(f.get('packs')));
  for (const k of f.getAll('shipmentRow')) {
    if (mode === 'packing')
      add(
        f.get('product-' + k),
        units(f.get('grams-' + k)) *
          (units(f.get('packs-' + k)) + units(f.get('bad-' + k))) +
          grams(f.get('waste-' + k)),
      );
    if (mode === 'shipments')
      add(f.get('sku-' + k), units(f.get('packs-' + k)));
  }
  return used;
}
// Completeness is only a navigation hint. The operation still needs review.
export function filledDraft(d: Draft) {
  const f = new URLSearchParams(d.fields);
  const has = (key: string) => Boolean(f.get(key)?.trim());
  switch (d.mode) {
    case 'receipts':
      return (
        has('material') &&
        has('supplier') &&
        has('batchNumber') &&
        grams(f.get('weight')) > 0n
      );
    case 'production': {
      const rows = lines(f);
      return (
        rows.length > 0 &&
        rows.every((k) => has('batch' + k) && grams(f.get('weight' + k)) > 0n)
      );
    }
    case 'drying':
      return (
        has('product') &&
        grams(f.get('output')) > 0n &&
        (consumption(d.mode, d.fields).get(f.get('ovenId') ?? '') ?? 0n) > 0n
      );
    case 'packing':
    case 'shipments': {
      const rows = f.getAll('shipmentRow');
      return (
        (d.mode === 'packing' || has('customer')) &&
        rows.length > 0 &&
        rows.every((k) => has('sku-' + k) && units(f.get('packs-' + k)) > 0n)
      );
    }
    case 'write-offs':
    case 'pack-write-offs':
      return (
        has('reason') &&
        [...consumption(d.mode, d.fields).values()].some((n) => n > 0n)
      );
    default:
      return false;
  }
}
export function parents(d: Draft) {
  return [
    ...new Set(
      [...consumption(d.mode, d.fields).keys()]
        .map(sourceId)
        .filter((id): id is string => !!id),
    ),
  ];
}
export function reserved(drafts: Draft[], except?: string) {
  const amounts = new Map<string, bigint>();
  for (const d of drafts)
    if (d.id !== except)
      for (const [id, n] of consumption(d.mode, d.fields))
        amounts.set(id, (amounts.get(id) ?? 0n) + n);
  return amounts;
}
export type Supply = Option & {
  kind: 'raw' | 'oven' | 'product' | 'packed';
  source: string;
  amount: bigint;
  load?: Load;
  materialId?: string;
  number?: string;
};
export function supplies(d: Draft): Supply[] {
  const f = new URLSearchParams(d.fields);
  const get = (k: string) => f.get(k) ?? '';
  const id = 'local:' + d.id + ':';
  const result: Supply[] = [];
  if (
    d.mode === 'receipts' &&
    get('material') &&
    get('batchNumber').trim() &&
    get('supplier')
  ) {
    result.push({
      kind: 'raw',
      source: get('material'),
      id: id + 'raw',
      materialId: get('material'),
      number: get('batchNumber').trim(),
      title: get('batchNumber').trim() + ' · ' + get('materialLabel'),
      amount: grams(get('weight')),
    });
  }
  if (d.mode === 'production')
    for (const suffix of lines(f)) {
      const batchId = get('batch' + suffix),
        materialId = get('material' + suffix),
        amount = grams(get('weight' + suffix));
      if (!batchId || !materialId || !amount) continue;
      const number =
        get('number' + suffix) ||
        get('batch' + suffix + 'Label').split(' · ')[0] ||
        'Без номера';
      const name = get('material' + suffix + 'Label');
      const load: Load = {
        id: id + 'oven' + suffix,
        operationId: d.id,
        materialId,
        batchId,
        name,
        number,
        actor: 'Черновик загрузки',
        weight: decimal(amount),
        loadedWeight: decimal(amount),
        createdAt: new Date(d.createdAt).toISOString(),
        productId: null,
        productName: null,
      };
      result.push({
        kind: 'oven',
        id: load.id,
        source: batchId,
        title: name + ' · № ' + number,
        amount,
        load,
      });
    }
  if (d.mode === 'drying' && get('product') && get('ovenId')) {
    const amount = grams(get('output'));
    if (amount <= (consumption(d.mode, d.fields).get(get('ovenId')) ?? 0n))
      result.push({
        kind: 'product',
        id: id + 'product:' + get('product'),
        source: get('product'),
        amount,
        title: get('productLabel'),
      });
  }
  if (d.mode === 'packing')
    for (const k of f.getAll('shipmentRow')) {
      const sku = get('sku-' + k);
      if (sku && get('product-' + k))
        result.push({
          kind: 'packed',
          id: id + 'sku-' + k,
          source: sku,
          amount: units(get('packs-' + k)),
          title: get('sku-' + k + 'Label'),
          packGrams: Number(get('grams-' + k)),
          version: get('version-' + k),
        });
    }
  return result.filter((x) => x.amount > 0n);
}
export function available(drafts: Draft[], except?: string) {
  const used = reserved(drafts, except);
  return drafts
    .filter((d) => !d.pending && d.id !== except)
    .flatMap(supplies)
    .flatMap((s) => {
      const amount = s.amount - (used.get(s.id) ?? 0n);
      if (amount <= 0n) return [];
      const quantity = s.kind === 'packed' ? String(amount) : decimal(amount);
      return [
        {
          ...s,
          amount,
          quantity,
          title:
            s.title +
            ' · Черновик · ' +
            (s.kind === 'packed' ? quantity + ' пач.' : kg(quantity)),
          load: s.load
            ? {
                ...s.load,
                weight: quantity,
                ...(s.amount > amount
                  ? { reserved: decimal(s.amount - amount) }
                  : {}),
              }
            : undefined,
        },
      ];
    });
}

// Replace only references to the confirmed source, never a name or a user-entered note.
export function resolveChild(
  child: Draft,
  parent: Draft,
  balances: Balance[],
): Draft {
  const fields = new URLSearchParams(child.fields);
  for (const s of supplies(parent)) {
    if (!consumption(child.mode, child.fields).has(s.id)) continue;
    let id = s.source;
    if (s.kind === 'raw') id = balances[0]?.batchId ?? '';
    if (s.kind === 'oven') {
      const index = balances.findIndex((b) => b.batchId === s.source);
      id = index >= 0 ? (balances[index + 1]?.batchId ?? '') : '';
      // The inventory service returns the raw and oven movements in pairs.
      if (
        !id ||
        index % 2 !== 0 ||
        balances.length !== lines(new URLSearchParams(parent.fields)).length * 2
      )
        throw Error('Не удалось сопоставить загрузку.');
      const load = savedLoad(fields);
      if (load)
        fields.set(
          'load',
          JSON.stringify({
            ...load,
            id,
            batchId: s.source,
            actor: 'Загрузка проведена',
          }),
        );
    }
    if (!id) throw Error('Нет подтверждения источника');
    for (const [key, value] of [...fields]) {
      if (value !== s.id || !/^(ovenId|batch|product|sku)(-|$)/.test(key))
        continue;
      fields.set(key, id);
      if (fields.has(key + 'Label')) fields.set(key + 'Label', s.title);
      if (s.kind === 'packed')
        fields.set(key.replace('sku', 'version'), 'packing:' + s.version);
    }
  }
  const next = { ...child, fields: [...fields], revision: crypto.randomUUID() };
  if (parents(next).includes(parent.id))
    throw Error('Не удалось определить источник');
  return next;
}
