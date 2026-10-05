/**
 * A short, human description of the device behind a request, for security
 * notices ("Chrome على Windows"). Only the browser family and OS are kept,
 * plus the approximate city/country Vercel's edge provides — never the IP
 * address or the full user-agent string.
 */
import type { FastifyRequest } from 'fastify';

export interface ClientContext {
  device: string | null;
  location: string | null;
}

export function describeDevice(ua: string | undefined): string | null {
  if (!ua) return null;
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /SamsungBrowser\//.test(ua)
          ? 'Samsung Internet'
          : /Chrome\/|CriOS\//.test(ua)
            ? 'Chrome'
            : /Safari\//.test(ua)
              ? 'Safari'
              : null;
  const os = /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad|iPod/.test(ua)
      ? 'iOS'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS X|Macintosh/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : null;
  if (!browser && !os) return null;
  return [browser ?? 'متصفح', os].filter(Boolean).join(' على ');
}

const header = (req: FastifyRequest, name: string) => {
  const v = req.headers[name];
  const s = Array.isArray(v) ? v[0] : v;
  if (!s) return null;
  try {
    return decodeURIComponent(s).slice(0, 60);
  } catch {
    return null;
  }
};

export function clientContext(req: FastifyRequest): ClientContext {
  const city = header(req, 'x-vercel-ip-city');
  const country = header(req, 'x-vercel-ip-country');
  const location = [city, country].filter(Boolean).join('، ') || null;
  return { device: describeDevice(req.headers['user-agent']), location };
}
