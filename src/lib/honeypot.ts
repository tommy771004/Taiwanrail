/**
 * Honeypot paths (ADR-0006). The app never requests any of these, so whoever does is
 * a scanner or a crawler that ignored robots.txt: nothing here can reach a rider.
 *
 * - `secrets`: credential files (.env, .git/config, .aws/credentials, wp-config.php …)
 *   answer a believable fake. Set HONEYPOT_ENV_FILE to a canarytokens.org token pair and
 *   anyone who tries the stolen key sends you an alert with their address.
 * - `bait`: /admin-backup/, which only robots.txt (Disallow) and a hidden nofollow link
 *   mention. A directory listing whose files are all `bomb`.
 * - `bomb`: everything else (*.php, wp-admin, phpmyadmin, *.sql …). The first hit from an
 *   address in 24 h gets ~1 MB of gzip that inflates to 1 GiB; later hits a tiny 404, so a
 *   scan of hundreds of paths costs one megabyte of transfer, not hundreds.
 *
 * Every hit is recorded (honeypotStore) and the address gets no gate ticket for 24 h.
 */

import { gzipSync } from 'node:zlib';

export type TrapKind = 'secrets' | 'bait' | 'bomb';

export const TRAP_BAIT_DIR = '/admin-backup/';

/**
 * The vercel.json rewrite source sending these paths to /api/trap; server.ts uses the
 * same pattern. Vercel serves real files before rewrites, so nothing under public/ or
 * dist/ can be trapped, and /api/ never reaches it.
 */
export const TRAP_REWRITE_SOURCE =
  '/((?:.*/)?\\.env(?:\\..*)?|(?:.*/)?\\.git/.*|\\.aws/.*|\\.ssh/.*|\\.svn/.*|\\.DS_Store|.*\\.php\\d?(?:/.*)?|wp-(?:admin|content|includes|login)(?:/.*)?|phpmyadmin(?:/.*)?|pma(?:/.*)?|admin-backup(?:/.*)?|.*\\.(?:sql|sql\\.gz|bak|old|swp)|cgi-bin/.*|actuator(?:/.*)?|server-status|vendor/phpunit/.*|backup\\.zip)';

/** TRAP_REWRITE_SOURCE as a RegExp over a pathname (how path-to-regexp anchors it). */
export const TRAP_PATH_RE = new RegExp(`^${TRAP_REWRITE_SOURCE}$`, 'i');

const SECRET_RE =
  /(?:^|\/)\.env(?:\.[^/]*)?$|\/\.git\/config$|^\/\.aws\/credentials$|^\/\.ssh\/id_[a-z0-9]+$|\/wp-config\.php(?:\.[a-z]+)?$/i;

export function classifyTrapPath(pathname: string): TrapKind | null {
  const path = pathname || '/';
  if (path.startsWith('/api/')) return null;
  if (!TRAP_PATH_RE.test(path)) return null;
  if (SECRET_RE.test(path)) return 'secrets';
  if (path === '/admin-backup' || path === TRAP_BAIT_DIR) return 'bait';
  return 'bomb';
}

/** Believable, worthless. HONEYPOT_ENV_FILE (canary token) replaces it when set. */
export const DEFAULT_FAKE_ENV = [
  'NODE_ENV=production',
  'APP_URL=https://taiwanrail.vercel.app',
  'DATABASE_URL=postgres://rail_admin:Rx7vQ2mLp9sTn4Kz@db-prod-01.internal:5432/rail',
  // Split so GitHub secret scanning / push protection does not read the fake as a leaked key.
  `AWS_ACCESS_KEY_ID=${'AKIA'}4RAILBK7Q2VXN3MD`,
  'AWS_SECRET_ACCESS_KEY=0bQm7Zr8kX2pV5tYc1nWs9LdF3hJ6gA4eR8uTo2i',
  'AWS_REGION=ap-northeast-1',
  'S3_BACKUP_BUCKET=taiwanrail-db-backups',
  'TDX_CLIENT_ID=rail-prod-7731c2a9',
  'TDX_CLIENT_SECRET=4c1e9a77-2b3f-4d8e-9a10-5f6b7c8d9e0f',
  'ADMIN_PASSWORD=Taiwanrail@2026!',
  '',
].join('\n');

export function fakeEnvFile(canary?: string): string {
  const text = (canary || '').trim();
  return text ? `${text.replace(/\\n/g, '\n')}\n` : DEFAULT_FAKE_ENV;
}

export function baitListingHtml(): string {
  const files = [
    ['db-prod-2026-11-29.sql.gz', '29-Nov-2026 03:12', '1.4G'],
    ['users-export.sql', '02-Nov-2026 11:47', '212M'],
    ['uploads-2026-10.tar.gz', '18-Oct-2026 09:05', '3.1G'],
    ['site-backup.sql', '01-Oct-2026 22:30', '96M'],
  ];
  const rows = files
    .map(([name, date, size]) => `<a href="${name}">${name}</a>${' '.repeat(Math.max(1, 51 - name.length))}${date}  ${size}`)
    .join('\n');
  return `<html><head><title>Index of /admin-backup/</title></head><body><h1>Index of /admin-backup/</h1><pre><a href="../">../</a>\n${rows}\n</pre><hr></body></html>\n`;
}

/** 1 MiB of zeros per gzip member. */
const BOMB_MEMBER_BYTES = 1 << 20;
export const BOMB_MEMBERS = 1024;
let bomb: Buffer | null = null;

/**
 * ~1 MB on the wire, 1 GiB inflated: the same small member repeated. Concatenated gzip
 * members are one valid gzip stream (RFC 1952), which Go, Python, Node and browsers
 * all inflate in full. Built once per instance in a few milliseconds.
 */
export function gzipBomb(): Buffer {
  if (!bomb) {
    const member = gzipSync(Buffer.alloc(BOMB_MEMBER_BYTES), { level: 9 });
    bomb = Buffer.concat(Array.from({ length: BOMB_MEMBERS }, () => member));
  }
  return bomb;
}

export interface TrapHttpRequest {
  pathname: string;
  acceptEncoding: string;
  /** Hits from the same address in the last 24 h, before this one. */
  priorHits: number;
}

export interface TrapHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer | string;
}

const BASE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
};

function notFound(): TrapHttpResponse {
  return { status: 404, headers: { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' }, body: 'Not Found\n' };
}

export function runTrapHttp(request: TrapHttpRequest, env: { canaryEnv?: string } = {}): TrapHttpResponse {
  const kind = classifyTrapPath(request.pathname);
  if (kind === 'secrets') {
    return {
      status: 200,
      headers: { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' },
      body: fakeEnvFile(env.canaryEnv),
    };
  }
  if (kind === 'bait') {
    return { status: 200, headers: { ...BASE_HEADERS, 'Content-Type': 'text/html; charset=utf-8' }, body: baitListingHtml() };
  }
  if (kind === 'bomb' && request.priorHits === 0 && /\bgzip\b/i.test(request.acceptEncoding || '')) {
    return {
      status: 200,
      headers: {
        ...BASE_HEADERS,
        'Content-Type': /\.(?:sql|gz|bak|zip)$/i.test(request.pathname) ? 'application/octet-stream' : 'text/html; charset=utf-8',
        'Content-Encoding': 'gzip',
      },
      body: gzipBomb(),
    };
  }
  return notFound();
}
