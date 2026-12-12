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

export async function api<T>(
  path: string,
  method = 'GET',
  body?: object,
  idempotencyKey?: string,
): Promise<T> {
  const headers = new Headers();
  if (method !== 'GET' && path !== '/auth/login') {
    const result = await api<{ csrfToken: string }>('/auth/csrf');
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
      signal: AbortSignal.timeout(15000),
    });
  } catch {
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
    throw new RequestError(
      response.status,
      result?.error?.message ?? 'Сервис временно недоступен',
      result?.error?.code,
    );
  }
  return response.status === 204 ? (undefined as T) : response.json();
}
