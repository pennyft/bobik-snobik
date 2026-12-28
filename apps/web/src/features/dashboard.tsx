import { mass } from '../lib/draft-plan';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  ArrowRight,
  PackagePlus,
  PackageOpen,
  ArrowUpRight,
  Factory,
  History,
  MinusSquare,
  Plus,
  Truck,
} from 'lucide-react';
import {
  DataTable,
  NavigationTile,
  SectionHeading,
} from '../components/workspace';
import { api, type Page, type Role } from '../lib/api';
import { kg, weightInGrams } from '@bobik/shared/weight';
import { displayDate, operationLabel } from './inventory';
import { message } from './access/forms';

const headings: Record<Role, string> = {
  A: 'Администрирование',
  P: 'Производство',
  S: 'Отгрузки',
  M: 'Руководитель',
};
const receipt = { to: '/raw-batches/new', label: 'Приём сырья', icon: Plus };
const production = {
  to: '/production/new',
  label: 'Загрузить печь',
  icon: Factory,
};
const unload = {
  to: '/production/finish',
  label: 'Выгрузить из печи',
  icon: PackageOpen,
};
const packing = { to: '/packing/new', label: 'Фасовать', icon: PackagePlus };
const shipment = {
  to: '/shipments/new',
  label: 'Создать отгрузку',
  icon: Truck,
};
const writeOff = {
  to: '/write-offs/new',
  label: 'Списание',
  icon: MinusSquare,
};
const journal = {
  to: '/shipments?view=all',
  label: 'Все отгрузки',
  icon: History,
};
function usePreview<T>(path: string) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{
    path: string;
    total?: number;
    weight?: string;
    items?: T[];
    error?: string;
  }>();
  useEffect(() => {
    let current = true;
    void api<Page<T>>(path)
      .then((data) => {
        if (current) setState({ path, ...data });
      })
      .catch((reason) => {
        if (current) setState({ path, error: message(reason) });
      });
    return () => {
      current = false;
    };
  }, [path, revision]);
  return {
    ...(state?.path === path ? state : undefined),
    retry: () => {
      setState(undefined);
      setRevision((value) => value + 1);
    },
  };
}

function PreviewNotice({
  status,
  empty,
}: {
  status: { items?: unknown[]; error?: string; retry: () => void };
  empty: string;
}) {
  if (status.error)
    return (
      <div className="panel-notice" role="alert">
        <p>{status.error}</p>
        <button type="button" className="secondary" onClick={status.retry}>
          Повторить
        </button>
      </div>
    );
  if (!status.items)
    return (
      <p className="panel-notice" role="status">
        Загрузка…
      </p>
    );
  if (!status.items.length) return <p className="panel-notice">{empty}</p>;
  return null;
}

type Load = {
  createdAt: string;
  id: string;
  name: string;
  number: string;
  weight: string;
};
function StockLine({
  to,
  title,
  path,
  packed = false,
}: {
  to: string;
  title: string;
  path: string;
  packed?: boolean;
}) {
  const data = usePreview<{ quantity: string; packs: string }>(
    path + 'pageSize=100',
  );
  const rows = data.items;
  const total = !rows
    ? '…'
    : rows.length !== data.total
      ? data.total + ' поз.'
      : packed
        ? rows
            .reduce((s, x) => s + BigInt(x.packs), 0n)
            .toLocaleString('ru-RU') + ' пач.'
        : mass(rows.reduce((s, x) => s + weightInGrams(x.quantity), 0n));
  return data.error ? (
    <PreviewNotice status={data} empty="" />
  ) : (
    <Link to={to}>
      <span>{title}</span>
      <strong>{total}</strong>
      <ArrowUpRight size={16} />
    </Link>
  );
}
function PackedStockLine() {
  return (
    <StockLine
      title="Готовая продукция"
      path="/packed-stock?"
      to="/packed-stock"
      packed
    />
  );
}

function DeliveryLinks() {
  const pending = usePreview('/shipments?status=SHIPPED&pageSize=1');
  return (
    <div className="delivery-links">
      <h2>Доставка</h2>
      <Link to="/shipments?status=SHIPPED">
        <span>Ждут подтверждения</span>
        {pending.total !== undefined && (
          <strong data-pending={pending.total > 0}>{pending.total}</strong>
        )}
        <ArrowRight size={17} aria-hidden="true" />
      </Link>
      <Link to="/shipments?status=DELIVERED">
        <span>Доставлено</span>
        <ArrowRight size={17} aria-hidden="true" />
      </Link>
      {pending.error && <PreviewNotice status={pending} empty="" />}
    </div>
  );
}

function Warehouse({ showDelivery }: { showDelivery: boolean }) {
  const oven = usePreview<Load>('/oven-loads?sort=desc&pageSize=3');
  return (
    <section className="dashboard-panel warehouse-home">
      {showDelivery && <DeliveryLinks />}
      <div>
        <h2>На складе</h2>
        <StockLine title="Сырьё" path="/raw-stock?" to="/raw-batches" />
        <Link to="/production">
          <span>В печи</span>
          <strong>{oven.weight ? kg(oven.weight) : '—'}</strong>
          <ArrowUpRight size={16} />
        </Link>
        <StockLine
          title="Высушено"
          path="/batches?kind=PRODUCT&available=true&"
          to="/product-batches"
        />
        <PackedStockLine />
      </div>
      <div>
        <h2>
          Активные загрузки{' '}
          {oven.total !== undefined && <small>· {oven.total}</small>}
        </h2>
        <PreviewNotice status={oven} empty="Активных загрузок нет" />
        {oven.items?.map((row) => (
          <Link key={row.id} to={'/production/finish?ovenId=' + row.id}>
            <span>
              {row.name}
              <small>
                {row.number} ·{' '}
                {new Date(row.createdAt).toLocaleString('ru-RU', {
                  timeZone: 'Europe/Minsk',
                })}{' '}
                · Выгрузить
              </small>
            </span>
            <strong>{kg(row.weight)}</strong>
            <ArrowRight size={16} />
          </Link>
        ))}
        {(oven.total ?? 0) > 3 && (
          <Link to="/production">
            Все загрузки <ArrowRight size={16} />
          </Link>
        )}
      </div>
    </section>
  );
}
type Operation = {
  operationId: string;
  kind?: string;
  number: string;
  actor: string;
  effectiveDate: string;
  customerSnapshot?: string;
  totalWeight?: string;
  reversedBy?: unknown;
  status?: string;
};
function Recent({ sales }: { sales: boolean }) {
  const navigate = useNavigate();
  const detail = (row: Operation) =>
    sales
      ? `/shipments?document=${encodeURIComponent(row.number)}`
      : `/admin/corrections?operationId=${row.operationId}`;
  const target = sales ? '/shipments?view=all' : '/admin/corrections';
  const status = usePreview<Operation>(
    `${sales ? '/shipments' : '/admin/operations'}?sort=desc&pageSize=6${sales ? '' : '&activeOnly=true'}`,
  );
  const title = sales ? 'Последние отгрузки' : 'Последние операции';
  return (
    <section className="dashboard-panel">
      <div className="panel-heading">
        <h2>{title}</h2>
        <Link to={target}>
          Весь журнал <ArrowRight size={15} aria-hidden="true" />
        </Link>
      </div>
      <PreviewNotice
        status={status}
        empty="В журнале пока нет проведённых операций."
      />
      <DataTable
        rows={status.items ?? []}
        identify={(row) => row.operationId}
        layout="recent"
        onRowClick={sales ? (row) => void navigate(detail(row)) : undefined}
        label={title}
        columns={[
          {
            label: sales ? 'Вес' : 'Операция',
            cell: (row) =>
              sales ? (
                <strong className="numeric">
                  {row.totalWeight && kg(row.totalWeight)}
                </strong>
              ) : (
                <span className="status-chip">
                  {row.kind && operationLabel(row.kind)}
                </span>
              ),
          },
          {
            label: 'Документ',
            cell: (row) => <Link to={detail(row)}>{row.number}</Link>,
          },
          ...(sales
            ? [
                {
                  label: 'Доставка',
                  cell: (row: Operation) => (
                    <span
                      className="status-chip"
                      data-status={row.reversedBy ? 'REVERSED' : row.status}
                    >
                      {row.reversedBy
                        ? 'Отменена'
                        : row.status === 'DELIVERED'
                          ? 'Доставлено'
                          : 'Отгружено'}
                    </span>
                  ),
                },
                {
                  label: 'Получатель',
                  cell: (row: Operation) => row.customerSnapshot,
                },
              ]
            : []),
          { label: 'Сотрудник', cell: (row) => row.actor },
          {
            label: 'Дата',
            cell: (row) => displayDate(row.effectiveDate),
            numeric: true,
          },
        ]}
      />
    </section>
  );
}

export function Dashboard({ role }: { role: Role }) {
  const actions =
    role === 'A'
      ? [receipt, production, packing, shipment, writeOff]
      : role === 'P'
        ? [receipt, production, unload, packing, writeOff]
        : [shipment, journal, writeOff];
  const [primary, ...shortcuts] = actions;
  return (
    <div className={`dashboard dashboard-${role}`}>
      <SectionHeading
        pinned={role !== 'A'}
        title={headings[role]}
        action={primary && <NavigationTile {...primary} />}
      />
      <div className="quick-actions" aria-label="Быстрые действия">
        {shortcuts.map((action) => (
          <NavigationTile key={action.to} {...action} />
        ))}
      </div>
      {role === 'S' ? (
        <div className="warehouse-home shipping-summary">
          <section className="dashboard-panel">
            <h2>К отгрузке</h2>
            <PackedStockLine />
          </section>
          <section className="dashboard-panel">
            <DeliveryLinks />
          </section>
        </div>
      ) : (
        <Warehouse showDelivery={role === 'A'} />
      )}
      {role === 'A' && <Recent sales={false} />}
      {role === 'S' && <Recent sales />}
    </div>
  );
}
