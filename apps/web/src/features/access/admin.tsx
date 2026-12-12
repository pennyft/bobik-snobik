import { useEffect, useState } from 'react';
import { api, type Page, type User, type Entry } from '../../lib/api';
import { ActionForm, field, message, Roles } from './forms';

export const directories = {
  'material-types': 'Виды сырья',
  'product-types': 'Виды продукции',
  suppliers: 'Поставщики',
  customers: 'Получатели',
};
type Directory = keyof typeof directories;

export function useList<T>(path: string) {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<Page<T>>();
  const [error, setError] = useState('');
  useEffect(() => {
    let ignore = false;
    setResult(undefined);
    setError('');
    const query = new URLSearchParams({ page: String(page), search });
    void api<Page<T>>(`${path}${path.includes('?') ? '&' : '?'}${query}`)
      .then((value) => {
        if (!ignore) setResult(value);
      })
      .catch((reason) => {
        if (!ignore) setError(message(reason));
      });
    return () => {
      ignore = true;
    };
  }, [path, page, search, revision]);
  return {
    result,
    error,
    page,
    setPage,
    search,
    setSearch,
    reload: () => setRevision((value) => value + 1),
  };
}

export function ListControls<T>({
  list,
}: {
  list: ReturnType<typeof useList<T>>;
}) {
  const { result, error, page, setPage, search, setSearch, reload } = list;
  return (
    <>
      <label>
        Поиск
        <input
          type="search"
          value={search}
          onChange={(event) => {
            setPage(1);
            setSearch(event.target.value);
          }}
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
      {!result && !error && <p role="status">Загрузка…</p>}
      {result && !result.items.length && <p>Записей нет</p>}
      {result && (page > 1 || page * result.pageSize < result.total) && (
        <div className="toolbar">
          <button
            type="button"
            className="secondary"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            Назад
          </button>
          <span>Страница {page}</span>
          <button
            type="button"
            className="secondary"
            disabled={page * result.pageSize >= result.total}
            onClick={() => setPage(page + 1)}
          >
            Далее
          </button>
        </div>
      )}
    </>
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
      <h1>Справочники</h1>
      <label>
        Справочник
        <select
          value={type}
          onChange={(event) => setSelected(event.target.value as Directory)}
        >
          {allowed.map((key) => (
            <option key={key} value={key}>
              {directories[key]}
            </option>
          ))}
        </select>
      </label>
      <DirectoryList key={type} type={type} manage={manage} />
    </>
  );
}

function DirectoryList({ type, manage }: { type: Directory; manage: boolean }) {
  const path = `/directories/${type}`;
  const list = useList<Entry>(path);
  return (
    <>
      {manage && (
        <section className="panel">
          <h2>Новая запись</h2>
          <ActionForm
            label="Добавить"
            action={async (values) => {
              await api(path, 'POST', { name: field(values, 'name') });
              list.reload();
            }}
          >
            <label>
              Название
              <input name="name" required maxLength={120} />
            </label>
          </ActionForm>
        </section>
      )}
      <ListControls list={list} />
      {list.result?.items.map((row) => (
        <section className="panel" key={row.id}>
          <h2>{row.name}</h2>
          <p>{row.active ? 'Активна' : 'В архиве'}</p>
          {manage && (
            <ActionForm
              label="Сохранить запись"
              action={async (values) => {
                await api(`${path}/${row.id}`, 'PATCH', {
                  name: field(values, 'name'),
                  active: values.has('active'),
                });
                list.reload();
              }}
            >
              <label>
                Название
                <input
                  name="name"
                  required
                  maxLength={120}
                  defaultValue={row.name}
                />
              </label>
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
        </section>
      ))}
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
      <h1>Сотрудники</h1>
      <section className="panel">
        <h2>Новый сотрудник</h2>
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
          <label>
            Логин
            <input name="login" autoComplete="off" required maxLength={80} />
          </label>
          <label>
            Имя сотрудника
            <input name="displayName" required maxLength={120} />
          </label>
          <Roles />
        </ActionForm>
      </section>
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
      {list.result?.items.map((user) => (
        <section className="panel" key={user.id}>
          <h2>{user.displayName}</h2>
          <p>
            {user.login} · {user.active ? 'Активен' : 'Заблокирован'}
          </p>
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
        </section>
      ))}
    </>
  );
}
