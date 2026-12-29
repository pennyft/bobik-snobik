import { SelectField } from '../features/choices';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import {
  ArrowLeft,
  FileChartColumn,
  ScrollText,
  X,
  Warehouse,
  SquareMinus,
  ChevronRight,
  Factory,
  History,
  House,
  Layers3,
  MoreHorizontal,
  Package,
  PackageCheck,
  Settings2,
  Truck,
  UserRound,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';
import type { Role, User } from '../lib/api';
import { useDrafts } from '../lib/drafts';
import { labels } from '../features/access/forms';

export function permissions(roles: Role[]) {
  const admin = roles.includes('A');
  const production = admin || roles.includes('P');
  const shipping = admin || roles.includes('S');
  const audit = admin;
  return {
    admin,
    production,
    shipping,
    audit,
    raw: production || audit,
    shipments: shipping || audit,
  };
}

function Brand() {
  return (
    <Link to="/" className="brand">
      <img src="/brand-dog.png" alt="" width={44} height={44} />
      <span>
        <strong>Бобик Снобик</strong>
        <small>Производственный учёт</small>
      </span>
    </Link>
  );
}

type Destination = { to: string; label: string; icon: LucideIcon };
const home: Destination = { to: '/', label: 'Главная', icon: House };
const raw: Destination = { to: '/raw-batches', label: 'Сырое', icon: Package };
const products: Destination = {
  to: '/product-batches',
  label: 'Высушено',
  icon: Layers3,
};
const production: Destination = {
  to: '/production',
  label: 'В печи',
  icon: Factory,
};
const shipments: Destination = {
  to: '/shipments',
  label: 'Отгрузки',
  icon: Truck,
};
const writeOffs: Destination = {
  to: '/write-offs',
  label: 'Списания',
  icon: SquareMinus,
};
const corrections: Destination = {
  to: '/admin/corrections',
  label: 'Операции',
  icon: History,
};
const audit: Destination = {
  to: '/audit',
  label: 'Аудит',
  icon: ScrollText,
};
const employees: Destination = {
  to: '/admin/users',
  label: 'Сотрудники',
  icon: UsersRound,
};
const profile: Destination = {
  to: '/profile',
  label: 'Профиль',
  icon: UserRound,
};

const parents: Record<string, string> = {
  '/packing/new': '/packed-stock',
  '/pack-write-offs/new': '/packed-stock',
  '/production/finish': '/production',
  '/admin/operations/new': '/admin/corrections',
};
export function BatchBack({
  fallback,
  header = false,
}: {
  fallback: string;
  header?: boolean;
}) {
  const { state } = useLocation();
  const navigate = useNavigate();
  const origin = state?.batchOrigin;
  const label =
    origin === '/production'
      ? 'К загрузкам'
      : fallback === '/raw-batches'
        ? 'К партиям сырья'
        : 'К высушенной продукции';
  return (
    <Link
      className={header ? 'icon-button mobile-back' : 'batch-back'}
      aria-label={header ? 'Назад' : undefined}
      to={origin === '/production' ? origin : fallback}
      onClick={(e) => {
        if (
          origin &&
          e.button === 0 &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.shiftKey &&
          !e.altKey
        ) {
          e.preventDefault();
          void navigate(-1);
        }
      }}
    >
      <ArrowLeft size={header ? 21 : 17} aria-hidden="true" />
      {!header && label}
    </Link>
  );
}
function BackLink() {
  const { pathname, state } = useLocation();
  if (/^\/(raw-batches|product-batches)\/(?!new$)[^/]+$/.test(pathname))
    return (
      <BatchBack
        header
        fallback={pathname.slice(0, pathname.lastIndexOf('/'))}
      />
    );
  const parent =
    parents[pathname] ??
    (pathname.endsWith('/new')
      ? pathname.slice(0, pathname.lastIndexOf('/'))
      : undefined);
  const from =
    typeof state?.fromList === 'string' &&
    /^\/[a-z-]+(\?.*)?$/.test(state.fromList)
      ? state.fromList
      : parent;
  return (
    parent && (
      <Link to={from} className="icon-button mobile-back" aria-label="Назад">
        <ArrowLeft size={21} />
      </Link>
    )
  );
}

const overview: Destination[] = [
  { ...raw, to: '/', label: 'Сырьё' },
  production,
  { to: '/warehouse', label: 'Склад', icon: Warehouse },
  shipments,
];
const priority: Role[] = ['M', 'A', 'P', 'S'];
export const defaultRole = (roles: Role[]) =>
  priority.find((role) => roles.includes(role)) ?? 'P';

export function AppShell({
  account,
  directoryPath,
  role,
  onRole,
  children,
}: {
  account?: User;
  directoryPath?: string;
  role?: Role;
  onRole?: (role: Role) => void;
  children: ReactNode;
}) {
  const { pathname, search } = useLocation();
  const menu = useRef<HTMLDialogElement>(null);
  const menuTitle = useRef<HTMLHeadingElement>(null);
  const drafts = useDrafts(role === 'M' ? undefined : account?.id);
  const [open, setOpen] = useState<'stock' | 'more'>();
  useEffect(() => {
    menu.current?.close();
    setOpen(undefined);
  }, [pathname, search, role]);
  useEffect(() => {
    if (open) {
      menu.current?.showModal();
      menuTitle.current?.focus({ preventScroll: true });
    }
  }, [open]);
  useEffect(() => {
    const desktop = matchMedia('(min-width:768px)');
    const close = () => menu.current?.close();
    desktop.addEventListener('change', close);
    return () => desktop.removeEventListener('change', close);
  }, []);
  if (!account)
    return (
      <div className="guest-shell">
        <header className="guest-brand">
          <Brand />
        </header>
        <main id="main" className="guest-main">
          {children}
        </main>
      </div>
    );

  const manager = role === 'M';
  const access = permissions(account.roles);
  const directory: Destination = {
    to: directoryPath ?? '/directories',
    label: 'Справочники',
    icon: Settings2,
  };
  const packed: Destination = {
    to: '/packed-stock',
    label: 'Готовая продукция',
    icon: PackageCheck,
  };
  const reports: Destination = {
    to: '/reports',
    label: 'Отчёты',
    icon: FileChartColumn,
  };
  const stocks = access.raw
    ? [raw, production, products, packed]
    : [products, packed];
  const documents = [
    ...(access.shipments ? [shipments] : []),
    writeOffs,
    ...(access.admin ? [corrections, reports] : []),
  ];
  const management = [
    {
      to: '/drafts',
      label:
        'Черновики' + (drafts?.items.length ? ' · ' + drafts.items.length : ''),
      icon: ScrollText,
    },
    ...(directoryPath ? [directory] : []),
    ...(access.admin ? [employees, audit] : []),
  ];
  const work =
    role === 'S'
      ? [
          packed,
          shipments,
          writeOffs,
          products,
          ...(access.raw ? [raw, production] : []),
          ...(access.admin ? [corrections, reports] : []),
        ]
      : stocks;
  const mobile =
    role === 'P'
      ? [raw, production, products, packed]
      : role === 'S'
        ? [home, packed, shipments, writeOffs]
        : [home, corrections, reports];
  const active = (item: Destination) =>
    pathname === item.to ||
    parents[pathname] === item.to ||
    (item.to !== '/' && pathname.startsWith(item.to + '/'));
  const more = [home, ...stocks, ...documents, ...management].filter(
    (x) => !mobile.includes(x) && (role !== 'A' || !stocks.includes(x)),
  );
  const links = (items: Destination[], compact = false) =>
    items.map((item) => {
      const { to, label, icon: Icon } = item;
      return (
        <NavLink
          title={label}
          key={to}
          end={item.to === '/'}
          to={to}
          className={active(item) ? 'current' : undefined}
          onClick={() => menu.current?.close()}
        >
          <Icon size={compact ? 21 : 18} strokeWidth={1.8} aria-hidden="true" />
          <span>{compact && item === packed ? 'Готовое' : label}</span>
        </NavLink>
      );
    });
  const roleControl =
    account.roles.length > 1 ? (
      <SelectField
        label="Рабочий кабинет"
        className="role-control"
        items={Object.fromEntries(
          priority
            .filter((key) => account.roles.includes(key))
            .map((key) => [key, labels[key]]),
        )}
        value={role}
        onChange={(next) => onRole?.(next as Role)}
      />
    ) : null;

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        К содержимому
      </a>
      <aside className="sidebar">
        <Brand />
        {roleControl}
        <nav aria-label="Разделы приложения" className="desktop-nav">
          <div className="nav-group">
            {links(manager ? overview : [home, ...work])}
          </div>
          {!manager && role !== 'S' && (
            <div className="nav-group nav-group-secondary">
              {links(documents)}
            </div>
          )}
          {!manager && management.length > 0 && (
            <div className="nav-group nav-group-secondary">
              {links(management)}
            </div>
          )}
        </nav>
        <Link className="sidebar-account" to={profile.to}>
          <span className="account-icon">
            <UserRound size={18} aria-hidden="true" />
          </span>
          <span>
            <strong>{account.displayName}</strong>
            <small>{role ? labels[role] : 'Профиль'}</small>
          </span>
          <ChevronRight size={17} aria-hidden="true" />
        </Link>
      </aside>
      <header className="mobile-header">
        <BackLink />
        <Brand />
        <Link
          className="icon-button mobile-profile"
          to="/profile"
          aria-label="Профиль"
        >
          <UserRound size={22} aria-hidden="true" />
        </Link>
      </header>
      <main id="main" className="app-main">
        {children}
      </main>
      {!manager && (
        <dialog
          className="sheet menu-sheet"
          ref={menu}
          aria-label={open === 'stock' ? 'Склад' : 'Ещё'}
          onClose={() => setOpen(undefined)}
          onClick={(e) => {
            if (e.target === e.currentTarget) menu.current?.close();
          }}
        >
          <div>
            <div className="sheet-title">
              <h2 ref={menuTitle} tabIndex={-1}>
                {open === 'stock' ? 'Склад' : 'Ещё'}
              </h2>
              <button
                className="icon-button menu-close"
                aria-label="Закрыть"
                onClick={() => menu.current?.close()}
              >
                <X aria-hidden="true" />
              </button>
            </div>
            <nav className="mobile-more" aria-label="Дополнительные разделы">
              {open !== 'stock' && roleControl}
              {links(open === 'stock' ? stocks : more)}
            </nav>
          </div>
        </dialog>
      )}
      <nav className="mobile-nav" aria-label="Разделы приложения">
        {role === 'A' ? (
          <>
            {links([home], true)}
            <button
              type="button"
              className={stocks.some(active) ? 'current' : undefined}
              aria-expanded={open === 'stock'}
              onClick={() => setOpen('stock')}
            >
              <Warehouse size={21} />
              <span>Склад</span>
            </button>
            {links([corrections, reports], true)}
          </>
        ) : (
          links(manager ? overview : mobile, true)
        )}
        {!manager && (
          <button
            type="button"
            className={more.some(active) ? 'current' : undefined}
            aria-expanded={open === 'more'}
            onClick={() => setOpen('more')}
          >
            <MoreHorizontal size={21} />
            <span>
              Ещё
              {drafts?.items.length ? (
                <sup aria-hidden="true"> {drafts.items.length}</sup>
              ) : null}
            </span>
          </button>
        )}
      </nav>
    </div>
  );
}

export function SectionHeading({
  title,
  note,
  action,
  pinned = false,
}: {
  pinned?: boolean;
  title: string;
  note?: string;
  action?: ReactNode;
}) {
  return (
    <div
      className={
        pinned && action ? 'section-heading work-heading' : 'section-heading'
      }
    >
      <div>
        <h1>{title}</h1>
        {note && <p>{note}</p>}
      </div>
      {pinned && action ? <div className="work-actions">{action}</div> : action}
    </div>
  );
}

type Column<T> = {
  label: string;
  cell: (row: T) => ReactNode;
  numeric?: boolean;
};
export function DataTable<T>({
  rows,
  layout,
  columns,
  identify,
  label,
  onRowClick,
}: {
  layout?:
    | 'stock'
    | 'batch'
    | 'packed'
    | 'oven'
    | 'document'
    | 'shipment'
    | 'recent'
    | 'overview';
  rows: T[];
  columns: Column<T>[];
  identify: (row: T) => string;
  label: string;
  onRowClick?: (row: T) => void;
}) {
  if (!rows.length) return null;
  return (
    <div className="table-surface">
      <table
        data-layout={layout}
        className="data-table"
        role="table"
        aria-label={label}
      >
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column.label}
                scope="col"
                className={column.numeric ? 'numeric' : undefined}
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={identify(row)}
              className={onRowClick ? 'clickable-row' : undefined}
              onClick={
                onRowClick &&
                ((event) => {
                  if (
                    event.defaultPrevented ||
                    (event.target instanceof Element &&
                      event.target.closest(
                        'button, a, input, select, textarea, summary',
                      )) ||
                    window.getSelection()?.isCollapsed === false
                  )
                    return;
                  onRowClick(row);
                })
              }
            >
              {columns.map((column) => (
                <td
                  key={column.label}
                  data-label={column.label}
                  className={column.numeric ? 'numeric' : undefined}
                >
                  <div>{column.cell(row)}</div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function NavigationTile({ to, label, icon: Icon }: Destination) {
  return (
    <Link className="navigation-tile" to={to}>
      <Icon size={19} strokeWidth={1.8} aria-hidden="true" />
      <span>{label}</span>
      <ChevronRight className="tile-arrow" size={17} aria-hidden="true" />
    </Link>
  );
}
