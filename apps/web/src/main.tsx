import { DraftList } from './features/draft-list';
import {
  type ComponentType,
  type ReactNode,
  lazy,
  StrictMode,
  Suspense,
  useEffect,
  useRef,
  useState,
} from 'react';
import { createRoot } from 'react-dom/client';
import {
  BrowserRouter,
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
} from 'react-router';
import {
  api,
  bindAccount,
  RequestError,
  type Role,
  type User,
} from './lib/api';
import {
  AppShell,
  defaultRole,
  permissions,
  SectionHeading,
} from './components/workspace';
import { refreshChoices } from './lib/offline-choices';
import { Dashboard } from './features/dashboard';
import {
  clearDrafts,
  countDrafts,
  storageFailure,
  verifyDraftAccess,
} from './lib/drafts';
import { useConnection } from './lib/use-connection';
import { AppUpdate, PushSettings, deviceSubscription } from './features/pwa';
import {
  BatchDetail,
  Batches,
  InventoryState,
  PendingInventory,
  PostStock,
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

function screen<P extends object>(load: () => Promise<ComponentType<P>>) {
  return lazy(async () => ({ default: await load() }));
}
function WorkspaceRoutes({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<p role="status">Загрузка…</p>}>
      <Routes>{children}</Routes>
    </Suspense>
  );
}
const packingModule = () => import('./features/packing');
const PackedStock = screen(async () => (await packingModule()).PackedStock);
const Packing = screen(async () => (await packingModule()).Packing);
const PackScrap = screen(async () => (await packingModule()).PackScrap);
const dryingModule = () => import('./features/drying');
const Oven = screen(async () => (await dryingModule()).Oven);
const FinishDrying = screen(async () => (await dryingModule()).FinishDrying);
const stockDocumentsModule = () => import('./features/stock-documents');
const AuditHistory = screen(
  async () => (await stockDocumentsModule()).AuditHistory,
);
const BackdateForm = screen(
  async () => (await stockDocumentsModule()).BackdateForm,
);
const CorrectionForm = screen(
  async () => (await stockDocumentsModule()).CorrectionForm,
);
const Corrections = screen(
  async () => (await stockDocumentsModule()).Corrections,
);
const DocumentHistory = screen(
  async () => (await stockDocumentsModule()).DocumentHistory,
);
const ExpenseForm = screen(
  async () => (await stockDocumentsModule()).ExpenseForm,
);
const reportsModule = () => import('./features/reports');
const Reports = screen(async () => (await reportsModule()).Reports);
const Overview = lazy(() => import('./features/overview'));

function notifyTabs(userId?: string) {
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel('bobik-session');
  channel.postMessage(userId ?? null);
  channel.close();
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
  const [draftWarning, setDraftWarning] = useState('');
  const network = useConnection();
  const [sessionChecked, setSessionChecked] = useState(false);
  const accountRef = useRef<User | null>(null);
  const location = useLocation();
  const returnTo = location.state?.from;
  const notificationPath =
    typeof returnTo === 'string' &&
    /^\/admin\/corrections\?operationId=[a-f0-9-]{36}$/i.test(returnTo)
      ? returnTo
      : '/';
  const epoch = useRef(0);
  async function accept(user: User) {
    const generation = ++epoch.current;
    try {
      await verifyDraftAccess(
        user.id,
        JSON.stringify({
          roles: [...user.roles].sort(),
          temporary: user.mustChangePassword,
        }),
      );
      setDraftWarning('');
    } catch {
      setDraftWarning(storageFailure);
    }
    // On the first visit there is no service worker to serve a new route offline.
    if (!navigator.serviceWorker?.controller && !user.mustChangePassword) {
      const { production, shipping } = permissions(user.roles);
      try {
        await Promise.all([
          production && dryingModule(),
          (production || shipping) && stockDocumentsModule(),
        ]);
      } catch {
        setDraftWarning(
          'Не удалось загрузить формы для работы без сети. Обновите страницу при наличии связи.',
        );
      }
    }
    if (generation !== epoch.current) return;
    bindAccount(user.id);
    accountRef.current = user;
    setAccount(user);
    setSessionChecked(true);
  }
  useEffect(() => {
    let active = true;
    if (!network) setSessionChecked(false);
    let sequence = 0;
    function ended() {
      if (!active) return;
      sequence++;
      epoch.current++;
      bindAccount();
      const previous = accountRef.current;
      accountRef.current = null;
      if (previous)
        void clearDrafts(previous.id).catch(() =>
          setDraftWarning(storageFailure),
        );
      setAccount(null);
      setSessionChecked(false);
    }
    async function refresh() {
      const seq = ++sequence;
      const started = epoch.current;
      try {
        const user = await readAccount();
        if (active && sequence === seq && started === epoch.current) {
          if (accountRef.current && accountRef.current.id !== user.id) ended();
          await accept(user);
          setCheckError('');
        }
      } catch (reason) {
        if (!active || sequence !== seq || started !== epoch.current) return;
        if (reason instanceof RequestError && reason.status === 401) ended();
        else setAccount((previous) => previous ?? null);
        setCheckError(
          reason instanceof RequestError && reason.status === 401
            ? ''
            : message(reason),
        );
      }
    }
    function changed() {
      ended();
      void refresh();
    }
    function visible() {
      if (!document.hidden && network) {
        setSessionChecked(false);
        void refresh();
      }
    }
    const channel =
      typeof BroadcastChannel === 'undefined'
        ? undefined
        : new BroadcastChannel('bobik-session');
    channel?.addEventListener('message', (event) => {
      if (event.data === accountRef.current?.id) {
        void refresh();
      } else changed();
    });
    window.addEventListener('account-changed', changed);
    document.addEventListener('visibilitychange', visible);
    void refresh();
    window.addEventListener('session-ended', ended);
    return () => {
      active = false;
      sequence++;
      channel?.close();
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('account-changed', changed);
      window.removeEventListener('session-ended', ended);
    };
  }, [network]);
  const access = permissions(account?.roles ?? []);
  const admin = access.admin;
  const allDirectories = admin;
  const allowed = (
    Object.keys(directories) as (keyof typeof directories)[]
  ).filter(
    (key) =>
      allDirectories ||
      (key !== 'skus' &&
        (key === 'customers'
          ? account?.roles.includes('S')
          : account?.roles.includes('P') ||
            (key === 'product-types' && account?.roles.includes('S')))),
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
  const currentUser = account?.id;
  const canSync =
    !!currentUser &&
    !account?.mustChangePassword &&
    sessionChecked &&
    network &&
    (canPost || canShip);
  useEffect(() => {
    if (!currentUser || !canSync) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let queued = false,
      loading = false;
    async function refresh(stockOnly: boolean) {
      if (loading) {
        queued = true;
        return;
      }
      loading = true;
      try {
        await refreshChoices(
          currentUser!,
          canPost,
          canShip,
          controller.signal,
          stockOnly,
        );
      } catch {
        if (!controller.signal.aborted)
          setDraftWarning('Не все варианты для работы без связи обновлены.');
      } finally {
        loading = false;
        if (queued && !controller.signal.aborted) {
          queued = false;
          posted();
        }
      }
    }
    function posted() {
      clearTimeout(timer);
      timer = window.setTimeout(() => void refresh(true), 600);
    }
    const initial = setTimeout(() => void refresh(false), 400);
    window.addEventListener('stock-posted', posted);
    return () => {
      window.removeEventListener('stock-posted', posted);
      clearTimeout(initial);
      clearTimeout(timer);
      controller.abort();
    };
  }, [currentUser, canSync, canPost, canShip]);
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
            await accept(await readAccount());
          }}
        >
          <Password name="oldPassword" label="Текущий пароль" />
          <Password name="newPassword" label="Новый пароль" fresh />
        </ActionForm>
      </section>
      {account && !account.mustChangePassword && access.admin && (
        <PushSettings />
      )}
      <div className="profile-logout">
        <ActionForm
          label="Выйти"
          danger
          action={async () => {
            if (account) {
              let warning = '';
              try {
                const count = await countDrafts(account.id);
                if (count)
                  warning =
                    'Черновиков на устройстве: ' +
                    count +
                    '. При выходе они будут удалены. Выйти и удалить черновики?';
              } catch {
                warning =
                  'Не удалось проверить черновики на устройстве. Выйти?';
              }
              if (warning && !window.confirm(warning)) return;
              const subscription = await deviceSubscription();
              await api(
                '/auth/logout',
                'POST',
                subscription ? { endpoint: subscription.endpoint } : undefined,
              );
              await subscription?.unsubscribe().catch(() => false);
              await clearDrafts(account.id).catch(() =>
                setDraftWarning(storageFailure),
              );
            }
            epoch.current++;
            bindAccount();
            notifyTabs();
            accountRef.current = null;
            setAccount(null);
            setSessionChecked(false);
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
          await accept(user);
          notifyTabs(user.id);
        }}
      >
        <RequiredField label="Логин">
          <input name="login" required maxLength={80} autoComplete="username" />
        </RequiredField>
        <Password name="password" label="Пароль" show />
      </ActionForm>
    </section>
  );
  const draftPaths = [
    ...(canPost
      ? [
          ['/raw-batches/new', 'Приём сырья'],
          ['/production/new', 'Отправить в печь'],
          ['/production/finish', 'Выгрузить из печи'],
          ['/packing/new', 'Фасовка'],
        ]
      : []),
    ...(canShip ? [['/shipments/new', 'Отгрузка']] : []),
    ...(canPost || canShip
      ? [
          ['/write-offs/new', 'Списание'],
          ['/pack-write-offs/new', 'Брак пачек'],
        ]
      : []),
  ];
  return (
    <InventoryState
      key={account?.id}
      draftAccess={
        account && !account.mustChangePassword && role !== 'M'
          ? { userId: account.id, online: network && sessionChecked }
          : null
      }
    >
      <AppShell
        account={account && !account.mustChangePassword ? account : undefined}
        directoryPath={allowed.length ? directoryPath : undefined}
        role={role}
        onRole={(next) => {
          if (account?.roles.includes(next))
            setSelected({ accountId: account.id, role: next });
        }}
      >
        {role !== 'M' && <PendingInventory />}
        <AppUpdate />
        {role !== 'M' && draftWarning && <p role="alert">{draftWarning}</p>}
        {account === undefined ? (
          <p role="status">Проверяем сеанс…</p>
        ) : !account ? (
          <Routes>
            <Route
              path="/"
              element={
                <>
                  {login}
                  <p className="connection-status" role="status">
                    {network
                      ? 'Сервер доступен'
                      : 'Нет подтверждённой связи с сервером'}
                  </p>
                </>
              }
            />
            <Route path="/login" element={login} />
            <Route
              path="*"
              element={
                <Navigate
                  to="/login"
                  replace
                  state={{ from: location.pathname + location.search }}
                />
              }
            />
          </Routes>
        ) : !network &&
          !(admin && location.pathname === '/admin/corrections/new') &&
          location.pathname !== '/drafts' &&
          !draftPaths.some(([path]) => path === location.pathname) ? (
          <section className="panel stack">
            <SectionHeading
              title="Сервер недоступен"
              note={
                role === 'M'
                  ? 'Данные обновятся после подключения.'
                  : 'На этом устройстве доступны черновики. Остатки и журнал обновятся после подключения.'
              }
            />
            {role !== 'M' && (
              <Link to="/drafts" className="button">
                Открыть черновики
              </Link>
            )}
            {draftPaths.map(([path, title]) => (
              <Link className="button secondary" key={path} to={path!}>
                {title}
              </Link>
            ))}
          </section>
        ) : account.mustChangePassword ? (
          <Routes>
            <Route path="/profile" element={profile} />
            <Route path="*" element={<Navigate to="/profile" replace />} />
          </Routes>
        ) : role === 'M' ? (
          <WorkspaceRoutes>
            <Route path="/profile" element={profile} />
            <Route path="/login" element={<Navigate to="/" replace />} />
            {['/', '/production', '/warehouse', '/shipments'].map((path) => (
              <Route key={path} path={path} element={<Overview key={path} />} />
            ))}
            <Route path="*" element={denied} />
          </WorkspaceRoutes>
        ) : (
          <WorkspaceRoutes>
            <Route path="/drafts" element={<DraftList paths={draftPaths} />} />
            <Route path="/" element={<Dashboard key={role} role={role} />} />
            <Route
              path="/login"
              element={<Navigate to={notificationPath} replace />}
            />
            <Route
              path="/raw-batches"
              element={
                canReadProduction ? (
                  <Batches direct={role === 'P'} kind="RAW" canPost={canPost} />
                ) : (
                  denied
                )
              }
            />
            <Route
              path="/raw-batches/new"
              element={
                canPost ? (
                  <PostStock key={location.key} mode="receipts" />
                ) : (
                  denied
                )
              }
            />
            <Route
              path="/raw-batches/:id"
              element={
                canReadProduction ? (
                  <BatchDetail
                    admin={admin}
                    canPost={canPost}
                    canReadProduction
                  />
                ) : (
                  denied
                )
              }
            />
            <Route
              path="/packed-stock"
              element={
                canPost || canShip ? (
                  <PackedStock
                    shippingFirst={role === 'S'}
                    admin={admin}
                    canPack={canPost}
                    canWriteBulk={canShip}
                  />
                ) : (
                  denied
                )
              }
            />
            <Route
              path="/packing/new"
              element={canPost ? <Packing key={location.key} /> : denied}
            />
            <Route
              path="/pack-write-offs/new"
              element={
                canPost || canShip ? <PackScrap key={location.key} /> : denied
              }
            />
            <Route
              path="/product-batches"
              element={
                <Batches
                  direct={role === 'P'}
                  kind="PRODUCT"
                  canPost={canPost}
                />
              }
            />
            <Route
              path="/product-batches/:id"
              element={
                <BatchDetail
                  admin={admin}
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
                  <Oven admin={admin} canPost={canPost} />
                ) : (
                  denied
                )
              }
            />
            <Route
              path="/production/finish"
              element={canPost ? <FinishDrying key={location.key} /> : denied}
            />
            <Route
              path="/production/new"
              element={
                canPost ? (
                  <PostStock key={location.key} mode="production" />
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
                    admin={admin}
                    key="shipments"
                    kind="shipments"
                    shippingFirst={role === 'S'}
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
                  <ExpenseForm key={location.key} kind="SHIPMENT" />
                ) : (
                  denied
                )
              }
            />
            <Route
              path="/write-offs"
              element={
                canPost || canShip ? (
                  <DocumentHistory
                    admin={admin}
                    key="write-offs"
                    kind="write-offs"
                    canPost={canPost || canShip}
                  />
                ) : (
                  denied
                )
              }
            />
            <Route
              path="/write-offs/new"
              element={
                canPost || canShip ? (
                  <ExpenseForm
                    key={location.key}
                    kind="WRITE_OFF"
                    only={
                      canPost && canShip
                        ? undefined
                        : canPost
                          ? 'RAW'
                          : 'PRODUCT'
                    }
                  />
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
              element={admin ? <BackdateForm key={location.key} /> : denied}
            />
            <Route
              path="/audit"
              element={canAudit ? <AuditHistory /> : denied}
            />
            <Route
              path="/reports"
              element={
                canAudit ? (
                  <Suspense fallback={<p role="status">Загрузка отчётов…</p>}>
                    <Reports />
                  </Suspense>
                ) : (
                  denied
                )
              }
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
                        await accept(await readAccount());
                      } catch (reason) {
                        if (
                          reason instanceof RequestError &&
                          reason.status === 401
                        )
                          window.dispatchEvent(new Event('session-ended'));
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
          </WorkspaceRoutes>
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
