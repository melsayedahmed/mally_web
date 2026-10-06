/** Typed HTTP client for the PFM API. All money stays as decimal strings end-to-end. */
import type { ApiErrorBody } from '@pfm/shared';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly fields: Record<string, string> = {},
    readonly rule?: string,
  ) {
    super(message);
  }
}

/** Fired on window when the API answers 401 (session missing or expired); the auth gate shows sign-in. */
export const UNAUTHORIZED_EVENT = 'pfm:unauthorized';

type Query = Record<string, string | number | boolean | undefined | null>;

function buildUrl(path: string, query?: Query): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
  const qs = params.toString();
  return `/api${path}${qs ? `?${qs}` : ''}`;
}

async function request<T>(method: string, path: string, body?: unknown, query?: Query): Promise<T> {
  let res: Response;
  try {
    res = await fetch(buildUrl(path, query), {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    throw new ApiError(offline ? 'أنت غير متصل بالإنترنت. لم يُحفظ شيء — حاول مرة أخرى عند عودة الاتصال.' : 'تعذر الاتصال بالخادم. حاول مرة أخرى بعد قليل.', 0, 'NETWORK');
  }
  if (res.status === 204) return undefined as T;
  const json = (await res.json().catch(() => null)) as ({ data: T } & Partial<ApiErrorBody>) | null;
  if (!res.ok || !json) {
    const err = json?.error;
    if (res.status === 401 && err?.code === 'UNAUTHORIZED') window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    throw new ApiError(err?.message ?? 'حدث خطأ غير متوقع', res.status, err?.code ?? 'UNKNOWN', err?.fields, err?.rule);
  }
  return json.data;
}

export const api = {
  get: <T>(path: string, query?: Query) => request<T>('GET', path, undefined, query),
  post: <T>(path: string, body: unknown) => request<T>('POST', path, body),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
  delete: <T = void>(path: string, body?: unknown) => request<T>('DELETE', path, body),
};
