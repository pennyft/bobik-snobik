import { mass } from '../lib/draft-plan';
import { SelectField } from './choices';
import { ScrapFields, usePreset } from './packing';
import { ProductLines, checkShipment, packingData } from './shipment';
import { kg, productionWeightError, weightInGrams } from '@bobik/shared/weight';
import { useContext, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { CalendarDays, ChevronDown, Plus, Truck } from 'lucide-react';
import { DataTable, SectionHeading } from '../components/workspace';
import { api, type Entry } from '../lib/api';
import { ActionForm, message, field, RequiredField } from './access/forms';
import { ListControls, ListPagination, useList } from './access/admin';
import {
  RawSelection,
  OvenLines,
  ovenLines,
  ovenSuffix,
  PostingForm,
  BatchNumber,
  CorrectionActions,
  useCorrectionIntent,
  DraftText,
  Picker,
  batchTitle,
  directoryTitle,
  displayDate,
  operationLabel,
  operationTitles as labels,
  weight,
  type Batch,
} from './inventory';
import { DraftInput, DraftAccess, readDraft } from '../lib/drafts';

type Kind = keyof typeof labels;
type Source = {
  id: string;
  operationId: string;
  number: string;
  kind: string;
  effectiveDate: string;
  reversedBy?: { number: string };
};
type Stamp = Source & { actor: string; createdAt: string };
type Shipment = Stamp & {
  stockModel: 'PACKED' | 'BULK';
  status: 'SHIPPED' | 'DELIVERED';
  delivery: {
    id: string;
    at: string;
    actor: string;
    reason?: string;
    action: string;
  }[];
  customerSnapshot: string;
  items: {
    batchId: string;
    batchSnapshot: string;
    id: string;
    article?: string;
    skuName?: string;
    packGrams?: number;
    packs?: number;
    productSnapshot: string;
    weight: string;
  }[];
};
type WriteOff = Stamp & {
  isDefect?: boolean;
  batchId: string;
  batchSnapshot: string;
  weight: string;
  reason: string;
};
type Correction = Stamp & {
  packing?: boolean;
  isDefect?: boolean;
  drying?: boolean;
  correction?: {
    reason: string;
    originalOperationId: string;
    replacementOperationId?: string;
  };
};

const optionalDate = (values: FormData, name: string) =>
  field(values, name) || undefined;
const requiredReason = (values: FormData, name: string) => {
  const value = field(values, name).trim();
  if (!value) throw new Error('Укажите причину операции');
  return value;
};

function Directory({
  type,
  label,
  name,
}: {
  type: string;
  label: string;
  name: string;
}) {
  return (
    <Picker<Entry>
      path={`/directories/${type}`}
      label={label}
      name={name}
      title={directoryTitle}
      eligible={(item) => item.active}
    />
  );
}
function BatchChoice({
  kind,
  label,
  name,
}: {
  kind?: Batch['kind'];
  label: string;
  name: string;
}) {
  return (
    <Picker<Batch>
      path={`/batches?available=true${kind ? `&kind=${kind}` : ''}`}
      label={label}
      name={name}
      title={batchTitle}
    />
  );
}
function Weight({
  label = 'Вес, кг',
  name = 'weight',
}: {
  label?: string;
  name?: string;
}) {
  return (
    <RequiredField label={label}>
      <DraftText name={name} />
    </RequiredField>
  );
}
function Reason({
  label = 'Причина',
  name = 'reason',
}: {
  label?: string;
  name?: string;
}) {
  const value = new URLSearchParams(useContext(DraftInput)).get(name) ?? '';
  return (
    <RequiredField label={label}>
      <textarea
        name={name}
        required
        maxLength={500}
        rows={3}
        defaultValue={value}
      />
    </RequiredField>
  );
}

function DocumentFields({ kind }: { kind: Kind }) {
  if (kind === 'SHIPMENT') return <ProductLines />;
  if (kind === 'WRITE_OFF') return <WriteOffFields />;
  if (kind === 'RECEIPT')
    return (
      <>
        <BatchNumber />
        <Directory type="material-types" label="Вид сырья" name="material" />
        <Directory type="suppliers" label="Поставщик" name="supplier" />
        <Weight />
      </>
    );
  return (
    <>
      <BatchNumber />
      <BatchChoice kind="RAW" label="Партия сырья" name="batch" />
      <Directory type="product-types" label="Вид продукции" name="product" />
      <Weight label="Расход сырья, кг" />
      <Weight label="Вес выпуска, кг" name="output" />
    </>
  );
}

function WriteOffFields() {
  const fields = useContext(DraftInput);
  const saved = new URLSearchParams(fields).get('batchKind');
  const [kind, setKind] = useState<Batch['kind'] | ''>(
    saved === 'RAW' || saved === 'PRODUCT' ? saved : '',
  );
  return (
    <>
      <SelectField
        label="Тип партии"
        name="batchKind"
        items={{ '': 'Все партии', RAW: 'Сырьё', PRODUCT: 'Продукция' }}
        value={kind}
        onChange={(id) => setKind(id as Batch['kind'] | '')}
      />
      <DraftInput.Provider
        value={saved && kind && kind !== saved ? [] : fields}
      >
        <BatchChoice
          key={kind}
          kind={kind || undefined}
          label="Партия"
          name="batch"
        />
      </DraftInput.Provider>
      <Weight />
      <Reason />
    </>
  );
}

function makeDocument(
  kind: Kind,
  values: FormData,
  effectiveDate?: string,
  snapshot = false,
) {
  if (kind === 'PACKING') {
    const { summary, body } = packingData(values);
    return { kind, summary, payload: { ...body, effectiveDate } };
  }
  if (kind === 'PACK_WRITE_OFF') {
    const packs = Number(field(values, 'packs'));
    const reason = requiredReason(values, 'reason');
    return {
      kind,
      summary:
        field(values, 'skuLabel') +
        ' × ' +
        packs +
        ' пач. · ' +
        mass(BigInt(packs) * BigInt(field(values, 'grams'))) +
        ' · ' +
        reason,
      payload: {
        skuId: field(values, 'sku'),
        packs,
        reason,
        version: field(values, 'version'),
        effectiveDate,
      },
    };
  }
  if (kind === 'OVEN_LOAD') {
    const rows = ovenLines(values);
    return {
      kind,
      payload: {
        items: rows.map(({ batchId, weight }) => ({ batchId, weight })),
        effectiveDate,
      },
      summary: rows.map((row) => row.label + ' · ' + kg(row.weight)).join('\n'),
    };
  }
  if (kind === 'SHIPMENT') {
    const ids = values.getAll('shipmentRow');
    const items = ids.map((id) => ({
      skuId: field(values, 'sku-' + id),
      packs: Number(field(values, 'packs-' + id)),
      version: field(values, 'version-' + id) || undefined,
    }));

    return {
      kind,
      payload: { customerId: field(values, 'customer'), items, effectiveDate },
      summary:
        field(values, 'customerLabel') +
        '\n' +
        ids
          .map(
            (id) =>
              field(values, 'sku-' + id + 'Label') +
              ' × ' +
              field(values, 'packs-' + id) +
              ' пач.' +
              (field(values, 'grams-' + id)
                ? ' = ' +
                  mass(
                    BigInt(field(values, 'grams-' + id)) *
                      BigInt(field(values, 'packs-' + id)),
                  )
                : ''),
          )
          .join('\n') +
        (ids.every((id) => field(values, 'grams-' + id))
          ? '\nИтого ' +
            mass(
              ids.reduce<bigint>(
                (sum, id) =>
                  sum +
                  BigInt(field(values, 'grams-' + id)) *
                    BigInt(field(values, 'packs-' + id)),
                0n,
              ),
            )
          : ''),
    };
  }
  if (kind === 'WRITE_OFF') {
    const quantity = weight(values, 'weight');
    const reason = requiredReason(values, 'reason');
    return {
      kind,
      payload: {
        isDefect: values.has('isDefect') ? true : undefined,
        batchId: field(values, 'batch'),
        weight: quantity,
        reason,
        effectiveDate,
      },
      summary: `${values.has('isDefect') ? (field(values, 'batchKind') === 'RAW' ? 'Брак сырья · ' : 'Брак сушёной продукции · ') : ''}${field(values, 'batchLabel')} · ${kg(quantity)}. Причина: ${reason}`,
    };
  }
  const batchNumber = field(values, 'batchNumber').trim() || undefined;
  const batchSummary = batchNumber ? ' · партия ' + batchNumber : '';
  if (kind === 'RECEIPT')
    return {
      kind,
      payload: {
        batchNumber,
        materialTypeId: field(values, 'material'),
        supplierId: field(values, 'supplier'),
        weight: weight(values, 'weight'),
        effectiveDate,
      },
      summary: `${field(values, 'materialLabel')} · ${kg(weight(values, 'weight'))} · ${field(values, 'supplierLabel')}${batchSummary}`,
    };
  const consumed = weight(values, 'weight');
  const produced = weight(values, 'output');
  const error = productionWeightError(consumed, produced);
  if (!snapshot && error) throw new Error(error);
  return {
    kind,
    payload: {
      batchNumber,
      inputs: [{ batchId: field(values, 'batch'), weight: consumed }],
      outputs: [
        {
          productTypeId: field(values, 'product'),
          weight: produced,
        },
      ],
      effectiveDate,
    },
    summary: `${field(values, 'batchLabel')} · расход ${kg(consumed)} · ${field(values, 'productLabel')} · выпуск ${kg(produced)}${batchSummary}`,
  };
}

function ExpenseFields({
  only,
  correction,
}: {
  only?: Batch['kind'];
  correction?: boolean;
}) {
  const fields = useContext(DraftInput);
  const saved = new URLSearchParams(fields).get('batchKind');
  const [params] = useSearchParams();
  const preset = params.get('defect') === '1' && !correction;
  const [kind, setKind] = useState(
    only ?? (saved === 'PRODUCT' || (!saved && preset) ? 'PRODUCT' : 'RAW'),
  );
  return (
    <>
      {only ? (
        <input type="hidden" name="batchKind" value={only} />
      ) : (
        <SelectField
          label="Что списать"
          name="batchKind"
          items={{ RAW: 'Сырьё', PRODUCT: 'Сушёная продукция' }}
          value={kind}
          onChange={(id) => setKind(id as Batch['kind'])}
        />
      )}
      <DraftInput.Provider value={kind === saved ? fields : []}>
        {kind === 'RAW' ? (
          <RawSelection correction={correction} />
        ) : (
          <BatchChoice kind="PRODUCT" label="Сушёная продукция" name="batch" />
        )}
      </DraftInput.Provider>
      <Weight />
      <label className="check" key={kind}>
        <input
          type="checkbox"
          name="isDefect"
          defaultChecked={
            saved
              ? saved === kind && new URLSearchParams(fields).has('isDefect')
              : preset && kind === 'PRODUCT'
          }
        />
        {kind === 'RAW' ? 'Брак сырья' : 'Брак сушёной продукции'}
      </label>
      <Reason />
    </>
  );
}
export function ExpenseForm({
  kind,
  only,
}: {
  only?: Batch['kind'];
  kind: 'SHIPMENT' | 'WRITE_OFF';
}) {
  const preset = usePreset('shipments', kind === 'SHIPMENT');
  if (preset.loading) return <p role="status">Проверяем товар…</p>;
  return (
    <PostingForm
      initialFields={preset.fields}
      mode={kind === 'SHIPMENT' ? 'shipments' : 'write-offs'}
      title={kind === 'SHIPMENT' ? 'Новая отгрузка' : 'Новое списание'}
      note={preset.error}
      prepare={async (values) => {
        if (kind === 'SHIPMENT') return checkShipment(values);
        const document = makeDocument(kind, values);
        return {
          body: document.payload,
          summary: [
            {
              label: field(values, 'batchLabel'),
              detail: values.has('isDefect') ? 'Списать как брак' : 'Списать',
              value: kg(weight(values, 'weight')),
              total: true,
            },
            { label: 'Причина', detail: field(values, 'reason').trim() },
          ],
        };
      }}
    >
      {kind === 'WRITE_OFF' ? (
        <>
          <Link className="text-action" to="/pack-write-offs/new">
            Списать готовые пачки →
          </Link>
          <ExpenseFields only={only} />
        </>
      ) : (
        <ProductLines />
      )}
    </PostingForm>
  );
}

function KindFields() {
  const [kind, setKind] = useState<Kind>('RECEIPT');
  return (
    <>
      <SelectField
        label="Вид операции"
        name="kind"
        items={{
          RECEIPT: labels.RECEIPT,
          SHIPMENT: labels.SHIPMENT,
          WRITE_OFF: labels.WRITE_OFF,
        }}
        value={kind}
        onChange={(id) => setKind(id as Kind)}
      />
      {kind && (
        <fieldset className="form-fields stock-line" key={kind}>
          <legend>{labels[kind]}</legend>

          <DocumentFields kind={kind} />
        </fieldset>
      )}
    </>
  );
}

export function BackdateForm() {
  return (
    <PostingForm
      mode="admin/operations"
      title="Операция задним числом"
      prepare={async (values) => {
        const effectiveDate = field(values, 'date');
        const { kind, payload, summary } = makeDocument(
          field(values, 'kind') as Kind,
          values,
          effectiveDate,
        );
        return {
          body: { kind, payload },
          summary: `${displayDate(effectiveDate)} · ${summary}`,
        };
      }}
    >
      <label>
        Хозяйственная дата
        <input type="date" name="date" required />
      </label>
      <KindFields />
    </PostingForm>
  );
}

type Line = { batchId: string; weight: string };
type Original = {
  raw?: { id: string; name: string };
  delivered?: boolean;
  ovenId?: string;
  loadMaterials?: { batchId: string; id: string; name: string }[];
  packLines?: { grams: number; quantity: string; available: string }[];
  shipmentLines?: {
    product: string;
    name: string;
    quantity: string;
    grams: number;
    version: string;
    changed: boolean;
  }[];
  legacy?: boolean;
  legacySummary?: string;
  number: string;
  labels: Record<string, string>;
  inactive: string[];
  batchKind?: Batch['kind'];
  document: { payload: { effectiveDate: string; batchNumber?: string } } & (
    | {
        kind: 'RECEIPT';
        payload: { supplierId: string; materialTypeId: string; weight: string };
      }
    | {
        kind: 'PRODUCTION';
        payload: {
          inputs: [Line];
          outputs: [{ productTypeId: string; weight: string }];
        };
      }
    | {
        kind: 'SHIPMENT';
        payload: {
          customerId: string;
          items: { skuId: string; packs: number }[];
        };
      }
    | {
        kind: 'WRITE_OFF';
        payload: Line & { reason: string; isDefect?: boolean };
      }
    | { kind: 'OVEN_LOAD'; payload: Line | { items: Line[] } }
    | {
        kind: 'PACKING';
        payload: {
          items: {
            skuId: string;
            productTypeId: string;
            packs: number;
            badPacks: number;
            wasteKg: string;
            version: string;
          }[];
          reason?: string;
        };
      }
    | {
        kind: 'PACK_WRITE_OFF';
        payload: {
          skuId: string;
          packs: number;
          version: string;
          reason: string;
        };
      }
  );
};
function initialFields({
  loadMaterials,
  raw,
  document,
  labels,
  batchKind,
  shipmentLines,
  packLines,
}: Original) {
  const values = new FormData();
  function select(name: string, id: string) {
    values.set(name, id);
    values.set(name + 'Label', labels[id] ?? id);
  }
  function amount(name: string, value: string) {
    values.set(name, value.replace('.', ','));
  }
  if (raw) {
    values.set('material', raw.id);
    values.set('materialLabel', raw.name);
  }
  if (document.payload.batchNumber)
    values.set('batchNumber', document.payload.batchNumber);
  switch (document.kind) {
    case 'OVEN_LOAD': {
      const rows =
        'items' in document.payload
          ? document.payload.items
          : [document.payload];
      rows.forEach((row, index) => {
        const suffix = ovenSuffix(String(index));
        values.append('ovenRow', String(index));
        select('batch' + suffix, row.batchId);
        amount('weight' + suffix, row.weight);
        const material = loadMaterials?.find((x) => x.batchId === row.batchId);
        if (material) {
          values.set('material' + suffix, material.id);
          values.set('material' + suffix + 'Label', material.name);
        }
      });
      break;
    }
    case 'PACKING':
      document.payload.items.forEach((x, j) => {
        values.append('shipmentRow', String(j));
        select('sku-' + j, x.skuId);
        select('product-' + j, x.productTypeId);
        values.set('grams-' + j, String(packLines![j]!.grams));
        values.set('quantity-' + j, packLines![j]!.quantity);
        values.set('version-' + j, x.version);
        values.set('packs-' + j, String(x.packs));
        values.set('bad-' + j, String(x.badPacks));
        amount('waste-' + j, x.wasteKg);
      });
      values.set('reason', document.payload.reason ?? '');
      break;
    case 'PACK_WRITE_OFF':
      select('sku', document.payload.skuId);
      values.set('version', document.payload.version);
      values.set('quantity', packLines![0]!.available);
      values.set('grams', String(packLines![0]!.grams));
      values.set('packs', String(document.payload.packs));
      values.set('reason', document.payload.reason);
      break;
    case 'RECEIPT':
      select('material', document.payload.materialTypeId);
      select('supplier', document.payload.supplierId);
      amount('weight', document.payload.weight);
      break;
    case 'PRODUCTION': {
      const input = document.payload.inputs[0],
        output = document.payload.outputs[0];
      select('batch', input.batchId);
      select('product', output.productTypeId);
      amount('weight', input.weight);
      amount('output', output.weight);
      break;
    }
    case 'SHIPMENT':
      select('customer', document.payload.customerId);
      document.payload.items.forEach((item, index) => {
        values.append('shipmentRow', String(index));
        select('sku-' + index, item.skuId);
        const line = shipmentLines?.[index];
        if (line) {
          values.set('product-' + index, line.product);
          values.set('product-' + index + 'Label', line.name);
          values.set('quantity-' + index, line.quantity);
          values.set('grams-' + index, String(line.grams));
          values.set('version-' + index, line.version);
        }
        values.set('packs-' + index, String(item.packs));
      });
      break;
    case 'WRITE_OFF':
      if (document.payload.isDefect) values.set('isDefect', 'on');
      values.set('batchKind', batchKind ?? '');
      select('batch', document.payload.batchId);
      amount('weight', document.payload.weight);
      values.set('reason', document.payload.reason);
  }
  return values;
}
export function CorrectionForm() {
  const [params] = useSearchParams();
  const id = params.get('operationId');
  return id ? (
    <EditOriginal
      key={params.toString()}
      id={id}
      cancel={params.get('cancel') === '1'}
    />
  ) : (
    <Navigate replace to="/admin/corrections" />
  );
}
function DocumentSnapshot({ id }: { id: string }) {
  const [text, setText] = useState('Загрузка документа…');
  useEffect(() => {
    let active = true;
    void api<Original>(
      '/admin/operations/' + encodeURIComponent(id) + '/history',
    )
      .then((source) => {
        if (active)
          setText(
            source.legacy
              ? (source.legacySummary ?? 'Нет данных')
              : makeDocument(
                  source.document.kind,
                  initialFields(source),
                  source.document.payload.effectiveDate,
                  true,
                ).summary,
          );
      })
      .catch((e) => {
        if (active) setText(message(e));
      });
    return () => {
      active = false;
    };
  }, [id]);
  return <p className="document-comparison">{text}</p>;
}
function EditOriginal({ id, cancel }: { id: string; cancel: boolean }) {
  const intent = useCorrectionIntent();
  const [recovering, setRecovering] = useState(Boolean(intent?.uncertain));
  const account = useContext(DraftAccess)?.userId;
  const [source, setSource] = useState<Original>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    if (account)
      void readDraft(account, 'corrections' + location.search)
        .then((d) => {
          if (active && d?.pending) setRecovering(true);
        })
        .catch(() => {
          if (active) setError('Не удалось проверить черновик.');
        });
    void api<Original>('/admin/operations/' + encodeURIComponent(id))
      .then((data) => {
        if (active) setSource(data);
      })
      .catch((reason) => {
        if (active) setError(message(reason));
      });
    return () => {
      active = false;
    };
  }, [id, account]);
  const title = cancel ? 'Отменить документ' : 'Корректировка операции';
  const confirmLabel = cancel ? 'Подтвердить отмену' : 'Сохранить изменения';
  if (!source) {
    if (recovering)
      return (
        <PostingForm
          mode="corrections"
          resultTitle={cancel ? 'Отмена документа' : undefined}
          title={title}
          prepare={async () => {
            throw new Error('Обновите документ');
          }}
        >
          {null}
        </PostingForm>
      );
    return error ? (
      <section className="panel">
        <p role="alert">{error}</p>
        <Link to="/admin/corrections">К журналу операций</Link>
      </section>
    ) : (
      <p role="status">Загружаем документ…</p>
    );
  }
  if (source.delivered)
    return (
      <p>
        Сначала снимите подтверждение доставки с указанием причины.{' '}
        <Link to={'/shipments?search=' + encodeURIComponent(source.number)}>
          Открыть журнал отгрузок
        </Link>
      </p>
    );
  if (source.legacy && !cancel)
    return (
      <p>
        Документ списывал нефасованную продукцию. Доступна только полная отмена.{' '}
        <Link to="/admin/corrections">К журналу</Link>
      </p>
    );
  const initial = initialFields(source);
  const {
    kind,
    payload: { effectiveDate },
  } = source.document;
  const before = source.legacy
    ? source.legacySummary
    : makeDocument(kind, initial, effectiveDate, true).summary;
  return (
    <PostingForm
      mode="corrections"
      resultTitle={cancel ? 'Отмена документа' : undefined}
      initialFields={Array.from(initial, ([name, value]): [string, string] => [
        name,
        String(value),
      ])}
      title={title}
      confirmLabel={confirmLabel}
      note={
        labels[kind] + ' ' + source.number + ' · ' + displayDate(effectiveDate)
      }
      prepare={async (values) => {
        const reason = requiredReason(values, 'correctionReason');
        if (!cancel && kind === 'PRODUCTION' && !field(values, 'product'))
          throw Error('Выберите вид сушёной продукции.');
        if (
          !cancel &&
          kind === 'SHIPMENT' &&
          values
            .getAll('shipmentRow')
            .some((key) => !field(values, 'version-' + key))
        )
          throw Error('Выберите действующие товары заново.');
        const date = field(values, 'date');
        const replacement = cancel
          ? undefined
          : makeDocument(kind, values, date);
        const body = {
          originalOperationId: id,
          reason,
          effectiveDate: cancel ? date : effectiveDate,
          replacement: replacement && { kind, payload: replacement.payload },
        };
        const estimated = await api<{
          previewVersion: string;
          balances: { number: string; quantity: string; packs?: string }[];
        }>('/corrections/preview', 'POST', body);
        return {
          body: { ...body, previewVersion: estimated.previewVersion },
          summary: [
            'Было: ' + displayDate(effectiveDate) + ' · ' + before,
            '→ Стало: ' +
              displayDate(date) +
              ' · ' +
              (replacement?.summary ?? 'Документ отменён'),
            'Причина: ' + reason,
            '',
            'Остатки после подтверждения',
            ...estimated.balances.map(
              (row) =>
                (row.number.startsWith('Предпросмотр')
                  ? 'Новая партия'
                  : row.number) +
                ' — ' +
                (row.packs !== undefined ? row.packs + ' пач. · ' : '') +
                kg(row.quantity),
            ),
          ].join('\n'),
        };
      }}
    >
      {cancel ? (
        <p>{before}. Документ останется в истории.</p>
      ) : (
        <>
          {!!source.inactive.length && (
            <p role="alert">
              В архиве: {source.inactive.join(', ')}. Выберите действующие
              значения.
            </p>
          )}
          {kind === 'PACKING' ? (
            <ProductLines packing correction original={initial} />
          ) : kind === 'PACK_WRITE_OFF' ? (
            <ScrapFields />
          ) : kind === 'OVEN_LOAD' ? (
            <OvenLines correction />
          ) : kind === 'PRODUCTION' && source.ovenId ? (
            <>
              <p>
                {source.labels[source.ovenId]} ·{' '}
                {kg(field(initial, 'weight').replace(',', '.'))}
              </p>
              <input type="hidden" name="batch" value={source.ovenId} />
              <input
                type="hidden"
                name="batchLabel"
                value={source.labels[source.ovenId]}
              />
              <Directory
                type="product-types"
                label="Сушёная продукция"
                name="product"
              />
              <Weight label="Вес сырья до сушки, кг" />
              <Weight label="Вес продукции после сушки, кг" name="output" />
              <input
                type="hidden"
                name="batchNumber"
                value={field(initial, 'batchNumber')}
              />
            </>
          ) : kind === 'SHIPMENT' ? (
            <ProductLines correction />
          ) : kind === 'PRODUCTION' ? (
            <>
              <RawSelection production correction />
              <Weight label="Расход сырья, кг" />
              <Weight label="Вес выпуска, кг" name="output" />
              <BatchNumber manual />
            </>
          ) : kind === 'WRITE_OFF' ? (
            <ExpenseFields correction />
          ) : (
            <DocumentFields kind={kind} />
          )}
        </>
      )}
      <DraftInput.Consumer>
        {(fields) => (
          <label>
            {cancel ? 'Дата отмены' : 'Хозяйственная дата'}
            <input
              name="date"
              type="date"
              defaultValue={
                new URLSearchParams(fields).get('date') ?? effectiveDate
              }
              min={cancel ? effectiveDate : undefined}
              required
            />
          </label>
        )}
      </DraftInput.Consumer>
      <Reason
        label={cancel ? 'Причина отмены' : 'Причина корректировки'}
        name="correctionReason"
      />
    </PostingForm>
  );
}

type BuyerFilter = { value: string; apply: (value: string) => void };
function Period({
  buyer,
  search,
}: {
  buyer?: BuyerFilter;
  search?: string | undefined;
}) {
  const [params, setParams] = useSearchParams();
  return (
    <section className="panel period-filter">
      <ActionForm
        label={buyer ? 'Применить' : 'Применить период'}
        secondary
        action={async (values) => {
          const from = optionalDate(values, 'from'),
            to = optionalDate(values, 'to');
          if (from && to && from > to)
            throw new Error('Дата начала позже даты окончания');
          const next = new URLSearchParams(params);
          if (search !== undefined) {
            if (search) next.set('search', search);
            else next.delete('search');
          }
          for (const [key, value] of [
            ['dateFrom', from],
            ['dateTo', to],
          ] as const) {
            if (value) next.set(key, value);
            else next.delete(key);
          }
          buyer?.apply(field(values, 'buyer').trim());
          setParams(next);
        }}
      >
        {buyer && (
          <label className="shipment-buyer">
            Покупатель
            <input
              name="buyer"
              maxLength={120}
              defaultValue={buyer.value}
              placeholder="Название покупателя"
            />
          </label>
        )}
        <label>
          Дата с
          <input
            name="from"
            type="date"
            defaultValue={params.get('dateFrom') ?? ''}
          />
        </label>
        <label>
          Дата по
          <input
            name="to"
            type="date"
            defaultValue={params.get('dateTo') ?? ''}
          />
        </label>
      </ActionForm>
    </section>
  );
}

function shipmentStatus(params: URLSearchParams, shippingFirst: boolean) {
  return (
    params.get('status') ??
    (shippingFirst && params.get('view') !== 'all' && !params.has('batchId')
      ? 'SHIPPED'
      : '')
  );
}
function usePath(base: string, shippingFirst = false) {
  const [current] = useSearchParams();
  const params = new URLSearchParams(current);
  params.set('sort', 'desc');
  params.delete('document');
  if (base === '/shipments') {
    const status = shipmentStatus(params, shippingFirst);
    if (status) params.set('status', status);
    params.delete('view');
  }
  return `${base}?${params}`;
}
export function DocumentHistory({
  admin,
  kind,
  canPost,
  shippingFirst = false,
}: {
  kind: 'shipments' | 'write-offs';
  admin: boolean;
  canPost: boolean;
  shippingFirst?: boolean;
}) {
  const [params] = useSearchParams();
  const path = usePath(`/${kind}`, shippingFirst);
  const title = kind === 'shipments' ? 'Отгрузки' : 'Списания';
  return (
    <>
      <SectionHeading
        pinned={kind === 'shipments' && !params.has('document')}
        title={title}
        action={
          canPost && (
            <Link
              className={
                kind === 'shipments' ? 'button' : 'button secondary loss-link'
              }
              to={`/${kind}/new`}
            >
              {kind === 'shipments' ? (
                <Truck size={18} aria-hidden="true" />
              ) : (
                <Plus size={17} aria-hidden="true" />
              )}
              {kind === 'shipments' ? 'Новая отгрузка' : 'Новое списание'}
            </Link>
          )
        }
      />
      {params.has('batchId') && (
        <p>
          Выбран складской запас.{' '}
          <Link to={`/${kind}`}>Показать все документы</Link>
        </p>
      )}
      {kind === 'write-offs' && (
        <div className="tabs">
          <Link aria-current="true" to="/write-offs">
            Списания в кг
          </Link>
          <Link to="/packed-stock?view=history">Брак пачек</Link>
        </div>
      )}
      {kind === 'write-offs' && <Period />}
      {kind === 'shipments' ? (
        <ShipmentRows
          admin={admin}
          shippingFirst={shippingFirst}
          path={path}
          key={path}
        />
      ) : (
        <WriteOffRows admin={admin} key={path} path={path} />
      )}
    </>
  );
}
export const deliveryLabels = { SHIPPED: 'Отгружено', DELIVERED: 'Доставлено' };
const shipmentWeight = (row: Shipment) =>
  mass(row.items.reduce((n, item) => n + weightInGrams(item.weight), 0n));
function ReversalNote({ document }: { document?: { number: string } | null }) {
  return document ? (
    <small className="cell-note">Сторнировано: {document.number}</small>
  ) : null;
}

export function ShipmentFilters({
  buyer,
  counts,
  shippingFirst = false,
  search,
}: {
  buyer?: BuyerFilter;
  counts?: Record<string, number> | undefined;
  shippingFirst?: boolean;
  search?: string;
}) {
  const [params, setParams] = useSearchParams();
  const active = shipmentStatus(params, shippingFirst);
  const tabs = shippingFirst
    ? { ...deliveryLabels, '': 'Все' }
    : { '': 'Все', ...deliveryLabels };
  return (
    <>
      <div
        className={
          shippingFirst
            ? 'tabs shipment-tabs delivery-switch'
            : 'tabs shipment-tabs'
        }
        role="group"
        aria-label="Статус доставки"
      >
        {Object.entries(tabs).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={active === id}
            onClick={() => {
              const next = new URLSearchParams(params);
              if (id) next.set('status', id);
              else next.delete('status');
              if (shippingFirst && !id) next.set('view', 'all');
              else next.delete('view');
              if (search !== undefined) {
                if (search) next.set('search', search);
                else next.delete('search');
              }
              setParams(next);
            }}
          >
            {label}
            {shippingFirst && id === 'SHIPPED' && (
              <strong>{counts?.SHIPPED ?? '—'}</strong>
            )}
            {buyer && (
              <strong>
                {counts
                  ? id
                    ? counts[id]
                    : Object.values(counts).reduce((sum, n) => sum + n, 0)
                  : '—'}
              </strong>
            )}
          </button>
        ))}
      </div>
      <details className="shipment-period">
        <summary>
          <CalendarDays size={17} aria-hidden="true" />
          <span>
            {buyer && (buyer.value || 'Все покупатели') + ' · '}
            {params.has('dateFrom') || params.has('dateTo')
              ? [
                  params.get('dateFrom') &&
                    'С ' + displayDate(params.get('dateFrom')!),
                  params.get('dateTo') &&
                    'по ' + displayDate(params.get('dateTo')!),
                ]
                  .filter(Boolean)
                  .join(' ')
              : 'За всё время'}
          </span>
          <ChevronDown size={16} aria-hidden="true" />
        </summary>
        <Period buyer={buyer} search={search} />
      </details>
    </>
  );
}
function ShipmentRows({
  admin,
  path,
  shippingFirst,
}: {
  admin: boolean;
  path: string;
  shippingFirst: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const selected = params.get('document');
  const [confirmed, setConfirmed] = useState<string>();
  const [deliveredNumber, setDeliveredNumber] = useState<string>();
  const [confirming, setConfirming] = useState<Shipment>();
  const [delivering, setDelivering] = useState(false);
  const history = useList<Shipment>(path, !selected);
  const currentPage = useRef(history.result);
  useEffect(() => {
    currentPage.current = history.result;
  }, [history.result]);
  const detail = useList<Shipment>(
    '/shipments?sort=desc&search=' + encodeURIComponent(selected ?? ''),
    Boolean(selected),
  );
  const list = selected ? detail : history;
  const totals = history.result as
    | (typeof history.result & { counts?: Record<string, number> })
    | undefined;
  const select = (id: string) => {
    const next = new URLSearchParams(params);
    setConfirmed(undefined);
    setDeliveredNumber(undefined);
    if (id) next.set('document', id);
    else next.delete('document');
    setParams(next, { replace: !id });
  };
  const row = list.result?.items.find((r) => r.number === selected);
  const back = (
    <button type="button" className="secondary" onClick={() => select('')}>
      К отгрузкам
    </button>
  );
  if (selected && !row)
    return (
      <>
        {back}
        {list.error ? (
          <p role="alert">{list.error}</p>
        ) : (
          <p role="status">
            {list.result ? 'Отгрузка не найдена' : 'Загрузка отгрузки…'}
          </p>
        )}
        {list.error && (
          <button className="secondary" type="button" onClick={list.reload}>
            Повторить
          </button>
        )}
      </>
    );
  const justDelivered =
    row?.status === 'DELIVERED' && confirmed === row.operationId;
  if (row)
    return (
      <>
        {back}
        <section className="panel shipment-detail">
          {justDelivered && (
            <p className="delivery-success" role="status">
              Доставка подтверждена
            </p>
          )}
          <h2>
            {row.number} · {deliveryLabels[row.status]}
          </h2>
          <p>
            {displayDate(row.effectiveDate)} · {row.actor} ·{' '}
            {row.customerSnapshot}
          </p>
          <ul className="table-lines">
            {row.items.map((item) => (
              <li key={item.id}>
                <Link
                  to={
                    row.stockModel === 'PACKED'
                      ? '/packed-stock?search=' +
                        encodeURIComponent(item.article ?? '')
                      : '/product-batches/' + item.batchId
                  }
                >
                  {item.productSnapshot ?? item.batchSnapshot}
                </Link>
                {item.skuName && (
                  <>
                    {' '}
                    · {item.skuName} · арт. {item.article} · {item.packGrams} г
                    × {item.packs} пач.
                  </>
                )}{' '}
                · <strong>{kg(item.weight)}</strong>
              </li>
            ))}
          </ul>
          <p>
            {row.stockModel === 'PACKED'
              ? 'Готовые пачки'
              : 'Архивная отгрузка · списана сушёная масса'}
          </p>
          <h3>Итого {shipmentWeight(row)}</h3>
          <details className="delivery-events" open={admin}>
            <summary>История доставки</summary>
            <p>
              Отгружено · {stampTime(row.createdAt)} · {row.actor}
            </p>
            {row.delivery.map((e) => (
              <p key={e.id}>
                {actionLabels[e.action]} · {stampTime(e.at)} · {e.actor}
                {e.reason && ' · ' + e.reason}
              </p>
            ))}
          </details>
          {row.reversedBy ? (
            <p>Сторнировано: {row.reversedBy.number}</p>
          ) : (
            <>
              {justDelivered && (
                <div className="result-actions">
                  <Link
                    className="button"
                    replace
                    to="/shipments?status=SHIPPED"
                  >
                    К ожидающим доставки
                  </Link>
                  <Link
                    className="button secondary"
                    replace
                    to={shippingFirst ? '/shipments?view=all' : '/shipments'}
                  >
                    Ко всем отгрузкам
                  </Link>
                </div>
              )}
              <Delivery
                row={row}
                admin={admin}
                active={confirming === row}
                disabled={delivering}
                onBusy={setDelivering}
                onChange={setConfirming}
                reload={() => {
                  setConfirmed(row.operationId);
                  list.reload();
                }}
              />
              {admin && row.status === 'SHIPPED' && (
                <CorrectionActions id={row.operationId} direct />
              )}
            </>
          )}
        </section>
      </>
    );
  return (
    <>
      <ShipmentFilters
        shippingFirst={shippingFirst}
        counts={totals?.counts}
        search={list.search}
      />
      <ListControls list={list} placeholder="Номер или покупатель" />
      {deliveredNumber && (
        <p className="delivery-success" role="status">
          Доставка подтверждена · {deliveredNumber}
        </p>
      )}
      <DataTable
        layout="shipment"
        label="История отгрузок"
        rows={list.result?.items ?? []}
        identify={(row) => row.operationId}
        onRowClick={(row) => select(row.number)}
        columns={[
          {
            label: 'Документ',
            cell: (r) => (
              <>
                <button
                  type="button"
                  className="shipment-number"
                  onClick={() => select(r.number)}
                >
                  {r.number}
                </button>
                <ReversalNote document={r.reversedBy} />
              </>
            ),
          },
          { label: 'Дата', cell: (r) => displayDate(r.effectiveDate) },
          { label: 'Покупатель', cell: (r) => r.customerSnapshot },
          { label: 'Вес', cell: (r) => <strong>{shipmentWeight(r)}</strong> },
          { label: 'Позиций', cell: (r) => r.items.length },
          {
            label: 'Статус',
            cell: (r) => (
              <span
                className={
                  'status-chip ' +
                  (r.reversedBy
                    ? ''
                    : r.status === 'DELIVERED'
                      ? 'delivered'
                      : 'waiting')
                }
              >
                {deliveryLabels[r.status]}
              </span>
            ),
          },
          {
            label: 'Сотрудник',
            cell: (r) => (
              <>
                {r.actor}
                {shippingFirst && !r.reversedBy && r.status === 'SHIPPED' && (
                  <div
                    className="delivery-quick"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <Delivery
                      row={r}
                      admin={admin}
                      active={confirming === r}
                      disabled={delivering}
                      onBusy={setDelivering}
                      onChange={(next) => {
                        setConfirming(next);
                        setDeliveredNumber(undefined);
                      }}
                      reload={() => {
                        // A response for a previous search must not change the current page.
                        if (currentPage.current !== list.result) {
                          history.reload();
                          return;
                        }
                        setDeliveredNumber(r.number);
                        if (
                          list.page > 1 &&
                          list.result?.items.length === 1 &&
                          shipmentStatus(params, shippingFirst) === 'SHIPPED'
                        )
                          list.setPage(list.page - 1);
                        else list.reload();
                      }}
                    />
                  </div>
                )}
              </>
            ),
          },
        ]}
      />
      <ListPagination list={list} />
    </>
  );
}
const stampTime = (value: string) =>
  new Date(value).toLocaleString('ru-BY', { timeZone: 'Europe/Minsk' });
function Delivery({
  row,
  admin,
  reload,
  onChange,
  disabled,
  active,
  onBusy,
}: {
  row: Shipment;
  admin: boolean;
  reload: () => void;
  onChange: (next: Shipment | undefined) => void;
  disabled: boolean;
  active: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const access = useContext(DraftAccess);
  const delivered = row.status === 'DELIVERED';
  if (delivered && !admin) return null;
  if (!access?.online)
    return <p>Изменить статус можно после подключения к серверу.</p>;
  const label = delivered
    ? 'Снять подтверждение доставки'
    : 'Подтвердить доставку';
  if (!active)
    return (
      <button
        type="button"
        disabled={disabled}
        className={delivered ? 'cancel-action' : undefined}
        onClick={() => onChange(row)}
      >
        {label}
      </button>
    );
  return (
    <ActionForm
      label={label}
      danger={delivered}
      extraAction={
        <button
          className="cancel-action"
          type="button"
          onClick={() => onChange(undefined)}
        >
          Отмена
        </button>
      }
      action={async (values) => {
        onBusy(true);
        try {
          await api(
            '/shipments/' + row.operationId + '/delivery',
            'POST',
            {
              status: delivered ? 'SHIPPED' : 'DELIVERED',
              revision: row.delivery.length,
              ...(delivered
                ? { reason: requiredReason(values, 'reason') }
                : {}),
            },
            undefined,
            access.userId,
          );
          onChange(undefined);
          reload();
        } finally {
          onBusy(false);
        }
      }}
    >
      <p>
        {label} по документу {row.number}? Остатки не изменятся.
      </p>
      {delivered && <Reason label="Причина снятия подтверждения" />}
    </ActionForm>
  );
}
function WriteOffRows({ admin, path }: { admin: boolean; path: string }) {
  const list = useList<WriteOff>(path);
  return (
    <>
      <ListControls list={list} />
      <DataTable
        label="История списаний"
        rows={list.result?.items ?? []}
        identify={(row) => row.operationId}
        columns={[
          {
            label: 'Документ',
            cell: (row) => (
              <>
                <strong>{row.number}</strong>
                {row.isDefect && (
                  <small className="cell-note">
                    {row.kind === 'RAW'
                      ? 'Брак сырья'
                      : 'Брак сушёной продукции'}
                  </small>
                )}
                {admin && !row.reversedBy && (
                  <CorrectionActions id={row.operationId} />
                )}
                <ReversalNote document={row.reversedBy} />
              </>
            ),
          },
          { label: 'Дата', cell: (row) => displayDate(row.effectiveDate) },
          { label: 'Сотрудник', cell: (row) => row.actor },
          {
            label: 'Причина',
            cell: (row) => row.reason,
          },
          {
            label: 'Запас',
            cell: (row) => (
              <>
                {row.batchSnapshot} · {kg(row.weight)}
              </>
            ),
          },
        ]}
      />
      <ListPagination list={list} />
    </>
  );
}
export function Corrections() {
  const [params] = useSearchParams();
  const [history, setHistory] = useState(false);
  const path =
    usePath('/admin/operations') +
    (history || params.has('operationId') ? '' : '&activeOnly=true');
  const list = useList<Correction>(path);
  return (
    <>
      <SectionHeading
        title="Операции и корректировки"
        action={
          <div className="heading-actions">
            <Link className="button secondary" to="/admin/operations/new">
              Провести задним числом
            </Link>
          </div>
        }
      />
      {params.has('operationId') && (
        <Link to="/admin/corrections">Все операции</Link>
      )}
      <Period />
      {!params.has('operationId') && (
        <label className="check">
          <input
            type="checkbox"
            checked={history}
            onChange={(e) => setHistory(e.target.checked)}
          />
          Показать отменённые документы и историю изменений
        </label>
      )}
      {params.has('operationId') &&
        list.result?.items
          .filter((row) => !row.correction)
          .map((row) => (
            <DocumentSnapshot key={row.operationId} id={row.operationId} />
          ))}
      <ListControls list={list} />
      <DataTable
        layout="document"
        label="Операции и корректировки"
        rows={list.result?.items ?? []}
        identify={(row) => row.operationId}
        columns={[
          {
            label: 'Документ',
            cell: (row) => (
              <>
                <Link to={'?operationId=' + row.operationId}>{row.number}</Link>{' '}
                · {operationLabel(row.kind)}
                <ReversalNote document={row.reversedBy} />
              </>
            ),
          },
          { label: 'Дата', cell: (row) => displayDate(row.effectiveDate) },
          { label: 'Сотрудник', cell: (row) => row.actor },
          {
            label: 'Корректировка',
            cell: (row) =>
              row.correction ? (
                <>
                  <p>{row.correction.reason}</p>
                  <div className="document-links">
                    <Link
                      to={`?operationId=${row.correction.originalOperationId}`}
                    >
                      Исходный документ
                    </Link>
                    {row.correction.replacementOperationId && (
                      <Link
                        to={`?operationId=${row.correction.replacementOperationId}`}
                      >
                        Новый документ
                      </Link>
                    )}
                  </div>
                </>
              ) : row.reversedBy ? (
                '—'
              ) : (
                <CorrectionActions id={row.operationId} />
              ),
          },
        ]}
      />
      <ListPagination list={list} />
    </>
  );
}
type Event = {
  id: string;
  action: string;
  createdAt: string;
  actorId?: string;
  actor?: { displayName: string };
  safeDetails: { number?: string; reason?: string; effectiveDate?: string };
};
export const actionLabels: Record<string, string> = {
  RECEIPT_POSTED: 'Приём проведён',
  PACKING_POSTED: 'Фасовка проведена',
  PACK_WRITE_OFF_POSTED: 'Брак пачек списан',
  OVEN_LOAD_POSTED: 'Сырьё отправлено в печь',
  PRODUCTION_POSTED: 'Выпуск проведён',
  DELIVERY_CONFIRMED: 'Доставка подтверждена',
  DELIVERY_REVOKED: 'Подтверждение доставки снято',
  SHIPMENT_POSTED: 'Отгрузка проведена',
  WRITE_OFF_POSTED: 'Списание проведено',
  CORRECTION_POSTED: 'Сторно проведено',
  LOGIN_SUCCEEDED: 'Вход',
  LOGIN_FAILED: 'Отказ во входе',
  LOGOUT: 'Выход',
  PASSWORD_CHANGED: 'Смена пароля',
  PASSWORD_RESET: 'Сброс пароля',
  USER_CREATED: 'Создание сотрудника',
  USER_UPDATED: 'Изменение сотрудника',
  DIRECTORY_CREATED: 'Создание записи справочника',
  DIRECTORY_UPDATED: 'Изменение записи справочника',
  ADMIN_BOOTSTRAPPED: 'Создание первого администратора',
  REPORT_EXPORTED: 'Экспорт отчёта',
};
const detailNames: Record<string, string> = {
  number: 'Документ',
  reason: 'Причина',
  effectiveDate: 'Дата операции',
  name: 'Название',
  weight: 'Вес, кг',
  status: 'Статус',
  active: 'Активность',
  login: 'Логин',
  type: 'Тип',
  format: 'Формат',
  rows: 'Строк',
  displayName: 'Сотрудник',
  article: 'Артикул',
  packs: 'Пачек',
  packGrams: 'Вес пачки, г',
};
export function AuditHistory() {
  const [params, setParams] = useSearchParams();
  const path = usePath('/audit');
  const list = useList<Event>(path);
  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next);
    list.setPage(1);
  };
  return (
    <>
      <SectionHeading title="Аудит" />
      <Period />
      <div className="list-filters">
        <SelectField
          label="Действие"
          items={{ '': 'Все действия', ...actionLabels }}
          value={params.get('action') ?? ''}
          onChange={(id) => setFilter('action', id)}
        />
        {params.has('actorId') && (
          <button
            className="secondary"
            onClick={() => setFilter('actorId', '')}
          >
            Все сотрудники
          </button>
        )}
      </div>
      <ListControls list={list} />
      <DataTable
        label="Журнал аудита"
        rows={list.result?.items ?? []}
        identify={(row) => row.id}
        columns={[
          {
            label: 'Действие',
            cell: (row) => (
              <strong>
                {actionLabels[row.action] ?? row.action}
                {row.safeDetails.number ? ` · ${row.safeDetails.number}` : ''}
              </strong>
            ),
          },
          {
            label: 'Сотрудник',
            cell: (row) =>
              row.actorId ? (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setFilter('actorId', row.actorId!)}
                >
                  {row.actor?.displayName ?? 'Сотрудник'}
                </button>
              ) : (
                '—'
              ),
          },
          {
            label: 'Время',
            cell: (row) =>
              new Date(row.createdAt).toLocaleString('ru-RU', {
                timeZone: 'Europe/Minsk',
              }),
          },
          {
            label: 'Детали',
            cell: (row) => (
              <>
                {row.safeDetails.reason && (
                  <p>Причина: {row.safeDetails.reason}</p>
                )}
                {row.safeDetails.effectiveDate && (
                  <p>
                    Хозяйственная дата:{' '}
                    {displayDate(row.safeDetails.effectiveDate)}
                  </p>
                )}
                {Object.keys(row.safeDetails).length > 0 && (
                  <details>
                    <summary>Детали изменения</summary>
                    <dl className="audit-fields">
                      {Object.entries(row.safeDetails)
                        .filter(
                          ([, value]) =>
                            value != null && typeof value !== 'object',
                        )
                        .map(([key, value]) => (
                          <div key={key}>
                            <dt>{detailNames[key] ?? key}</dt>
                            <dd>{String(value)}</dd>
                          </div>
                        ))}
                    </dl>
                    <details>
                      <summary>Технические сведения</summary>
                      <pre className="audit-details">
                        {JSON.stringify(row.safeDetails, null, 2)}
                      </pre>
                    </details>
                  </details>
                )}
              </>
            ),
          },
        ]}
      />
      <ListPagination list={list} />
    </>
  );
}
