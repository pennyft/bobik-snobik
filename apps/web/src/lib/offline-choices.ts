import { api, type Page, type Entry } from './api';
import { type Load } from './draft-plan';
import { replaceChoiceGroups, saveChoices, type Option } from './drafts';
import { kg } from '@bobik/shared/weight';

type Item = Entry & {
  brand?: string;
  article: string;
  packGrams: number;
  version: string;
  productTypeId: string;
  packs: string;
};
type Raw = Entry & { number: string; quantity: string; materialId: string };
const sku = (x: Item) => ({
  id: x.id,
  title: [
    x.article,
    x.name,
    x.brand,
    x.active === false ? 'в архиве' : '',
    x.packGrams + ' г',
  ]
    .filter(Boolean)
    .join(' · '),
  version: x.version,
  packGrams: x.packGrams,
  quantity: x.packs,
});
export const loadTitle = (row: Load) =>
  '№ ' +
  row.number +
  ' · ' +
  kg(row.weight) +
  ' · ' +
  new Date(row.createdAt).toLocaleString('ru-RU', {
    timeZone: 'Europe/Minsk',
    dateStyle: 'short',
    timeStyle: 'medium',
  });
export const rawPath = (id: string) =>
  '/batches?kind=RAW&available=true&materialId=' + id;
export const ovenPath = (id: string) =>
  '/oven-loads?materialId=' + id + '&sort=asc';

// Save only fields used by form pickers. Never put API responses in the service worker.
export async function refreshChoices(
  user: string,
  production: boolean,
  shipping: boolean,
  signal: AbortSignal,
  stockOnly = false,
) {
  async function fetchRows<T>(path: string) {
    const rows: T[] = [];
    for (let page = 1; !signal.aborted; page++) {
      const p = await api<Page<T>>(
        path + (path.includes('?') ? '&' : '?') + 'pageSize=100&page=' + page,
        'GET',
        undefined,
        undefined,
        user,
      );
      rows.push(...p.items);
      if (!p.items.length || rows.length >= p.total) break;
    }
    return rows;
  }
  const put = (path: string, options: Option[]) =>
    signal.aborted ? undefined : saveChoices(user, path, options, true);
  const groups = async <T>(
    prefix: string,
    rows: T[],
    key: (x: T) => string,
    option: (x: T) => Option,
  ) => {
    const map = new Map<string, Option[]>();
    for (const x of rows) {
      const path = key(x);
      const set = map.get(path) ?? [];
      set.push(option(x));
      map.set(path, set);
    }
    if (!signal.aborted) await replaceChoiceGroups(user, prefix, map);
  };
  if (production) {
    const loads = await fetchRows<Load>('/oven-loads');
    await put('/oven-loads/materials', [
      ...new Map(
        loads.map((l) => [l.materialId, { id: l.materialId, title: l.name }]),
      ).values(),
    ]);
    await groups(
      '/oven-loads?materialId=',
      loads,
      (x) => ovenPath(x.materialId),
      (x) => ({
        id: x.id,
        title: loadTitle(x),
        load: { ...x, actor: 'Сохранённая загрузка' },
      }),
    );
    const raw = await fetchRows<Raw>('/batches?kind=RAW&available=true');
    await groups(
      rawPath(''),
      raw,
      (x) => rawPath(x.materialId),
      (x) => ({
        id: x.id,
        number: x.number,
        quantity: x.quantity,
        title: x.number + ' · ' + x.name + ' · остаток ' + kg(x.quantity),
      }),
    );
  }
  const paths = [
    ...(production ? ['material-types', 'suppliers', 'product-types'] : []),
    ...(shipping ? ['customers'] : []),
  ];
  for (const name of stockOnly ? [] : paths) {
    const path = '/directories/' + name;
    const rows = await fetchRows<Entry>(path);
    await put(
      name === 'product-types' ? path + '?pageSize=100' : path,
      rows.filter((x) => x.active).map((x) => ({ id: x.id, title: x.name })),
    );
  }
  const products = await fetchRows<Raw>('/batches?kind=PRODUCT&available=true');
  await put(
    '/batches?kind=PRODUCT&available=true',
    products.map((x) => ({ id: x.id, title: x.name, quantity: x.quantity })),
  );
  await put(
    '/batches?available=true&kind=PRODUCT',
    products.map((x) => ({
      id: x.id,
      title: x.name + ' · остаток ' + kg(x.quantity),
      quantity: x.quantity,
    })),
  );
  await put('/packed-stock', (await fetchRows<Item>('/packed-stock')).map(sku));
  if (production && !stockOnly)
    await groups(
      '/skus?productTypeId=',
      await fetchRows<Item>('/skus'),
      (x) => '/skus?productTypeId=' + x.productTypeId,
      sku,
    );
}
