import { useContext, useEffect, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { Plus } from 'lucide-react';
import { productionWeightError } from '@bobik/shared/weight';
import { DataTable, SectionHeading } from '../components/workspace';
import { api, type Entry } from '../lib/api';
import { ActionForm, message, field, RequiredField } from './access/forms';
import { ListControls, useList } from './access/admin';
import {
  RawSelection,
  PostingForm,
  BatchNumber,
  CorrectionActions,
  useCorrectionIntent,
  DraftText,
  Picker,
  batchTitle,
  directoryTitle,
  displayDate,
  kg,
  weight,
  type Batch,
} from './inventory';
import { DraftInput, DraftAccess } from '../lib/drafts';

type Kind = 'RECEIPT' | 'PRODUCTION' | 'SHIPMENT' | 'WRITE_OFF';
const labels: Record<Kind, string> = {
  RECEIPT: 'Приём',
  PRODUCTION: 'Выпуск',
  SHIPMENT: 'Отгрузка',
  WRITE_OFF: 'Списание',
};
const operationLabel = (kind: string) =>
  kind === 'CORRECTION' ? 'Сторно' : (labels[kind as Kind] ?? kind);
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
  batchId: string;
  batchSnapshot: string;
  weight: string;
  reason: string;
};
type Correction = Stamp & {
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

function ShipmentFields() {
  const path = '/skus';
  const first = useList<{
    id: string;
    article: string;
    name: string;
    packGrams: number;
  }>(path, useContext(DraftAccess)?.online ?? true);
  const initial = new URLSearchParams(useContext(DraftInput));
  const saved = initial.getAll('shipmentRow').map(Number);
  const [rows, setRows] = useState(saved.length ? saved : [0]);
  const nextRow = Math.max(...saved, ...rows) + 1;
  return (
    <>
      <Directory type="customers" label="Получатель" name="customer" />
      {rows.map((id, index) => (
        <fieldset className="form-fields stock-line" key={id}>
          <legend>Товар {index + 1}</legend>
          <input type="hidden" name="shipmentRow" value={id} />
          <Picker
            path={path}
            shared={first}
            title={(item) =>
              item.article + ' · ' + item.name + ' · ' + item.packGrams + ' г'
            }
            label={'Товар ' + (index + 1)}
            name={'sku-' + id}
          />
          <RequiredField label={'Количество пачек ' + (index + 1)}>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              max={2147483647}
              name={'packs-' + id}
              required
              defaultValue={initial.get('packs-' + id) ?? ''}
            />
          </RequiredField>
          {rows.length > 1 && (
            <button
              type="button"
              data-draft-row
              className="secondary"
              onClick={() => setRows(rows.filter((row) => row !== id))}
            >
              Убрать строку {index + 1}
            </button>
          )}
        </fieldset>
      ))}
      <button
        type="button"
        data-draft-row
        className="secondary"
        disabled={rows.length >= 100}
        onClick={() => setRows([...rows, nextRow])}
      >
        Добавить товар
      </button>
    </>
  );
}

function DocumentFields({ kind }: { kind: Kind }) {
  if (kind === 'SHIPMENT') return <ShipmentFields />;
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
      <label>
        Тип партии
        <select
          name="batchKind"
          value={kind}
          onChange={(event) =>
            setKind(event.target.value as Batch['kind'] | '')
          }
        >
          <option value="">Все партии</option>
          <option value="RAW">Сырьё</option>
          <option value="PRODUCT">Продукция</option>
        </select>
      </label>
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
  if (kind === 'SHIPMENT') {
    const ids = values.getAll('shipmentRow');
    const items = ids.map((id) => ({
      skuId: field(values, 'sku-' + id),
      packs: Number(field(values, 'packs-' + id)),
    }));
    if (new Set(items.map((x) => x.skuId)).size !== items.length)
      throw new Error('Выберите разные товары');
    return {
      kind,
      payload: { customerId: field(values, 'customer'), items, effectiveDate },
      summary:
        field(values, 'customerLabel') +
        ' · ' +
        ids
          .map(
            (id) =>
              field(values, 'sku-' + id + 'Label') +
              ' × ' +
              field(values, 'packs-' + id) +
              ' пач.',
          )
          .join('; '),
    };
  }
  if (kind === 'WRITE_OFF') {
    const quantity = weight(values, 'weight');
    const reason = requiredReason(values, 'reason');
    return {
      kind,
      payload: {
        batchId: field(values, 'batch'),
        weight: quantity,
        reason,
        effectiveDate,
      },
      summary: `${field(values, 'batchLabel')} · ${kg(quantity)}. Причина: ${reason}`,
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

function ExpenseFields({ only }: { only?: Batch['kind'] }) {
  const fields = useContext(DraftInput);
  const saved = new URLSearchParams(fields).get('batchKind');
  const [kind, setKind] = useState(
    only ?? (saved === 'PRODUCT' ? 'PRODUCT' : 'RAW'),
  );
  return (
    <>
      {only ? (
        <input type="hidden" name="batchKind" value={only} />
      ) : (
        <label>
          Что списать
          <select
            name="batchKind"
            value={kind}
            onChange={(e) => setKind(e.target.value as Batch['kind'])}
          >
            <option value="RAW">Сырьё</option>
            <option value="PRODUCT">Сушёная продукция</option>
          </select>
        </label>
      )}
      <DraftInput.Provider value={kind === saved ? fields : []}>
        {kind === 'RAW' ? (
          <RawSelection />
        ) : (
          <BatchChoice kind="PRODUCT" label="Сушёная продукция" name="batch" />
        )}
      </DraftInput.Provider>
      <Weight />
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
  return (
    <PostingForm
      mode={kind === 'SHIPMENT' ? 'shipments' : 'write-offs'}
      title={kind === 'SHIPMENT' ? 'Новая отгрузка' : 'Новое списание'}
      note="Дата проведения — текущий день по Минску."
      prepare={async (values) => {
        const document = makeDocument(kind, values);
        return { body: document.payload, summary: document.summary };
      }}
    >
      {kind === 'WRITE_OFF' ? (
        <ExpenseFields only={only} />
      ) : (
        <ShipmentFields />
      )}
    </PostingForm>
  );
}

function KindFields() {
  const [kind, setKind] = useState<Kind>('RECEIPT');
  return (
    <>
      <label>
        Вид операции
        <select
          name="kind"
          value={kind}
          onChange={(event) => setKind(event.target.value as Kind)}
        >
          {Object.entries(labels).map(([name, label]) => (
            <option value={name} key={name}>
              {label}
            </option>
          ))}
        </select>
      </label>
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
    | { kind: 'WRITE_OFF'; payload: Line & { reason: string } }
  );
};
function initialFields({ document, labels, batchKind }: Original) {
  const values = new FormData();
  function select(name: string, id: string) {
    values.set(name, id);
    values.set(name + 'Label', labels[id] ?? id);
  }
  function amount(name: string, value: string) {
    values.set(name, value.replace('.', ','));
  }
  if (document.payload.batchNumber)
    values.set('batchNumber', document.payload.batchNumber);
  switch (document.kind) {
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
        values.set('packs-' + index, String(item.packs));
      });
      break;
    case 'WRITE_OFF':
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
function EditOriginal({ id, cancel }: { id: string; cancel: boolean }) {
  const intent = useCorrectionIntent();
  const [recovering] = useState(Boolean(intent?.uncertain));
  const [source, setSource] = useState<Original>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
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
  }, [id]);
  const title = cancel ? 'Отменить операцию' : 'Корректировка операции';
  const confirmLabel = cancel ? 'Подтвердить отмену' : 'Сохранить изменения';
  if (!source) {
    if (recovering)
      return (
        <PostingForm
          mode="corrections"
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
  if (source.legacy && !cancel)
    return (
      <p>
        В старом документе отсутствуют сведения о пачках. Доступна только полная
        отмена. <Link to="/admin/corrections">К журналу</Link>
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
      title={title}
      confirmLabel={confirmLabel}
      note={
        labels[kind] + ' ' + source.number + ' · ' + displayDate(effectiveDate)
      }
      prepare={async (values) => {
        const reason = requiredReason(values, 'correctionReason');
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
          balances: { number: string; quantity: string }[];
        }>('/corrections/preview', 'POST', body);
        return {
          body: { ...body, previewVersion: estimated.previewVersion },
          summary: [
            'Было: ' + displayDate(effectiveDate) + ' · ' + before,
            '→ Стало: ' +
              displayDate(date) +
              ' · ' +
              (replacement?.summary ?? 'Операция отменена'),
            'Причина: ' + reason,
            '',
            'Остатки после подтверждения',
            ...estimated.balances.map(
              (row) =>
                (row.number.startsWith('Предпросмотр')
                  ? 'Новая партия'
                  : row.number) +
                ' — ' +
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
          <DraftInput.Provider
            value={Array.from(initial, ([name, value]): [string, string] => [
              name,
              String(value),
            ])}
          >
            <DocumentFields kind={kind} />
          </DraftInput.Provider>
        </>
      )}
      <label>
        {cancel ? 'Дата отмены' : 'Хозяйственная дата'}
        <input
          name="date"
          type="date"
          defaultValue={effectiveDate}
          min={cancel ? effectiveDate : undefined}
          required
        />
      </label>
      <Reason
        label={cancel ? 'Причина отмены' : 'Причина корректировки'}
        name="correctionReason"
      />
    </PostingForm>
  );
}

function Period() {
  const [params, setParams] = useSearchParams();
  return (
    <section className="panel period-filter">
      <ActionForm
        label="Применить период"
        secondary
        action={async (values) => {
          const from = optionalDate(values, 'from'),
            to = optionalDate(values, 'to');
          if (from && to && from > to)
            throw new Error('Дата начала позже даты окончания');
          const next = new URLSearchParams(params);
          for (const [key, value] of [
            ['dateFrom', from],
            ['dateTo', to],
          ] as const) {
            if (value) next.set(key, value);
            else next.delete(key);
          }
          setParams(next);
        }}
      >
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

function usePath(base: string) {
  const [current] = useSearchParams();
  const params = new URLSearchParams(current);
  params.set('sort', 'desc');
  return `${base}?${params}`;
}
export function DocumentHistory({
  admin,
  kind,
  canPost,
}: {
  kind: 'shipments' | 'write-offs';
  admin: boolean;
  canPost: boolean;
}) {
  const [params] = useSearchParams();
  const path = usePath(`/${kind}`);
  const title = kind === 'shipments' ? 'Отгрузки' : 'Списания';
  return (
    <>
      <SectionHeading
        title={title}
        action={
          canPost && (
            <Link className="button" to={`/${kind}/new`}>
              <Plus size={17} aria-hidden="true" />{' '}
              {kind === 'shipments' ? 'Новая отгрузка' : 'Новое списание'}
            </Link>
          )
        }
      />
      {params.has('batchId') && (
        <p>
          Выбрана партия. <Link to={`/${kind}`}>Показать все партии</Link>
        </p>
      )}
      <Period />
      <DocumentRows admin={admin} key={path} path={path} kind={kind} />
    </>
  );
}
function DocumentRows({
  admin,
  path,
  kind,
}: {
  admin: boolean;
  path: string;
  kind: 'shipments' | 'write-offs';
}) {
  const list = useList<Shipment | WriteOff>(path);
  return (
    <>
      <ListControls list={list} />
      <DataTable
        label={kind === 'shipments' ? 'История отгрузок' : 'История списаний'}
        rows={list.result?.items ?? []}
        identify={(row) => row.operationId}
        columns={[
          {
            label: 'Документ',
            cell: (row) => (
              <>
                <strong>{row.number}</strong>
                {admin && !row.reversedBy && (
                  <CorrectionActions id={row.operationId} />
                )}
                {row.reversedBy && (
                  <small className="cell-note">
                    Сторнировано: {row.reversedBy.number}
                  </small>
                )}
              </>
            ),
          },
          { label: 'Дата', cell: (row) => displayDate(row.effectiveDate) },
          { label: 'Сотрудник', cell: (row) => row.actor },
          {
            label: kind === 'shipments' ? 'Получатель' : 'Причина',
            cell: (row) => ('items' in row ? row.customerSnapshot : row.reason),
          },
          {
            label: kind === 'shipments' ? 'Товары' : 'Запас',
            cell: (row) =>
              'items' in row ? (
                <ul className="table-lines">
                  {row.items.map((item) => (
                    <li key={item.id}>
                      <Link to={`/product-batches/${item.batchId}`}>
                        {item.batchSnapshot}
                      </Link>{' '}
                      {item.article && (
                        <>
                          {item.article} · {item.skuName} · {item.packs} ×{' '}
                          {item.packGrams} г
                        </>
                      )}{' '}
                      · {kg(item.weight)}
                    </li>
                  ))}
                </ul>
              ) : (
                <>
                  {row.batchSnapshot} · {kg(row.weight)}
                </>
              ),
          },
        ]}
      />
    </>
  );
}
export function Corrections() {
  const [params] = useSearchParams();
  const path = usePath('/admin/operations');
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
      <ListControls list={list} />
      <DataTable
        label="Операции и корректировки"
        rows={list.result?.items ?? []}
        identify={(row) => row.operationId}
        columns={[
          {
            label: 'Документ',
            cell: (row) => (
              <>
                <strong>{row.number}</strong> · {operationLabel(row.kind)}
                {row.reversedBy && (
                  <small className="cell-note">
                    Сторнировано: {row.reversedBy.number}
                  </small>
                )}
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
  PRODUCTION_POSTED: 'Выпуск проведён',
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
        <label>
          Действие
          <select
            value={params.get('action') ?? ''}
            onChange={(event) => setFilter('action', event.target.value)}
          >
            <option value="">Все действия</option>
            {Object.entries(actionLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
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
                    <pre className="audit-details">
                      {JSON.stringify(row.safeDetails, null, 2)}
                    </pre>
                  </details>
                )}
              </>
            ),
          },
        ]}
      />
    </>
  );
}
