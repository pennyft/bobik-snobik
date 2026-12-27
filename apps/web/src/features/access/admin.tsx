import { SelectField } from '../choices';
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import { DataTable, SectionHeading } from '../../components/workspace';
import { api, type Page, type User, type Entry } from '../../lib/api';
import {
  ActionForm,
  field,
  labels,
  message,
  RequiredField,
  Roles,
} from './forms';

import { Picker, directoryTitle } from '../inventory';
export const directories = {
  skus: 'Товарная номенклатура',
  'material-types': 'Виды сырья',
  'product-types': 'Виды продукции',
  suppliers: 'Поставщики',
  customers: 'Получатели',
};
type Directory = keyof typeof directories;

export type FirstPage<T> = {
  result: Page<T> | undefined;
  error: string;
  reload: () => void;
};
export function useList<T>(
  path: string,
  enabled = true,
  shared?: FirstPage<T>,
  refreshMs?: number,
  initial?: { page: number; search: string },
) {
  const [view, setView] = useState<
    | {
        path: string;
        page: number;
        search: string;
      }
    | undefined
  >(() => initial && { ...initial, path });
  const [endpoint, queryString] = path.split('?');
  if (view && view.path !== path && queryString?.includes('includeZero=')) {
    const [previousEndpoint, previousQuery] = view.path.split('?');
    const previous = new URLSearchParams(previousQuery);
    const current = new URLSearchParams(queryString);
    previous.delete('includeZero');
    current.delete('includeZero');
    if (
      previousEndpoint === endpoint &&
      previous.toString() === current.toString()
    )
      setView({ path, page: 1, search: view.search });
  }
  const page = view?.path === path ? view.page : 1;
  const search =
    view?.path === path
      ? view.search
      : (new URLSearchParams(queryString).get('search') ?? '');
  const first = page === 1 && !search ? shared : undefined;
  const useFirst = Boolean(first);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<Page<T>>();
  const [updatedAt, setUpdatedAt] = useState<number>();
  const [error, setError] = useState('');
  useEffect(() => {
    let ignore = false;
    setResult(undefined);
    setUpdatedAt(undefined);
    setError('');
    if (!enabled || useFirst) return;
    const query = new URLSearchParams(queryString);
    query.set('page', String(page));
    query.set('search', search);
    let pending = false;
    const load = async () => {
      if (pending) return;
      pending = true;
      try {
        const value = await api<Page<T>>(`${endpoint}?${query}`);
        if (ignore) return;
        setResult(value);
        setError('');
        if (refreshMs) setUpdatedAt(Date.now());
      } catch (reason) {
        if (!ignore) setError(message(reason));
      } finally {
        pending = false;
      }
    };
    const refresh = () => {
      if (!document.hidden && navigator.onLine) void load();
    };
    const interval = refreshMs ? setInterval(refresh, refreshMs) : undefined;
    if (refreshMs) {
      document.addEventListener('visibilitychange', refresh);
      window.addEventListener('online', refresh);
    }
    const timer = search ? setTimeout(load, 220) : undefined;
    if (!search) void load();
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
      clearTimeout(timer);
      ignore = true;
    };
  }, [
    endpoint,
    queryString,
    path,
    page,
    search,
    revision,
    enabled,
    useFirst,
    refreshMs,
  ]);
  return {
    updatedAt,
    result: first ? first.result : result,
    error: first ? first.error : error,
    page,
    setPage: (next: number) => setView({ path, page: next, search }),
    search,
    setSearch: (next: string) => setView({ path, page: 1, search: next }),
    reload: first?.reload ?? (() => setRevision((value) => value + 1)),
  };
}

export function ListControls<T>({
  list,
  placeholder = 'Поиск',
}: {
  placeholder?: string;
  list: ReturnType<typeof useList<T>>;
}) {
  const { result, error, page, search, setSearch, reload } = list;
  const start = useRef<HTMLLabelElement>(null);
  const previousPage = useRef(page);
  useEffect(() => {
    if (result?.page !== page || previousPage.current === page) return;
    previousPage.current = page;
    start.current?.scrollIntoView({ block: 'start' });
  }, [page, result]);
  return (
    <>
      <label ref={start} className="list-search">
        <span className="sr-only">Поиск</span>
        <Search size={18} aria-hidden="true" />
        <input
          type="search"
          placeholder={placeholder}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </label>
      {error && (
        <>
          <p className="error" role="alert">
            {error}
          </p>
          <button type="button" className="secondary" onClick={reload}>
            Повторить
          </button>
        </>
      )}
      {!result && !error && (
        <p className="list-notice" role="status">
          Загрузка…
        </p>
      )}
      {result && !result.items.length && (
        <p className="list-notice" role="status">
          {search ? 'По вашему запросу ничего не найдено' : 'Записей нет'}
        </p>
      )}
    </>
  );
}

export function ListPagination<T>({
  list,
}: {
  list: ReturnType<typeof useList<T>>;
}) {
  const { result, page, setPage } = list;
  if (!result || (page === 1 && result.total <= result.pageSize)) return null;
  const pages = Math.ceil(result.total / result.pageSize);
  return (
    <div role="group" aria-label="Страницы списка" className="list-pagination">
      <button
        type="button"
        className="secondary"
        disabled={page === 1}
        onClick={() => setPage(page - 1)}
      >
        Назад
      </button>
      <span aria-live="polite">
        <span className="sr-only">Страница </span>
        {page}
        {page <= pages && ` из ${pages}`}
      </span>
      <button
        type="button"
        className="secondary"
        disabled={page >= pages}
        onClick={() => setPage(page + 1)}
      >
        Далее
      </button>
    </div>
  );
}

export function DirectoryScreen({
  allowed,
  manage,
}: {
  allowed: Directory[];
  manage: boolean;
}) {
  const [selected, setSelected] = useState(allowed[0] ?? 'product-types');
  const type = allowed.includes(selected) ? selected : (allowed[0] ?? selected);
  return (
    <>
      <SectionHeading title="Справочники" />
      <div className="list-filters">
        <SelectField
          label="Справочник"
          items={Object.fromEntries(
            allowed.map((key) => [key, directories[key]]),
          )}
          value={type}
          onChange={(key) => setSelected(key as Directory)}
        />
      </div>
      <DirectoryList key={type} type={type} manage={manage} />
    </>
  );
}

type RecordRow = Entry & {
  productTypeId?: string;
  productName?: string;
  productType?: { name: string };
  code?: string;
  article?: string;
  packGrams?: number;
  brand?: string;
};
function extraFields(type: Directory, values: FormData, row?: RecordRow) {
  const productTypeId = field(values, 'productTypeId');
  if (type === 'material-types')
    return productTypeId === (row?.productTypeId ?? '')
      ? {}
      : { productTypeId: productTypeId || null };
  if (type !== 'skus') return {};
  return {
    productTypeId,
    article: field(values, 'article'),
    code: field(values, 'code'),
    brand: field(values, 'brand').trim() || null,
    packGrams: Number(field(values, 'packGrams')),
    active: row ? values.has('active') : true,
  };
}
function ProductFields({ type, row }: { type: Directory; row?: RecordRow }) {
  if (type !== 'material-types' && type !== 'skus') return null;
  return (
    <>
      <Picker
        path="/directories/product-types"
        name="productTypeId"
        label={
          type === 'material-types'
            ? 'Сушёная продукция по умолчанию'
            : 'Сушёная продукция'
        }
        optional={type === 'material-types'}
        emptyLabel="Выбор при завершении сушки"
        title={directoryTitle}
        eligible={(item) => item.active}
        initial={
          row?.productTypeId
            ? {
                id: row.productTypeId,
                name: row.productName ?? row.productType?.name ?? 'В архиве',
                active: true,
              }
            : undefined
        }
      />
      {type === 'skus' && (
        <>
          <label>
            Артикул
            <input
              name="article"
              required
              maxLength={120}
              defaultValue={row?.article}
            />
          </label>
          <label>
            Код
            <input
              name="code"
              required
              maxLength={120}
              defaultValue={row?.code}
            />
          </label>
          <label>
            Фасовка, г
            <input
              type="number"
              name="packGrams"
              required
              min={1}
              step={1}
              max={2147483647}
              defaultValue={row?.packGrams}
            />
          </label>
          <label>
            Бренд (необязательно)
            <input
              name="brand"
              maxLength={120}
              defaultValue={row?.brand ?? ''}
            />
          </label>
        </>
      )}
    </>
  );
}
function DirectoryList({ type, manage }: { type: Directory; manage: boolean }) {
  const path = type === 'skus' ? '/admin/skus' : `/directories/${type}`;
  const list = useList<RecordRow>(path);
  const [expanded, setExpanded] = useState<string>();
  const [revision, reset] = useState(0);
  return (
    <>
      {manage && (
        <details className="panel record-create">
          <summary>Добавить запись</summary>
          <ActionForm
            key={revision}
            label="Добавить"
            action={async (values) => {
              await api(path, 'POST', {
                name: field(values, 'name'),
                ...extraFields(type, values),
              });
              reset((n) => n + 1);
              list.reload();
            }}
          >
            <RequiredField label="Название">
              <input
                name="name"
                required
                maxLength={type === 'skus' ? 500 : 120}
              />
            </RequiredField>
            <ProductFields type={type} />
          </ActionForm>
        </details>
      )}
      <ListControls list={list} />
      {manage ? (
        <div className="records">
          {list.result?.items.map((row) => (
            <details
              className="record-editor"
              key={row.id}
              open={expanded === row.id}
              onToggle={(e) => {
                if (e.currentTarget.open) setExpanded(row.id);
                else setExpanded((id) => (id === row.id ? undefined : id));
              }}
            >
              <summary>
                <span>
                  <strong>{row.name}</strong>
                  <small className="record-meta">
                    {row.article &&
                      row.article + ' · ' + row.packGrams + ' г · '}
                    {type === 'material-types' &&
                      !row.productName &&
                      row.active &&
                      'Выбор при завершении сушки · '}
                    {row.productName && row.productName + ' · '}
                    {row.active ? 'Активна' : 'В архиве'}
                  </small>
                </span>
                <ChevronDown size={18} aria-hidden="true" />
              </summary>
              {expanded === row.id && (
                <ActionForm
                  label="Сохранить запись"
                  action={async (values) => {
                    await api(`${path}/${row.id}`, 'PATCH', {
                      name: field(values, 'name'),
                      active: values.has('active'),
                      ...extraFields(type, values, row),
                    });
                    list.reload();
                  }}
                >
                  <label>
                    Название
                    <input
                      name="name"
                      required
                      maxLength={type === 'skus' ? 500 : 120}
                      defaultValue={row.name}
                    />
                  </label>
                  <ProductFields type={type} row={row} />
                  <label className="check">
                    <input
                      name="active"
                      type="checkbox"
                      defaultChecked={row.active}
                    />
                    Активна
                  </label>
                </ActionForm>
              )}
            </details>
          ))}
        </div>
      ) : (
        <DataTable
          label={directories[type]}
          rows={list.result?.items ?? []}
          identify={(row) => row.id}
          columns={[
            { label: 'Название', cell: (row) => row.name },
            {
              label: 'Статус',
              cell: (row) => (
                <span className="status-chip">
                  {row.active ? 'Активна' : 'В архиве'}
                </span>
              ),
            },
          ]}
        />
      )}
      <ListPagination list={list} />
    </>
  );
}

export function UsersScreen({
  accountChanged,
}: {
  accountChanged: (id: string) => Promise<void>;
}) {
  const list = useList<User>('/users');
  const [password, setPassword] = useState<{ login: string; value: string }>();
  return (
    <>
      <SectionHeading title="Сотрудники" />
      <details className="panel record-create">
        <summary>Добавить сотрудника</summary>
        <ActionForm
          label="Создать сотрудника"
          action={async (values) => {
            setPassword(undefined);
            const result = await api<{ temporaryPassword: string; user: User }>(
              '/users',
              'POST',
              {
                login: field(values, 'login'),
                displayName: field(values, 'displayName'),
                roles: values.getAll('roles'),
              },
            );
            setPassword({
              login: result.user.login,
              value: result.temporaryPassword,
            });
            list.reload();
          }}
        >
          <RequiredField label="Логин">
            <input name="login" autoComplete="off" required maxLength={80} />
          </RequiredField>
          <RequiredField label="Имя сотрудника">
            <input name="displayName" required maxLength={120} />
          </RequiredField>
          <Roles />
        </ActionForm>
      </details>
      {password && (
        <section className="panel" role="status">
          <h2>Временный пароль для {password.login}</h2>
          <p>
            <code>{password.value}</code>
          </p>
          <button className="secondary" onClick={() => setPassword(undefined)}>
            Скрыть пароль
          </button>
        </section>
      )}
      <ListControls list={list} />
      <div className="records">
        {list.result?.items.map((user) => (
          <details className="record-editor" key={user.id}>
            <summary>
              <span>
                <strong>{user.displayName}</strong>
                <small className="record-meta">
                  {user.login} ·{' '}
                  {user.roles.map((role) => labels[role]).join(', ')}
                </small>
              </span>
              <span className="status-chip">
                {user.active ? 'Активен' : 'Заблокирован'}
              </span>
              <ChevronDown size={18} aria-hidden="true" />
            </summary>
            <ActionForm
              label="Сохранить сотрудника"
              action={async (values) => {
                await api(`/users/${user.id}`, 'PATCH', {
                  displayName: field(values, 'displayName'),
                  roles: values.getAll('roles'),
                  active: values.has('active'),
                });
                list.reload();
                await accountChanged(user.id);
              }}
            >
              <label>
                Имя сотрудника
                <input
                  name="displayName"
                  required
                  maxLength={120}
                  defaultValue={user.displayName}
                />
              </label>
              <Roles selected={user.roles} />
              <label className="check">
                <input
                  name="active"
                  type="checkbox"
                  defaultChecked={user.active}
                />
                Активен
              </label>
            </ActionForm>
            <details>
              <summary>Сбросить пароль</summary>
              <ActionForm
                label="Выдать временный пароль"
                action={async () => {
                  setPassword(undefined);
                  const result = await api<{ temporaryPassword: string }>(
                    `/users/${user.id}/reset-password`,
                    'POST',
                  );
                  setPassword({
                    login: user.login,
                    value: result.temporaryPassword,
                  });
                }}
              >
                <p>Текущие сеансы сотрудника завершатся.</p>
              </ActionForm>
            </details>
          </details>
        ))}
      </div>
      <ListPagination list={list} />
    </>
  );
}
