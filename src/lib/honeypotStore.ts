/**
 * Honeypot hits (ADR-0006): recorded in Neon (db/honeypot_hits.sql) so every instance
 * knows an address hit a trap, and read by /api/gate to refuse that address a ticket
 * for HONEYPOT_FLAG_MS. Best-effort like the other logs: no DATABASE_URL, a missing table
 * or a slow database falls back to this instance's memory and never blocks a rider —
 * a lookup that fails counts as "not flagged".
 *
 * The ban only covers live data (gate tickets). Timetables, pages and static data stay
 * open, because a mobile carrier's shared address can hold a scanner and many riders.
 */

import { neon } from '@neondatabase/serverless';

export const HONEYPOT_FLAG_MS = 24 * 60 * 60_000;
const NEGATIVE_CACHE_MS = 2 * 60_000;
const DB_TIMEOUT_MS = 1_500;
const MAX_KEYS = 5_000;

type Row = Record<string, unknown>;
export type HoneypotSql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Row[]>;

export interface HoneypotHit {
  ip: string;
  path: string;
  kind: string;
  userAgent: string;
  country: string;
}

function trunc(value: string, max: number): string {
  return (value || '').slice(0, max);
}

function withTimeout<T>(promise: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.catch(() => fallback),
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), DB_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

function shareable(ip: string): boolean {
  return Boolean(ip) && ip !== 'unknown';
}

export function createHoneypotStore(options: { sql: HoneypotSql | null; now?: () => number }) {
  const now = options.now ?? Date.now;
  /** Hit times per address on this instance. */
  const localHits = new Map<string, number[]>();
  /** Database answers: flagged until, or clean until. */
  const flaggedUntil = new Map<string, number>();
  const cleanUntil = new Map<string, number>();

  function remember(map: Map<string, number>, key: string, value: number): void {
    if (map.size >= MAX_KEYS && !map.has(key)) {
      const first = map.keys().next().value;
      if (first !== undefined) map.delete(first);
    }
    map.set(key, value);
  }

  function localRecent(ip: string, t: number): number[] {
    return (localHits.get(ip) ?? []).filter((at) => t - at < HONEYPOT_FLAG_MS);
  }

  return {
    /** Record a hit and return how many earlier hits the address had in the window. */
    async recordHit(hit: HoneypotHit): Promise<number> {
      const t = now();
      const ip = trunc(hit.ip, 64);
      const earlierLocal = localRecent(ip, t);
      if (shareable(ip)) {
        if (localHits.size >= MAX_KEYS && !localHits.has(ip)) {
          const first = localHits.keys().next().value;
          if (first !== undefined) localHits.delete(first);
        }
        localHits.set(ip, [...earlierLocal, t]);
        remember(flaggedUntil, ip, t + HONEYPOT_FLAG_MS);
        cleanUntil.delete(ip);
      }
      if (!options.sql) return earlierLocal.length;

      const sql = options.sql;
      const rows = await withTimeout<Row[] | null>(
        sql`
          WITH earlier AS (
            SELECT count(*)::int AS n FROM honeypot_hits
            WHERE ip = ${ip} AND created_at > now() - interval '24 hours'
          ), ins AS (
            INSERT INTO honeypot_hits (
              ip,
              path,
              kind,
              user_agent,
              country_code
            ) VALUES (
              ${ip}, ${trunc(hit.path, 300)}, ${trunc(hit.kind, 20)},
              ${trunc(hit.userAgent, 300)}, ${trunc(hit.country, 10)}
            )
          )
          SELECT n FROM earlier
        `,
        null,
      );
      const fromDb = Number(rows?.[0]?.n);
      return Number.isFinite(fromDb) ? Math.max(fromDb, earlierLocal.length) : earlierLocal.length;
    },

    /** Did this address hit a trap in the last 24 h? Fails open. */
    async isFlagged(ip: string): Promise<boolean> {
      if (!shareable(ip)) return false;
      const t = now();
      const until = flaggedUntil.get(ip);
      if (until !== undefined && t < until) return true;
      const clean = cleanUntil.get(ip);
      if (clean !== undefined && t < clean) return false;
      if (!options.sql) return false;

      const sql = options.sql;
      const rows = await withTimeout<Row[] | null>(
        sql`
          SELECT max(created_at) AS last FROM honeypot_hits
          WHERE ip = ${ip} AND created_at > now() - interval '24 hours'
        `,
        null,
      );
      if (!rows) return false;
      const last = rows[0]?.last;
      const lastMs = last ? new Date(last as string).getTime() : NaN;
      if (Number.isFinite(lastMs)) {
        remember(flaggedUntil, ip, lastMs + HONEYPOT_FLAG_MS);
        return true;
      }
      remember(cleanUntil, ip, t + NEGATIVE_CACHE_MS);
      return false;
    },
  };
}

export type HoneypotStore = ReturnType<typeof createHoneypotStore>;

let shared: HoneypotStore | null = null;

/** One store per instance, on DATABASE_URL when it is set. */
export function honeypotStoreFromEnv(env: NodeJS.ProcessEnv = process.env): HoneypotStore {
  if (!shared) {
    const url = (env.DATABASE_URL || '').trim();
    shared = createHoneypotStore({ sql: url ? (neon(url) as unknown as HoneypotSql) : null });
  }
  return shared;
}
