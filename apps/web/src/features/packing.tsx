import { useContext, useState } from 'react';
import { Link } from 'react-router';
import { kg } from '@bobik/shared/weight';
import { DraftInput } from '../lib/drafts';
import { DataTable, SectionHeading } from '../components/workspace';
import { ListControls, useList } from './access/admin';
import { field, RequiredField } from './access/forms';
import { PostingForm, Picker, CorrectionActions } from './inventory';
import { ProductLines, checkPacking, mass, packPreview } from './shipment';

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
  admin,
  canPack,
  canWriteBulk,
}: {
  admin: boolean;
  canPack: boolean;
  canWriteBulk: boolean;
}) {
  const stock = useList<Stock>('/packed-stock');
  const history = useList<PackDoc>('/packing?sort=desc');
  return (
    <>
      <SectionHeading
        title="Готовая продукция"
        action={
          <div className="toolbar">
            {canPack && (
              <Link to="/packing/new" className="button">
                Фасовать
              </Link>
            )}
            <Link to="/pack-write-offs/new" className="button secondary">
              Списать брак в пачках
            </Link>
          </div>
        }
      />
      <ListControls list={stock} />
      <DataTable
        label="Остатки готовой продукции"
        rows={stock.result?.items ?? []}
        identify={(row) => row.id}
        columns={[
          {
            label: 'Товар',
            cell: (r) => (
              <>
                <strong>{r.name}</strong>
                {r.brand && <small className="cell-note">{r.brand}</small>}
                {!r.active && <small className="cell-note">В архиве</small>}
              </>
            ),
          },
          { label: 'Артикул', cell: (r) => r.article },
          { label: 'Вид продукции', cell: (r) => r.product },
          { label: 'Фасовка', cell: (r) => r.packGrams + ' г' },
          {
            label: 'В наличии',
            cell: (r) => <strong className="numeric">{r.packs} пач.</strong>,
          },
          {
            label: 'Общий вес',
            cell: (r) => <span className="numeric">{kg(r.weight)}</span>,
          },
        ]}
      />
      <div className="toolbar">
        <Link to="/product-batches">Остатки без упаковки</Link>
        {canWriteBulk && (
          <Link to="/write-offs/new?defect=1">Списать брак в кг</Link>
        )}
      </div>
      <h2>{canPack ? 'История фасовки и списаний пачек' : 'Списания пачек'}</h2>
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
    </>
  );
}
export function Packing() {
  return (
    <PostingForm
      mode="packing"
      title="Фасовка"
      note="В браке укажите только потери при этой фасовке. Учитывайте каждую потерю один раз."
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
  return (
    <PostingForm
      title="Списать брак в пачках"
      mode="pack-write-offs"
      note="Для пачек, которые уже поступили на склад готовой продукции."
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
            field(values, 'skuLabel'),
            'Списать ' +
              packs +
              ' пач. · ' +
              mass(BigInt(packs) * BigInt(field(values, 'grams'))),
            reason,
            'Остаток после подтверждения',
            forecast,
          ].join('\n'),
        };
      }}
    >
      <ScrapFields />
    </PostingForm>
  );
}
