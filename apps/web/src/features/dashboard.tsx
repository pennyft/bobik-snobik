import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import {
  ArrowRight,
  ClipboardList,
  Factory,
  History,
  Layers3,
  MinusSquare,
  Plus,
  Settings2,
  Truck,
  UsersRound,
} from 'lucide-react';
import {
  DataTable,
  NavigationTile,
  SectionHeading,
} from '../components/workspace';
import { api, type Page, type Role } from '../lib/api';
import { displayDate, kg, type Batch } from './inventory';
import { message } from './access/forms';

const headings: Record<Role, string> = {
  A: 'Администрирование',
  P: 'Производство',
  S: 'Отгрузки',
};
const names: Record<string, string> = {
  RECEIPT: 'Приём',
  OVEN_LOAD: 'В печи',
  PACKING: 'Фасовка',
  PACK_WRITE_OFF: 'Брак пачек',
  PRODUCTION: 'Выпуск',
  SHIPMENT: 'Отгрузка',
  WRITE_OFF: 'Списание',
  CORRECTION: 'Сторно',
};
const receipt = { to: '/raw-batches/new', label: 'Приём сырья', icon: Plus };
const production = {
  to: '/production',
  label: 'В печи',
  icon: Factory,
};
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
const productStock = {
  to: '/product-batches',
  label: 'Проверить остатки',
  icon: Layers3,
};
const shippingHistory = {
  to: '/shipments',
  label: 'История отгрузок',
  icon: History,
};
const reports = {
  to: '/reports',
  label: 'Сформировать отчёт',
  icon: ClipboardList,
};
const correction = {
  to: '/admin/corrections',
  label: 'Корректировка',
  icon: History,
};
const backdate = {
  to: '/admin/operations/new',
  label: 'Задняя дата',
  icon: ClipboardList,
};
const users = { to: '/admin/users', label: 'Сотрудники', icon: UsersRound };
const directories = {
  to: '/admin/directories',
  label: 'Справочники',
  icon: Settings2,
};

function usePreview<T>(path: string) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{
    path: string;
    items?: T[];
    error?: string;
  }>();
  useEffect(() => {
    let current = true;
    void api<Page<T>>(path)
      .then((data) => {
        if (current) setState({ path, items: data.items });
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

function StockPreview({ kind }: { kind: Batch['kind'] }) {
  const raw = kind === 'RAW';
  const title = raw ? 'Остатки сырья' : 'Остатки продукции';
  const to = raw ? '/raw-batches' : '/product-batches';
  const status = usePreview<Batch>(
    raw
      ? '/raw-stock?pageSize=5'
      : `/batches?kind=${kind}&available=true&sort=desc&pageSize=5`,
  );
  return (
    <section className="stock-column">
      <div className="panel-heading">
        <h2>{title}</h2>
        <Link to={to}>
          Все позиции <ArrowRight size={15} aria-hidden="true" />
        </Link>
      </div>
      <PreviewNotice
        status={status}
        empty="Партий с доступным остатком пока нет."
      />
      <ul className="stock-preview">
        {status.items?.map((batch) => (
          <li key={batch.id}>
            <Link
              to={
                raw
                  ? to + '?search=' + encodeURIComponent(batch.name)
                  : `${to}/${batch.id}`
              }
            >
              <span>{batch.name}</span>
              <strong className="numeric">{kg(batch.quantity)}</strong>
            </Link>
          </li>
        ))}
      </ul>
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
  reversedBy?: unknown;
};
function Recent({ sales }: { sales: boolean }) {
  const target = sales ? '/shipments' : '/admin/corrections';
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
        label={title}
        columns={[
          {
            label: 'Операция',
            cell: (row) => (
              <span className="status-chip">
                {row.kind ? names[row.kind] : 'Отгрузка'}
              </span>
            ),
          },
          {
            label: 'Документ',
            cell: (row) => (
              <Link
                to={
                  sales
                    ? `/shipments?search=${encodeURIComponent(row.number)}`
                    : `/admin/corrections?operationId=${row.operationId}`
                }
              >
                {row.number}
              </Link>
            ),
          },
          ...(sales
            ? [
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

export function Dashboard({ role }: { role: Role; roles: Role[] }) {
  const actions =
    role === 'A'
      ? [
          receipt,
          production,
          shipment,
          writeOff,
          reports,
          correction,
          backdate,
          users,
          directories,
        ]
      : role === 'P'
        ? [receipt, production, writeOff, productStock]
        : [
            shipment,
            writeOff,
            { ...productStock, to: '/packed-stock' },
            shippingHistory,
          ];
  const [primary, ...shortcuts] = actions;
  return (
    <div className={`dashboard dashboard-${role}`}>
      <SectionHeading
        title={headings[role]}
        action={primary && <NavigationTile {...primary} />}
      />
      <div className="quick-actions" aria-label="Быстрые действия">
        {shortcuts.map((action) => (
          <NavigationTile key={action.to} {...action} />
        ))}
      </div>
      <div className="dashboard-stock dashboard-panel">
        {role !== 'S' && <StockPreview kind="RAW" />}
        <StockPreview kind="PRODUCT" />
      </div>
      {role === 'A' && <Recent sales={false} />}
      {role === 'S' && <Recent sales />}
    </div>
  );
}
