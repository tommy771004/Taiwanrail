/**
 * assistantQuota.ts — AI 乘車助理的「每人每天 N 則」上限（沒有帳號時的做法）。
 *
 * 「一個人」用兩把鑰匙近似：
 *   1. 裝置：第一次發問時發一個隨機 id，放在 HMAC 簽章的 HttpOnly cookie（tr_ai_device，一年）。
 *      計數存在伺服器，不在 cookie 裡，所以改 cookie 改不了次數；簽章讓人不能冒用別人的 id
 *      把別人的額度用完。每天 ASSISTANT_DAILY_LIMIT 則（台北日曆日，0 點重算）。
 *   2. 網路位址：同一個 IP（雜湊後才存）每天 ASSISTANT_DAILY_IP_LIMIT 則。刻意比裝置寬很多，
 *      因為行動網路的共用位址（carrier NAT）背後可能有很多人；它只用來擋「清 cookie 重來」。
 *
 * 匿名上限擋得住一般使用與不小心的重複，擋不住刻意的人：換瀏覽器／無痕視窗／清 cookie
 * 會拿到新的裝置額度，換網路（切 Wi-Fi／行動網路、VPN）會拿到新的位址額度。每換一次
 * 都要重新拿入場券（要解 proof-of-work），只是讓它變麻煩，不是不可能。真的要「一人一份」
 * 只能靠登入。
 *
 * 計數存在 DATABASE_URL 的 assistant_usage 表（db/assistant_usage.sql），所有 Function
 * instance 共用。沒設 DATABASE_URL、表不存在或資料庫逾時，就退回這個 instance 的記憶體
 * 計數：仍然有上限，但不同 instance 各算各的，所以實際可能多問幾次（寬鬆失敗，不擋人）。
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { neon } from '@neondatabase/serverless';

export const ASSISTANT_DAILY_LIMIT = 10;
export const ASSISTANT_DAILY_IP_LIMIT = 60;
export const ASSISTANT_DEVICE_COOKIE = 'tr_ai_device';
const DEVICE_COOKIE_MAX_AGE_SEC = 365 * 24 * 60 * 60;
const DB_TIMEOUT_MS = 1_500;
const MAX_MEMORY_KEYS = 20_000;

type Row = Record<string, unknown>;
export type QuotaSql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Row[]>;

export interface QuotaDecision {
  allowed: boolean;
  limit: number;
  /** 這則之後，今天這個裝置還能問幾則 */
  remaining: number;
  /** 被擋時是哪一把鑰匙用完 */
  reason?: 'device' | 'address';
}

/* ───────────────────────────── 裝置 cookie ───────────────────────────── */

function sign(id: string, secret: string): string {
  return createHmac('sha256', secret).update(`ai-device:${id}`).digest('base64url').slice(0, 32);
}

function cookieValue(cookieHeader: string, name: string): string | null {
  for (const part of (cookieHeader || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim() || null;
  }
  return null;
}

/** 讀出簽章正確的裝置 id；沒有或被改過就回 null。 */
export function readDeviceId(cookieHeader: string, secret: string): string | null {
  const value = cookieValue(cookieHeader, ASSISTANT_DEVICE_COOKIE);
  if (!value || !secret) return null;
  const dot = value.lastIndexOf('.');
  if (dot <= 0) return null;
  const id = value.slice(0, dot);
  if (!/^[A-Za-z0-9_-]{16,32}$/.test(id)) return null;
  const expected = Buffer.from(sign(id, secret));
  const actual = Buffer.from(value.slice(dot + 1));
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  return id;
}

export function newDeviceId(): string {
  return randomBytes(16).toString('base64url');
}

export function buildDeviceCookie(id: string, secret: string, secure: boolean): string {
  const parts = [
    `${ASSISTANT_DEVICE_COOKIE}=${id}.${sign(id, secret)}`,
    'Path=/api/assistant',
    `Max-Age=${DEVICE_COOKIE_MAX_AGE_SEC}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

/** IP 只存雜湊（加了伺服器密鑰，不能反查）。 */
export function hashAddress(ip: string, secret: string): string | null {
  if (!ip || ip === 'unknown') return null;
  return createHash('sha256').update(`ai-ip:${secret}:${ip}`).digest('base64url').slice(0, 32);
}

/* ───────────────────────────── 計數 ───────────────────────────── */

function withTimeout<T>(promise: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.catch(() => fallback),
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), DB_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

export function createAssistantQuotaStore(options: { sql: QuotaSql | null }) {
  const memory = new Map<string, number>();
  let memoryDay = '';

  /** 記憶體版：先檢查再加一；回傳加完的數字，超過上限回 null。 */
  function memoryTake(day: string, kind: string, key: string, limit: number): number | null {
    if (day !== memoryDay) {
      memory.clear();
      memoryDay = day;
    }
    const k = `${kind}|${key}`;
    const used = memory.get(k) ?? 0;
    if (used >= limit) return null;
    if (memory.size >= MAX_MEMORY_KEYS && !memory.has(k)) {
      const first = memory.keys().next().value;
      if (first !== undefined) memory.delete(first);
    }
    memory.set(k, used + 1);
    return used + 1;
  }

  function memoryGive(day: string, kind: string, key: string): void {
    if (day !== memoryDay) return;
    const k = `${kind}|${key}`;
    const used = memory.get(k);
    if (used) memory.set(k, used - 1);
  }

  /**
   * 資料庫版：一句 SQL 做「沒超過才加一」。回傳加完的數字；超過上限回 null；
   * 資料庫不能用回 undefined（呼叫端改用記憶體）。
   */
  async function dbTake(sql: QuotaSql, day: string, kind: string, key: string, limit: number): Promise<number | null | undefined> {
    const rows = await withTimeout<Row[] | undefined>(
      sql`
        INSERT INTO assistant_usage (
          usage_day,
          kind,
          client_key,
          questions
        ) VALUES (${day}, ${kind}, ${key}, 1)
        ON CONFLICT (usage_day, kind, client_key)
        DO UPDATE SET questions = assistant_usage.questions + 1, updated_at = now()
        WHERE assistant_usage.questions < ${limit}
        RETURNING questions
      `,
      undefined,
    );
    if (rows === undefined) return undefined;
    const n = Number(rows[0]?.questions);
    return rows.length > 0 && Number.isFinite(n) ? n : null;
  }

  async function dbGive(sql: QuotaSql, day: string, kind: string, key: string): Promise<void> {
    await withTimeout(
      sql`
        UPDATE assistant_usage SET questions = questions - 1, updated_at = now()
        WHERE usage_day = ${day} AND kind = ${kind} AND client_key = ${key} AND questions > 0
      `,
      undefined,
    );
  }

  type Taken = { used: number; inDb: boolean } | null;

  async function take(day: string, kind: string, key: string, limit: number): Promise<Taken> {
    if (options.sql) {
      const fromDb = await dbTake(options.sql, day, kind, key, limit);
      if (fromDb !== undefined) return fromDb === null ? null : { used: fromDb, inDb: true };
    }
    const fromMemory = memoryTake(day, kind, key, limit);
    return fromMemory === null ? null : { used: fromMemory, inDb: false };
  }

  /** 把一則還回它被記下的地方（資料庫或記憶體）。 */
  async function give(day: string, kind: string, key: string, inDb: boolean): Promise<void> {
    if (inDb && options.sql) await dbGive(options.sql, day, kind, key);
    else memoryGive(day, kind, key);
  }

  return {
    /**
     * 用掉一則。先算裝置（裝置已用完就不動位址的計數，免得一個人一直重試把
     * 同一個共用位址的其他人也擋掉）；位址用完時把剛剛那一則裝置額度還回去。
     */
    async consume(input: { day: string; deviceKey: string; addressKey: string | null }): Promise<QuotaDecision> {
      const device = await take(input.day, 'device', input.deviceKey, ASSISTANT_DAILY_LIMIT);
      if (device === null) {
        return { allowed: false, limit: ASSISTANT_DAILY_LIMIT, remaining: 0, reason: 'device' };
      }
      if (input.addressKey) {
        const byAddress = await take(input.day, 'address', input.addressKey, ASSISTANT_DAILY_IP_LIMIT);
        if (byAddress === null) {
          await give(input.day, 'device', input.deviceKey, device.inDb);
          return { allowed: false, limit: ASSISTANT_DAILY_LIMIT, remaining: Math.max(0, ASSISTANT_DAILY_LIMIT - device.used + 1), reason: 'address' };
        }
      }
      return { allowed: true, limit: ASSISTANT_DAILY_LIMIT, remaining: Math.max(0, ASSISTANT_DAILY_LIMIT - device.used) };
    },
  };
}

export type AssistantQuotaStore = ReturnType<typeof createAssistantQuotaStore>;

let shared: AssistantQuotaStore | null = null;

/** 每個 instance 一個；有 DATABASE_URL 就用它。 */
export function assistantQuotaStoreFromEnv(env: NodeJS.ProcessEnv = process.env): AssistantQuotaStore {
  if (!shared) {
    const url = (env.DATABASE_URL || '').trim();
    shared = createAssistantQuotaStore({ sql: url ? (neon(url) as unknown as QuotaSql) : null });
  }
  return shared;
}
