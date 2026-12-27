import type { ReviewLine } from '../lib/drafts';
import { useId, useContext, useEffect, useState, useRef } from 'react';
import {
  kg,
  weightInGrams,
  normalizeWeightInput,
  packingGrams,
  wholePacks,
  weightSchema,
} from '@bobik/shared/weight';
import { api, type Entry } from '../lib/api';
import { mass, decimal, local } from '../lib/draft-plan';
import { DraftAccess, DraftInput } from '../lib/drafts';
import { Picker, Plan, directoryTitle, type Batch } from './inventory';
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
  plan?: string;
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
    plan: get('packMode') === 'kg' ? get('plan') : undefined,
    bad: get('bad'),
    waste: get('waste'),
  };
}
const normalizedWaste = (s: string) => normalizeWeightInput(s.trim() || '0');
const validKg = (s: string) => /^(?:0|[1-9]\d{0,11})(?:\.\d{1,3})?$/.test(s);

function plannedMass(input: string, grams: number) {
  const value = weightSchema.safeParse(normalizeWeightInput(input));
  return value.success
    ? wholePacks(weightInGrams(value.data), grams)
    : undefined;
}

function rejectedGrams(row: Line) {
  const waste = normalizedWaste(row.waste);
  return (
    amount(row.grams, row.bad) + (validKg(waste) ? weightInGrams(waste) : 0n)
  );
}

export function ProductLines({
  correction = false,
  packing = false,
  original,
}: {
  packing?: boolean;
  correction?: boolean;
  original?: FormData;
}) {
  const group = useId();
  const fields = useContext(DraftInput);
  const plan = useContext(Plan);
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
  if (packing && correction && original) {
    // A restored draft may differ from the immutable document being reversed.
    const before = new URLSearchParams();
    original.forEach((value, key) => before.append(key, String(value)));
    for (const id of before.getAll('shipmentRow')) {
      const line = createRow(Number(id), before);
      credit.set(
        line.product,
        (credit.get(line.product) ?? 0n) +
          amount(line.grams, line.packs) +
          rejectedGrams(line),
      );
    }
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
    const rejected = packing ? rejectedGrams(row) : 0n;
    const grams = amount(row.grams, row.packs) + rejected;
    loss += rejected;
    total += grams;
    if (row.product)
      totals.set(row.product, (totals.get(row.product) ?? 0n) + grams);
  }
  function stock(row: Line) {
    if (!packing) return stocks[row.sku] ?? row.quantity;
    if (local(row.product))
      return (
        plan.options.find((item) => item.id === row.product)?.quantity ?? '0'
      );
    return stocks[row.product] ?? row.quantity;
  }
  function left(row: Line) {
    // Local supplies are already net of other drafts in draftPlan.
    const held = local(row.product) ? 0n : (plan.used.get(row.product) ?? 0n);
    return (
      weightInGrams(stock(row) || '0') +
      (credit.get(row.product) ?? 0n) -
      held -
      (totals.get(row.product) ?? 0n)
    );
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
        const quantity = stock(row);
        const calculator = packing && row.grams > 0;
        const byWeight = calculator && row.plan !== undefined;
        const planned = byWeight
          ? plannedMass(row.plan!, row.grams)
          : undefined;
        const good = amount(row.grams, row.packs);
        const maximum = calculator
          ? wholePacks(left(row) + good, row.grams).packs
          : 0n;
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
                onPick={(product, option) => {
                  if (product === row.product) return;
                  update(id, {
                    product,
                    name: option?.title ?? '',
                    quantity: option?.quantity ?? '',
                    sku: '',
                    version: '',
                    grams: 0,
                    packs: '',
                    bad: '',
                    waste: '',
                    plan: undefined,
                    changed: true,
                  });
                }}
              />
            )}
            {(!packing || product) && (
              <>
                {packing && (
                  <small>
                    {local(product)
                      ? 'По черновику'
                      : correction
                        ? 'Сейчас на складе'
                        : online
                          ? 'На складе'
                          : 'Последний остаток'}
                    : {quantity ? kg(quantity) : 'проверяем…'}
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
                      skuName: s.name,
                      article: s.article,
                      brand: s.brand,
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
                        ...(row.plan !== undefined
                          ? {
                              packs:
                                plannedMass(
                                  row.plan,
                                  option?.packGrams ?? 0,
                                )?.packs.toString() ?? '',
                            }
                          : {}),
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
                {calculator && (
                  <div
                    className="unload-mode pack-mode"
                    role="radiogroup"
                    aria-label={'Расчёт фасовки ' + (index + 1)}
                  >
                    <label>
                      <input
                        type="radio"
                        name={'packMode-' + id}
                        value="packs"
                        checked={!byWeight}
                        onChange={() => update(id, { plan: undefined })}
                      />
                      По пачкам
                    </label>
                    <label>
                      <input
                        type="radio"
                        name={'packMode-' + id}
                        value="kg"
                        checked={byWeight}
                        onChange={() =>
                          update(id, {
                            plan: good ? decimal(good).replace('.', ',') : '',
                          })
                        }
                      />
                      По кг
                    </label>
                  </div>
                )}
                {byWeight ? (
                  <>
                    <RequiredField
                      label={
                        <>
                          План фасовки, кг
                          <span className="sr-only"> {index + 1}</span>
                        </>
                      }
                    >
                      <input
                        inputMode="decimal"
                        autoComplete="off"
                        required
                        name={'plan-' + id}
                        value={row.plan}
                        onChange={(e) => {
                          const plan = e.target.value;
                          update(id, {
                            plan,
                            packs:
                              plannedMass(plan, row.grams)?.packs.toString() ??
                              '',
                          });
                        }}
                      />
                    </RequiredField>
                    <input
                      type="hidden"
                      name={'packs-' + id}
                      value={row.packs}
                    />
                  </>
                ) : (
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
                )}
                {calculator && (
                  <button
                    type="button"
                    className="secondary pack-max"
                    data-draft-row
                    disabled={!maximum}
                    onClick={() =>
                      update(id, { packs: String(maximum), plan: undefined })
                    }
                  >
                    Максимум
                    <span> · {maximum.toLocaleString('ru-RU')} пач.</span>
                  </button>
                )}
                {byWeight && row.plan && !planned && (
                  <small role="alert">
                    Введите положительный вес с точностью до грамма.
                  </small>
                )}
                {planned && !planned.packs && (
                  <small role="alert">
                    Для одной пачки нужно {row.grams} г.
                  </small>
                )}
                {row.grams > 0 && (
                  <div className="line-weight" aria-live="polite">
                    {row.packs ? (
                      <>
                        {row.grams} г × {row.packs} пач. ={' '}
                        <strong>{mass(good)}</strong>
                        {planned && planned.remainder > 0n && (
                          <div>
                            Не фасуется из плана:{' '}
                            <span className="measure">
                              {mass(planned.remainder)}
                            </span>
                          </div>
                        )}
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
            const quantity = stock(row);
            const remaining = left(row);
            return (
              <p key={id} className={remaining < 0 ? 'error' : ''}>
                {row.name} · расход{' '}
                <span className="measure">{mass(used)}</span> ·{' '}
                {remaining < 0 ? 'не хватает ' : 'останется '}
                <span className="measure">
                  {mass(remaining < 0 ? -remaining : remaining)}
                </span>
                {plan.used.has(id) && !local(id) ? ' с учётом черновиков' : ''}
                {remaining < 0n
                  ? ' · уменьшите количество или проверьте черновики'
                  : ''}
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
  return result.balances.map(balanceLine);
}

function balanceLine(b: Forecast['balances'][number]): ReviewLine {
  return {
    label: b.number,
    value: (b.packs !== undefined ? b.packs + ' пач. · ' : '') + kg(b.quantity),
  };
}
export function skuLine(
  values: FormData,
  name: string,
  grams: number,
): ReviewLine {
  const label = field(values, name + 'skuName');
  return label
    ? {
        label,
        detail: [
          'Арт. ' + field(values, name + 'article'),
          field(values, name + 'brand'),
          grams + ' г',
        ]
          .filter(Boolean)
          .join(' · '),
      }
    : { label: field(values, name + 'Label') };
}
export function packingData(values: FormData) {
  const { ids, items } = selectedItems(values);
  let good = 0n,
    loss = 0n;
  const details: ReviewLine[] = [];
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
    details.push({
      ...skuLine(values, 'sku-' + id, grams),
      value: item.packs + ' пач. · ' + mass(result.good),
    });
    if (badPacks || weightInGrams(wasteKg))
      details.push({
        label: 'Брак',
        value: [
          badPacks ? badPacks + ' пач.' : '',
          weightInGrams(wasteKg) ? kg(wasteKg) + ' без упаковки' : '',
        ]
          .filter(Boolean)
          .join(' · '),
      });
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

  details.push(
    {
      label: 'Годная продукция',
      value:
        items.reduce((sum, row) => sum + row.packs, 0) +
        ' пач. · ' +
        mass(good),
      total: true,
    },
    { label: 'Брак', value: mass(loss) },
  );
  if (reason) details.push({ label: 'Причина', detail: reason });
  details.push({
    label: 'Общий расход',
    value: mass(good + loss),
    total: true,
  });
  return {
    body,
    details,
    summary: details
      .map((row) =>
        [row.label, row.detail, row.value].filter(Boolean).join(' · '),
      )
      .join('\n'),
  };
}

export async function checkPacking(values: FormData) {
  const result = packingData(values);
  const forecast = await packPreview('packing', result.body);
  return {
    body: result.body,
    summary: [
      ...result.details,
      { label: 'Остатки после подтверждения', total: true },
      ...forecast,
    ],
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
    return {
      label: x.skuName,
      detail: 'Арт. ' + x.article + ' · ' + x.packGrams + ' г',
      value: x.packs + ' пач. · ' + mass(grams),
    };
  });
  return {
    body,
    productNames: Object.fromEntries(
      check.items.map((line) => [line.article, line.skuName]),
    ),
    summary: [
      { label: 'Покупатель', detail: check.customer },
      ...details,
      {
        label: 'Итого',
        value:
          check.items.reduce((sum, x) => sum + x.packs, 0) +
          ' пач. · ' +
          mass(total),
        total: true,
      },
      { label: 'Остатки после отгрузки', total: true },
      ...check.balances.map(balanceLine),
    ],
  };
}
