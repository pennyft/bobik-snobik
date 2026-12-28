import { useState } from 'react';
import {
  ChevronDown,
  RefreshCw,
  Clock3,
  SlidersHorizontal,
} from 'lucide-react';
import { Link, useLocation, useSearchParams } from 'react-router';
import {
  dryingRates,
  dryingLabels,
  showDrying,
  kg,
  weightInGrams,
} from '@bobik/shared/weight';
import { mass } from '../lib/draft-plan';
import { DataTable, SectionHeading } from '../components/workspace';
import { ListControls, ListPagination, useList } from './access/admin';
import { displayDate } from './inventory';
import { deliveryLabels, ShipmentFilters } from './stock-documents';

const localTime = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Minsk',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const count = new Intl.NumberFormat('ru-RU');
function stamp(value: string) {
  return localTime
    .format(new Date(value))
    .replace(' г.,', ' ·')
    .replace(' г.', '');
}
function EventTime({ value }: { value: string }) {
  return (
    <time dateTime={value} title="Время проведения по Минску">
      {stamp(value)}
    </time>
  );
}
function stockDrying(values: Stock['drying']) {
  if (!values) return 'Недостаточно данных';
  const input = weightInGrams(values.input),
    output = weightInGrams(values.output);
  const rates = dryingRates(input, output);
  return rates
    ? mass(input - output) +
        ' (' +
        showDrying(dryingLabels.percent, rates.percent) +
        ')'
    : 'Недостаточно данных';
}
type Stock = {
  drying?: { input: string; output: string } | null;
  oldestLoadAt?: string;
  lastAddedAt: string | null;
  name: string;
  weight: string;
  article?: string;
  packGrams?: number;
  packs?: string;
};
type Order = {
  number: string;
  effectiveDate: string;
  createdAt: string;
  deliveredAt: string | null;
  customerSnapshot: string;
  totalWeight: string;
  status: keyof typeof deliveryLabels;
  items: {
    productSnapshot: string;
    skuName: string | null;
    article: string | null;
    packs: number | null;
    packGrams: number | null;
    weight: string;
  }[];
};

const clock = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Minsk',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
function elapsed(value: string, now: number) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(value)) / 60000));
  if (minutes < 1) return 'менее минуты';
  if (minutes < 60) return minutes + ' мин';
  return Math.floor(minutes / 60) + ' ч ' + (minutes % 60) + ' мин';
}
function Heading({
  title,
  reload,
  updatedAt,
}: {
  title: string;
  reload: () => void;
  updatedAt: number | undefined;
}) {
  return (
    <SectionHeading
      note={updatedAt ? 'Обновлено в ' + clock.format(updatedAt) : undefined}
      title={title}
      action={
        <button
          type="button"
          className="button secondary overview-refresh"
          title="Обновить"
          aria-label="Обновить"
          onClick={reload}
        >
          <RefreshCw size={16} aria-hidden="true" /> Обновить
        </button>
      }
    />
  );
}

// Keep the search when changing filters, but reset it when leaving the section.
function useOverviewList<T>(path: string) {
  const [search, setSearch] = useState('');
  const list = useList<T>(
    path + '&search=' + encodeURIComponent(search),
    true,
    undefined,
    60000,
  );
  return { ...list, setSearch };
}

const titles = {
  raw: 'Сырьё',
  oven: 'В печи',
  dried: 'Высушено',
  packed: 'Упаковано',
};
const events = {
  raw: ['Последняя приёмка', 'Приёмка'],
  oven: ['Время в печи', 'В печи'],
  dried: ['Последний выпуск', 'Выпуск'],
  packed: ['Последняя фасовка', 'Фасовка'],
} as const;
const metrics = {
  raw: 'Всего сырья',
  oven: 'Сырья в печи',
  dried: 'Без упаковки',
  packed: 'Упаковано',
};
function Duration({
  first,
  last,
  now,
}: {
  first: string;
  last: string;
  now: number;
}) {
  const shortest = elapsed(last, now),
    longest = elapsed(first, now);
  return (
    <span title={'Последняя загрузка · ' + stamp(last)}>
      {shortest === longest ? longest : shortest + ' — ' + longest}
    </span>
  );
}
function Balances({ stage }: { stage: keyof typeof titles }) {
  const [zeros, setZeros] = useState(false);
  const [filters, setFilters] = useState(false);
  const packed = stage === 'packed';
  const warehouse = packed || stage === 'dried';
  const list = useOverviewList<Stock>(
    '/overview/stock?stage=' + stage + '&includeZero=' + zeros,
  );
  const totals = list.result as
    | (typeof list.result & { totalWeight: string; totalPacks?: string })
    | undefined;
  const [eventTitle, event] = events[stage];
  return (
    <>
      <Heading
        title={warehouse ? 'Склад' : titles[stage]}
        reload={list.reload}
        updatedAt={list.updatedAt}
      />
      {warehouse && (
        <nav className="tabs" aria-label="Остатки на складе">
          <Link to="/warehouse" aria-current={!packed}>
            Высушено
          </Link>
          <Link to="/warehouse?view=packed" aria-current={packed}>
            Упаковано
          </Link>
        </nav>
      )}
      <div className="overview-balance" aria-live="polite">
        <div>
          <span>{list.search ? 'Вес по запросу' : metrics[stage]}</span>
          <strong>{totals ? kg(totals.totalWeight) : '—'}</strong>
        </div>
        {packed && (
          <div>
            <span>Пачек</span>
            <strong>
              {totals?.totalPacks
                ? count.format(BigInt(totals.totalPacks))
                : '—'}
            </strong>
          </div>
        )}
        <div>
          <span>Позиций</span>
          <strong>{totals ? count.format(totals.total) : '—'}</strong>
        </div>
      </div>
      <div className="overview-tools">
        {stage !== 'oven' && (
          <>
            <button
              type="button"
              className="button secondary overview-options"
              aria-label="Фильтры"
              aria-expanded={filters}
              onClick={() => setFilters(!filters)}
            >
              <SlidersHorizontal size={18} aria-hidden="true" />
              <span>Фильтры</span>
              {zeros && '1'}
            </button>
            {filters && (
              <label className="check overview-zero">
                <input
                  type="checkbox"
                  checked={zeros}
                  onChange={(e) => setZeros(e.target.checked)}
                />
                Показать нулевые остатки
              </label>
            )}
          </>
        )}
        <ListControls
          list={list}
          placeholder={
            packed
              ? 'Товар или артикул'
              : warehouse
                ? 'Название продукции'
                : 'Название сырья'
          }
        />
      </div>
      <DataTable
        layout="overview"
        label={titles[stage]}
        rows={list.result?.items ?? []}
        identify={(row) => row.article ?? row.name}
        columns={[
          {
            label: warehouse ? 'Продукция' : 'Сырьё',
            cell: (row) => (
              <>
                <strong>{row.name}</strong>
                {stage === 'dried' && (
                  <small className="cell-note">
                    Усушка по выпускам · {stockDrying(row.drying)}
                  </small>
                )}
                {row.article && (
                  <small className="cell-note">
                    Арт. {row.article} · {row.packGrams} г
                  </small>
                )}
              </>
            ),
          },
          {
            label: eventTitle,
            cell: (row) =>
              row.lastAddedAt ? (
                <span className="overview-event">
                  <span>{event} · </span>
                  {row.oldestLoadAt && list.updatedAt ? (
                    <Duration
                      first={row.oldestLoadAt}
                      last={row.lastAddedAt}
                      now={list.updatedAt}
                    />
                  ) : (
                    <EventTime value={row.lastAddedAt} />
                  )}
                </span>
              ) : (
                <span className="no-addition">—</span>
              ),
          },
          {
            label: 'Остаток',
            numeric: true,
            cell: (row) => (
              <>
                <strong
                  className={
                    weightInGrams(row.weight) === 0n
                      ? 'empty-balance'
                      : undefined
                  }
                >
                  {packed && row.packs
                    ? count.format(BigInt(row.packs)) + ' пач.'
                    : kg(row.weight)}
                </strong>
                {packed && (
                  <small className="cell-note">{kg(row.weight)}</small>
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

function Orders() {
  const [params] = useSearchParams();
  const [buyer, setBuyer] = useState('');
  const query = new URLSearchParams({ sort: 'desc', buyer });
  for (const key of ['dateFrom', 'dateTo', 'status']) {
    const value = params.get(key);
    if (value) query.set(key, value);
  }
  const list = useOverviewList<Order>('/overview/shipments?' + query);
  const totals = list.result as
    | (typeof list.result & {
        counts: Record<keyof typeof deliveryLabels, number>;
      })
    | undefined;
  return (
    <>
      <Heading
        title="Отгрузки"
        reload={list.reload}
        updatedAt={list.updatedAt}
      />
      <div className="overview-filters">
        <ShipmentFilters
          counts={totals?.counts}
          buyer={{ value: buyer, apply: setBuyer }}
        />
        <ListControls list={list} placeholder="Номер, товар или артикул" />
      </div>
      {list.result?.items.length ? (
        <div className="table-surface overview-orders">
          {list.result.items.map((doc) => {
            const packs = doc.items.reduce(
              (n, line) => n + (line.packs ?? 0),
              0,
            );
            return (
              <details key={doc.number}>
                <summary>
                  <span className="order-id">{doc.number}</span>
                  <span className="order-state" data-status={doc.status}>
                    {deliveryLabels[doc.status]}
                  </span>
                  <strong className="order-buyer">
                    {doc.customerSnapshot}
                  </strong>
                  <span className="order-date">
                    {displayDate(doc.effectiveDate)}
                  </span>
                  <span className="order-amount">
                    {packs > 0 && <span>{count.format(packs)} пач.</span>}
                    <strong>{kg(doc.totalWeight)}</strong>
                  </span>
                  <ChevronDown size={18} aria-hidden="true" />
                </summary>
                <div className="order-times">
                  <Clock3 size={15} aria-hidden="true" />
                  <span>
                    Оформлено <EventTime value={doc.createdAt} />
                  </span>
                  {doc.deliveredAt && (
                    <span>
                      Доставка подтверждена{' '}
                      <EventTime value={doc.deliveredAt} />
                    </span>
                  )}
                </div>
                <ul className="table-lines">
                  {doc.items.map((line, index) => (
                    <li key={index}>
                      <span>
                        {line.skuName ?? line.productSnapshot}
                        {line.article && (
                          <small className="cell-note">
                            Арт. {line.article} · {line.packGrams} г
                          </small>
                        )}
                      </span>
                      <span className="order-amount">
                        {line.packs !== null && line.packs + ' пач.'}
                        <span>{kg(line.weight)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            );
          })}
        </div>
      ) : null}
      <ListPagination list={list} />
    </>
  );
}

export default function Overview() {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  if (pathname === '/shipments')
    return (
      <div className="overview">
        <Orders />
      </div>
    );
  const stage =
    pathname === '/'
      ? 'raw'
      : pathname === '/production'
        ? 'oven'
        : params.get('view') === 'packed'
          ? 'packed'
          : 'dried';
  return (
    <div className="overview">
      <Balances key={stage} stage={stage} />
    </div>
  );
}
