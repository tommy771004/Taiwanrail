import type { VercelRequest, VercelResponse } from '@vercel/node';
import { classifyTrapPath, runTrapHttp } from '../src/lib/honeypot.js';
import { honeypotStoreFromEnv } from '../src/lib/honeypotStore.js';

// Honeypot (ADR-0006). vercel.json rewrites scanner paths (TRAP_REWRITE_SOURCE) here;
// req.url still holds the path that was asked for, as in api/proxy.ts.

function clientIp(req: VercelRequest): string {
  const xf = req.headers['x-forwarded-for'];
  if (typeof xf === 'string' && xf.length > 0) return xf.split(',')[0].trim();
  if (Array.isArray(xf) && xf[0]) return String(xf[0]).split(',')[0].trim();
  const real = req.headers['x-real-ip'];
  if (typeof real === 'string' && real) return real;
  return 'unknown';
}

function header(req: VercelRequest, name: string): string {
  const v = req.headers[name];
  if (Array.isArray(v)) return v[0] || '';
  return (v as string) || '';
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const pathname = new URL(req.url || '/', 'https://localhost').pathname;
  const kind = classifyTrapPath(pathname);
  const priorHits = kind
    ? await honeypotStoreFromEnv().recordHit({
        ip: clientIp(req),
        path: pathname,
        kind,
        userAgent: header(req, 'user-agent'),
        country: header(req, 'x-vercel-ip-country'),
      })
    : 0;
  const result = runTrapHttp(
    { pathname, acceptEncoding: header(req, 'accept-encoding'), priorHits },
    { canaryEnv: process.env.HONEYPOT_ENV_FILE },
  );
  for (const [name, value] of Object.entries(result.headers)) res.setHeader(name, value);
  res.status(result.status).end(result.body);
}
