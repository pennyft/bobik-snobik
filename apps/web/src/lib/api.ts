export type Role = 'P' | 'S' | 'B' | 'A';
export type User = {
  id: string;
  login: string;
  displayName: string;
  roles: Role[];
  active: boolean;
  mustChangePassword: boolean;
};
export type Page<T> = {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
};
export type Entry = { id: string; name: string; active: boolean };
export class RequestError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}

let accountId: string | undefined;
export function bindAccount(id?: string) {
  accountId = id;
}
async function request(
  path: string,
  method = 'GET',
  body?: object,
  idempotencyKey?: string,
  timeout = 15000,
): Promise<Response> {
  const expected = accountId;
  const headers = new Headers();
  if (expected && path !== '/auth/me' && path !== '/auth/login')
    headers.set('X-Bobik-Account', expected);
  if (method !== 'GET' && path !== '/auth/login') {
    const result = await api<{ csrfToken: string }>('/auth/csrf');
    if (expected !== accountId)
      throw new RequestError(
        409,
        'Сотрудник изменился. Проверьте текущий сеанс.',
        'ACCOUNT_CHANGED',
      );
    headers.set('X-CSRF-Token', result.csrfToken);
  }
  if (body) headers.set('Content-Type', 'application/json');
  if (idempotencyKey) headers.set('Idempotency-Key', idempotencyKey);
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      headers,
      cache: 'no-store',
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    window.dispatchEvent(new Event('api-unavailable'));
    throw new RequestError(0, 'Нет связи с сервером. Проверьте подключение.');
  }
  if (!response.ok) {
    if (
      response.status === 401 &&
      path !== '/auth/login' &&
      path !== '/auth/me'
    ) {
      window.dispatchEvent(new Event('session-ended'));
    }
    const result = await response.json().catch(() => null);
    if (result?.error?.code === 'ACCOUNT_CHANGED')
      window.dispatchEvent(new Event('account-changed'));
    throw new RequestError(
      response.status,
      result?.error?.message ?? 'Сервис временно недоступен',
      result?.error?.code,
    );
  }
  return response;
}

export async function api<T>(
  path: string,
  method = 'GET',
  body?: object,
  key?: string,
  expectedUser?: string,
): Promise<T> {
  if (expectedUser && expectedUser !== accountId)
    throw new RequestError(
      409,
      'Сотрудник изменился. Проверьте текущий сеанс.',
      'ACCOUNT_CHANGED',
    );
  const response = await request(path, method, body, key);
  return response.status === 204 ? (undefined as T) : response.json();
}

export async function downloadReport(path: string, filename: string) {
  const response = await request(path, 'GET', undefined, undefined, 60000);
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
