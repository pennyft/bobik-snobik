import { useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import {
  ArrowLeft,
  FileChartColumn,
  ScrollText,
  SquareMinus,
  ChevronDown,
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

export function Brand() {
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
  label: 'Корректировки',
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

function BackLink() {
  const { pathname } = useLocation();
  const parent =
    pathname === '/admin/operations/new'
      ? '/admin/corrections'
      : /^(\/raw-batches|\/product-batches)\/[^/]+$/.test(pathname) ||
          pathname.endsWith('/new')
        ? pathname.slice(0, pathname.lastIndexOf('/'))
        : undefined;
  return (
    parent && (
      <Link to={parent} className="icon-button mobile-back" aria-label="Назад">
        <ArrowLeft size={21} />
      </Link>
    )
  );
}

const priority: Role[] = ['A', 'P', 'S'];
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
  const [openPath, setOpenPath] = useState<string>();
  const { pathname } = useLocation();
  const open = openPath === pathname;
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

  const access = permissions(account.roles);
  const directory: Destination = {
    to: directoryPath ?? '/directories',
    label: 'Справочники',
    icon: Settings2,
  };
  const work = [
    home,
    ...(access.raw ? [raw] : []),
    ...(access.raw ? [production] : []),
    products,
    ...(access.production || access.shipping
      ? [
          {
            to: '/packed-stock',
            label: 'Готовая продукция',
            icon: PackageCheck,
          },
        ]
      : []),
    ...(access.shipments ? [shipments] : []),
    writeOffs,
  ];
  const admin = [
    ...(access.admin ? [corrections, employees] : []),
    ...(directoryPath ? [directory] : []),
    ...(access.audit
      ? [{ to: '/reports', label: 'Отчёты', icon: FileChartColumn }, audit]
      : []),
  ];
  const mobile = [
    home,
    ...(access.raw ? [raw] : []),
    ...(access.raw ? [production] : []),
    products,
    ...(access.shipments && !access.raw ? [shipments] : []),
  ];
  const more = [...work, ...admin].filter((item) => !mobile.includes(item));
  const links = (items: Destination[], close = false) =>
    items.map(({ to, icon: Icon, label }) => (
      <NavLink
        key={to}
        end={to === '/'}
        to={to}
        onClick={close ? () => setOpenPath(undefined) : undefined}
      >
        <Icon size={19} strokeWidth={1.8} aria-hidden="true" />
        <span>{label}</span>
      </NavLink>
    ));
  const roleControl =
    account.roles.length > 1 ? (
      <label className="role-control">
        <span className="sr-only">Рабочий кабинет</span>
        <select
          value={role}
          onChange={(event) => onRole?.(event.target.value as Role)}
        >
          {priority
            .filter((item) => account.roles.includes(item))
            .map((item) => (
              <option key={item} value={item}>
                {labels[item]}
              </option>
            ))}
        </select>
        <ChevronDown size={16} aria-hidden="true" />
      </label>
    ) : (
      <div className="role-control role-static">
        <span>{role && labels[role]}</span>
      </div>
    );

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        К содержимому
      </a>
      <aside className="sidebar">
        <Brand />
        {roleControl}
        <nav aria-label="Разделы приложения" className="desktop-nav">
          <div className="nav-group">{links(work)}</div>
          {admin.length > 0 && (
            <div className="nav-group nav-group-secondary">{links(admin)}</div>
          )}
        </nav>
        <Link className="sidebar-account" to={profile.to}>
          <span className="account-icon">
            <UserRound size={18} aria-hidden="true" />
          </span>
          <span>
            <strong>{account.displayName}</strong>
            <small>Профиль</small>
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
      {open && (
        <nav className="mobile-more" aria-label="Дополнительные разделы">
          {roleControl}
          {links(more, true)}
        </nav>
      )}
      <nav className="mobile-nav" aria-label="Разделы приложения">
        {links(mobile, true)}
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpenPath(open ? undefined : pathname)}
        >
          <MoreHorizontal size={22} aria-hidden="true" />
          <span>Ещё</span>
        </button>
      </nav>
    </div>
  );
}

export function SectionHeading({
  title,
  note,
  action,
}: {
  title: string;
  note?: string;
  action?: ReactNode;
}) {
  return (
    <div className="section-heading">
      <div>
        <h1>{title}</h1>
        {note && <p>{note}</p>}
      </div>
      {action}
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
  columns,
  identify,
  label,
}: {
  rows: T[];
  columns: Column<T>[];
  identify: (row: T) => string;
  label: string;
}) {
  if (!rows.length) return null;
  return (
    <div className="table-surface">
      <table className="data-table" role="table" aria-label={label}>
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
            <tr key={identify(row)}>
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
