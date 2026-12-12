import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router';
import { api, RequestError, type Role, type User } from './lib/api';
import {
  AppShell,
  defaultRole,
  permissions,
  SectionHeading,
} from './components/workspace';
import { Dashboard } from './features/dashboard';
import {
  AuditHistory,
  BackdateForm,
  CorrectionForm,
  Corrections,
  DocumentHistory,
  ExpenseForm,
} from './features/stock-documents';
import {
  BatchDetail,
  Batches,
  InventoryState,
  PendingInventory,
  PostStock,
  ProductionHistory,
} from './features/inventory';
import {
  directories,
  DirectoryScreen,
  UsersScreen,
} from './features/access/admin';
import {
  ActionForm,
  field,
  labels,
  message,
  Password,
  RequiredField,
} from './features/access/forms';
import '@fontsource-variable/inter/wght.css';
import './styles/tokens.css';

function ConnectionStatus() {
  const [status, setStatus] = useState('Проверяем подключение…');
  useEffect(() => {
    let controller: AbortController | undefined;
    async function check() {
      if (document.visibilityState === 'hidden') return;
      controller?.abort();
      const current = new AbortController();
      controller = current;
      const timeout = setTimeout(() => current.abort('timeout'), 4000);
      try {
        const response = await fetch('/health/ready', {
          cache: 'no-store',
          signal: current.signal,
        });
        if (!current.signal.aborted)
          setStatus(
            response.ok ? 'Сервер доступен' : 'Сервер пока не готов к работе',
          );
      } catch {
        if (controller === current)
          setStatus('Нет подтверждённой связи с сервером');
      } finally {
        clearTimeout(timeout);
      }
    }
    void check();
    const timer = setInterval(() => void check(), 30000);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('online', check);
    window.addEventListener('offline', check);
    return () => {
      clearInterval(timer);
      const previous = controller;
      controller = undefined;
      previous?.abort();
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('online', check);
      window.removeEventListener('offline', check);
    };
  }, []);
  return (
    <p className="connection-status" role="status">
      {status}
    </p>
  );
}

const readAccount = () =>
  api<{ user: User }>('/auth/me').then((result) => result.user);
const denied = (
  <section className="panel">
    <h1>Доступ запрещён</h1>
    <Link to="/">На главную</Link>
  </section>
);

function App() {
  const [account, setAccount] = useState<User | null>();
  const [checkError, setCheckError] = useState('');
  const [selected, setSelected] = useState<{ accountId: string; role: Role }>();
  useEffect(() => {
    let active = true;
    function ended() {
      if (active) setAccount(null);
    }
    async function refresh() {
      try {
        const user = await readAccount();
        if (active) {
          setAccount(user);
          setCheckError('');
        }
      } catch (reason) {
        if (!active) return;
        setAccount(null);
        setCheckError(
          reason instanceof RequestError && reason.status === 401
            ? ''
            : message(reason),
        );
      }
    }
    void refresh();
    window.addEventListener('session-ended', ended);
    window.addEventListener('online', refresh);
    return () => {
      active = false;
      window.removeEventListener('session-ended', ended);
      window.removeEventListener('online', refresh);
    };
  }, []);
  const access = permissions(account?.roles ?? []);
  const admin = access.admin;
  const allDirectories = admin || account?.roles.includes('B');
  const allowed = (
    Object.keys(directories) as (keyof typeof directories)[]
  ).filter(
    (key) =>
      allDirectories ||
      (key === 'customers'
        ? account?.roles.includes('S')
        : account?.roles.includes('P') ||
          (key === 'product-types' && account?.roles.includes('S'))),
  );
  const directoryPath = admin ? '/admin/directories' : '/directories';
  const {
    production: canPost,
    shipping: canShip,
    audit: canAudit,
    shipments: canReadShipments,
    raw: canReadProduction,
  } = access;
  const role =
    account &&
    selected?.accountId === account.id &&
    account.roles.includes(selected.role)
      ? selected.role
      : defaultRole(account?.roles ?? []);
  const profile = (
    <div
      className={account?.mustChangePassword ? 'auth-panel panel' : 'form-page'}
    >
      <SectionHeading
        title={
          account?.mustChangePassword ? 'Смените временный пароль' : 'Профиль'
        }
      />
      {!account?.mustChangePassword && account && (
        <div className="panel profile-summary">
          <h2>{account.displayName}</h2>
          <p>
            {account.login} ·{' '}
            {account.roles.map((item) => labels[item]).join(', ')}
          </p>
        </div>
      )}
      <section className={account?.mustChangePassword ? undefined : 'panel'}>
        {!account?.mustChangePassword && <h2>Пароль</h2>}
        <ActionForm
          label="Сменить пароль"
          action={async (values) => {
            await api('/auth/change-password', 'POST', {
              oldPassword: field(values, 'oldPassword'),
              newPassword: field(values, 'newPassword'),
            });
            setAccount(await readAccount());
          }}
        >
          <Password name="oldPassword" label="Текущий пароль" />
          <Password name="newPassword" label="Новый пароль" fresh />
        </ActionForm>
      </section>
      <div className="profile-logout">
        <ActionForm
          label="Выйти"
          secondary
          action={async () => {
            await api('/auth/logout', 'POST');
            setAccount(null);
          }}
        />
      </div>
    </div>
  );
  const login = (
    <section className="auth-panel panel">
      <SectionHeading title="Вход" note="Войдите в рабочий кабинет." />
      {checkError && (
        <p className="error" role="alert">
          {checkError}
        </p>
      )}
      <ActionForm
        label="Войти"
        action={async (values) => {
          const { user } = await api<{ user: User }>('/auth/login', 'POST', {
            login: field(values, 'login'),
            password: field(values, 'password'),
          });
          setCheckError('');
          setAccount(user);
        }}
      >
        <RequiredField label="Логин">
          <input name="login" required maxLength={80} autoComplete="username" />
        </RequiredField>
        <Password name="password" label="Пароль" show />
      </ActionForm>
    </section>
  );
  return (
    <InventoryState key={account?.id}>
      <AppShell
        account={account && !account.mustChangePassword ? account : undefined}
        directoryPath={allowed.length ? directoryPath : undefined}
        role={role}
        onRole={(next) => {
          if (account?.roles.includes(next))
            setSelected({ accountId: account.id, role: next });
        }}
      >
        <PendingInventory />
        {account === undefined ? (
          <p role="status">Проверяем сеанс…</p>
        ) : !account ? (
          <Routes>
            <Route
              path="/"
              element={
                <>
                  {login}
                  <ConnectionStatus />
                </>
              }
            />
            <Route path="/login" element={login} />
            <Route path="*" element={<Navigate to="/login" replace />} />
          </Routes>
        ) : account.mustChangePassword ? (
          <Routes>
            <Route path="/profile" element={profile} />
            <Route path="*" element={<Navigate to="/profile" replace />} />
          </Routes>
        ) : (
          <Routes>
            <Route
              path="/"
              element={
                <Dashboard key={role} role={role} roles={account.roles} />
              }
            />
            <Route path="/login" element={<Navigate to="/" replace />} />
            <Route
              path="/raw-batches"
              element={
                canReadProduction ? (
                  <Batches kind="RAW" canPost={canPost} />
                ) : (
                  denied
                )
              }
            />
            <Route
              path="/raw-batches/new"
              element={
                canPost ? <PostStock key="receipts" mode="receipts" /> : denied
              }
            />
            <Route
              path="/raw-batches/:id"
              element={
                canReadProduction ? (
                  <BatchDetail canPost={canPost} canReadProduction />
                ) : (
                  denied
                )
              }
            />
            <Route
              path="/product-batches"
              element={<Batches kind="PRODUCT" canPost={canPost} />}
            />
            <Route
              path="/product-batches/:id"
              element={
                <BatchDetail
                  canPost={canPost}
                  canReadProduction={canReadProduction}
                  canReadShipments={canReadShipments}
                />
              }
            />
            <Route
              path="/production"
              element={
                canReadProduction ? (
                  <ProductionHistory canPost={canPost} />
                ) : (
                  denied
                )
              }
            />
            <Route
              path="/production/new"
              element={
                canPost ? (
                  <PostStock key="production" mode="production" />
                ) : (
                  denied
                )
              }
            />
            <Route
              path="/shipments"
              element={
                canReadShipments ? (
                  <DocumentHistory
                    key="shipments"
                    kind="shipments"
                    canPost={canShip}
                  />
                ) : (
                  denied
                )
              }
            />
            <Route
              path="/shipments/new"
              element={
                canShip ? (
                  <ExpenseForm key="shipment" kind="SHIPMENT" />
                ) : (
                  denied
                )
              }
            />
            <Route
              path="/write-offs"
              element={
                canReadProduction ? (
                  <DocumentHistory
                    key="write-offs"
                    kind="write-offs"
                    canPost={canPost}
                  />
                ) : (
                  denied
                )
              }
            />
            <Route
              path="/write-offs/new"
              element={
                canPost ? (
                  <ExpenseForm key="write-off" kind="WRITE_OFF" />
                ) : (
                  denied
                )
              }
            />
            <Route
              path="/admin/corrections"
              element={admin ? <Corrections /> : denied}
            />
            <Route
              path="/admin/corrections/new"
              element={admin ? <CorrectionForm /> : denied}
            />
            <Route
              path="/admin/operations/new"
              element={admin ? <BackdateForm /> : denied}
            />
            <Route
              path="/audit"
              element={canAudit ? <AuditHistory /> : denied}
            />
            <Route path="/profile" element={profile} />
            <Route
              path="/admin/users"
              element={
                admin ? (
                  <UsersScreen
                    accountChanged={async (id) => {
                      if (id !== account.id) return;
                      try {
                        setAccount(await readAccount());
                      } catch (reason) {
                        if (
                          reason instanceof RequestError &&
                          reason.status === 401
                        )
                          setAccount(null);
                        else throw reason;
                      }
                    }}
                  />
                ) : (
                  denied
                )
              }
            />
            <Route
              path="/admin/directories"
              element={
                admin ? <DirectoryScreen allowed={allowed} manage /> : denied
              }
            />
            <Route
              path="/directories"
              element={
                allowed.length ? (
                  <DirectoryScreen allowed={allowed} manage={admin} />
                ) : (
                  denied
                )
              }
            />
            <Route
              path="*"
              element={
                <>
                  <h1>Страница не найдена</h1>
                  <Link to="/">На главную</Link>
                </>
              }
            />
          </Routes>
        )}
      </AppShell>
    </InventoryState>
  );
}
const root = document.getElementById('root');
if (!root) throw new Error('Root element missing');
createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
