import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type ContextType,
} from 'react';
import {
  Link,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router';
import {
  ArrowLeft,
  ArrowRight,
  Ban,
  Check,
  ChevronDown,
  Files,
  Flame,
  PackagePlus,
  Pencil,
  Plus,
} from 'lucide-react';
import { ChoiceField, SelectField } from './choices';
import { BatchBack, DataTable, SectionHeading } from '../components/workspace';
import {
  dryingSummary,
  kg,
  normalizeWeightInput,
  weightInGrams,
  weightSchema,
} from '@bobik/shared/weight';
import { api, RequestError, type Entry } from '../lib/api';
import {
  ListControls,
  ListPagination,
  useList,
  type FirstPage,
} from './access/admin';
import { ActionForm, field, message, RequiredField } from './access/forms';
import {
  DraftAccess,
  DraftInput,
  DraftConflict,
  DraftDependency,
  activeDraftId,
  useDrafts,
  DraftWriter,
  draftLifetime,
  formFields,
  readChoices,
  readDraft,
  saveChoices,
  storageFailure,
  type Draft,
  type DraftFields,
  type ReviewLine,
  type Option,
} from '../lib/drafts';

import {
  available,
  consumption,
  parents,
  filledDraft,
  decimal,
  local,
  reserved,
} from '../lib/draft-plan';
import { rawPath } from '../lib/offline-choices';
export type Batch = {
  inOven?: boolean;
  materialId?: string;
  productId?: string;
  productName?: string;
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
  receipts?: {
    operationId: string;
    operation: { effectiveDate: string; actor: { displayName: string } };
    materialSnapshot: string;
    supplierSnapshot: string;
    weight: string;
  }[];
  sources?: Trace[];
  products?: Trace[];
};
type Movement = {
  packing?: boolean;
  isDefect?: boolean;
  drying?: boolean;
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
  dryingLoss?: string;
  ovenId?: string;
  load?: { operation: { createdAt: string; actor: { displayName: string } } };
  actor: string;
  reversedBy?: string;
  operationId: string;
  number: string;
  effectiveDate: string;
  inputs: (Trace & { material: string; weight: string })[];
  outputs: (Trace & { weight: string; productSnapshot: string })[];
};
type DryingResult = { name: string; input: string; output: string };
type Posted = {
  totals?: ReviewLine[];
  drying?: DryingResult;
  writtenOffKind?: string | null;
  operationId: string;
  number: string;
  balances: {
    productName?: string;
    packs?: string;
    batchId: string;
    number: string;
    quantity: string;
  }[];
};
type Intent = {
  drying?: DryingResult;
  key: string;
  mode: PostingMode;
  body: object;
  summary: string | ReviewLine[];
  productNames?: Record<string, string>;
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

export const operationTitles = {
  PACKING: 'Фасовка',
  PACK_WRITE_OFF: 'Брак пачек',
  OVEN_LOAD: 'Загрузка в печь',
  RECEIPT: 'Приём',
  PRODUCTION: 'Выпуск',
  SHIPMENT: 'Отгрузка',
  WRITE_OFF: 'Списание',
};

export const operationLabel = (kind: string) =>
  kind === 'OVEN_LOAD'
    ? 'В печи'
    : kind === 'CORRECTION'
      ? 'Исправление'
      : (operationTitles[kind as keyof typeof operationTitles] ?? kind);

export const displayDate = (value: string) =>
  value.split('-').reverse().join('.');
const kindUrl = (kind: Batch['kind']) =>
  kind === 'RAW' ? '/raw-batches' : '/product-batches';
const journalUrl: Record<PostingMode, string> = {
  packing: '/packed-stock',
  'pack-write-offs': '/packed-stock',
  receipts: '/raw-batches',
  drying: '/production',
  production: '/production',
  shipments: '/shipments',
  'write-offs': '/write-offs',
  'admin/operations': '/admin/corrections',
  corrections: '/admin/corrections',
};
export type PostingMode =
  | 'packing'
  | 'pack-write-offs'
  | 'receipts'
  | 'production'
  | 'drying'
  | 'shipments'
  | 'write-offs'
  | 'admin/operations'
  | 'corrections';
export const resultTitles: Record<PostingMode, string> = {
  receipts: 'Приём сырья',
  production: 'Загрузка в печь',
  drying: 'Выпуск',
  packing: 'Фасовка',
  'pack-write-offs': 'Списание брака',
  shipments: 'Отгрузка',
  'write-offs': 'Списание',
  'admin/operations': 'Документ задним числом',
  corrections: 'Корректировка',
};
const completed: Record<PostingMode, string> = {
  receipts: 'Приёмка проведена',
  production: 'Сырьё загружено в печь',
  drying: 'Выгрузка проведена',
  packing: 'Фасовка проведена',
  'pack-write-offs': 'Брак списан',
  shipments: 'Отгрузка проведена',
  'write-offs': 'Списание проведено',
  'admin/operations': 'Документ проведён',
  corrections: 'Корректировка проведена',
};
function ReviewLines({ lines }: { lines: ReviewLine[] }) {
  return (
    <dl className="review-lines">
      {lines.map(({ label, value, detail, total }, i) => (
        <div key={i} data-total={total}>
          <dt>{label}</dt>
          <dd>
            {detail && <span>{detail}</span>}
            {value && <strong>{value}</strong>}
          </dd>
        </div>
      ))}
    </dl>
  );
}
export const modeUrl = (mode: PostingMode) =>
  ({
    packing: '/packing/new',
    'pack-write-offs': '/pack-write-offs/new',
    receipts: '/raw-batches/new',
    drying: '/production/finish',
    production: '/production/new',
    shipments: '/shipments/new',
    'write-offs': '/write-offs/new',
    'admin/operations': '/admin/operations/new',
    corrections: '/admin/corrections/new',
  })[mode];
export function draftUrl(d: Pick<Draft, 'mode' | 'id'>) {
  const mode = d.mode.split('?')[0] as PostingMode;
  return (
    modeUrl(mode) +
    (mode === 'corrections'
      ? d.mode.slice(mode.length)
      : '?draft=' + encodeURIComponent(d.id))
  );
}
const resultLinks: Record<PostingMode, [string, string]> = {
  receipts: ['Принять ещё', 'К сырью'],
  production: ['Загрузить ещё', 'Вернуться в печь'],
  drying: ['Выгрузить ещё', 'Вернуться в печь'],
  packing: ['Фасовать ещё', 'К готовой продукции'],
  shipments: ['Новая отгрузка', 'К отгрузкам'],
  'pack-write-offs': ['Списать ещё', 'К готовой продукции'],
  'write-offs': ['Списать ещё', 'К списаниям'],
  'admin/operations': ['Новая операция', 'К журналу операций'],
  corrections: ['', 'К журналу операций'],
};

function ResultActions({
  mode,
  posted,
  draftCount,
  following,
  ready,
}: {
  mode: PostingMode;
  posted: Posted;
  draftCount: number;
  following?: Draft;
  ready: boolean;
}) {
  const oven = useList('/oven-loads?pageSize=1', mode === 'drying');
  const [repeat, back] = resultLinks[mode];
  const canRepeat =
    ready && repeat && (mode !== 'drying' || Boolean(oven.result?.total));
  const raw = posted.writtenOffKind === 'RAW';
  const product = posted.writtenOffKind === 'PRODUCT';
  const next =
    mode === 'receipts'
      ? posted.balances[0]
      : mode === 'drying'
        ? posted.balances[1]
        : undefined;
  return (
    <>
      <div className="result-actions">
        {following ? (
          <Link className="button" replace to={draftUrl(following)}>
            Следующий черновик
          </Link>
        ) : (
          canRepeat && (
            <Link className="button" replace to={modeUrl(mode)}>
              {repeat}
            </Link>
          )
        )}
        <Link
          className={following || canRepeat ? 'button secondary' : 'button'}
          replace
          to={
            raw
              ? '/raw-batches'
              : product
                ? '/product-batches'
                : journalUrl[mode]
          }
        >
          <ArrowLeft size={18} aria-hidden="true" />
          {raw ? 'К сырью' : product ? 'К высушенной продукции' : back}
        </Link>
      </div>
      {(next || draftCount > 0) && (
        <nav className="result-more" aria-label="Другие действия">
          {next && (
            <Link
              replace
              to={
                mode === 'receipts'
                  ? '/production/new?batchId=' + next.batchId
                  : '/packing/new?productId=' + next.batchId
              }
            >
              {mode === 'receipts' ? (
                <Flame size={18} aria-hidden="true" />
              ) : (
                <PackagePlus size={18} aria-hidden="true" />
              )}
              {mode === 'receipts' ? 'Отправить в печь' : 'Фасовать'}
              <ArrowRight size={16} aria-hidden="true" />
            </Link>
          )}
          {draftCount > 0 && (
            <Link to="/drafts">
              <Files size={18} aria-hidden="true" />
              Черновики · {draftCount}
              <ArrowRight size={16} aria-hidden="true" />
            </Link>
          )}
        </nav>
      )}
    </>
  );
}
type ListPosition = { page: number; search: string };
type StockPosition = ListPosition & {
  key: string;
  top: number;
  status?: string;
  group?: string;
  parent?: ListPosition;
};
const storage = createContext<{
  position: { current: StockPosition | undefined };
  intent?: Intent;
  setIntent: (value?: Intent) => void;
  notifySaved: (path: string, target: string) => void;
} | null>(null);

export function InventoryState({
  children,
  draftAccess,
}: {
  children: ReactNode;
  draftAccess: ContextType<typeof DraftAccess>;
}) {
  const [intent, setIntent] = useState<Intent>();
  const position = useRef<StockPosition>(undefined);
  const items = useDrafts(draftAccess?.userId)?.items;
  const pending = items?.some((d) => !!d.pending);
  const [notice, show] = useState<{
    path: string;
    saved?: number;
    target: string;
  }>();
  const online = draftAccess?.online;
  const lastOnline = useRef(online);
  const { pathname } = useLocation();
  useEffect(() => {
    if (
      online &&
      lastOnline.current === false &&
      items?.length &&
      pathname !== '/drafts'
    )
      show({ path: '/drafts', target: pathname });
    lastOnline.current = online;
  }, [online, items, pathname]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => show(undefined), 5500);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (!pending && !intent?.uncertain) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [pending, intent?.uncertain]);
  return (
    <storage.Provider
      value={{
        intent,
        position,
        setIntent,
        notifySaved: (path, target) =>
          show({ path, saved: Date.now(), target }),
      }}
    >
      <DraftAccess.Provider value={draftAccess}>
        {children}
        {notice && notice.target === pathname && draftAccess && (
          <div className="draft-toast" role="status">
            <Check size={18} aria-hidden="true" />
            <span>
              {notice.saved
                ? 'Черновик сохранён в ' + draftTime.format(notice.saved)
                : 'Связь восстановлена'}
            </span>
            <Link onClick={() => show(undefined)} to={notice.path}>
              {notice.saved ? 'Открыть' : 'К черновикам'}
            </Link>
          </div>
        )}
      </DraftAccess.Provider>
    </storage.Provider>
  );
}

export function PendingInventory() {
  const intent = useContext(storage)?.intent;
  const user = useContext(DraftAccess);
  const items = useDrafts(user?.userId)?.items;
  const pending = items?.some((d) => !!d.pending && d.id !== activeDraftId());
  if (pending && !intent?.uncertain && location.pathname !== '/drafts')
    return (
      <p className="pending-banner" role="status">
        Есть отправки без подтверждения.{' '}
        <Link to="/drafts">Проверить черновики</Link>
      </p>
    );
  if (!intent?.uncertain && user?.online && items?.length) {
    const count = items.filter(
      (d) =>
        journalUrl[d.mode.split('?')[0] as PostingMode] === location.pathname ||
        (location.pathname === '/product-batches' && d.mode === 'packing'),
    ).length;
    if (count)
      return (
        <Link className="section-drafts" to="/drafts">
          <Files size={18} />
          Черновики · {count}
          <ArrowRight size={16} />
        </Link>
      );
  }
  return (
    intent?.uncertain && (
      <p className="pending-banner" role="status">
        Статус операции неизвестен.{' '}
        <Link to={intent.path ?? modeUrl(intent.mode)}>
          Вернуться к проверке
        </Link>
      </p>
    )
  );
}

// Keep navigation state in this account only. Balances always reload from the API.
export function useStockPosition() {
  const { key, pathname } = useLocation();
  const position = useContext(storage)?.position;
  const [saved] = useState(() =>
    position?.current?.key === key ? position.current : undefined,
  );
  const restored = useRef(false);
  function remember(
    list: ListPosition,
    extra?: Pick<StockPosition, 'group' | 'parent' | 'status'>,
  ) {
    if (position)
      position.current = {
        key,
        top: window.scrollY,
        search: list.search,
        page: list.page,
        ...extra,
      };
  }
  function restore() {
    if (saved && !restored.current) {
      restored.current = true;
      window.scrollTo({ top: saved.top, behavior: 'instant' });
    }
  }
  return { saved, remember, restore, state: { batchOrigin: pathname } };
}
export function Batches({
  direct,
  kind,
  canPost,
}: {
  direct: boolean;
  kind: Batch['kind'];
  canPost: boolean;
}) {
  const { saved } = useStockPosition();
  const [status, setStatus] = useState(saved?.status ?? 'IN_STOCK');
  const raw = kind === 'RAW';
  return (
    <>
      <SectionHeading
        pinned
        title={raw ? 'Сырое' : 'Высушено'}
        action={
          canPost &&
          (raw ? (
            <>
              <Link className="button" to="/raw-batches/new">
                <Plus size={18} aria-hidden="true" /> Принять сырьё
              </Link>
              <Link className="button secondary" to="/production/new">
                <Flame size={17} aria-hidden="true" /> В печь
              </Link>
            </>
          ) : (
            <Link
              className="button"
              state={{ fromList: '/product-batches' }}
              to="/packing/new"
            >
              <PackagePlus size={18} aria-hidden="true" /> Фасовать
            </Link>
          ))
        }
      />
      {raw ? (
        <RawStock direct={direct} canPost={canPost} />
      ) : (
        <div className="batch-filters">
          <SelectField
            label="Статус"
            value={status}
            onChange={setStatus}
            items={{
              '': 'Все статусы',
              IN_STOCK: statuses.IN_STOCK,
              DEPLETED: statuses.DEPLETED,
            }}
          />
          <BatchList
            canPost={canPost}
            direct={direct}
            key={`${kind}:${status}`}
            kind={kind}
            status={status}
          />
        </div>
      )}
    </>
  );
}
type Group = { id: string; name: string; quantity: string; count: number };
function RawStock({ canPost, direct }: { canPost: boolean; direct: boolean }) {
  const { saved } = useStockPosition();
  const [archive, setArchive] = useState(saved?.status === '');
  const [params] = useSearchParams();
  const list = useList<Group>(
    `/raw-stock?includeZero=${archive}&search=` +
      encodeURIComponent(params.get('search') ?? ''),
    true,
    undefined,
    undefined,
    saved?.parent,
  );
  return (
    <>
      <label className="check">
        <input
          type="checkbox"
          checked={archive}
          onChange={(e) => setArchive(e.target.checked)}
        />
        Показать израсходованные партии
      </label>
      <ListControls list={list} placeholder="Сырьё или номер партии" />
      <div className="records material-list">
        {list.result?.items.map((row) => (
          <MaterialStock
            direct={direct}
            archive={archive}
            parent={{ page: list.page, search: list.search }}
            expanded={saved?.group === row.id}
            key={row.id}
            row={row}
            canPost={canPost}
            search={list.search}
          />
        ))}
      </div>
      <ListPagination list={list} />
    </>
  );
}
function MaterialStock({
  parent,
  expanded,
  direct,
  archive,
  row,
  canPost,
  search,
}: {
  direct: boolean;
  archive: boolean;
  parent: ListPosition;
  expanded: boolean;
  row: Group;
  canPost: boolean;
  search: string;
}) {
  const [open, setOpen] = useState(expanded);
  return (
    <details
      open={open}
      className="record-editor"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary
        onPointerDown={(e) => (e.currentTarget.dataset.pointer = 'true')}
        onBlur={(e) => delete e.currentTarget.dataset.pointer}
        onKeyDown={(e) => delete e.currentTarget.dataset.pointer}
      >
        <span>
          <strong>{row.name}</strong>
          <small className="record-meta">Партий: {row.count}</small>
        </span>
        <strong className="numeric">{kg(row.quantity)}</strong>
        <ChevronDown size={18} aria-hidden="true" />
      </summary>
      {open && (
        <BatchList
          canPost={canPost}
          kind="RAW"
          materialId={row.id}
          parent={parent}
          search={search}
          direct={direct}
          status={archive ? '' : 'available'}
        />
      )}
    </details>
  );
}
function BatchList({
  parent,
  direct,
  canPost,
  kind,
  status,
  materialId,
  search = '',
}: {
  direct: boolean;
  search?: string;
  canPost: boolean;
  materialId?: string;
  parent?: ListPosition;
  kind: Batch['kind'];
  status: string;
}) {
  const navigate = useNavigate();
  const { saved, remember, restore, state } = useStockPosition();
  const actionPath = (batch: Batch) =>
    kind === 'RAW'
      ? '/production/new?batchId=' + batch.id
      : '/packing/new?productId=' + batch.id;
  const detailPath = (batch: Batch) => kindUrl(kind) + '/' + batch.id;
  const target = (batch: Batch) =>
    direct && canPost && weightInGrams(batch.quantity) > 0n
      ? actionPath(batch)
      : detailPath(batch);
  const list = useList<Batch>(
    `/batches?kind=${kind}&sort=desc${search ? `&search=${encodeURIComponent(search)}` : ''}${materialId ? `&materialId=${materialId}` : ''}${status === 'available' ? '&available=true' : status ? `&status=${status}` : ''}`,
    true,
    undefined,
    undefined,
    saved?.group === materialId ? saved : undefined,
  );
  const save = () => remember(list, { status, group: materialId, parent });
  useLayoutEffect(() => {
    if (list.result && saved?.group === materialId) restore();
  }, [list.result, materialId, restore, saved]);
  return (
    <>
      {(!materialId ||
        !list.result ||
        !list.result.total ||
        list.search !== search ||
        list.result.total > list.result.pageSize) && (
        <ListControls
          list={list}
          placeholder={materialId ? 'Номер партии' : 'Название продукции'}
        />
      )}
      <DataTable
        layout="stock"
        onRowClick={(batch) => {
          save();
          void navigate(target(batch), {
            state: target(batch) === detailPath(batch) ? state : undefined,
          });
        }}
        label={kind === 'RAW' ? 'Партии сырья' : 'Сушёная продукция'}
        rows={list.result?.items ?? []}
        identify={(batch) => batch.id}
        columns={[
          {
            label: kind === 'RAW' ? 'Партия' : 'Продукция',
            cell: (batch) => (
              <Link
                onClick={save}
                state={target(batch) === detailPath(batch) ? state : undefined}
                to={target(batch)}
              >
                {batch.kind === 'RAW' ? '№ ' + batch.number : batch.name}
              </Link>
            ),
          },
          { label: 'Дата', cell: (batch) => displayDate(batch.effectiveDate) },
          {
            label: 'Статус',
            cell: (batch) => (
              <>
                <span className="status-chip" data-status={batch.status}>
                  {statuses[batch.status]}
                </span>
                {batch.inOven && (
                  <Link
                    className="cell-note"
                    to={'/production?batchId=' + batch.id}
                  >
                    Загрузки →
                  </Link>
                )}
              </>
            ),
          },
          {
            label: 'Остаток',
            cell: (batch) => <strong>{kg(batch.quantity)}</strong>,
            numeric: true,
          },
          ...(canPost
            ? [
                {
                  label: 'Действие',
                  cell: (batch: Batch) =>
                    weightInGrams(batch.quantity) > 0n && (
                      <div className="batch-actions">
                        {direct && (
                          <Link
                            className="batch-more"
                            onClick={save}
                            state={state}
                            to={detailPath(batch)}
                          >
                            Подробнее
                          </Link>
                        )}
                        <Link
                          className="row-go"
                          to={actionPath(batch)}
                          state={
                            kind === 'PRODUCT'
                              ? { fromList: '/product-batches' }
                              : undefined
                          }
                        >
                          {kind === 'RAW' ? 'В печь' : 'Фасовать'}{' '}
                          <ArrowRight size={16} aria-hidden="true" />
                        </Link>
                      </div>
                    ),
                },
              ]
            : []),
        ]}
      />
      <ListPagination list={list} />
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
  const { pathname } = useLocation();
  const back = (
    <BatchBack
      fallback={
        pathname.startsWith('/raw-batches/')
          ? '/raw-batches'
          : '/product-batches'
      }
    />
  );
  useLayoutEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [id]);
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
        {back}
        <p className="error" role="alert">
          {error}
        </p>
        <button onClick={() => retry(revision + 1)}>Повторить</button>
      </>
    );
  if (!batch)
    return (
      <>
        {back}
        <p role="status">Загрузка партии…</p>
      </>
    );
  return (
    <>
      {back}
      <SectionHeading
        title={
          batch.kind === 'RAW' ? batch.number + ' · ' + batch.name : batch.name
        }
      />
      <section className="panel batch-summary">
        <p>
          Остаток: <strong>{kg(batch.quantity)}</strong>
        </p>
        <p>
          {statuses[batch.status]} · {displayDate(batch.effectiveDate)}
        </p>
        {batch.receipts?.map((item) => (
          <p key={item.operationId}>
            {displayDate(item.operation.effectiveDate.slice(0, 10))} ·{' '}
            {item.operation.actor.displayName} · {item.materialSnapshot} ·
            Поставщик: {item.supplierSnapshot}. Принято: {kg(item.weight)}
          </p>
        ))}
        {canPost && batch.kind === 'RAW' && batch.status !== 'CONSUMED' && (
          <Link className="button" to={`/production/new?batchId=${batch.id}`}>
            Отправить в печь
          </Link>
        )}
        {canPost &&
          batch.kind === 'PRODUCT' &&
          weightInGrams(batch.quantity) > 0n && (
            <Link
              className="button"
              to={'/packing/new?productId=' + batch.id}
              state={{ fromList: '/product-batches' }}
            >
              Фасовать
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
        <Link to={`/production?view=history&batchId=${batch.id}`}>
          {batch.kind === 'RAW'
            ? 'История выпуска по партии'
            : 'История выпуска продукции'}
        </Link>
      )}
      {canReadShipments && batch.kind === 'PRODUCT' && (
        <p>
          <Link to={`/shipments?batchId=${batch.id}`}>История отгрузок</Link>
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
        {rows.map((row, index) => (
          <li key={row.batchId + index}>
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

export function CorrectionActions({
  id,
  direct = false,
}: {
  id: string;
  direct?: boolean;
}) {
  const path = '/admin/corrections/new?operationId=' + id;
  const actions = (
    <div className="correction-actions">
      <Link className="button" to={path}>
        <Pencil size={16} aria-hidden="true" />
        Корректировать
      </Link>
      <Link className="button cancel-action" to={path + '&cancel=1'}>
        <Ban size={16} aria-hidden="true" />
        Отменить документ
      </Link>
    </div>
  );
  return direct ? (
    actions
  ) : (
    <details className="row-actions">
      <summary>Действия</summary>
      {actions}
    </details>
  );
}
function History({ batchId, admin }: { batchId: string; admin: boolean }) {
  const list = useList<Movement>(`/batches/${batchId}/history?sort=desc`);
  return (
    <section className="panel">
      <h2>Журнал движений</h2>
      <ListControls list={list} />
      <DataTable
        layout="batch"
        label="Журнал движений"
        rows={list.result?.items ?? []}
        identify={(row) => row.id}
        columns={[
          {
            label: 'Документ',
            cell: (row) => (
              <div>
                {row.kind === 'CORRECTION'
                  ? 'Сторно'
                  : operationLabel(row.kind)}{' '}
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
      <ListPagination list={list} />
    </section>
  );
}

export function ProductionHistory({ admin }: { admin: boolean }) {
  const [params, setParams] = useSearchParams();
  const impact = params.get('batchId');
  return (
    <>
      <h2 className="sr-only">История выпуска</h2>
      <section className="panel period-filter">
        <ActionForm
          label="Применить период"
          action={async (values) => {
            const from = field(values, 'from');
            const to = field(values, 'to');
            if (from && to && from > to)
              throw new Error('Дата начала позже даты окончания');
            const filter = new URLSearchParams({ view: 'history' });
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
            Применён фильтр по складу.{' '}
            <Link to="/production?view=history">Все выпуски</Link>
          </p>
        )}
      </section>
      <Runs admin={admin} key={params.toString()} filter={params} />
    </>
  );
}

function Runs({ filter, admin }: { filter: URLSearchParams; admin: boolean }) {
  const query = new URLSearchParams(filter);
  query.delete('view');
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
                {row.load && (
                  <small className="cell-note">
                    Загрузка · {row.load.operation.actor.displayName} ·{' '}
                    {new Date(row.load.operation.createdAt).toLocaleString(
                      'ru-RU',
                      { timeZone: 'Europe/Minsk' },
                    )}
                  </small>
                )}
                {admin && !row.reversedBy && (
                  <CorrectionActions id={row.operationId} />
                )}
              </>
            ),
          },
          { label: 'Дата', cell: (row) => displayDate(row.effectiveDate) },
          {
            label: 'Сотрудник',
            cell: (row) => row.actor,
          },
          {
            label: 'Расход',
            cell: (row) => (
              <ul className="table-lines">
                {row.inputs.map((item) => (
                  <li key={item.batchId}>
                    <Link to={`/raw-batches/${item.batchId}`}>
                      {item.material} · {item.batchSnapshot}
                    </Link>{' '}
                    · <span className="numeric">{kg(item.weight)}</span>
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
                    · {item.productSnapshot} ·{' '}
                    <span className="numeric">{kg(item.weight)}</span>
                  </li>
                ))}
                {row.dryingLoss && (
                  <li className="cell-note">
                    Усушка ·{' '}
                    <span className="numeric">{kg(row.dryingLoss)}</span>
                    <br />
                    {dryingSummary(
                      row.inputs[0]?.weight,
                      row.outputs[0]?.weight,
                    )}
                  </li>
                )}
              </ul>
            ),
          },
        ]}
      />
      <ListPagination list={list} />
    </>
  );
}

function draftPlan(rows: Draft[], except?: string) {
  return { options: available(rows, except), used: reserved(rows, except) };
}
export const Plan = createContext(draftPlan([]));
export function Picker<T extends { id: string }>({
  path,
  label,
  position,
  name,
  title,
  initial,
  eligible,
  optional = false,
  onPick,
  metadata,
  emptyLabel,
  shared,
  suggest,
  extra = [],
}: {
  extra?: Option[];
  path: string;
  label: string;
  position?: number;
  name: string;
  title: (item: T) => string;
  initial?: T;
  eligible?: (item: T) => boolean;
  optional?: boolean;
  onPick?: (id: string, option?: Option) => void;
  metadata?: (item: T) => Omit<Option, 'id' | 'title'>;
  emptyLabel?: string;
  shared?: FirstPage<T>;
  suggest?: (title: string) => boolean;
}) {
  const access = useContext(DraftAccess);
  const fields = new URLSearchParams(useContext(DraftInput));
  const userId = access?.userId;
  const online = access?.online ?? true;
  const list = useList<T>(path, online, shared);
  const { used, options: localOptions } = useContext(Plan);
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
    .map((item) => ({ id: item.id, title: title(item), ...metadata?.(item) }));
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
  const fromDrafts: Option[] = localOptions
    .filter(
      (s) =>
        (s.kind === 'raw' && path === rawPath(s.materialId!)) ||
        (s.kind === 'packed' && path === '/packed-stock') ||
        (s.kind === 'product' &&
          path.startsWith('/batches?') &&
          path.includes('kind=PRODUCT')),
    )
    .filter(
      (o) =>
        !online || o.title.toLowerCase().includes(list.search.toLowerCase()),
    );
  const base = online ? options : (cached?.options ?? []);
  const choices: Option[] = [
    ...extra.filter(
      (o) =>
        !base.some((x) => x.id === o.id) &&
        (!online || o.title.toLowerCase().includes(list.search.toLowerCase())),
    ),
    ...fromDrafts,
    ...base,
  ];
  const planned =
    selected && (path.startsWith('/batches?') || path === '/packed-stock')
      ? used.get(selected.id)
      : undefined;
  const selectedOption = choices.find((o) => o.id === selected?.id);
  const planUnits = path === '/packed-stock';
  const quantity = selectedOption?.quantity ?? selected?.quantity;
  const remaining =
    quantity && planned
      ? (planUnits ? BigInt(quantity) : weightInGrams(quantity)) - planned
      : undefined;
  const suggested =
    suggest && !selected && !list.search
      ? choices.filter((item) => suggest(item.title)).slice(0, 4)
      : [];
  function pick(id: string, option?: Option) {
    onPick?.(id, option);
    setSelected(option);
  }
  const chosen =
    fields.get(name) === selected?.id
      ? selected
      : (choices.find((option) => option.id === selected?.id) ?? selected);
  return (
    <div className="stock-picker">
      <RequiredField
        label={
          <>
            {label}
            {position && <span className="sr-only"> {position}</span>}
          </>
        }
        optional={optional}
      >
        <ChoiceField
          label={position ? `${label} ${position}` : label}
          choices={choices}
          chosen={chosen}
          list={list}
          online={online}
          name={name}
          placeholder={optional ? (emptyLabel ?? 'Все') : 'Выберите из списка'}
          required={!optional}
          onPick={pick}
        />
      </RequiredField>
      <input type="hidden" name={`${name}Label`} value={chosen?.title ?? ''} />
      {name.startsWith('sku') &&
        (['skuName', 'article', 'brand'] as const).map((key) => (
          <input
            key={key}
            type="hidden"
            name={name + key}
            value={
              chosen?.[key] ??
              (fields.get(name) === chosen?.id
                ? (fields.get(name + key) ?? '')
                : '')
            }
          />
        ))}
      {selected && local(selected.id) && (
        <small>Из черновика · сначала проведите исходный документ</small>
      )}
      {planned !== undefined &&
        planned > 0n &&
        selected &&
        !local(selected.id) && (
          <small>
            В других черновиках:{' '}
            {planUnits ? String(planned) + ' пач.' : kg(decimal(planned))}
            {remaining !== undefined &&
              (remaining < 0n
                ? ' · Не хватает остатка'
                : ' · Свободно ' +
                  (planUnits ? remaining + ' пач.' : kg(decimal(remaining))))}
          </small>
        )}
      {path.startsWith('/batches?kind=RAW') && (
        <>
          <input
            type="hidden"
            name={name.replace('batch', 'number')}
            value={
              selectedOption?.number ??
              fields.get(name.replace('batch', 'number')) ??
              ''
            }
          />
          {!online && selectedOption?.quantity && (
            <small>На момент сохранения: {kg(selectedOption.quantity)}</small>
          )}
        </>
      )}
      {suggested.length > 0 && (
        <div className="toolbar" role="group" aria-label="Похожие названия">
          {suggested.map((option) => (
            <button
              key={option.id}
              className="secondary"
              type="button"
              data-draft-row
              onClick={() => pick(option.id, option)}
            >
              {option.title}
            </button>
          ))}
        </div>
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
      {online && !choices.length && list.result?.total === 0 && (
        <small>Записей нет</small>
      )}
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
  `${batch.kind === 'RAW' ? batch.number + ' · ' : ''}${batch.name} · остаток ${kg(batch.quantity)}`;

export function useCorrectionIntent() {
  const state = useContext(storage);
  return state?.intent?.mode === 'corrections' ? state.intent : undefined;
}
const savingDraftLabel = 'Сохранение…';
const draftTime = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Minsk',
  hour: '2-digit',
  minute: '2-digit',
});

// Packing and shipment use different version tokens. Check the original SKU
// before accepting its current stock version during manual review.
async function checkPackedSources(values: FormData) {
  const keys = [...values.keys()].filter(
    (k) =>
      (k === 'version' || k.startsWith('version-')) &&
      field(values, k).startsWith('packing:'),
  );
  if (!keys.length) return;
  const ids = keys.map((k) => field(values, k.replace('version', 'sku')));
  const query =
    '?pageSize=100&skuIds=' + encodeURIComponent([...new Set(ids)].join(','));
  type Versions = {
    items: { id: string; version: string; packGrams: number }[];
  };
  const [skus, stock] = await Promise.all([
    api<Versions>('/skus' + query),
    api<Versions>('/packed-stock' + query),
  ]);
  keys.forEach((key, i) => {
    const sku = skus.items.find((x) => x.id === ids[i]),
      item = stock.items.find((x) => x.id === ids[i]);
    if (
      !sku ||
      !item ||
      'packing:' + sku.version !== field(values, key) ||
      item.packGrams !== Number(field(values, key.replace('version', 'grams')))
    )
      throw Error('Товар изменился или закончился. Выберите его заново.');
    values.set(key, item.version);
  });
}
export function PostingForm({
  initialFields,
  confirmLabel = 'Провести',
  mode,
  title,
  resultTitle = resultTitles[mode],
  note,
  children,
  prepare,
}: {
  initialFields?: DraftFields;
  confirmLabel?: string;
  mode: PostingMode;
  title: string;
  resultTitle?: string;
  note?: string;
  children: ReactNode;
  prepare: (
    values: FormData,
  ) => Promise<Pick<Intent, 'body' | 'summary' | 'productNames' | 'drying'>>;
}) {
  const context = useContext(storage);
  if (!context) throw new Error('Inventory state unavailable');
  const [localIntent, setLocalIntent] = useState<Intent>();
  const { intent, setIntent } =
    mode === 'corrections'
      ? context
      : { intent: localIntent, setIntent: setLocalIntent };
  const route = useLocation();
  const [storedId] = useState(activeDraftId);
  const [unavailable, setUnavailable] = useState(false);
  const navigate = useNavigate();
  const closing = useRef(false);
  const changed = useRef(false);
  const [posted, setPosted] = useState<Posted>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const account = useContext(DraftAccess);
  const online = account?.online ?? false;
  const userId = mode === 'admin/operations' ? undefined : account?.userId;
  const draftMode = mode === 'corrections' ? mode + location.search : mode;
  const [draft, setDraft] = useState<Draft>();
  const [legacy, setLegacy] = useState(false);
  const [ready, setReady] = useState(false);
  const [draftStatus, setDraftStatus] = useState<string | { savedAt: number }>(
    '',
  );
  const lastSave = useRef(0);
  const saving = draftStatus === savingDraftLabel;
  const writer = useRef(new DraftWriter());
  const fields = useRef<DraftFields>([]);
  const records = useDrafts(userId);
  const draftId = draft?.id ?? writer.current.id;
  const plan = useMemo(
    () =>
      draftPlan(mode === 'corrections' ? [] : (records?.items ?? []), draftId),
    [mode, records, draftId],
  );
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
    void readDraft(userId, draftMode, storedId)
      .then((value) => {
        if (!active || !value) return;
        writer.current = new DraftWriter(value);
        fields.current = value.fields;
        setDraft(value);
        const saved = new URLSearchParams(value.fields);
        if (
          ((mode === 'production' && !saved.has('ovenV12')) ||
            (['write-offs', 'receipts'].includes(mode) &&
              !saved.has('stockV11')) ||
            (mode === 'shipments' && !saved.has('shipmentV12'))) &&
          !value.pending
        )
          setLegacy(true);
        if (value.pending) setIntent({ ...value.pending, mode });
        setDraftStatus(
          value.state === 'conflict'
            ? 'Требует исправления'
            : value.pending
              ? 'Статус операции неизвестен'
              : { savedAt: value.updatedAt },
        );
      })
      .catch(() => {
        if (active) {
          setUnavailable(true);
          setDraftStatus(storageFailure);
        }
      })
      .finally(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
    };
  }, [mode, draftMode, userId, setIntent, storedId]);
  function destination() {
    if (!online || new URLSearchParams(route.search).has('draft'))
      return '/drafts';
    if (mode === 'packing') return '/product-batches';
    if (mode === 'write-offs') {
      const kind = new URLSearchParams(fields.current).get('batchKind');
      if (kind === 'RAW') return '/raw-batches';
      if (kind === 'PRODUCT') return '/product-batches';
    }
    return journalUrl[mode];
  }
  async function cancelEdit() {
    if (!userId || closing.current) return;
    if (changed.current) {
      if (
        !window.confirm(
          draft
            ? 'Отменить изменения? Сохранённый черновик останется.'
            : 'Удалить введённые данные и закрыть форму?',
        )
      )
        return;
      closing.current = true;
      ++lastSave.current;
      try {
        if (draft && !draft.pending)
          await writer.current.save(
            userId,
            draftMode,
            draft.fields,
            draft.state,
          );
        else if (!draft) await writer.current.clear();
      } catch (reason) {
        closing.current = false;
        setDraftStatus(
          reason instanceof DraftConflict || reason instanceof DraftDependency
            ? reason.message
            : storageFailure,
        );
        return;
      }
    }
    navigate(destination(), { replace: true });
  }
  async function store(
    form?: HTMLFormElement,
    source: Draft['state'] | 'manual' = 'draft',
    pending?: Intent,
  ) {
    if (!userId) return true;
    const manual = source === 'manual';
    if (closing.current) return false;
    if (form) fields.current = formFields(form);
    if (
      (manual || source === 'draft') &&
      !draft &&
      mode !== 'corrections' &&
      !fields.current.some(
        ([key, value]) =>
          value.trim() &&
          /^(material|supplier|batchNumber|batch|weight|ovenMaterial|ovenId|loadId|output|inputWeight|customer|sku|packs|product|reason|bad|waste)(-|$)/.test(
            key,
          ),
      )
    ) {
      const version = ++lastSave.current;
      try {
        if (changed.current) await writer.current.clear();
        if (version !== lastSave.current) return false;
        changed.current = false;
        if (
          history.state?.key === route.key &&
          history.state?.bobikDraft === writer.current.id
        )
          history.replaceState({ ...history.state, bobikDraft: undefined }, '');
        setDraftStatus(manual ? 'Сначала заполните хотя бы одно поле.' : '');
      } catch (reason) {
        if (version === lastSave.current)
          setDraftStatus(
            reason instanceof DraftDependency || reason instanceof DraftConflict
              ? reason.message
              : storageFailure,
          );
      }
      return false;
    }
    if (manual) closing.current = true;
    if (source === 'draft') changed.current = true;
    const request = ++lastSave.current;
    const state = manual ? 'draft' : source;
    if (manual) setDraftStatus(savingDraftLabel);
    try {
      const savedAt = await writer.current.save(
        userId,
        draftMode,
        fields.current,
        state,
        pending && { ...pending, uncertain: true },
      );
      if (
        mode !== 'corrections' &&
        (history.state?.key ?? 'default') === route.key
      ) {
        history.replaceState(
          { ...history.state, bobikDraft: writer.current.id },
          '',
        );
      }
      if (request !== lastSave.current) return true;
      if (manual && (history.state?.key ?? 'default') === route.key) {
        context?.notifySaved(
          draftUrl({ mode: draftMode, id: writer.current.id }),
          destination(),
        );
        navigate(destination(), { replace: true });
      }
      setDraftStatus(
        state === 'conflict'
          ? 'Требует исправления'
          : state === 'pending'
            ? 'Статус операции неизвестен'
            : { savedAt },
      );
      return true;
    } catch (reason) {
      if (manual) closing.current = false;
      if (request !== lastSave.current) return false;
      setDraftStatus(
        reason instanceof DraftConflict || reason instanceof DraftDependency
          ? 'Не сохранено. ' + reason.message
          : storageFailure,
      );
      return false;
    }
  }
  if (unavailable)
    return (
      <section className="panel">
        <p role="alert">
          Черновик недоступен. Возможно, он уже проведён или удалён.
        </p>
        <Link to="/drafts">К черновикам</Link>
      </section>
    );
  if (legacy && draft)
    return (
      <section className="panel">
        <h2>Черновик прежней версии</h2>
        <p>
          Проверьте исходные данные.{' '}
          {mode === 'production'
            ? 'Выпуск теперь выполняется через печь. Перенесите в загрузку только вес сырья. Данные о выходе укажите после сушки.'
            : mode === 'shipments'
              ? 'Отгрузка теперь доступна только из готовых пачек. Перенесите покупателя и заново выберите товары и количество.'
              : 'После открытия выберите вид сырья и партию или продукцию заново.'}{' '}
          Сохранение заменит старый черновик.
        </p>
        <ul>
          {draft.fields
            .filter(
              ([k, v]) =>
                v &&
                (k.endsWith('Label') ||
                  k.startsWith('packs-') ||
                  ['weight', 'output', 'batchNumber', 'reason'].includes(k)),
            )
            .map(([k, v], index) => (
              <li key={index}>
                {(
                  {
                    weight: 'Вес, кг',
                    output: 'Выпуск, кг',
                    reason: 'Причина',
                    batchNumber: 'Партия',
                  } as Record<string, string>
                )[k] ?? 'Выбор'}
                : {v}
              </li>
            ))}
        </ul>
        <button
          onClick={() => {
            setDraft({
              ...draft,
              fields:
                mode === 'shipments'
                  ? draft.fields.filter(
                      ([k]) => k === 'customer' || k === 'customerLabel',
                    )
                  : draft.fields.filter(
                      ([key]) =>
                        ![
                          'batch',
                          'batchLabel',
                          'batchKind',
                          'product',
                          'productLabel',
                        ].includes(key),
                    ),
            });
            setLegacy(false);
          }}
        >
          Открыть для проверки
        </button>
      </section>
    );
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
          if (
            draft?.pending &&
            ((mode === 'production' &&
              !new URLSearchParams(draft.fields).has('ovenV12')) ||
              (mode === 'shipments' &&
                !new URLSearchParams(draft.fields).has('shipmentV12')))
          ) {
            setIntent(undefined);
            setLegacy(true);
            await store(undefined, 'conflict');
            return;
          }
        }
      }
      result ??= await api<Posted>(
        mode === 'production' ? '/oven-loads' : `/${mode}`,
        'POST',
        intent.body,
        intent.key,
        account?.userId,
      );
      const labels = fields.current
        .filter(([name]) => /^sku(?:-.+)?Label$/.test(name))
        .map(([, label]) => label);
      setPosted({
        ...result,
        drying: intent.drying,
        totals:
          Array.isArray(intent.summary) && !intent.drying
            ? intent.summary.filter((line) => line.total && line.value)
            : undefined,
        writtenOffKind:
          mode === 'write-offs'
            ? new URLSearchParams(fields.current).get('batchKind')
            : null,
        balances: result.balances.map((balance) => {
          if (balance.packs === undefined) return balance;
          const article = balance.number;
          const prefix = article + ' · ';
          const productName =
            intent.productNames && Object.hasOwn(intent.productNames, article)
              ? intent.productNames[article]
              : labels
                  .find((label) => label.startsWith(prefix))
                  ?.slice(prefix.length);
          return { ...balance, productName };
        }),
      });
      setIntent(undefined);
      window.dispatchEvent(new Event('stock-posted'));
      if (userId) {
        try {
          await writer.current.clear(result.balances);
          if ((history.state?.key ?? 'default') === route.key)
            history.replaceState(
              { ...history.state, bobikDraft: undefined },
              '',
            );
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
        setIntent(undefined);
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
      {!posted && (
        <SectionHeading
          title={title}
          note={note}
          action={
            !intent && !!userId && mode !== 'corrections' ? (
              <Link className="draft-shortcut" to="/drafts">
                Черновики
                {records?.items.length ? ' · ' + records.items.length : ''}
              </Link>
            ) : undefined
          }
        />
      )}

      {posted && (
        <section className="panel result-panel" role="status">
          <header className="result-header">
            <span className="result-icon">
              <Check size={22} strokeWidth={2.4} aria-hidden="true" />
            </span>
            <div>
              <h1 tabIndex={-1} ref={success}>
                {resultTitle === 'Отмена документа'
                  ? 'Документ отменён'
                  : completed[mode]}
              </h1>
              <h2>
                {resultTitle}: {posted.number}
              </h2>
            </div>
          </header>
          {posted.totals?.length ? <ReviewLines lines={posted.totals} /> : null}
          {posted.drying && (
            <div className="oven-totals">
              <strong>{posted.drying.name}</strong>
              <span>
                {kg(posted.drying.input)} → {kg(posted.drying.output)}
              </span>
              <span>
                {dryingSummary(posted.drying.input, posted.drying.output)}
              </span>
            </div>
          )}
          {posted.balances.length > 0 && (
            <>
              <h3>Остатки после операции</h3>
              <ul
                className="result-balances"
                aria-label="Остатки после операции"
              >
                {posted.balances.map((balance) => (
                  <li key={balance.batchId}>
                    <div className="result-item">
                      {balance.productName && (
                        <strong>{balance.productName}</strong>
                      )}
                      <span>
                        {balance.packs !== undefined ? 'Арт. ' : ''}
                        {balance.number}
                      </span>
                    </div>
                    <div
                      className="result-quantity"
                      data-empty={weightInGrams(balance.quantity) === 0n}
                    >
                      {balance.packs !== undefined && (
                        <strong>{balance.packs} пач.</strong>
                      )}
                      <strong>{kg(balance.quantity)}</strong>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
          <ResultActions
            following={
              ready &&
              online &&
              !busy &&
              draftStatus !== storageFailure &&
              storedId
                ? records?.items.find(
                    (d) =>
                      d.id !== draftId &&
                      d.state === 'draft' &&
                      filledDraft(d) &&
                      !parents(d).length,
                  )
                : undefined
            }
            draftCount={
              userId
                ? (records?.items.filter((d) => d.id !== draftId).length ?? 0)
                : 0
            }
            mode={mode}
            posted={posted}
            ready={!busy && draftStatus !== storageFailure}
          />
        </section>
      )}
      {draft && initialFields && mode !== 'drying' && !posted && !intent && (
        <p role="status">
          Открыт сохранённый черновик. Проверьте выбранные позиции перед
          продолжением.
        </p>
      )}
      {!posted && (!userId || ready) && (
        <section
          className="panel"
          hidden={Boolean(intent)}
          key={editingKey}
          ref={formContainer}
          inert={saving}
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
          <Plan.Provider value={plan}>
            <DraftAccess.Provider value={userId && account ? account : null}>
              <DraftInput.Provider value={draft?.fields ?? initialFields ?? []}>
                <ActionForm
                  hideSubmit={!online && !!userId}
                  label={
                    mode === 'drying'
                      ? 'Проверить выгрузку'
                      : mode === 'production'
                        ? 'Проверить загрузку'
                        : 'Проверить данные'
                  }
                  cancelTo={journalUrl[mode]}
                  onCancel={userId ? cancelEdit : undefined}
                  extraAction={
                    userId && (
                      <button
                        type="button"
                        className={
                          online ? 'secondary save-draft' : 'offline-save'
                        }
                        disabled={saving}
                        aria-busy={saving}
                        aria-live="polite"
                        onClick={(event) =>
                          void store(
                            event.currentTarget.form ?? undefined,
                            'manual',
                          )
                        }
                      >
                        {saving ? savingDraftLabel : 'Сохранить черновик'}
                      </button>
                    )
                  }
                  action={async (values) => {
                    if (closing.current) return;
                    fields.current = [...values].map(([key, v]) => [
                      key,
                      String(v),
                    ]);
                    if (!online) {
                      await store(undefined, 'manual');
                      return;
                    }
                    if (mode !== 'corrections' && userId) {
                      if (
                        [...consumption(mode, fields.current).keys()].some(
                          local,
                        )
                      )
                        throw Error(
                          'Сначала проведите исходный документ в разделе «Черновики».',
                        );
                    }
                    if (mode === 'shipments' || mode === 'pack-write-offs')
                      await checkPackedSources(values);
                    const { body, summary, productNames, drying } =
                      await prepare(values);
                    setError('');
                    setIntent({
                      key: crypto.randomUUID(),
                      mode,
                      body,
                      summary,
                      productNames,
                      drying,
                      path:
                        mode === 'corrections'
                          ? location.pathname + location.search
                          : undefined,
                    });
                  }}
                >
                  {mode === 'production' && (
                    <input type="hidden" name="ovenV12" value="1" />
                  )}
                  {['write-offs', 'receipts'].includes(mode) && (
                    <input type="hidden" name="stockV11" value="1" />
                  )}
                  {children}
                </ActionForm>
              </DraftInput.Provider>
            </DraftAccess.Provider>
          </Plan.Provider>
        </section>
      )}
      {typeof draftStatus === 'object' ? (
        <p className="draft-saved" role="status">
          <Check size={16} aria-hidden="true" />
          <span>
            Автосохранено в{' '}
            <time dateTime={new Date(draftStatus.savedAt).toISOString()}>
              {draftTime.format(draftStatus.savedAt)}
            </time>
          </span>
        </p>
      ) : (
        draftStatus && (
          <p
            className={saving ? 'draft-saved' : undefined}
            role={draftStatus === storageFailure ? 'alert' : 'status'}
          >
            {saving ? 'Сохранение на устройстве…' : draftStatus}
          </p>
        )
      )}
      {draft &&
        Date.now() - draft.updatedAt > draftLifetime &&
        !draft.pending && (
          <p role="status">
            Черновик старше семи дней. Проверьте актуальность данных перед
            отправкой.{' '}
            <button
              type="button"
              className="cancel-action"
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
        <section className="panel review-panel">
          <h2 ref={confirmation} tabIndex={-1}>
            {intent.uncertain
              ? busy
                ? 'Проверяем статус операции'
                : 'Статус операции неизвестен'
              : 'Подтвердите проведение'}
          </h2>
          <div
            className={
              'document-comparison' + (mode === 'corrections' ? ' compare' : '')
            }
          >
            {Array.isArray(intent.summary) ? (
              <ReviewLines lines={intent.summary} />
            ) : (
              intent.summary.split('\n').map((line, i) => (
                <div
                  key={i}
                  className={
                    /^(Было:|→ Стало:|Итого|Причина:|Остатки)/.test(line)
                      ? 'comparison-heading'
                      : undefined
                  }
                >
                  {line}{' '}
                </div>
              ))
            )}
          </div>
          {intent.uncertain && (
            <p>
              {busy
                ? 'Ждём ответ сервера.'
                : 'Нажмите «Проверить результат». Повторно заполнять форму не нужно.'}
            </p>
          )}
          <div className="form-actions">
            <button
              className={
                !intent.uncertain && confirmLabel === 'Подтвердить отмену'
                  ? 'danger'
                  : undefined
              }
              disabled={busy || !online}
              onClick={() => void send()}
            >
              {busy
                ? 'Подождите…'
                : intent.uncertain
                  ? 'Проверить результат'
                  : confirmLabel}
            </button>
            {!intent.uncertain && (
              <button
                className="secondary"
                onClick={() => setIntent(undefined)}
              >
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

function ReceiptFields() {
  const saved = new URLSearchParams(useContext(DraftInput));
  const [material, setMaterial] = useState(saved.get('material') ?? '');
  const [number, setNumber] = useState(saved.get('batchNumber') ?? '');
  const online = useContext(DraftAccess)?.online;
  const [hint, setHint] = useState('');
  useEffect(() => {
    setHint('');
    if (!material || !number.trim() || !online) return;
    let active = true;
    const timer = setTimeout(
      () =>
        void api<{ items: Batch[] }>(
          '/batches?kind=RAW&' +
            new URLSearchParams({
              materialId: material,
              number: number.trim(),
            }),
        )
          .then(({ items }) => {
            if (active && items[0])
              setHint(
                'Пополнение существующей партии. Сейчас на складе: ' +
                  kg(items[0].quantity),
              );
          })
          .catch(() => {
            if (active) setHint('Не удалось проверить номер партии');
          }),
      250,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [material, number, online]);
  return (
    <>
      <Picker
        path="/directories/material-types"
        label="Вид сырья"
        name="material"
        title={directoryTitle}
        eligible={(item) => item.active}
        onPick={setMaterial}
      />
      <Picker
        path="/directories/suppliers"
        label="Поставщик"
        name="supplier"
        title={directoryTitle}
        eligible={(item) => item.active}
      />
      <BatchNumber manual onChange={setNumber} />
      {hint && <p role="status">{hint}</p>}
    </>
  );
}
const missingLink =
  'Для этого сырья не настроена сушёная продукция. Обратитесь к администратору.';
export function RawSelection({
  initial,
  production = false,
  correction = false,
  suffix = '',
}: {
  suffix?: string;
  correction?: boolean;
  initial?: Batch;
  production?: boolean;
}) {
  const fields = useContext(DraftInput);
  const saved = new URLSearchParams(fields);
  const online = useContext(DraftAccess)?.online ?? true;
  const start = saved.get('material' + suffix) ?? initial?.materialId ?? '';
  const [material, setMaterial] = useState(start);
  const [id, setId] = useState(
    saved.get('batch' + suffix) ?? initial?.id ?? '',
  );
  const [detail, setDetail] = useState<Batch>();
  const [error, setError] = useState('');
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    setError('');
    setDetail(undefined);
    if (!id || !online || !material || local(id)) return;
    let active = true;
    void api<{ items: Batch[] }>(
      '/batches?kind=RAW&batchId=' +
        encodeURIComponent(id) +
        (correction ? '' : '&available=true'),
    )
      .then(({ items }) => {
        const row = items[0];
        if (active) {
          if (!row)
            setError('Партия недоступна или израсходована. Выберите другую.');
          else if (row.materialId !== material)
            setError('Проверьте вид сырья и выберите партию повторно.');
          else setDetail(row);
        }
      })
      .catch((reason) => {
        if (active) setError(message(reason));
      });
    return () => {
      active = false;
    };
  }, [material, id, online, correction]);
  const batch = detail?.id === id ? detail : undefined;
  return (
    <>
      <Picker
        path="/directories/material-types"
        name={'material' + suffix}
        label="Вид сырья"
        title={directoryTitle}
        initial={
          initial?.materialId
            ? { id: initial.materialId, name: initial.name, active: true }
            : undefined
        }
        onPick={(v) => {
          setChanged(true);
          setMaterial(v);
          setId('');
        }}
      />
      {material && (
        <DraftInput.Provider value={changed ? [] : fields}>
          <Picker
            key={material}
            path={rawPath(material)}
            metadata={(b: Batch) => ({
              number: b.number,
              quantity: b.quantity,
            })}
            label="Партия сырья"
            name={'batch' + suffix}
            title={batchTitle}
            initial={changed ? undefined : initial}
            onPick={setId}
          />
        </DraftInput.Provider>
      )}
      {error && <p role="alert">{error}</p>}
      {id && !local(id) && material && online && !batch && !error && (
        <p role="status">Проверяем остаток…</p>
      )}
      {batch && (
        <p>
          {correction ? 'Сейчас на складе' : 'Доступно'}:{' '}
          <strong>{kg(batch.quantity)}</strong>
        </p>
      )}
      {production && (
        <>
          {correction && batch && saved.get('product') !== batch.productId && (
            <p role="alert">
              Исходная продукция — {saved.get('productLabel')}. Проверьте новое
              соответствие перед сохранением.
            </p>
          )}
          <input name="product" type="hidden" value={batch?.productId ?? ''} />
          <input
            name="productLabel"
            type="hidden"
            value={batch?.productName ?? ''}
          />
          {batch &&
            (batch.productId ? (
              <p>
                Сушёная продукция: <strong>{batch.productName}</strong>
              </p>
            ) : (
              <p role="alert" className="error">
                {missingLink}
              </p>
            ))}
          {!online && (
            <small>Продукция и остаток будут проверены после подключения</small>
          )}
        </>
      )}
    </>
  );
}
export function BatchNumber({
  manual = false,
  onChange,
}: {
  manual?: boolean;
  onChange?: (value: string) => void;
}) {
  const fields = new URLSearchParams(useContext(DraftInput));
  return (
    <label>
      Номер партии
      <input
        name="batchNumber"
        maxLength={120}
        required={manual}
        placeholder={manual ? 'Введите номер' : 'Автоматически'}
        onChange={(e) => onChange?.(e.target.value)}
        defaultValue={fields.get('batchNumber') ?? ''}
      />
    </label>
  );
}
export function ovenSuffix(id: string) {
  return id === '0' ? '' : '-' + id;
}

export function ovenLines(values: FormData) {
  const keys = values.getAll('ovenRow').map(String);
  const seen = new Set<string>();
  return (keys.length ? keys : ['0']).map((key) => {
    const suffix = ovenSuffix(key);
    const batchId = field(values, 'batch' + suffix);
    if (!batchId) throw Error('Выберите партию сырья');
    if (seen.has(batchId))
      throw Error('Укажите общий вес одной партии в одной строке.');
    seen.add(batchId);
    return {
      batchId,
      weight: weight(values, 'weight' + suffix),
      materialId: field(values, 'material' + suffix),
      label: field(values, 'batch' + suffix + 'Label'),
    };
  });
}

export function OvenLines({
  initial,
  correction = false,
}: {
  initial?: Batch;
  correction?: boolean;
}) {
  const fields = useContext(DraftInput);
  const [keys, setKeys] = useState(() => {
    const saved = new URLSearchParams(fields).getAll('ovenRow');
    return saved.length ? saved : ['0'];
  });
  return (
    <>
      {keys.map((key, index) => {
        const suffix = ovenSuffix(key);
        return (
          <fieldset
            key={key}
            className="form-fields stock-line"
            aria-label={'Партия ' + (index + 1)}
          >
            <input type="hidden" name="ovenRow" value={key} />
            {keys.length > 1 && (
              <div className="line-heading">
                <h3>Партия {index + 1}</h3>
                <button
                  type="button"
                  className="cancel-action"
                  data-draft-row
                  aria-label={'Убрать строку ' + (index + 1)}
                  onClick={() => setKeys(keys.filter((k) => k !== key))}
                >
                  Убрать
                </button>
              </div>
            )}
            <RawSelection
              suffix={suffix}
              correction={correction}
              initial={key === '0' ? initial : undefined}
            />
            <RequiredField label="Вес загрузки, кг">
              <DraftText name={'weight' + suffix} />
            </RequiredField>
          </fieldset>
        );
      })}
      {keys.length < 100 && (
        <button
          type="button"
          className="secondary"
          data-draft-row
          onClick={() => setKeys([...keys, crypto.randomUUID()])}
        >
          Добавить партию
        </button>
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
    void api<Batch>(`/batches/${encodeURIComponent(sourceId)}`)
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
      title={raw ? 'Приём сырья' : 'Загрузить в печь'}
      prepare={async (values) => {
        if (!raw) {
          const items = [];
          const summary = [];
          for (const { batchId, weight: qty, materialId } of ovenLines(
            values,
          )) {
            const current = await api<Batch>(
              '/batches/' + encodeURIComponent(batchId),
            );
            if (current.kind !== 'RAW' || current.materialId !== materialId)
              throw Error('Проверьте вид сырья и партию.');
            if (weightInGrams(qty) > weightInGrams(current.quantity))
              throw Error(
                'Партия ' +
                  current.number +
                  ' · доступно ' +
                  kg(current.quantity),
              );
            items.push({ batchId, weight: qty });
            summary.push({
              label: current.name,
              detail: 'Партия ' + current.number,
              value: kg(qty),
            });
          }
          return {
            body: items.length === 1 ? items[0]! : { items },
            summary:
              summary.length === 1
                ? [{ ...summary[0]!, total: true }]
                : [
                    ...summary,
                    {
                      label: 'Всего в загрузке',
                      value: kg(
                        decimal(
                          items.reduce(
                            (sum, item) => sum + weightInGrams(item.weight),
                            0n,
                          ),
                        ),
                      ),
                      total: true,
                    },
                  ],
          };
        }
        const first = weight(values, 'weight');
        const batchNumber = field(values, 'batchNumber').trim();
        if (!batchNumber) throw Error('Введите номер партии');
        return {
          body: {
            materialTypeId: field(values, 'material'),
            supplierId: field(values, 'supplier'),
            weight: first,
            batchNumber,
          },
          summary: [
            {
              label: field(values, 'materialLabel'),
              detail: 'Партия ' + batchNumber,
              value: kg(first),
              total: true,
            },
            { label: 'Поставщик', detail: field(values, 'supplierLabel') },
          ],
        };
      }}
    >
      {raw ? (
        <>
          <ReceiptFields />
          <RequiredField label="Вес сырья, кг">
            <DraftText name="weight" />
          </RequiredField>
        </>
      ) : (
        <OvenLines key={preselected?.id} initial={preselected} />
      )}
    </PostingForm>
  );
}

export function DraftText({
  name,
  onValue,
  value,
  describedBy,
}: {
  describedBy?: string;
  value?: string;
  name: string;
  onValue?: (s: string) => void;
}) {
  const saved = new URLSearchParams(useContext(DraftInput)).get(name);
  return (
    <input
      name={name}
      aria-describedby={describedBy}
      inputMode="decimal"
      required
      maxLength={16}
      onChange={onValue ? (e) => onValue(e.target.value) : undefined}
      autoComplete="off"
      value={value}
      defaultValue={value === undefined ? (saved ?? '') : undefined}
    />
  );
}
