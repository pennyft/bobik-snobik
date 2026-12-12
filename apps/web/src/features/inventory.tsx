import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { normalizeWeightInput, weightSchema } from '@bobik/shared/weight';
import { api, RequestError, type Entry } from '../lib/api';
import { ListControls, useList } from './access/admin';
import { ActionForm, field, message } from './access/forms';

export type Batch = {
  id: string;
  number: string;
  name: string;
  quantity: string;
  effectiveDate: string;
  kind: 'RAW' | 'PRODUCT';
  status: keyof typeof statuses;
};
type Trace = { batchId: string; batchSnapshot: string; weight?: string };
type Detail = Batch & {
  receipt?: { supplierSnapshot: string; weight: string };
  sources?: Trace[];
  products?: Trace[];
};
type Movement = {
  id: string;
  number: string;
  kind: string;
  delta: string;
  effectiveDate: string;
  actor: string;
  reason?: string;
  reversedBy?: string;
};
type Run = {
  operationId: string;
  number: string;
  effectiveDate: string;
  inputs: (Trace & { weight: string })[];
  outputs: (Trace & { weight: string; productSnapshot: string })[];
};
type Posted = {
  operationId: string;
  number: string;
  balances: { batchId: string; number: string; quantity: string }[];
};
type Intent = {
  key: string;
  mode: PostingMode;
  body: object;
  summary: string;
  uncertain?: boolean;
};
const statuses = {
  RECEIVED: 'Принята',
  IN_PROGRESS: 'В работе',
  CONSUMED: 'Израсходована',
  IN_STOCK: 'На складе',
  DEPLETED: 'Остаток исчерпан',
  SHIPPED: 'Отгружена',
};
export const kg = (value: string) => `${value.replace('.', ',')} кг`;
export const displayDate = (value: string) =>
  value.split('-').reverse().join('.');
const kindUrl = (kind: Batch['kind']) =>
  kind === 'RAW' ? '/raw-batches' : '/product-batches';
export type PostingMode =
  | 'receipts'
  | 'production'
  | 'shipments'
  | 'write-offs'
  | 'admin/operations'
  | 'corrections';
const modeUrl = (mode: PostingMode) =>
  ({
    receipts: '/raw-batches/new',
    production: '/production/new',
    shipments: '/shipments/new',
    'write-offs': '/write-offs/new',
    'admin/operations': '/admin/operations/new',
    corrections: '/admin/corrections/new',
  })[mode];
const storage = createContext<{
  intent?: Intent;
  setIntent: (value?: Intent) => void;
} | null>(null);

export function InventoryState({ children }: { children: ReactNode }) {
  const [intent, setIntent] = useState<Intent>();
  useEffect(() => {
    if (!intent?.uncertain) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [intent?.uncertain]);
  return (
    <storage.Provider value={{ intent, setIntent }}>
      {children}
    </storage.Provider>
  );
}

export function PendingInventory() {
  const intent = useContext(storage)?.intent;
  return (
    intent?.uncertain && (
      <p role="status">
        Проверяем статус операции.{' '}
        <Link to={modeUrl(intent.mode)}>Вернуться к проверке</Link>
      </p>
    )
  );
}

export function Batches({
  kind,
  canPost,
}: {
  kind: Batch['kind'];
  canPost: boolean;
}) {
  const [status, setStatus] = useState('');
  const raw = kind === 'RAW';
  return (
    <>
      <h1>{raw ? 'Партии сырья' : 'Готовая продукция'}</h1>
      {canPost && (
        <Link
          className="button"
          to={raw ? '/raw-batches/new' : '/production/new'}
        >
          {raw ? 'Принять сырьё' : 'Оформить выпуск'}
        </Link>
      )}
      <label>
        Статус
        <select
          value={status}
          onChange={(event) => setStatus(event.target.value)}
        >
          <option value="">Все статусы</option>
          {(raw
            ? (['RECEIVED', 'IN_PROGRESS', 'CONSUMED'] as const)
            : (['IN_STOCK', 'DEPLETED', 'SHIPPED'] as const)
          ).map((value) => (
            <option key={value} value={value}>
              {statuses[value]}
            </option>
          ))}
        </select>
      </label>
      <BatchList key={`${kind}:${status}`} kind={kind} status={status} />
    </>
  );
}

function BatchList({ kind, status }: { kind: Batch['kind']; status: string }) {
  const list = useList<Batch>(
    `/batches?kind=${kind}&sort=desc${status ? `&status=${status}` : ''}`,
  );
  return (
    <>
      <ListControls list={list} />
      <ul className="stock-list">
        {list.result?.items.map((batch) => (
          <li className="panel" key={batch.id}>
            <h2>
              <Link to={`${kindUrl(kind)}/${batch.id}`}>
                {batch.number} · {batch.name}
              </Link>
            </h2>
            <p>
              Остаток: <strong>{kg(batch.quantity)}</strong> ·{' '}
              {statuses[batch.status]} · {displayDate(batch.effectiveDate)}
            </p>
          </li>
        ))}
      </ul>
    </>
  );
}

export function BatchDetail({
  canPost,
  canReadProduction,
  canReadShipments = false,
}: {
  canPost: boolean;
  canReadProduction: boolean;
  canReadShipments?: boolean;
}) {
  const { id } = useParams();
  const [batch, setBatch] = useState<Detail>();
  const [error, setError] = useState('');
  const [revision, retry] = useState(0);
  useEffect(() => {
    let active = true;
    setBatch(undefined);
    setError('');
    void api<Detail>(`/batches/${id}`)
      .then((value) => {
        if (active) setBatch(value);
      })
      .catch((reason) => {
        if (active) setError(message(reason));
      });
    return () => {
      active = false;
    };
  }, [id, revision]);
  if (error)
    return (
      <>
        <p className="error" role="alert">
          {error}
        </p>
        <button onClick={() => retry(revision + 1)}>Повторить</button>
      </>
    );
  if (!batch) return <p role="status">Загрузка партии…</p>;
  return (
    <>
      <Link to={kindUrl(batch.kind)}>К списку партий</Link>
      <h1>
        {batch.number} · {batch.name}
      </h1>
      <section className="panel">
        <p>
          Остаток: <strong>{kg(batch.quantity)}</strong>
        </p>
        <p>
          {statuses[batch.status]} · {displayDate(batch.effectiveDate)}
        </p>
        {batch.receipt && (
          <p>
            Поставщик: {batch.receipt.supplierSnapshot}. Принято:{' '}
            {kg(batch.receipt.weight)}
          </p>
        )}
        {canPost && batch.kind === 'RAW' && batch.status !== 'CONSUMED' && (
          <Link className="button" to={`/production/new?batchId=${batch.id}`}>
            Оформить выпуск из партии
          </Link>
        )}
      </section>
      <TraceList title="Сырьё для выпуска" kind="RAW" rows={batch.sources} />
      <TraceList
        title="Выпущенные партии"
        kind="PRODUCT"
        rows={batch.products}
      />
      {canReadProduction && (
        <Link to={`/production?batchId=${batch.id}`}>
          История выпуска по партии
        </Link>
      )}
      {canReadShipments && batch.kind === 'PRODUCT' && (
        <p>
          <Link to={`/shipments?batchId=${batch.id}`}>Отгрузки по партии</Link>
        </p>
      )}
      {(canReadProduction || canReadShipments) && (
        <History key={batch.id} batchId={batch.id} />
      )}
    </>
  );
}

function TraceList({
  title,
  kind,
  rows,
}: {
  title: string;
  kind: Batch['kind'];
  rows?: Trace[];
}) {
  if (!rows?.length) return null;
  return (
    <section className="panel">
      <h2>{title}</h2>
      <ul>
        {rows.map((row) => (
          <li key={row.batchId}>
            <Link to={`${kindUrl(kind)}/${row.batchId}`}>
              {row.batchSnapshot}
            </Link>{' '}
            {row.weight && kg(row.weight)}
          </li>
        ))}
      </ul>
    </section>
  );
}

function History({ batchId }: { batchId: string }) {
  const list = useList<Movement>(`/batches/${batchId}/history?sort=desc`);
  return (
    <section className="panel">
      <h2>Журнал движений</h2>
      <ListControls list={list} />
      <ul>
        {list.result?.items.map((row) => (
          <li key={row.id}>
            {displayDate(row.effectiveDate)} ·{' '}
            {
              (
                {
                  RECEIPT: 'Приём',
                  PRODUCTION: 'Выпуск',
                  SHIPMENT: 'Отгрузка',
                  WRITE_OFF: 'Списание',
                  CORRECTION: 'Сторно',
                } as Record<string, string>
              )[row.kind]
            }{' '}
            {row.number} · {kg(row.delta)} · {row.actor}
            {row.reason && ` · Причина: ${row.reason}`}
            {row.reversedBy && ` · Сторнировано: ${row.reversedBy}`}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ProductionHistory({ canPost }: { canPost: boolean }) {
  const [params, setParams] = useSearchParams();
  const impact = params.get('batchId');
  return (
    <>
      <h1>История выпуска</h1>
      {canPost && (
        <Link className="button" to="/production/new">
          Оформить выпуск
        </Link>
      )}
      <section className="panel">
        <ActionForm
          label="Применить период"
          action={async (values) => {
            const from = field(values, 'from');
            const to = field(values, 'to');
            if (from && to && from > to)
              throw new Error('Дата начала позже даты окончания');
            const filter = new URLSearchParams();
            if (impact) filter.set('batchId', impact);
            if (from) filter.set('dateFrom', from);
            if (to) filter.set('dateTo', to);
            setParams(filter);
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
        {impact && (
          <p>
            Выбрана партия. <Link to="/production">Показать все партии</Link>
          </p>
        )}
      </section>
      <Runs key={params.toString()} filter={params} />
    </>
  );
}

function Runs({ filter }: { filter: URLSearchParams }) {
  const query = new URLSearchParams(filter);
  query.set('sort', 'desc');
  const list = useList<Run>(`/production?${query}`);
  return (
    <>
      <ListControls list={list} />
      {list.result?.items.map((run) => (
        <section className="panel" key={run.operationId}>
          <h2>
            {run.number} · {displayDate(run.effectiveDate)}
          </h2>
          {run.inputs.map((item) => (
            <p key={item.batchId}>
              Расход:{' '}
              <Link to={`/raw-batches/${item.batchId}`}>
                {item.batchSnapshot}
              </Link>{' '}
              · {kg(item.weight)}
            </p>
          ))}
          {run.outputs.map((item) => (
            <p key={item.batchId}>
              Выпуск:{' '}
              <Link to={`/product-batches/${item.batchId}`}>
                {item.batchSnapshot}
              </Link>{' '}
              · {item.productSnapshot} · {kg(item.weight)}
            </p>
          ))}
        </section>
      ))}
    </>
  );
}

export function Picker<T extends { id: string }>({
  path,
  label,
  name,
  title,
  initial,
  eligible,
}: {
  path: string;
  label: string;
  name: string;
  title: (item: T) => string;
  initial?: T;
  eligible?: (item: T) => boolean;
}) {
  const list = useList<T>(path);
  const [chosen, setChosen] = useState(initial);
  const options = (list.result?.items ?? []).filter(
    (item) => !eligible || eligible(item),
  );
  const available =
    chosen && !options.some((option) => option.id === chosen.id)
      ? [chosen, ...options]
      : options;
  return (
    <div className="stock-picker">
      <label>
        {label}
        <select
          name={name}
          value={chosen?.id ?? ''}
          required
          onChange={(event) =>
            setChosen(
              available.find((option) => option.id === event.target.value),
            )
          }
        >
          <option value="">Выберите из списка</option>
          {available.map((option) => (
            <option value={option.id} key={option.id}>
              {title(option)}
            </option>
          ))}
        </select>
      </label>
      <input
        type="hidden"
        name={`${name}Label`}
        value={chosen ? title(chosen) : ''}
      />
      <details>
        <summary>Найти в списке: {label.toLowerCase()}</summary>
        <ListControls list={list} />
      </details>
      {list.error && (
        <p className="error" role="alert">
          {list.error}
        </p>
      )}
      {!list.result && !list.error && <small>Загрузка вариантов…</small>}
      {list.result?.total === 0 && <small>Записей нет</small>}
    </div>
  );
}

export const weight = (values: FormData, name: string) => {
  const result = weightSchema.safeParse(
    normalizeWeightInput(field(values, name)),
  );
  if (!result.success)
    throw new Error(
      'Введите положительный вес с точностью до трёх знаков после запятой',
    );
  return result.data;
};
export const directoryTitle = (entry: Entry) => entry.name;
export const batchTitle = (batch: Batch) =>
  `${batch.number} · ${batch.name} · остаток ${kg(batch.quantity)}`;

export function PostingForm({
  mode,
  title,
  note,
  children,
  prepare,
}: {
  mode: PostingMode;
  title: string;
  note?: string;
  children: ReactNode;
  prepare: (values: FormData) => Promise<{ body: object; summary: string }>;
}) {
  const context = useContext(storage);
  if (!context) throw new Error('Inventory state unavailable');
  const { intent, setIntent } = context;
  const [posted, setPosted] = useState<Posted>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const [editingKey, setEditingKey] = useState(0);
  const posting = useRef(false);
  useEffect(() => {
    const changed = () => setOnline(navigator.onLine);
    window.addEventListener('online', changed);
    window.addEventListener('offline', changed);
    return () => {
      window.removeEventListener('online', changed);
      window.removeEventListener('offline', changed);
    };
  }, []);
  if (intent && intent.mode !== mode)
    return (
      <p>
        <Link to={modeUrl(intent.mode)}>Завершите подготовленную операцию</Link>
      </p>
    );
  async function send() {
    if (!intent || posting.current) return;
    posting.current = true;
    setBusy(true);
    setError('');
    setIntent({ ...intent, uncertain: true });
    try {
      const result = await api<Posted>(
        `/${mode}`,
        'POST',
        intent.body,
        intent.key,
      );
      setPosted(result);
      setIntent();
    } catch (reason) {
      if (
        reason instanceof RequestError &&
        [400, 404, 409].includes(reason.status) &&
        reason.code !== 'OPERATION_PENDING'
      ) {
        setIntent();
      }
      setError(message(reason));
    } finally {
      posting.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <h1>{title}</h1>
      {note && <p>{note}</p>}
      {posted && (
        <section className="panel" role="status">
          <h2>Проведено: {posted.number}</h2>
          <ul>
            {posted.balances.map((balance) => (
              <li key={balance.batchId}>
                {balance.number}: остаток {kg(balance.quantity)}
              </li>
            ))}
          </ul>
          <button
            onClick={() => {
              setPosted(undefined);
              setEditingKey((value) => value + 1);
            }}
          >
            Новая операция
          </button>
        </section>
      )}
      {!posted && (
        <section className="panel" hidden={Boolean(intent)} key={editingKey}>
          <ActionForm
            label="Проверить данные"
            action={async (values) => {
              const { body, summary } = await prepare(values);
              setError('');
              setIntent({ key: crypto.randomUUID(), mode, body, summary });
            }}
          >
            {children}
          </ActionForm>
        </section>
      )}
      {intent && (
        <section className="panel">
          <h2>
            {intent.uncertain
              ? 'Проверяем статус операции'
              : 'Подтвердите проведение'}
          </h2>
          <p>{intent.summary}</p>
          {intent.uncertain && (
            <p>Повтор использует исходные данные и тот же ключ операции.</p>
          )}
          <div className="toolbar">
            <button disabled={busy || !online} onClick={() => void send()}>
              {busy
                ? 'Подождите…'
                : intent.uncertain
                  ? 'Проверить результат'
                  : 'Провести'}
            </button>
            {!intent.uncertain && (
              <button className="secondary" onClick={() => setIntent()}>
                Исправить данные
              </button>
            )}
          </div>
        </section>
      )}
      {!online && (
        <p role="status">
          Нет связи. Проведение доступно после восстановления подключения.
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

export function PostStock({ mode }: { mode: 'receipts' | 'production' }) {
  const [params] = useSearchParams();
  const sourceId = mode === 'production' ? params.get('batchId') : null;
  const [preselected, setPreselected] = useState<Batch>();
  useEffect(() => {
    setPreselected(undefined);
    if (!sourceId) return;
    let active = true;
    void api<Batch>(`/batches/${sourceId}`)
      .then((batch) => {
        if (active && batch.kind === 'RAW' && batch.status !== 'CONSUMED')
          setPreselected(batch);
      })
      .catch(() => {
        if (active) setPreselected(undefined);
      });
    return () => {
      active = false;
    };
  }, [sourceId]);
  const raw = mode === 'receipts';
  return (
    <PostingForm
      mode={mode}
      title={raw ? 'Приём сырья' : 'Выпуск продукции'}
      note="Дата проведения — текущий день по Минску."
      prepare={async (values) => {
        const first = weight(values, 'weight');
        let summary = `Принять ${kg(first)} · ${field(values, 'materialLabel')}. Поставщик: ${field(values, 'supplierLabel')}.`;
        let body: object;
        if (raw)
          body = {
            materialTypeId: field(values, 'material'),
            supplierId: field(values, 'supplier'),
            weight: first,
          };
        else {
          const output = weight(values, 'output');
          summary = `Расход: ${kg(first)} · ${field(values, 'batchLabel')}. Выпуск: ${kg(output)} · ${field(values, 'productLabel')}.`;
          body = {
            inputs: [{ batchId: field(values, 'batch'), weight: first }],
            outputs: [
              { productTypeId: field(values, 'product'), weight: output },
            ],
          };
        }
        return { body, summary };
      }}
    >
      {raw ? (
        <>
          <Picker
            path="/directories/material-types"
            label="Вид сырья"
            name="material"
            title={directoryTitle}
          />
          <Picker
            path="/directories/suppliers"
            label="Поставщик"
            name="supplier"
            title={directoryTitle}
          />
        </>
      ) : (
        <>
          <Picker
            key={preselected?.id ?? 'available'}
            path="/batches?kind=RAW&available=true"
            label="Партия сырья"
            name="batch"
            title={batchTitle}
            initial={preselected}
          />
          <Picker
            path="/directories/product-types"
            label="Вид продукции"
            name="product"
            title={directoryTitle}
          />
        </>
      )}
      <label>
        {raw ? 'Вес сырья, кг' : 'Расход сырья, кг'}
        <input name="weight" inputMode="decimal" required maxLength={16} />
      </label>
      {!raw && (
        <label>
          Вес выпуска, кг
          <input name="output" inputMode="decimal" required maxLength={16} />
        </label>
      )}
    </PostingForm>
  );
}
