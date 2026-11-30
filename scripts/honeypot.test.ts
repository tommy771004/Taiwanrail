/**
 * 蜜罐（ADR-0006）：只有掃描器會打的路徑才會進陷阱，真實頁面與資料一條都不能誤判；
 * 炸彈每個 IP 24 小時只送一次；命中後 /api/gate 不再發票，資料庫壞掉時一律放行。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createGunzip } from 'node:zlib';
import { Readable } from 'node:stream';
import {
  BOMB_MEMBERS,
  DEFAULT_FAKE_ENV,
  TRAP_PATH_RE,
  TRAP_REWRITE_SOURCE,
  classifyTrapPath,
  gzipBomb,
  runTrapHttp,
} from '../src/lib/honeypot.ts';
import { HONEYPOT_FLAG_MS, createHoneypotStore, type HoneypotSql } from '../src/lib/honeypotStore.ts';

const SCANNER_PATHS: Array<[string, string]> = [
  ['/.env', 'secrets'],
  ['/.env.production', 'secrets'],
  ['/app/.env', 'secrets'],
  ['/backend/.env.local', 'secrets'],
  ['/.git/config', 'secrets'],
  ['/.aws/credentials', 'secrets'],
  ['/wp-config.php', 'secrets'],
  ['/wp-config.php.bak', 'secrets'],
  ['/admin-backup/', 'bait'],
  ['/admin-backup', 'bait'],
  ['/admin-backup/db-prod-2026-11-29.sql.gz', 'bomb'],
  ['/wp-login.php', 'bomb'],
  ['/wp-admin/setup-config.php', 'bomb'],
  ['/xmlrpc.php', 'bomb'],
  ['/phpmyadmin/index.php', 'bomb'],
  ['/phpmyadmin/', 'bomb'],
  ['/vendor/phpunit/phpunit/src/Util/PHP/eval-stdin.php', 'bomb'],
  ['/.git/HEAD', 'bomb'],
  ['/backup.sql', 'bomb'],
  ['/cgi-bin/luci', 'bomb'],
  ['/actuator/env', 'bomb'],
  ['/server-status', 'bomb'],
];

const REAL_PATHS = [
  '/',
  '/en/',
  '/tra/',
  '/thsr/',
  '/metro/',
  '/bus/',
  '/youbike/',
  '/journey/',
  '/about/',
  '/routes/hsr/taipei-to-zuoying/',
  '/routes/train/taipei-to-kaohsiung/',
  '/data/tra-timetable.json',
  '/data/tra-daily/2026-12-01.json',
  '/data/metro_TRTC/stations.json',
  '/data/bus/Taipei.json',
  '/robots.txt',
  '/sitemap.xml',
  '/llms.txt',
  '/manifest.webmanifest',
  '/.well-known/ai-catalog.json',
  '/api/tdx/v2/Rail/TRA/LiveBoard',
  '/api/gate',
  '/environment/',
  '/administrator-tools/',
];

test('scanner paths are trapped with the right kind', () => {
  for (const [path, kind] of SCANNER_PATHS) {
    assert.equal(classifyTrapPath(path), kind, path);
  }
});

test('no page, dataset or API path the app uses is trapped', () => {
  for (const path of REAL_PATHS) {
    assert.equal(classifyTrapPath(path), null, path);
  }
});

test('nothing under public/ is trapped (Vercel serves files first, but keep them apart)', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { stdout } = await promisify(execFile)('git', ['ls-files', 'public'], { maxBuffer: 64 << 20 });
  const trapped = stdout
    .split('\n')
    .filter(Boolean)
    .map((f) => f.replace(/^public/, ''))
    .filter((p) => TRAP_PATH_RE.test(p));
  assert.deepEqual(trapped, []);
});

test('vercel.json routes the trap paths to /api/trap before the SPA catch-all', async () => {
  const config = JSON.parse(await readFile('vercel.json', 'utf8')) as {
    rewrites: Array<{ source: string; destination: string }>;
  };
  const trapIndex = config.rewrites.findIndex((r) => r.destination === '/api/trap');
  const spaIndex = config.rewrites.findIndex((r) => r.destination === '/index.html');
  assert.ok(trapIndex >= 0, 'no rewrite to /api/trap');
  assert.ok(trapIndex < spaIndex, 'the SPA catch-all would answer first');
  assert.equal(config.rewrites[trapIndex].source, TRAP_REWRITE_SOURCE);
});

test('robots.txt baits every crawler group, and the hidden link points at it', async () => {
  const robots = await readFile('public/robots.txt', 'utf8');
  const groups = robots.split(/\n(?=User-agent:)/).filter((g) => /User-agent:/.test(g));
  assert.ok(groups.length >= 2);
  for (const group of robots.split(/\n\s*\n(?=(?:#[^\n]*\n)*User-agent:)/)) {
    if (/Disallow:\s*\/api\//.test(group)) assert.match(group, /Disallow:\s*\/admin-backup\//);
  }
  const index = await readFile('index.html', 'utf8');
  assert.match(index, /<a href="\/admin-backup\/" rel="nofollow" hidden aria-hidden="true" tabindex="-1">/);
  const server = await readFile('server.ts', 'utf8');
  assert.match(server, /Disallow: \/admin-backup\//, 'server.ts serves its own robots.txt in production');
});

test('secrets answer the fake env, or the canary when one is configured', () => {
  const plain = runTrapHttp({ pathname: '/.env', acceptEncoding: 'gzip', priorHits: 3 });
  assert.equal(plain.status, 200);
  assert.equal(plain.body, DEFAULT_FAKE_ENV);
  assert.equal(plain.headers['Cache-Control'], 'no-store');

  const canary = runTrapHttp(
    { pathname: '/.env', acceptEncoding: '', priorHits: 0 },
    { canaryEnv: 'AWS_ACCESS_KEY_ID=AKIACANARY\\nAWS_SECRET_ACCESS_KEY=xyz' },
  );
  assert.equal(canary.body, 'AWS_ACCESS_KEY_ID=AKIACANARY\nAWS_SECRET_ACCESS_KEY=xyz\n');
});

test('the bait listing only links to bomb paths', () => {
  const res = runTrapHttp({ pathname: '/admin-backup/', acceptEncoding: '', priorHits: 0 });
  assert.equal(res.status, 200);
  const links = [...String(res.body).matchAll(/href="([^"]+)"/g)].map((m) => m[1]).filter((h) => h !== '../');
  assert.ok(links.length >= 3);
  for (const href of links) assert.equal(classifyTrapPath(`/admin-backup/${href}`), 'bomb', href);
});

test('the bomb goes out once per address, only to a client that accepts gzip', () => {
  const first = runTrapHttp({ pathname: '/wp-login.php', acceptEncoding: 'gzip, deflate, br', priorHits: 0 });
  assert.equal(first.status, 200);
  assert.equal(first.headers['Content-Encoding'], 'gzip');
  assert.ok(Buffer.isBuffer(first.body));

  const again = runTrapHttp({ pathname: '/xmlrpc.php', acceptEncoding: 'gzip', priorHits: 1 });
  assert.equal(again.status, 404);
  assert.equal(again.headers['Content-Encoding'], undefined);

  const noGzip = runTrapHttp({ pathname: '/wp-login.php', acceptEncoding: 'identity', priorHits: 0 });
  assert.equal(noGzip.status, 404);
});

test('the bomb is about 1 MB and inflates to 1 GiB as one gzip stream', async () => {
  const bomb = gzipBomb();
  assert.ok(bomb.length < 1.2 * 1024 * 1024, `${bomb.length} bytes on the wire`);
  let inflated = 0;
  await new Promise<void>((resolve, reject) => {
    Readable.from([bomb])
      .pipe(createGunzip())
      .on('data', (chunk: Buffer) => { inflated += chunk.length; })
      .on('end', resolve)
      .on('error', reject);
  });
  assert.equal(inflated, BOMB_MEMBERS * (1 << 20));
});

function fakeSql(handler: (text: string, values: unknown[]) => Promise<Record<string, unknown>[]>) {
  const calls: string[] = [];
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?');
    calls.push(text);
    return handler(text, values);
  }) as HoneypotSql;
  return { sql, calls };
}

test('a hit flags the address on this instance at once, and for 24 h', async () => {
  let now = 1_700_000_000_000;
  const store = createHoneypotStore({ sql: null, now: () => now });
  assert.equal(await store.isFlagged('203.0.113.9'), false);
  assert.equal(await store.recordHit({ ip: '203.0.113.9', path: '/.env', kind: 'secrets', userAgent: 'x', country: 'US' }), 0);
  assert.equal(await store.recordHit({ ip: '203.0.113.9', path: '/a.php', kind: 'bomb', userAgent: 'x', country: 'US' }), 1);
  assert.equal(await store.isFlagged('203.0.113.9'), true);
  assert.equal(await store.isFlagged('198.51.100.1'), false);
  now += HONEYPOT_FLAG_MS + 1;
  assert.equal(await store.isFlagged('203.0.113.9'), false);
});

test('an unknown address is never flagged (it is everyone without a header)', async () => {
  const store = createHoneypotStore({ sql: null });
  await store.recordHit({ ip: 'unknown', path: '/.env', kind: 'secrets', userAgent: '', country: '' });
  assert.equal(await store.isFlagged('unknown'), false);
});

test('another instance learns about the hit from the database', async () => {
  const { sql } = fakeSql(async (text) =>
    /max\(created_at\)/.test(text) ? [{ last: new Date().toISOString() }] : [{ n: 0 }],
  );
  const store = createHoneypotStore({ sql });
  assert.equal(await store.isFlagged('203.0.113.9'), true);
});

test('a clean answer is cached briefly, so a burst of mints is one query', async () => {
  const { sql, calls } = fakeSql(async () => [{ last: null }]);
  const store = createHoneypotStore({ sql });
  for (let i = 0; i < 5; i += 1) assert.equal(await store.isFlagged('198.51.100.1'), false);
  assert.equal(calls.length, 1);
});

test('a failing database lets riders through and still counts hits locally', async () => {
  const { sql } = fakeSql(async () => { throw new Error('relation "honeypot_hits" does not exist'); });
  const store = createHoneypotStore({ sql });
  assert.equal(await store.isFlagged('198.51.100.1'), false);
  assert.equal(await store.recordHit({ ip: '203.0.113.9', path: '/.env', kind: 'secrets', userAgent: '', country: '' }), 0);
  assert.equal(await store.recordHit({ ip: '203.0.113.9', path: '/.env', kind: 'secrets', userAgent: '', country: '' }), 1);
});

test('earlier hits on other instances suppress a second bomb', async () => {
  const { sql } = fakeSql(async () => [{ n: 4 }]);
  const store = createHoneypotStore({ sql });
  assert.equal(await store.recordHit({ ip: '203.0.113.9', path: '/a.php', kind: 'bomb', userAgent: '', country: '' }), 4);
});
