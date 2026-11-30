/**
 * Gate proof of work (ADR-0006): server side.
 *
 * /api/gate only mints a ticket for a request that carries a solved challenge
 * (`X-Gate-Pow: <challenge>:<nonce>`). A challenge is stateless and HMAC-signed:
 * expiry, difficulty, a random part and a hash of the client key, so it cannot be
 * moved to another IP or reused after it expires. A solution is accepted once per
 * instance (best-effort, like every other gate store).
 *
 * The cost is small for a phone (~65k SHA-256 at 16 bits, a fraction of a second)
 * and grows to ~1M (20 bits) for a client key that is minting quickly. It does not
 * stop a determined native script; it stops replaying the mint request, which is
 * what the cheap abuse does, and makes mass minting pay CPU.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const GATE_POW_DIFFICULTY = 16;
export const GATE_POW_HEAVY_DIFFICULTY = 20;
/** Long enough to cover the silent renewal ~8 minutes after the mint that handed it out. */
export const GATE_POW_TTL_MS = 15 * 60_000;
const MAX_NONCE_LENGTH = 16;
const USED_MAX_KEYS = 20_000;

export interface GatePowChallenge {
  challenge: string;
  difficulty: number;
  expiresAt: number;
}

const used = new Map<string, number>();

function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function clientHash(clientKey: string, secret: string): string {
  return b64url(createHmac('sha256', secret).update(`pow-client:${clientKey}`).digest()).slice(0, 16);
}

function signature(body: string, clientKey: string, secret: string): string {
  return b64url(
    createHmac('sha256', secret).update(`pow:${body}:${clientHash(clientKey, secret)}`).digest(),
  );
}

export function issuePowChallenge(
  clientKey: string,
  secret: string,
  now: number,
  difficulty: number = GATE_POW_DIFFICULTY,
): GatePowChallenge {
  const expiresAt = now + GATE_POW_TTL_MS;
  const body = `${expiresAt}.${difficulty}.${b64url(randomBytes(9))}`;
  return { challenge: `${body}.${signature(body, clientKey, secret)}`, difficulty, expiresAt };
}

export function leadingZeroBits(buf: Buffer): number {
  let bits = 0;
  for (const byte of buf) {
    if (byte === 0) {
      bits += 8;
      continue;
    }
    return bits + Math.clz32(byte) - 24;
  }
  return bits;
}

export type PowVerdict = { ok: true } | { ok: false; reason: 'missing' | 'malformed' | 'forged' | 'expired' | 'weak' | 'reused' };

function prune(now: number): void {
  if (used.size < USED_MAX_KEYS) return;
  for (const [key, exp] of used) {
    if (exp <= now) used.delete(key);
  }
  while (used.size >= USED_MAX_KEYS) {
    const first = used.keys().next().value;
    if (first === undefined) break;
    used.delete(first);
  }
}

/** Check an `X-Gate-Pow` value and spend it. */
export function verifyPowSolution(
  header: string,
  clientKey: string,
  secret: string,
  now: number,
): PowVerdict {
  const value = (header || '').trim();
  if (!value) return { ok: false, reason: 'missing' };
  const colon = value.lastIndexOf(':');
  if (colon < 0) return { ok: false, reason: 'malformed' };
  const challenge = value.slice(0, colon);
  const nonce = value.slice(colon + 1);
  if (!/^\d+$/.test(nonce) || nonce.length > MAX_NONCE_LENGTH) return { ok: false, reason: 'malformed' };

  const parts = challenge.split('.');
  if (parts.length !== 4) return { ok: false, reason: 'malformed' };
  const [expRaw, diffRaw, rand, sig] = parts;
  const body = `${expRaw}.${diffRaw}.${rand}`;
  const expected = Buffer.from(signature(body, clientKey, secret));
  const actual = Buffer.from(sig);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return { ok: false, reason: 'forged' };
  }
  const expiresAt = Number(expRaw);
  const difficulty = Number(diffRaw);
  if (!Number.isFinite(expiresAt) || now >= expiresAt) return { ok: false, reason: 'expired' };
  if (!Number.isInteger(difficulty) || difficulty < 1) return { ok: false, reason: 'malformed' };

  const digest = createHash('sha256').update(`${challenge}:${nonce}`).digest();
  if (leadingZeroBits(digest) < difficulty) return { ok: false, reason: 'weak' };

  if (used.has(challenge)) return { ok: false, reason: 'reused' };
  prune(now);
  used.set(challenge, expiresAt);
  return { ok: true };
}

export function resetGatePowForTests(): void {
  used.clear();
}
