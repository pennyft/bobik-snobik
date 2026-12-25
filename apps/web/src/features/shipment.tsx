import { useId, useContext, useEffect, useState, useRef } from 'react';
import {
  kg,
  weightInGrams,
  normalizeWeightInput,
  packingGrams,
} from '@bobik/shared/weight';
import { api, type Entry } from '../lib/api';
import { local } from '../lib/draft-plan';
import { DraftAccess, DraftInput } from '../lib/drafts';
import { Picker, directoryTitle, type Batch } from './inventory';
import { field, message, RequiredField } from './access/forms';
import { useList } from './access/admin';

type Sku = {
  packs?: string;
  active?: boolean;
  brand?: string;
  id: string;
  name: string;
  article: string;
  packGrams: number;
  version: string;
};
type Line = {
  id: number;
  product: string;
  name: string;
  quantity: string;
  sku: string;
  version: string;
  grams: number;
  packs: string;
  bad: string;
  waste: string;
  changed?: boolean;
};
type Check = {
  customer: string;
  balances: { number: string; packs: string; quantity: string }[];
  items: {
    skuId: string;
    skuName: string;
    article: string;
    productSnapshot: string;
    packGrams: number;
    batchId: string;
    weight: string;
    packs: number;
  }[];
};
const skuPath = (id: string) =>
  '/skus?productTypeId=' + (local(id) ? id.split(':').at(-1) : id);
const products = '/batches?kind=PRODUCT&available=true';
export const mass = (grams: bigint) =>
  kg(
    (grams / 1000n).toString() +
      '.' +
      (grams % 1000n).toString().padStart(3, '0'),
  );
const amount = (grams: number, packs: string) =>
  grams > 0 &&
  Number.isInteger(Number(packs)) &&
  Number(packs) > 0 &&
  Number(packs) <= 2147483647
    ? BigInt(grams) * BigInt(Number(packs))
    : 0n;
function createRow(id: number, values = new URLSearchParams()): Line {
  const get = (key: string) => values.get(key + '-' + id) ?? '';
  return {
    id,
    product: get('product'),
    name: values.get('product-' + id + 'Label') ?? '',
    quantity: get('quantity'),
    sku: get('sku'),
    version: get('version'),
    grams: Number(get('grams')),
    packs: get('packs'),
    bad: get('bad'),
    waste: get('waste'),
  };
}
const normalizedWaste = (s: string) => normalizeWeightInput(s.trim() || '0');
const validKg = (s: string) => /^(?:0|[1-9]\d{0,11})(?:\.\d{1,3})?$/.test(s);

export function ProductLines({
  correction = false,
  packing = false,
}: {
  packing?: boolean;
  correction?: boolean;
}) {
  const group = useId();
  const fields = useContext(DraftInput);
  const saved = new URLSearchParams(fields);
  const online = useContext(DraftAccess)?.online ?? true;

  const [rows, setRows] = useState(() => {
    const ids = saved.getAll('shipmentRow');
    return ids.length
      ? ids.map((id) => createRow(Number(id), saved))
      : [createRow(0)];
  });
  const [next, setNext] = useState(
    () => Math.max(...rows.map((r) => r.id)) + 1,
  );
  const credit = new Map<string, bigint>();
  if (packing && correction)
    for (const id of saved.getAll('shipmentRow')) {
      const line = createRow(Number(id), saved);
      credit.set(
        line.product,
        (credit.get(line.product) ?? 0n) + amount(line.grams, line.packs),
      );
    }
  const first = useList<Batch>(products, online && packing);
  const common = rows[0]?.product ?? '';
  const catalog = useList<Sku>(
    packing ? skuPath(common) : '/packed-stock',
    online && (!packing || !!common),
  );
  const [notice, setNotice] = useState('');
  const [stocks, setStocks] = useState<Record<string, string>>({});
  const draftRows = useRef(rows);
  useEffect(() => {
    draftRows.current = rows;
  }, [rows]);
  useEffect(() => {
    if (!online) return;
    const selected = draftRows.current.filter(
      (r) =>
        r.sku &&
        !local(r.sku) &&
        !local(r.product) &&
        !r.version.startsWith('packing:'),
    );
    if (!selected.length) return;
    let active = true;
    const ids = [...new Set(selected.map((r) => r.sku))].join(',');
    void api<{ items: Sku[]; balances?: { id: string; quantity: string }[] }>(
      (packing ? '/skus' : '/packed-stock') +
        '?pageSize=100&skuIds=' +
        encodeURIComponent(ids),
    )
      .then((result) => {
        if (!active) return;
        setStocks(
          Object.fromEntries(
            packing
              ? (result.balances ?? []).map((b) => [b.id, b.quantity])
              : selected.map((r) => [
                  r.sku,
                  result.items.find((x) => x.id === r.sku)?.packs ?? '0',
                ]),
          ),
        );
        if (
          selected.some(
            (r) =>
              !result.items.some(
                (s) => s.id === r.sku && s.version === r.version,
              ) &&
              !(
                correction &&
                !packing &&
                !result.items.some((s) => s.id === r.sku)
              ),
          )
        )
          setNotice(
            'Товар или фасовка изменились. Выберите товар заново и проверьте вес.',
          );
      })
      .catch((e) => {
        if (active) setNotice(message(e));
      });
    return () => {
      active = false;
    };
  }, [online, packing, correction]);
  const totals = new Map<string, bigint>();
  let total = 0n,
    packs = 0n,
    loss = 0n;
  for (const row of rows) {
    packs += amount(1, row.packs);
    const waste = normalizedWaste(row.waste);
    const rejected = packing
      ? amount(row.grams, row.bad) +
        (validKg(waste) ? weightInGrams(waste) : 0n)
      : 0n;
    const grams = amount(row.grams, row.packs) + rejected;
    loss += rejected;
    total += grams;
    if (row.product)
      totals.set(row.product, (totals.get(row.product) ?? 0n) + grams);
  }
  function update(id: number, patch: Partial<Line>) {
    if (patch.sku !== undefined) setNotice('');
    setRows((current) =>
      current.map((r) => (r.id === id ? { ...r, ...patch } : r)),
    );
  }
  return (
    <>
      {!packing && (
        <>
          <input type="hidden" name="shipmentV12" value="1" />
          <Picker<Entry>
            path="/directories/customers"
            label="Покупатель"
            name="customer"
            title={directoryTitle}
            eligible={(x) => x.active}
          />
        </>
      )}
      {notice && <p role="alert">{notice}</p>}
      {rows.map((row, index) => {
        const { id, product } = row;
        const quantity = stocks[packing ? product : row.sku] ?? row.quantity;
        return (
          <fieldset
            className="form-fields stock-line"
            key={id}
            aria-labelledby={group + id}
          >
            <div className="line-heading">
              <h3 id={group + id}>Позиция {index + 1}</h3>
              {rows.length > 1 && (
                <button
                  type="button"
                  data-draft-row
                  className="cancel-action"
                  aria-label={'Убрать строку ' + (index + 1)}
                  onClick={() => setRows(rows.filter((r) => r.id !== id))}
                >
                  Убрать
                </button>
              )}
            </div>
            <input type="hidden" name="shipmentRow" value={id} />
            <input type="hidden" name={'grams-' + id} value={row.grams} />
            <input type="hidden" name={'version-' + id} value={row.version} />
            <input type="hidden" name={'quantity-' + id} value={quantity} />
            {packing && (
              <Picker
                path={products}
                shared={first}
                label="Сушёная продукция"
                position={index + 1}
                name={'product-' + id}
                title={(b) => b.name}
                metadata={(b) => ({ quantity: b.quantity })}
                onPick={(product, option) =>
                  update(id, {
                    product,
                    name: option?.title ?? '',
                    quantity: option?.quantity ?? '',
                    sku: '',
                    version: '',
                    grams: 0,
                    changed: true,
                  })
                }
              />
            )}
            {(!packing || product) && (
              <>
                {packing && (
                  <small>
                    {correction ? 'Сейчас на складе' : 'Доступно'}:{' '}
                    {quantity ? kg(quantity) : 'проверяем…'}
                  </small>
                )}
                <DraftInput.Provider value={row.changed ? [] : fields}>
                  <Picker<Sku>
                    key={product}
                    path={packing ? skuPath(product) : '/packed-stock'}
                    shared={
                      !packing || product === common ? catalog : undefined
                    }
                    label="Товар"
                    position={index + 1}
                    name={'sku-' + id}
                    title={(s) =>
                      s.article +
                      ' · ' +
                      s.name +
                      (s.brand ? ' · ' + s.brand : '') +
                      (s.active === false ? ' · в архиве' : '') +
                      ' · ' +
                      s.packGrams +
                      ' г'
                    }
                    metadata={(s) => ({
                      version: s.version,
                      quantity: s.packs,
                      packGrams: s.packGrams,
                    })}
                    onPick={(sku, option) =>
                      update(id, {
                        sku,
                        ...(packing
                          ? {}
                          : { quantity: option?.quantity ?? '' }),
                        version: option?.version ?? '',
                        grams: option?.packGrams ?? 0,
                      })
                    }
                  />
                </DraftInput.Provider>
                {!packing && row.sku && (
                  <small>
                    {online ? 'В наличии' : 'На момент выбора'}:{' '}
                    {quantity || '0'} пач.
                    {quantity !== row.quantity ? ' · остаток изменился' : ''}
                  </small>
                )}
                <RequiredField
                  label={
                    <>
                      {packing ? 'Годных пачек' : 'Количество пачек'}
                      <span className="sr-only"> {index + 1}</span>
                    </>
                  }
                >
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    step={1}
                    max={2147483647}
                    name={'packs-' + id}
                    required
                    value={row.packs}
                    onChange={(e) => update(id, { packs: e.target.value })}
                  />
                </RequiredField>
                {row.grams > 0 && (
                  <div className="line-weight">
                    {row.packs ? (
                      <>
                        {row.grams} г × {row.packs} пач. ={' '}
                        <strong>{mass(amount(row.grams, row.packs))}</strong>
                      </>
                    ) : (
                      <>Вес пачки · {row.grams} г</>
                    )}
                  </div>
                )}
                {packing && (
                  <details
                    className="loss-panel"
                    open={!!(row.bad || row.waste) || undefined}
                  >
                    <summary>
                      Брак при фасовке
                      <span className="sr-only"> {index + 1}</span>
                      {row.bad || row.waste
                        ? ' · ' +
                          (row.bad || 0) +
                          ' пач. и ' +
                          (row.waste || 0) +
                          ' кг'
                        : ''}
                    </summary>
                    <div className="pack-loss">
                      <label>
                        Брак пачек<span className="sr-only"> {index + 1}</span>
                        <input
                          type="number"
                          min={0}
                          max={2147483647}
                          step={1}
                          inputMode="numeric"
                          placeholder="0"
                          name={'bad-' + id}
                          value={row.bad}
                          onChange={(e) => update(id, { bad: e.target.value })}
                        />
                      </label>
                      <label>
                        Брак без упаковки, кг
                        <span className="sr-only"> {index + 1}</span>
                        <input
                          inputMode="decimal"
                          placeholder="0"
                          name={'waste-' + id}
                          value={row.waste}
                          onChange={(e) =>
                            update(id, { waste: e.target.value })
                          }
                        />
                      </label>
                    </div>
                  </details>
                )}
              </>
            )}
          </fieldset>
        );
      })}
      <button
        type="button"
        data-draft-row
        className="secondary"
        disabled={rows.length >= 100}
        onClick={() => {
          setRows([...rows, createRow(next)]);
          setNext(next + 1);
        }}
      >
        Добавить товар
      </button>
      {packing && loss > 0n && (
        <RequiredField label="Причина брака">
          <textarea
            name="reason"
            required
            rows={2}
            maxLength={500}
            defaultValue={saved.get('reason') ?? ''}
          />
        </RequiredField>
      )}
      <section className="line-totals" aria-live="polite">
        <h2>
          {packing ? 'Общий расход' : 'Итого'}{' '}
          <span className="measure">{mass(total)}</span> ·{' '}
          <span className="measure">
            {packs.toLocaleString('ru-RU')} {packing ? 'годных пач.' : 'пач.'}
          </span>
        </h2>
        {packing && (
          <p>
            Годная продукция{' '}
            <span className="measure">{mass(total - loss)}</span> · Брак{' '}
            <span className="measure">{mass(loss)}</span>
          </p>
        )}
        {packing &&
          [...totals].map(([id, used]) => {
            const row = rows.find((r) => r.product === id)!;
            const quantity = stocks[id] ?? row.quantity;
            const left =
              weightInGrams(quantity || '0') + (credit.get(id) ?? 0n) - used;
            return (
              <p key={id} className={left < 0 ? 'error' : ''}>
                {row.name} · расход{' '}
                <span className="measure">{mass(used)}</span> ·{' '}
                {left < 0 ? 'не хватает ' : 'останется '}
                <span className="measure">{mass(left < 0 ? -left : left)}</span>
                {row.quantity && quantity !== row.quantity
                  ? ' · остаток изменился'
                  : ''}
              </p>
            );
          })}
      </section>
    </>
  );
}

function selectedItems(values: FormData) {
  const ids = values.getAll('shipmentRow').map(String);
  const items = ids.map((id) => ({
    skuId: field(values, 'sku-' + id),
    packs: Number(field(values, 'packs-' + id)),
    version: field(values, 'version-' + id),
  }));
  if (
    !items.length ||
    items.some((x) => !x.version || !Number.isInteger(x.packs) || x.packs <= 0)
  )
    throw Error(
      'Выберите товары и укажите целое положительное количество пачек',
    );
  if (
    !values.has('shipmentV12') &&
    new Set(items.map((x) => x.skuId)).size !== items.length
  )
    throw Error('Выберите разные товары');
  return { ids, items };
}

type Forecast = {
  balances: { number: string; quantity: string; packs?: string }[];
};
export async function packPreview(
  mode: 'packing' | 'pack-write-offs',
  body: object,
) {
  const result = await api<Forecast>('/' + mode + '/preview', 'POST', body);
  return result.balances
    .map(
      (b) =>
        b.number +
        ' · ' +
        (b.packs !== undefined ? b.packs + ' пач. · ' : '') +
        kg(b.quantity),
    )
    .join('\n');
}

export function packingData(values: FormData) {
  const { ids, items } = selectedItems(values);
  let good = 0n,
    loss = 0n;
  const details: string[] = [];
  const rows = items.map((item, index) => {
    const id = ids[index]!;
    const badPacks = Number(field(values, 'bad-' + id) || 0);
    const wasteKg = normalizedWaste(field(values, 'waste-' + id));
    if (
      !Number.isInteger(badPacks) ||
      badPacks < 0 ||
      badPacks > 2147483647 ||
      !validKg(wasteKg)
    )
      throw Error(
        'Проверьте брак в строке ' +
          (index + 1) +
          '. Укажите целое количество пачек и вес с точностью до грамма.',
      );
    const grams = Number(field(values, 'grams-' + id));
    const result = packingGrams(grams, item.packs, badPacks, wasteKg);
    good += result.good;
    loss += result.loss;
    details.push(
      field(values, 'sku-' + id + 'Label') +
        ' · ' +
        item.packs +
        ' годных · ' +
        mass(result.good) +
        (badPacks ? ' · брак ' + badPacks + ' пач.' : '') +
        (weightInGrams(wasteKg) ? ' · без упаковки ' + kg(wasteKg) : ''),
    );
    return {
      ...item,
      productTypeId: field(values, 'product-' + id),
      badPacks,
      wasteKg,
    };
  });
  const reason = field(values, 'reason').trim() || undefined;
  if (loss && !reason) throw Error('Укажите причину брака.');
  const body = { items: rows, reason };

  return {
    body,
    summary: [
      ...details,
      'Годная продукция: ' + mass(good),
      'Брак: ' + mass(loss) + (reason ? ' · ' + reason : ''),
      'Общий расход: ' + mass(good + loss),
    ].join('\n'),
  };
}

export async function checkPacking(values: FormData) {
  const result = packingData(values);
  const forecast = await packPreview('packing', result.body);
  return {
    ...result,
    summary: result.summary + '\n\nОстатки после подтверждения\n' + forecast,
  };
}
export async function checkShipment(values: FormData) {
  const { items } = selectedItems(values);
  const body = { customerId: field(values, 'customer'), items };
  const check = await api<Check>('/shipments/check', 'POST', body);
  let total = 0n;
  const details = check.items.map((x) => {
    const grams = BigInt(x.packs) * BigInt(x.packGrams);
    total += grams;
    return (
      x.article +
      ' · ' +
      x.skuName +
      ' · ' +
      x.packGrams +
      ' г × ' +
      x.packs +
      ' пач. = ' +
      mass(grams)
    );
  });
  return {
    body,
    productNames: Object.fromEntries(
      check.items.map((line) => [line.article, line.skuName]),
    ),
    summary: [
      check.customer,
      ...details,
      'Итого ' + mass(total),
      '',
      'Остатки после отгрузки',
      ...check.balances.map(
        (b) => b.number + ' · ' + b.packs + ' пач. · ' + kg(b.quantity),
      ),
    ].join('\n'),
  };
}
