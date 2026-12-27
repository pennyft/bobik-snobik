import { mass } from '../lib/draft-plan';
import { useContext, useState, useEffect } from 'react';
import {
  ArrowRight,
  ChevronDown,
  History,
  PackageMinus,
  PackagePlus,
  Truck,
} from 'lucide-react';
import { api } from '../lib/api';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { kg } from '@bobik/shared/weight';
import { DraftInput, type DraftFields } from '../lib/drafts';
import { DataTable, SectionHeading } from '../components/workspace';
import { ListControls, ListPagination, useList } from './access/admin';
import { field, message, RequiredField } from './access/forms';
import {
  type Batch,
  PostingForm,
  Picker,
  CorrectionActions,
} from './inventory';
import { ProductLines, checkPacking, packPreview, skuLine } from './shipment';

type Stock = {
  id: string;
  article: string;
  name: string;
  brand: string | null;
  active: boolean;
  product: string;
  packGrams: number;
  packs: string;
  weight: string;
  version: string;
};
type PackDoc = {
  id: string;
  number: string;
  kind: 'PACKING' | 'PACK_WRITE_OFF';
  actor: string;
  createdAt: string;
  reason: string | null;
  usedKg: string;
  lossKg: string;
  goodKg: string;
  items: {
    skuId: string;
    skuName: string;
    article: string;
    brand: string | null;
    productSnapshot: string;
    packGrams: number;
    goodPacks: number;
    badPacks: number;
    wasteKg: string;
  }[];
};

const title = (row: Stock) =>
  [
    row.article,
    row.name,
    row.brand,
    row.packGrams + ' г',
    row.active ? '' : 'В архиве',
  ]
    .filter(Boolean)
    .join(' · ');

export function PackedStock({
  shippingFirst,
  admin,
  canPack,
  canWriteBulk,
}: {
  admin: boolean;
  shippingFirst: boolean;
  canPack: boolean;
  canWriteBulk: boolean;
}) {
  const [params] = useSearchParams();
  const archive = params.get('view') === 'history';
  const navigate = useNavigate();
  const [includeZero, setIncludeZero] = useState(false);
  const article = params.get('search');
  const stock = useList<Stock>(
    `/packed-stock?includeZero=${includeZero}` +
      (article ? '&search=' + encodeURIComponent(article) : ''),
    !archive,
  );
  const history = useList<PackDoc>(
    '/packing?sort=desc' +
      (article ? '&search=' + encodeURIComponent(article) : ''),
    archive,
  );
  return (
    <>
      <SectionHeading
        pinned
        title="Готовая продукция"
        action={
          <>
            {canPack && (
              <Link
                className={shippingFirst ? 'button secondary' : 'button'}
                state={{ fromList: '/packed-stock' }}
                to="/packing/new"
              >
                <PackagePlus size={18} aria-hidden="true" />
                Фасовать
              </Link>
            )}
            {canWriteBulk && (
              <Link
                className={
                  canPack && !shippingFirst ? 'button secondary' : 'button'
                }
                to="/shipments/new"
                state={{ fromList: '/packed-stock' }}
              >
                <Truck size={18} aria-hidden="true" />
                Отгрузить
              </Link>
            )}
            {(!canPack || !canWriteBulk) && (
              <Link
                to="/pack-write-offs/new"
                className="button secondary loss-link"
                aria-label="Списать брак в пачках"
              >
                Списать брак
              </Link>
            )}
          </>
        }
      />
      <div className="tabs">
        <Link to="/packed-stock" aria-current={!archive}>
          Остатки
        </Link>
        <Link to="?view=history" aria-current={archive}>
          {canPack ? 'История фасовки и брака' : 'Списания пачек'}
        </Link>
      </div>
      {!archive ? (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={includeZero}
              onChange={(e) => setIncludeZero(e.target.checked)}
            />
            Показать товары без остатка
          </label>
          <ListControls list={stock} placeholder="Название или артикул" />
          <DataTable
            layout="packed"
            onRowClick={
              shippingFirst && canWriteBulk
                ? (r) =>
                    void navigate(
                      BigInt(r.packs) > 0n
                        ? '/shipments/new?skuId=' + r.id
                        : '?view=history&search=' +
                            encodeURIComponent(r.article),
                      { state: { fromList: '/packed-stock' } },
                    )
                : undefined
            }
            label="Остатки готовой продукции"
            rows={stock.result?.items ?? []}
            identify={(row) => row.id}
            columns={[
              {
                label: 'Товар',
                cell: (r) => (
                  <>
                    <strong>{r.name}</strong>
                    <small className="cell-note">
                      Арт. {r.article} ·{' '}
                      <span className="numeric">{r.packGrams} г</span>
                    </small>
                    {r.brand && <small className="cell-note">{r.brand}</small>}
                    {!r.active && <small className="cell-note">В архиве</small>}
                  </>
                ),
              },

              { label: 'Вид продукции', cell: (r) => r.product },

              {
                label: 'В наличии',
                cell: (r) => (
                  <strong className="numeric">{r.packs} пач.</strong>
                ),
              },
              {
                label: 'Общий вес',
                cell: (r) => <span className="numeric">{kg(r.weight)}</span>,
              },
              {
                label: 'Действия',
                cell: (r) => (
                  <div className="stock-commands">
                    {canWriteBulk && BigInt(r.packs) > 0n && (
                      <Link
                        className="row-go"
                        to={'/shipments/new?skuId=' + r.id}
                        state={{ fromList: '/packed-stock' }}
                      >
                        <Truck size={17} aria-hidden="true" /> Отгрузить
                      </Link>
                    )}
                    <details className="row-actions stock-actions">
                      <summary>
                        {canWriteBulk ? 'Ещё' : 'Действия'}{' '}
                        <ChevronDown size={18} aria-hidden="true" />
                      </summary>
                      <div className="stock-links">
                        {BigInt(r.packs) > 0n && (
                          <Link
                            className="loss-link"
                            to={'/pack-write-offs/new?skuId=' + r.id}
                          >
                            <PackageMinus size={17} aria-hidden="true" />{' '}
                            Списать брак
                          </Link>
                        )}
                        <Link
                          to={
                            '?view=history&search=' +
                            encodeURIComponent(r.article)
                          }
                        >
                          <History size={17} aria-hidden="true" /> История
                        </Link>
                      </div>
                    </details>
                  </div>
                ),
              },
            ]}
          />
          <ListPagination list={stock} />
          <div className="bulk-actions">
            <Link className="button secondary" to="/product-batches">
              Остатки без упаковки <ArrowRight size={17} aria-hidden="true" />
            </Link>
            {canPack && canWriteBulk && (
              <Link className="button cancel-action" to="/pack-write-offs/new">
                <PackageMinus size={17} aria-hidden="true" />
                Списать брак в пачках
              </Link>
            )}
            {canWriteBulk && (
              <Link
                className="button cancel-action"
                to="/write-offs/new?defect=1"
              >
                <PackageMinus size={17} aria-hidden="true" />
                Списать брак в кг
              </Link>
            )}
          </div>
        </>
      ) : (
        <>
          <ListControls list={history} />
          <DataTable
            label="Документы по готовой продукции"
            rows={history.result?.items ?? []}
            identify={(r) => r.id}
            columns={[
              {
                label: 'Документ',
                cell: (r) => (
                  <>
                    <strong>{r.number}</strong>
                    <small className="cell-note">
                      {r.kind === 'PACKING' ? 'Фасовка' : 'Списание пачек'}
                    </small>
                    {new Date(r.createdAt).toLocaleString('ru-RU', {
                      timeZone: 'Europe/Minsk',
                    })}
                    <small className="cell-note">{r.actor}</small>
                    {admin && <CorrectionActions id={r.id} />}
                  </>
                ),
              },
              {
                label: 'Состав',
                cell: (r) => (
                  <ul className="table-lines">
                    {r.items.map((x) => (
                      <li key={x.skuId}>
                        {x.productSnapshot} · {x.article} · {x.skuName}
                        {x.brand ? ' · ' + x.brand : ''} · {x.packGrams} г
                        {x.goodPacks > 0 && (
                          <div>
                            Годных {x.goodPacks} пач. ·{' '}
                            {mass(BigInt(x.goodPacks) * BigInt(x.packGrams))}
                          </div>
                        )}
                        {x.badPacks > 0 && (
                          <div>
                            Брак {x.badPacks} пач. ·{' '}
                            {mass(BigInt(x.badPacks) * BigInt(x.packGrams))}
                          </div>
                        )}
                        {x.wasteKg !== '0.000' && (
                          <div>Брак без упаковки · {kg(x.wasteKg)}</div>
                        )}
                      </li>
                    ))}
                  </ul>
                ),
              },
              {
                label: 'Брак',
                cell: (r) =>
                  r.lossKg === '0.000' ? (
                    '—'
                  ) : (
                    <>
                      {kg(r.lossKg)}
                      <small className="cell-note">{r.reason}</small>
                    </>
                  ),
              },
              {
                label: 'Итог',
                cell: (r) =>
                  r.kind === 'PACKING' ? (
                    <>
                      <strong>Годных {kg(r.goodKg)}</strong>
                      <div>Расход {kg(r.usedKg)}</div>
                    </>
                  ) : (
                    'Списано ' + kg(r.lossKg)
                  ),
              },
            ]}
          />
          <ListPagination list={history} />
        </>
      )}
    </>
  );
}

// Передаём в форму только актуальный снимок. Сохранённый черновик имеет приоритет.
export function usePreset(
  mode: 'packing' | 'shipments' | 'pack-write-offs',
  enabled = true,
) {
  const [params] = useSearchParams();
  const id = enabled
    ? params.get(mode === 'packing' ? 'productId' : 'skuId')
    : null;
  const [data, setData] = useState<{
    id: string;
    fields?: DraftFields;
    error?: string;
  }>();
  useEffect(() => {
    if (!id) return;
    let active = true;
    async function read(key: string): Promise<DraftFields> {
      if (mode === 'packing') {
        const batch = await api<Batch>('/batches/' + encodeURIComponent(key));
        if (batch.kind !== 'PRODUCT')
          throw Error('Выберите высушенную продукцию');
        return [
          ['shipmentRow', '0'],
          ['product-0', batch.id],
          ['product-0Label', batch.name],
          ['quantity-0', batch.quantity],
        ];
      }
      const item = (
        await api<{ items: Stock[] }>(
          '/packed-stock?skuId=' + encodeURIComponent(key),
        )
      ).items.find((x) => x.id === key);
      if (!item)
        throw Error('Товара уже нет на складе. Выберите другую позицию.');
      const suffix = mode === 'shipments' ? '-0' : '';
      const fields: DraftFields = [
        ['sku' + suffix, item.id],
        ['sku' + suffix + 'Label', title(item)],
        ['version' + suffix, item.version],
        ['grams' + suffix, String(item.packGrams)],
        ['quantity' + suffix, item.packs],
      ];
      if (suffix) fields.push(['shipmentRow', '0'], ['shipmentV12', '1']);
      return fields;
    }
    void read(id)
      .then((fields) => {
        if (active) setData({ id, fields });
      })
      .catch((e) => {
        if (active) setData({ id, error: message(e) });
      });
    return () => {
      active = false;
    };
  }, [id, mode]);
  return {
    loading: !!id && data?.id !== id,
    fields: data?.id === id ? data?.fields : undefined,
    error: data?.id === id ? data?.error : undefined,
  };
}
export function Packing() {
  const preset = usePreset('packing');
  if (preset.loading) return <p role="status">Проверяем остаток…</p>;
  return (
    <PostingForm
      initialFields={preset.fields}
      mode="packing"
      title="Фасовка"
      note={preset.error}
      prepare={checkPacking}
      confirmLabel="Провести фасовку"
    >
      <ProductLines packing />
    </PostingForm>
  );
}
export function ScrapFields() {
  const saved = new URLSearchParams(useContext(DraftInput));
  const [selected, setSelected] = useState({
    grams: Number(saved.get('grams')),
    quantity: saved.get('quantity') ?? '',
    version: saved.get('version') ?? '',
  });
  const [packs, setPacks] = useState(saved.get('packs') ?? '');
  return (
    <>
      <Picker<Stock>
        label="Готовый товар"
        name="sku"
        path="/packed-stock"
        title={title}
        metadata={(s) => ({
          skuName: s.name,
          article: s.article,
          brand: s.brand ?? undefined,
          packGrams: s.packGrams,
          quantity: s.packs,
          version: s.version,
        })}
        onPick={(_, s) =>
          setSelected({
            grams: s?.packGrams ?? 0,
            version: s?.version ?? '',
            quantity: s?.quantity ?? '',
          })
        }
      />
      <input type="hidden" name="version" value={selected.version} />
      <input type="hidden" name="quantity" value={selected.quantity} />
      <input type="hidden" name="grams" value={selected.grams} />
      {selected.quantity && (
        <p>
          {saved.has('sku') ? 'На момент выбора' : 'В наличии'}:{' '}
          {selected.quantity} пач.
        </p>
      )}
      <RequiredField label="Бракованных пачек">
        <input
          required
          type="number"
          min={1}
          step={1}
          max={2147483647}
          inputMode="numeric"
          name="packs"
          value={packs}
          onChange={(e) => setPacks(e.target.value)}
        />
      </RequiredField>
      {selected.grams > 0 && /^\d{1,10}$/.test(packs) && (
        <strong>
          Вес брака: {mass(BigInt(packs) * BigInt(selected.grams))}
        </strong>
      )}
      <RequiredField label="Причина брака">
        <textarea
          name="reason"
          maxLength={500}
          required
          rows={3}
          defaultValue={saved.get('reason') ?? ''}
        />
      </RequiredField>
    </>
  );
}
export function PackScrap() {
  const preset = usePreset('pack-write-offs');
  if (preset.loading) return <p role="status">Проверяем остаток…</p>;
  return (
    <PostingForm
      title="Списать брак в пачках"
      mode="pack-write-offs"
      note={preset.error}
      initialFields={preset.fields}
      confirmLabel="Списать пачки"
      prepare={async (values) => {
        const packs = Number(field(values, 'packs'));
        const reason = field(values, 'reason').trim();
        const version = field(values, 'version');
        if (
          !version ||
          !Number.isInteger(packs) ||
          packs < 1 ||
          packs > 2147483647 ||
          !reason
        )
          throw Error(
            'Выберите товар, укажите целое количество пачек и причину.',
          );
        const body = { skuId: field(values, 'sku'), version, packs, reason };
        const forecast = await packPreview('pack-write-offs', body);
        return {
          body,
          summary: [
            skuLine(values, 'sku', Number(field(values, 'grams'))),
            {
              label: 'Списать',
              value:
                packs +
                ' пач. · ' +
                mass(BigInt(packs) * BigInt(field(values, 'grams'))),
              total: true,
            },
            { label: 'Причина', detail: reason },
            { label: 'Остаток после подтверждения', total: true },
            ...forecast,
          ],
        };
      }}
    >
      <ScrapFields />
    </PostingForm>
  );
}
