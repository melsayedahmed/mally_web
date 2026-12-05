/** Typed HTTP client for the PFM API. All money stays as decimal strings end-to-end. */
import type { ApiErrorBody, PriceWriteFollowUp } from '@pfm/shared';
import { currentLanguage, t, translateText } from '@pfm/shared';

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
/** Fired on window (detail: the code) when an admin route needs the second factor: features/admin/MfaPrompt.tsx asks for it. */
export const MFA_EVENT = 'pfm:mfa-required';
const MFA_CODES = new Set(['MFA_STEP_UP_REQUIRED', 'MFA_ENROLLMENT_REQUIRED', 'MFA_REQUIRED']);

type Query = Record<string, string | number | boolean | undefined | null>;

/**
 * Fields holding the user's own words (and other values that are not
 * interface text): shown — and saved back — exactly as written, never
 * translated.
 */
const USER_FIELDS = new Set([
  'name', 'names', 'description', 'notes', 'note', 'title', 'displayName', 'fullName', 'email', 'phone', 'label', 'reason',
  'walletName', 'categoryName', 'sourceName', 'clientName', 'projectName', 'personName', 'counterparty', 'bankName',
  'certificateNumber', 'symbol', 'company', 'thesis', 'risks', 'assumptions', 'outcome', 'lessons', 'message', 'content',
  'question', 'answer', 'serviceType', 'tags', 'issuer', 'lastFour', 'nickname', 'contactEmail', 'device', 'location', 'source', 'detail',
  // News: a publisher's headline and the company name it was matched by are shown exactly as published
  // (an Arabic headline with "من" must not become "… of …" through a dictionary pattern).
  'headline', 'evidence',
]);

/**
 * Responses made of the app's own catalog (achievements, challenges, XP
 * rules, zakat references, investment tasks): their titles and descriptions
 * are interface text, translated like any other.
 */
const CATALOG_PATHS = ['/gamification', '/investments/rewards', '/zakat'];

/**
 * Responses that are content in both languages already (Latest updates:
 * English and Arabic texts chosen by the page), or administrators' own text
 * (plans: payment instructions, Pro features, rejection reasons): never
 * translated, so it stays as written — and is saved back unchanged. Support
 * tools and assets (a user's records as they are): the page translates its
 * fixed labels. Strategy Lab: names of your sources, stocks, files and
 * strategies stay as written; the page builds every label from codes. Tasks: their titles and descriptions
 * are the user's own words (categories, priorities and states are translated by the page).
 */
const CONTENT_PATHS = ['/strategy-lab', '/updates', '/admin/updates', '/billing', '/admin/billing', '/referrals', '/admin/referrals', '/admin/support', '/assets', '/tasks'];

/**
 * Records the system keeps under a fixed name (looked up by that name, never
 * renamed): shown in the interface language wherever they appear.
 */
const SYSTEM_NAMES = new Set(['جمعيات', 'عائد شهادات', 'استلام جمعيات']);

/**
 * In English: labels the server prepared in Arabic (month and status labels,
 * calculation notes…) are shown in English. Only whole texts the dictionary
 * knows (or its patterns) change; the user's own fields are left alone.
 */
function localize(value: unknown, catalog: boolean, key?: string): unknown {
  const own = !catalog && key !== undefined && USER_FIELDS.has(key);
  if (typeof value === 'string') return own && !SYSTEM_NAMES.has(value) ? value : translateText(value);
  if (Array.isArray(value)) return own ? value : value.map((v) => localize(v, catalog));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = localize(v, catalog, k);
    return out;
  }
  return value;
}

function buildUrl(path: string, query?: Query): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
  const qs = params.toString();
  return `/api${path}${qs ? `?${qs}` : ''}`;
}

async function request<T>(method: string, path: string, body?: unknown, query?: Query): Promise<T> {
  return (await requestEnvelope<T>(method, path, body, query)).data;
}

/** The whole answer: its data, and what the server sends beside it (e.g. a saved price's follow-up). */
interface Envelope<T> {
  data: T;
  saved?: boolean;
  followUp?: PriceWriteFollowUp;
}

async function requestEnvelope<T>(method: string, path: string, body?: unknown, query?: Query): Promise<Envelope<T>> {
  let res: Response;
  try {
    res = await fetch(buildUrl(path, query), {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    throw new ApiError(offline ? t('أنت غير متصل بالإنترنت. لم يُحفظ شيء — حاول مرة أخرى عند عودة الاتصال.') : t('تعذر الاتصال بالخادم. حاول مرة أخرى بعد قليل.'), 0, 'NETWORK');
  }
  if (res.status === 204) return { data: undefined as T };
  const json = (await res.json().catch(() => null)) as (Envelope<T> & Partial<ApiErrorBody>) | null;
  if (!res.ok || !json) {
    const err = json?.error;
    if (res.status === 401 && err?.code === 'UNAUTHORIZED') window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    if (res.status === 403 && err?.code && MFA_CODES.has(err.code)) window.dispatchEvent(new CustomEvent(MFA_EVENT, { detail: err.code }));
    // The server writes its messages in Arabic; they are shown in the interface language (translateText: exact or pattern).
    const fields = err?.fields ? Object.fromEntries(Object.entries(err.fields).map(([k, v]) => [k, translateText(v)])) : undefined;
    throw new ApiError(err?.message ? translateText(err.message) : t('حدث خطأ غير متوقع'), res.status, err?.code ?? 'UNKNOWN', fields, err?.rule);
  }
  const under = (paths: string[]) => paths.some((p) => path === p || path.startsWith(p + '/') || path.startsWith(p + '?'));
  const extra = { ...(json.saved !== undefined ? { saved: json.saved } : {}), ...(json.followUp ? { followUp: json.followUp } : {}) };
  if (currentLanguage() !== 'en' || under(CONTENT_PATHS)) return { data: json.data, ...extra };
  return { data: localize(json.data, under(CATALOG_PATHS)) as T, ...extra };
}

export const api = {
  get: <T>(path: string, query?: Query) => request<T>('GET', path, undefined, query),
  post: <T>(path: string, body: unknown) => request<T>('POST', path, body),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
  delete: <T = void>(path: string, body?: unknown) => request<T>('DELETE', path, body),
  /** The whole answer (its data and what comes beside it): for writes that report a follow-up. */
  send: <T>(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown) => requestEnvelope<T>(method, path, body),
};
