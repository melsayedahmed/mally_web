/**
 * HTTP for news sources: one clear user agent, a timeout, at most one request
 * per host every few seconds, retries with backoff only for temporary failures
 * (network error, timeout, 5xx, 429 with Retry-After up to 60 s), redirects
 * followed by hand (at most 5, http(s) only, every hop on the source's own
 * hosts), a size cap, and an optional stop at </head> so an article page's
 * body is never downloaded. A refusal (401/403/a firewall page) is not retried.
 */

export interface HttpHop {
  url: string;
  status: number;
}

export interface HttpResult {
  /** 200 with a body (or 304 when a conditional request found no change). */
  ok: boolean;
  status: number;
  notModified: boolean;
  url: string;
  finalUrl: string;
  chain: HttpHop[];
  body: string | null;
  etag: string | null;
  lastModified: string | null;
  attempts: number;
  ms: number;
  /** Why it failed: network/timeout text, "blocked", "offsite_redirect", "too_many_redirects", "bad_url". */
  error: string | null;
}

export interface HttpOptions {
  /** Allowed hosts (a host or any of its subdomains); every hop must be on one. */
  hosts: readonly string[];
  accept?: string;
  maxBytes?: number;
  /** Stop reading at </head> (article pages: only the title and metadata are needed). */
  headOnly?: boolean;
  ifNoneMatch?: string | null;
  ifModifiedSince?: string | null;
}

export interface PoliteHttpConfig {
  userAgent?: string;
  perHostGapMs?: number;
  timeoutMs?: number;
  backoffMs?: readonly number[];
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** A head that names the page. */
const HEAD_TITLE = /<title[\s>]|<meta[^>]+(?:property|name)=["']og:title["']/i;
/** The only tags kept from after the head when the page streams its metadata there. */
const STREAMED_META = /(?:property|name)=["'](?:og:title|article:published_time)["']/i;
/** Icons' <svg> (with their own <title>) removed — one cut off by the read limit too. */
const withoutSvg = (html: string) => html.replace(/<svg\b[\s\S]*?(?:<\/svg>|$)/gi, '');

export const NEWS_USER_AGENT = 'PFM-News/1.0 (personal finance app; headline and link only; low-rate)';
const BLOCK_PAGE = /Request Rejected|You are not authorized to access|Attention Required|cf-chl|captcha/i;

export function hostAllowed(hostname: string, hosts: readonly string[]): boolean {
  const h = hostname.toLowerCase().replace(/^www\./, '');
  return hosts.some((x) => h === x || h.endsWith(`.${x}`));
}

/** A link this client may request: http(s), no credentials, default port, an allowed host. */
export function safeSourceUrl(value: string, hosts: readonly string[]): URL | null {
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return null;
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || u.port) return null;
  return hostAllowed(u.hostname, hosts) ? u : null;
}

export function createPoliteHttp(cfg: PoliteHttpConfig = {}) {
  const ua = cfg.userAgent ?? NEWS_USER_AGENT;
  const gap = cfg.perHostGapMs ?? 3000;
  const timeout = cfg.timeoutMs ?? 20_000;
  const backoff = cfg.backoffMs ?? [5000, 15_000];
  const doFetch = cfg.fetchImpl ?? fetch;
  const sleep = cfg.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = cfg.now ?? Date.now;
  const lastHit = new Map<string, number>();

  async function waitForHost(host: string) {
    const h = host.toLowerCase().replace(/^www\./, '');
    const wait = (lastHit.get(h) ?? -Infinity) + gap - now();
    if (wait > 0) await sleep(wait);
    lastHit.set(h, now());
  }

  async function readBody(res: Response, maxBytes: number, headOnly: boolean): Promise<string> {
    const reader = res.body?.getReader();
    if (!reader) return '';
    const dec = new TextDecoder();
    let out = '';
    let bytes = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      out += dec.decode(value, { stream: true });
      if (bytes >= maxBytes) break;
      if (headOnly) {
        const end = out.search(/<\/head>/i);
        // The head names the page; or (streamed metadata, e.g. Next.js) its title follows the head: read up to it.
        if (end >= 0 && (HEAD_TITLE.test(out.slice(0, end)) || /<\/title>/i.test(withoutSvg(out.slice(end))))) break;
      }
    }
    await reader.cancel().catch(() => undefined);
    if (headOnly) {
      // Keep only the head: the rest of the page is dropped, never parsed or stored — except, when the head has no
      // title, the page's own <title> and title/time <meta> tags streamed after it (icons' <svg><title> excluded).
      const end = out.search(/<\/head>/i);
      if (end >= 0) {
        const head = out.slice(0, end);
        if (HEAD_TITLE.test(head)) out = `${head}</head>`;
        else {
          const rest = withoutSvg(out.slice(end));
          const tags = [rest.match(/<title[^>]*>[\s\S]*?<\/title>/i)?.[0], ...(rest.match(/<meta\b[^>]*>/gi) ?? []).filter((m) => STREAMED_META.test(m))];
          out = `${head}${tags.filter(Boolean).join('')}</head>`;
        }
      }
    }
    return out.length > maxBytes ? out.slice(0, maxBytes) : out;
  }

  /** One attempt: follow redirects by hand. */
  async function once(url: string, o: HttpOptions): Promise<Omit<HttpResult, 'attempts' | 'ms'> & { transient: boolean; retryAfter: number | null }> {
    const chain: HttpHop[] = [];
    let cur = url;
    const fail = (error: string, status = 0, transient = false, retryAfter: number | null = null) => ({ ok: false, status, notModified: false, url, finalUrl: cur, chain, body: null, etag: null, lastModified: null, error, transient, retryAfter });
    for (let hop = 0; hop <= 5; hop++) {
      const u = safeSourceUrl(cur, o.hosts);
      if (!u) return fail(hop === 0 ? 'bad_url' : 'offsite_redirect');
      await waitForHost(u.hostname);
      let res: Response;
      try {
        const headers: Record<string, string> = { 'user-agent': ua, accept: o.accept ?? '*/*' };
        if (hop === 0 && o.ifNoneMatch) headers['if-none-match'] = o.ifNoneMatch;
        if (hop === 0 && o.ifModifiedSince) headers['if-modified-since'] = o.ifModifiedSince;
        res = await doFetch(u.toString(), { headers, redirect: 'manual', signal: AbortSignal.timeout(timeout) });
      } catch (err) {
        chain.push({ url: cur, status: 0 });
        const e = err as Error;
        return fail(e.name === 'TimeoutError' || e.name === 'AbortError' ? 'timeout' : 'network', 0, true);
      }
      chain.push({ url: cur, status: res.status });
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && res.status !== 304 && location) {
        await res.body?.cancel().catch(() => undefined);
        try {
          cur = new URL(location, cur).toString();
        } catch {
          return fail('bad_url', res.status);
        }
        continue;
      }
      const meta = { etag: res.headers.get('etag'), lastModified: res.headers.get('last-modified') };
      if (res.status === 304) return { ok: true, status: 304, notModified: true, url, finalUrl: cur, chain, body: null, ...meta, error: null, transient: false, retryAfter: null };
      if (res.status === 401 || res.status === 403) {
        await res.body?.cancel().catch(() => undefined);
        return fail('blocked', res.status);
      }
      if (res.status === 429 || res.status >= 500) {
        await res.body?.cancel().catch(() => undefined);
        const ra = Number(res.headers.get('retry-after'));
        return fail(`http_${res.status}`, res.status, true, Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 60_000) : null);
      }
      if (res.status !== 200) {
        await res.body?.cancel().catch(() => undefined);
        return fail(`http_${res.status}`, res.status);
      }
      const body = await readBody(res, o.maxBytes ?? 2_000_000, !!o.headOnly);
      if (body.length < 3000 && BLOCK_PAGE.test(body)) return fail('blocked', res.status);
      return { ok: true, status: 200, notModified: false, url, finalUrl: cur, chain, body, ...meta, error: null, transient: false, retryAfter: null };
    }
    return fail('too_many_redirects');
  }

  async function get(url: string, o: HttpOptions): Promise<HttpResult> {
    const t0 = now();
    let attempts = 0;
    for (;;) {
      attempts++;
      const r = await once(url, o);
      if (!r.transient || attempts > backoff.length) {
        const { transient: _t, retryAfter: _r, ...rest } = r;
        return { ...rest, attempts, ms: now() - t0 };
      }
      await sleep(r.retryAfter ?? backoff[attempts - 1]!);
    }
  }

  return { get };
}

export type PoliteHttp = ReturnType<typeof createPoliteHttp>;
