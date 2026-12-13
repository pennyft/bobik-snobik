import { useContext, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Plus } from 'lucide-react';
import { productionWeightError } from '@bobik/shared/weight';
import { DataTable, SectionHeading } from '../components/workspace';
import { api, type Entry } from '../lib/api';
import { ActionForm, field, RequiredField } from './access/forms';
import { ListControls, useList } from './access/admin';
import {
  PostingForm,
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
  const path = '/batches?available=true&kind=PRODUCT';
  const first = useList<Batch>(path, useContext(DraftAccess)?.online ?? true);
  const saved = new URLSearchParams(useContext(DraftInput))
    .getAll('shipmentRow')
    .map(Number);
  const [rows, setRows] = useState(saved.length ? saved : [0]);
  return (
    <>
      <Directory type="customers" label="Получатель" name="customer" />
      {rows.map((id, index) => (
        <fieldset className="form-fields stock-line" key={id}>
          <legend>Партия {index + 1}</legend>
          <input type="hidden" name="shipmentRow" value={id} />
          <Picker<Batch>
            path={path}
            shared={first}
            title={batchTitle}
            label={`Партия продукции ${index + 1}`}
            name={`batch-${id}`}
          />
          <Weight label={`Вес строки ${index + 1}, кг`} name={`weight-${id}`} />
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
        onClick={() => setRows([...rows, Math.max(...rows) + 1])}
      >
        Добавить партию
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
        <Directory type="material-types" label="Вид сырья" name="material" />
        <Directory type="suppliers" label="Поставщик" name="supplier" />
        <Weight />
      </>
    );
  return (
    <>
      <BatchChoice kind="RAW" label="Партия сырья" name="batch" />
      <Directory type="product-types" label="Вид продукции" name="product" />
      <Weight label="Расход сырья, кг" />
      <Weight label="Вес выпуска, кг" name="output" />
    </>
  );
}

function WriteOffFields() {
  const saved = new URLSearchParams(useContext(DraftInput)).get('batchKind');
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
      <BatchChoice
        key={kind}
        kind={kind || undefined}
        label="Партия"
        name="batch"
      />
      <Weight />
      <Reason />
    </>
  );
}

function makeDocument(kind: Kind, values: FormData, effectiveDate?: string) {
  if (kind === 'SHIPMENT') {
    const items = values.getAll('shipmentRow').map((id) => ({
      batchId: field(values, `batch-${id}`),
      weight: weight(values, `weight-${id}`),
    }));
    if (new Set(items.map((row) => row.batchId)).size !== items.length)
      throw new Error('Выберите разные партии');
    return {
      kind,
      payload: { customerId: field(values, 'customer'), items, effectiveDate },
      summary: `${field(values, 'customerLabel')} · ${values
        .getAll('shipmentRow')
        .map(
          (id) =>
            `${field(values, `batch-${id}Label`)}: ${kg(weight(values, `weight-${id}`))}`,
        )
        .join('; ')}`,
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
  if (kind === 'RECEIPT')
    return {
      kind,
      payload: {
        materialTypeId: field(values, 'material'),
        supplierId: field(values, 'supplier'),
        weight: weight(values, 'weight'),
        effectiveDate,
      },
      summary: `${field(values, 'materialLabel')} · ${kg(weight(values, 'weight'))} · ${field(values, 'supplierLabel')}`,
    };
  const consumed = weight(values, 'weight');
  const produced = weight(values, 'output');
  const error = productionWeightError(consumed, produced);
  if (error) throw new Error(error);
  return {
    kind,
    payload: {
      inputs: [{ batchId: field(values, 'batch'), weight: consumed }],
      outputs: [
        {
          productTypeId: field(values, 'product'),
          weight: produced,
        },
      ],
      effectiveDate,
    },
    summary: `${field(values, 'batchLabel')} · расход ${kg(consumed)} · выпуск ${kg(produced)}`,
  };
}

export function ExpenseForm({ kind }: { kind: 'SHIPMENT' | 'WRITE_OFF' }) {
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
      <DocumentFields kind={kind} />
    </PostingForm>
  );
}

function KindFields({ replacement = false }: { replacement?: boolean }) {
  const [kind, setKind] = useState<Kind | ''>(replacement ? '' : 'RECEIPT');
  return (
    <>
      <label>
        {replacement ? 'Новый документ после сторно' : 'Вид операции'}
        <select
          name="kind"
          value={kind}
          onChange={(event) => setKind(event.target.value as Kind | '')}
        >
          {replacement && <option value="">Только сторно</option>}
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
          {replacement && (
            <label>
              Дата нового документа
              <input type="date" name="replacementDate" />
            </label>
          )}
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

export function CorrectionForm() {
  return (
    <PostingForm
      mode="corrections"
      title="Корректировка операции"
      note="Сторно добавляет обратные движения. Исходный документ сохраняется в истории."
      prepare={async (values) => {
        const kind = field(values, 'kind') as Kind | '';
        const replacement = kind
          ? makeDocument(kind, values, optionalDate(values, 'replacementDate'))
          : undefined;
        const reason = requiredReason(values, 'correctionReason');
        const body = {
          originalOperationId: field(values, 'original'),
          reason,
          effectiveDate: optionalDate(values, 'date'),
          replacement: replacement && {
            kind: replacement.kind,
            payload: replacement.payload,
          },
        };
        const estimated = await api<{
          balances: { number: string; quantity: string }[];
        }>('/corrections/preview', 'POST', body);
        return {
          body,
          summary: `${field(values, 'originalLabel')}. Причина: ${reason}. Предварительные остатки: ${estimated.balances
            .map(
              (row) =>
                `${row.number.startsWith('Предпросмотр') ? 'новая партия' : row.number} — ${kg(row.quantity)}`,
            )
            .join('; ')}.`,
        };
      }}
    >
      <Picker<Source>
        path="/admin/operations?sort=desc"
        eligible={(row) => row.kind !== 'CORRECTION' && !row.reversedBy}
        label="Исходная операция"
        name="original"
        title={(row) =>
          `${row.number} · ${operationLabel(row.kind)} · ${displayDate(row.effectiveDate)}`
        }
      />
      <label>
        Дата сторно, по умолчанию сегодня
        <input name="date" type="date" />
      </label>
      <Reason label="Причина корректировки" name="correctionReason" />
      <KindFields replacement />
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
  kind,
  canPost,
}: {
  kind: 'shipments' | 'write-offs';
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
      <DocumentRows key={path} path={path} kind={kind} />
    </>
  );
}
function DocumentRows({
  path,
  kind,
}: {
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
            label: 'Партии',
            cell: (row) =>
              'items' in row ? (
                <ul className="table-lines">
                  {row.items.map((item) => (
                    <li key={item.batchId}>
                      <Link to={`/product-batches/${item.batchId}`}>
                        {item.batchSnapshot}
                      </Link>{' '}
                      · {item.productSnapshot} · {kg(item.weight)}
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
            <Link className="button" to="/admin/corrections/new">
              Оформить корректировку
            </Link>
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
              ) : (
                '—'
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
