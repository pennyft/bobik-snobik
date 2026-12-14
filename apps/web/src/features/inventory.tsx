import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type ContextType,
} from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { Ban, Check, Pencil, Plus, Search } from 'lucide-react';
import { DataTable, SectionHeading } from '../components/workspace';
import {
  normalizeWeightInput,
  productionWeightError,
  weightSchema,
} from '@bobik/shared/weight';
import { api, RequestError, type Entry } from '../lib/api';
import { ListControls, useList, type FirstPage } from './access/admin';
import { ActionForm, field, message, RequiredField } from './access/forms';
import {
  DraftAccess,
  DraftInput,
  DraftConflict,
  DraftWriter,
  draftLifetime,
  formFields,
  readChoices,
  readDraft,
  saveChoices,
  storageFailure,
  type Draft,
  type DraftFields,
  type Option,
} from '../lib/drafts';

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
  operationId: string;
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
  reversedBy?: string;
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
  path?: string;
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
export const kg = (value: string) => {
  const [whole, fraction] = value.split('.');
  return `${whole?.replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f')}${fraction === undefined ? '' : `,${fraction}`} кг`;
};
export const displayDate = (value: string) =>
  value.split('-').reverse().join('.');
const kindUrl = (kind: Batch['kind']) =>
  kind === 'RAW' ? '/raw-batches' : '/product-batches';
const journalUrl: Record<PostingMode, string> = {
  receipts: '/raw-batches',
  production: '/production',
  shipments: '/shipments',
  'write-offs': '/write-offs',
  'admin/operations': '/admin/corrections',
  corrections: '/admin/corrections',
};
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

export function InventoryState({
  children,
  draftAccess,
}: {
  children: ReactNode;
  draftAccess: ContextType<typeof DraftAccess>;
}) {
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
      <DraftAccess.Provider value={draftAccess}>
        {children}
      </DraftAccess.Provider>
    </storage.Provider>
  );
}

export function PendingInventory() {
  const intent = useContext(storage)?.intent;
  return (
    intent?.uncertain && (
      <p className="pending-banner" role="status">
        Проверяем статус операции.{' '}
        <Link to={intent.path ?? modeUrl(intent.mode)}>
          Вернуться к проверке
        </Link>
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
      <SectionHeading
        title={raw ? 'Партии сырья' : 'Готовая продукция'}
        action={
          canPost && (
            <Link
              className="button"
              to={raw ? '/raw-batches/new' : '/production/new'}
            >
              <Plus size={17} aria-hidden="true" />{' '}
              {raw ? 'Принять сырьё' : 'Оформить выпуск'}
            </Link>
          )
        }
      />
      <div className="batch-filters">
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
      </div>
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
      <DataTable
        label={kind === 'RAW' ? 'Партии сырья' : 'Партии продукции'}
        rows={list.result?.items ?? []}
        identify={(batch) => batch.id}
        columns={[
          {
            label: 'Партия',
            cell: (batch) => (
              <Link to={`${kindUrl(kind)}/${batch.id}`}>
                {batch.number} · {batch.name}
              </Link>
            ),
          },
          { label: 'Дата', cell: (batch) => displayDate(batch.effectiveDate) },
          {
            label: 'Статус',
            cell: (batch) => (
              <span className="status-chip">{statuses[batch.status]}</span>
            ),
          },
          {
            label: 'Остаток',
            cell: (batch) => <strong>{kg(batch.quantity)}</strong>,
            numeric: true,
          },
        ]}
      />
    </>
  );
}

export function BatchDetail({
  admin,
  canPost,
  canReadProduction,
  canReadShipments = false,
}: {
  canPost: boolean;
  canReadProduction: boolean;
  admin: boolean;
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
      <SectionHeading title={`${batch.number} · ${batch.name}`} />
      <section className="panel batch-summary">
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
        <History admin={admin} key={batch.id} batchId={batch.id} />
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

export function CorrectionActions({ id }: { id: string }) {
  const path = '/admin/corrections/new?operationId=' + id;
  return (
    <div className="correction-actions">
      <Link className="button" to={path}>
        <Pencil size={16} aria-hidden="true" />
        Корректировать
      </Link>
      <Link className="button secondary" to={path + '&cancel=1'}>
        <Ban size={16} aria-hidden="true" />
        Отменить операцию
      </Link>
    </div>
  );
}
function History({ batchId, admin }: { batchId: string; admin: boolean }) {
  const list = useList<Movement>(`/batches/${batchId}/history?sort=desc`);
  return (
    <section className="panel">
      <h2>Журнал движений</h2>
      <ListControls list={list} />
      <DataTable
        label="Журнал движений"
        rows={list.result?.items ?? []}
        identify={(row) => row.id}
        columns={[
          {
            label: 'Документ',
            cell: (row) => (
              <div>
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
                {row.number}
                {row.reason && ` · Причина: ${row.reason}`}
                {row.reversedBy && ` · Сторнировано: ${row.reversedBy}`}
                {admin && !row.reversedBy && row.kind !== 'CORRECTION' && (
                  <CorrectionActions id={row.operationId} />
                )}
              </div>
            ),
          },
          { label: 'Сотрудник', cell: (row) => row.actor },
          { label: 'Дата', cell: (row) => displayDate(row.effectiveDate) },
          { label: 'Изменение', cell: (row) => kg(row.delta), numeric: true },
        ]}
      />
    </section>
  );
}

export function ProductionHistory({
  canPost,
  admin,
}: {
  canPost: boolean;
  admin: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const impact = params.get('batchId');
  return (
    <>
      <SectionHeading
        title="История выпуска"
        action={
          canPost && (
            <Link className="button" to="/production/new">
              Оформить выпуск
            </Link>
          )
        }
      />
      <section className="panel period-filter">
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
      <Runs admin={admin} key={params.toString()} filter={params} />
    </>
  );
}

function Runs({ filter, admin }: { filter: URLSearchParams; admin: boolean }) {
  const query = new URLSearchParams(filter);
  query.set('sort', 'desc');
  const list = useList<Run>(`/production?${query}`);
  return (
    <>
      <ListControls list={list} />
      <DataTable
        label="История выпуска"
        rows={list.result?.items ?? []}
        identify={(row) => row.operationId}
        columns={[
          {
            label: 'Документ',
            cell: (row) => (
              <>
                {row.number}
                {admin && !row.reversedBy && (
                  <CorrectionActions id={row.operationId} />
                )}
              </>
            ),
          },
          { label: 'Дата', cell: (row) => displayDate(row.effectiveDate) },
          {
            label: 'Расход',
            cell: (row) => (
              <ul className="table-lines">
                {row.inputs.map((item) => (
                  <li key={item.batchId}>
                    <Link to={`/raw-batches/${item.batchId}`}>
                      {item.batchSnapshot}
                    </Link>{' '}
                    · {kg(item.weight)}
                  </li>
                ))}
              </ul>
            ),
          },
          {
            label: 'Выпуск',
            cell: (row) => (
              <ul className="table-lines">
                {row.outputs.map((item) => (
                  <li key={item.batchId}>
                    <Link to={`/product-batches/${item.batchId}`}>
                      {item.batchSnapshot}
                    </Link>{' '}
                    · {item.productSnapshot} · {kg(item.weight)}
                  </li>
                ))}
              </ul>
            ),
          },
        ]}
      />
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
  optional = false,
  shared,
}: {
  path: string;
  label: string;
  name: string;
  title: (item: T) => string;
  initial?: T;
  eligible?: (item: T) => boolean;
  optional?: boolean;
  shared?: FirstPage<T>;
}) {
  const access = useContext(DraftAccess);
  const fields = new URLSearchParams(useContext(DraftInput));
  const userId = access?.userId;
  const online = access?.online ?? true;
  const list = useList<T>(path, online, shared);
  const [selected, setSelected] = useState<Option | undefined>(() => {
    const id = fields.get(name);
    return id
      ? { id, title: fields.get(`${name}Label`) || id }
      : initial && { id: initial.id, title: title(initial) };
  });
  const [cached, setCached] = useState<{
    options: Option[];
    updatedAt: number;
  }>();
  const [cacheError, setCacheError] = useState(false);
  const options = (list.result?.items ?? [])
    .filter((item) => !eligible || eligible(item))
    .map((item) => ({ id: item.id, title: title(item) }));
  const optionSignature = JSON.stringify(options);
  useEffect(() => {
    if (!userId) return;
    let active = true;
    const handleError = () => {
      if (active) setCacheError(true);
    };
    if (online && optionSignature !== '[]') {
      void saveChoices(
        userId,
        path,
        JSON.parse(optionSignature) as Option[],
      ).catch(handleError);
    }
    if (!online) {
      void readChoices(userId, path)
        .then((value) => {
          if (active) setCached(value);
        })
        .catch(handleError);
    }
    return () => {
      active = false;
    };
  }, [online, userId, path, optionSignature]);
  const choices = online ? options : (cached?.options ?? []);
  const chosen =
    choices.find((option) => option.id === selected?.id) ?? selected;
  const available =
    chosen && !choices.some((option) => option.id === chosen.id)
      ? [chosen, ...choices]
      : choices;
  return (
    <div className="stock-picker">
      <RequiredField label={label} optional={optional}>
        <select
          name={name}
          value={chosen?.id ?? ''}
          required={!optional}
          onChange={(event) =>
            setSelected(
              available.find((option) => option.id === event.target.value),
            )
          }
        >
          <option value="">{optional ? 'Все' : 'Выберите из списка'}</option>
          {available.map((option) => (
            <option value={option.id} key={option.id}>
              {option.title}
            </option>
          ))}
        </select>
      </RequiredField>
      <input type="hidden" name={`${name}Label`} value={chosen?.title ?? ''} />
      {online && (
        <details>
          <summary>
            <Search size={15} aria-hidden="true" />
            Поиск<span className="sr-only">: {label.toLowerCase()}</span>
          </summary>
          <ListControls list={list} />
        </details>
      )}
      {!online && (
        <small>
          Неактуальные данные
          {cached
            ? ` · ${new Date(cached.updatedAt).toLocaleString('ru-BY')}`
            : ' · дата получения неизвестна'}
        </small>
      )}
      {cacheError && <small role="alert">{storageFailure}</small>}
      {online && list.error && (
        <p className="error" role="alert">
          {list.error}
        </p>
      )}
      {online && !list.result && !list.error && (
        <small>Загрузка вариантов…</small>
      )}
      {online && list.result?.total === 0 && <small>Записей нет</small>}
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

export function useCorrectionIntent() {
  const state = useContext(storage);
  return state?.intent?.mode === 'corrections' ? state.intent : undefined;
}
export function PostingForm({
  confirmLabel = 'Провести',
  mode,
  title,
  note,
  children,
  prepare,
}: {
  confirmLabel?: string;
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
  const account = useContext(DraftAccess);
  const online = account?.online ?? false;
  const userId =
    mode === 'admin/operations' || mode === 'corrections'
      ? undefined
      : account?.userId;
  const [draft, setDraft] = useState<Draft>();
  const [ready, setReady] = useState(false);
  const [draftStatus, setDraftStatus] = useState('');
  const writer = useRef(new DraftWriter());
  const fields = useRef<DraftFields>([]);
  const formContainer = useRef<HTMLElement>(null);
  const [editingKey, setEditingKey] = useState(0);
  const posting = useRef(false);
  const confirmation = useRef<HTMLHeadingElement>(null);
  const success = useRef<HTMLHeadingElement>(null);
  const confirming = Boolean(
    intent && !intent.uncertain && intent.mode === mode,
  );
  useEffect(() => {
    if (confirming) confirmation.current?.focus();
  }, [confirming]);
  useEffect(() => {
    if (posted) success.current?.focus();
  }, [posted]);
  useEffect(() => {
    if (!userId) return;
    let active = true;
    void readDraft(userId, mode)
      .then((value) => {
        if (!active || !value) return;
        writer.current = new DraftWriter(value);
        fields.current = value.fields;
        setDraft(value);
        if (value.pending) setIntent({ ...value.pending, mode });
        setDraftStatus(
          value.state === 'conflict'
            ? 'Требует исправления'
            : 'Черновик на устройстве',
        );
      })
      .catch(() => {
        if (active) setDraftStatus(storageFailure);
      })
      .finally(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
    };
  }, [mode, userId, setIntent]);
  async function store(
    form?: HTMLFormElement,
    state: Draft['state'] = 'draft',
    pending?: Intent,
  ) {
    if (!userId) return true;
    if (form) fields.current = formFields(form);
    try {
      await writer.current.save(
        userId,
        mode,
        fields.current,
        state,
        pending && { ...pending, uncertain: true },
      );
      setDraftStatus(
        state === 'conflict'
          ? 'Требует исправления'
          : state === 'pending'
            ? 'Проверяем статус операции'
            : 'Черновик на устройстве',
      );
      return true;
    } catch (reason) {
      setDraftStatus(
        reason instanceof DraftConflict ? reason.message : storageFailure,
      );
      return false;
    }
  }
  if (
    intent &&
    (intent.mode !== mode ||
      (intent.path && intent.path !== location.pathname + location.search))
  )
    return (
      <p>
        <Link to={intent.path ?? modeUrl(intent.mode)}>
          Завершите подготовленную операцию
        </Link>
      </p>
    );
  async function send() {
    if (!intent || posting.current || !online) return;
    posting.current = true;
    setBusy(true);
    setError('');
    try {
      if (!(await store(undefined, 'pending', intent))) {
        setError(
          'Отправка остановлена. Не удалось безопасно сохранить ключ операции.',
        );
        return;
      }
      setIntent({ ...intent, uncertain: true });
      let result: Posted | undefined;
      if (intent.uncertain) {
        try {
          result = await api<Posted>(`/operations/by-key/${intent.key}`);
        } catch (reason) {
          if (!(reason instanceof RequestError) || reason.status !== 404)
            throw reason;
        }
      }
      result ??= await api<Posted>(
        `/${mode}`,
        'POST',
        intent.body,
        intent.key,
        account?.userId,
      );
      setPosted(result);
      setIntent();
      if (userId) {
        try {
          await writer.current.clear();
          setDraft(undefined);
          fields.current = [];
          setDraftStatus('');
        } catch {
          setDraftStatus(storageFailure);
        }
      }
    } catch (reason) {
      if (
        reason instanceof RequestError &&
        [400, 404, 409].includes(reason.status) &&
        !['OPERATION_PENDING', 'AMBIGUOUS_KEY', 'ACCOUNT_CHANGED'].includes(
          reason.code ?? '',
        )
      ) {
        setIntent();
        await store(undefined, 'conflict');
      }
      setError(message(reason));
    } finally {
      posting.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="form-page">
      {!posted && <SectionHeading title={title} note={note} />}
      {posted && (
        <section className="panel result-panel" role="status">
          <span className="result-icon">
            <Check size={31} strokeWidth={2.4} aria-hidden="true" />
          </span>
          <h1 tabIndex={-1} ref={success}>
            Операция проведена
          </h1>
          <p>{title}</p>
          <h2>Проведено: {posted.number}</h2>
          <ul className="result-balances">
            {posted.balances.map((balance) => (
              <li key={balance.batchId}>
                {balance.number}: остаток {kg(balance.quantity)}
              </li>
            ))}
          </ul>
          <div className="form-actions">
            {mode !== 'corrections' && (
              <button
                type="button"
                onClick={() => {
                  setPosted(undefined);
                  setEditingKey((value) => value + 1);
                }}
              >
                Новая операция
              </button>
            )}
            <Link className="button secondary" to={journalUrl[mode]}>
              К журналу операций
            </Link>
          </div>
        </section>
      )}
      {!posted && (!userId || ready) && (
        <section
          className="panel"
          hidden={Boolean(intent)}
          key={editingKey}
          ref={formContainer}
          onChange={(event) => {
            const target = event.target;
            if (target instanceof HTMLElement) {
              const form = target.closest('form');
              if (form) queueMicrotask(() => void store(form));
            }
          }}
          onClick={(event) => {
            if (
              !(event.target instanceof HTMLButtonElement) ||
              !event.target.hasAttribute('data-draft-row')
            )
              return;
            const form = event.target.form;
            if (form) requestAnimationFrame(() => void store(form));
          }}
        >
          <DraftAccess.Provider value={userId && account ? account : null}>
            <DraftInput.Provider value={draft?.fields ?? []}>
              <ActionForm
                label="Проверить данные"
                cancelTo={journalUrl[mode]}
                extraAction={
                  userId && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() =>
                        void store(
                          formContainer.current?.querySelector('form') ??
                            undefined,
                        )
                      }
                    >
                      Сохранить черновик
                    </button>
                  )
                }
                action={async (values) => {
                  const { body, summary } = await prepare(values);
                  if (!online) {
                    await store(
                      formContainer.current?.querySelector('form') ?? undefined,
                    );
                    return;
                  }
                  setError('');
                  setIntent({
                    key: crypto.randomUUID(),
                    mode,
                    body,
                    summary,
                    path:
                      mode === 'corrections'
                        ? location.pathname + location.search
                        : undefined,
                  });
                }}
              >
                {children}
              </ActionForm>
            </DraftInput.Provider>
          </DraftAccess.Provider>
        </section>
      )}
      {draftStatus && (
        <p role={draftStatus === storageFailure ? 'alert' : 'status'}>
          {draftStatus}
        </p>
      )}
      {draft &&
        Date.now() - draft.updatedAt > draftLifetime &&
        !draft.pending && (
          <p role="status">
            Черновик старше семи дней. Проверьте актуальность данных перед
            отправкой.{' '}
            <button
              type="button"
              className="secondary"
              onClick={() => {
                void writer.current
                  .clear()
                  .then(() => {
                    setDraft(undefined);
                    setDraftStatus('');
                    fields.current = [];
                    setEditingKey((value) => value + 1);
                  })
                  .catch(() => setDraftStatus(storageFailure));
              }}
            >
              Удалить черновик
            </button>
          </p>
        )}
      {intent && (
        <section className="panel">
          <h2 ref={confirmation} tabIndex={-1}>
            {intent.uncertain
              ? 'Проверяем статус операции'
              : 'Подтвердите проведение'}
          </h2>
          <p style={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>
            {intent.summary}
          </p>
          {intent.uncertain && (
            <p>Повтор использует исходные данные и тот же ключ операции.</p>
          )}
          <div className="form-actions">
            <button disabled={busy || !online} onClick={() => void send()}>
              {busy
                ? 'Подождите…'
                : intent.uncertain
                  ? 'Проверить результат'
                  : confirmLabel}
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
    </div>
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
          const error = productionWeightError(first, output);
          if (error) throw new Error(error);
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
      <RequiredField label={raw ? 'Вес сырья, кг' : 'Расход сырья, кг'}>
        <DraftText name="weight" />
      </RequiredField>
      {!raw && (
        <RequiredField label="Вес выпуска, кг">
          <DraftText name="output" />
        </RequiredField>
      )}
    </PostingForm>
  );
}

export function DraftText({ name }: { name: string }) {
  const value = new URLSearchParams(useContext(DraftInput)).get(name) ?? '';
  return (
    <input
      name={name}
      inputMode="decimal"
      required
      maxLength={16}
      defaultValue={value}
    />
  );
}
