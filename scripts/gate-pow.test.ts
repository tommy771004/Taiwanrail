/**
 * 簽票前的工作量證明（ADR-0006）：瀏覽器的 SHA-256 與 node:crypto 一致；挑戰綁 IP、
 * 會過期、只能用一次；/api/gate 沒解題就不發票，舊版分頁會被要求重新整理。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import {
  GATE_POW_DIFFICULTY,
  GATE_POW_HEAVY_DIFFICULTY,
  GATE_POW_TTL_MS,
  issuePowChallenge,
  leadingZeroBits,
  resetGatePowForTests,
  verifyPowSolution,
} from '../src/lib/gatePow.ts';
import { leadingZeroBitsOfWords, sha256AsciiWords, solvePow } from '../src/lib/powSolver.ts';
import { runGateMintHttp } from '../src/lib/gateHttp.ts';
import { resetGateStoresForTests } from '../src/lib/gateTicketStore.ts';
import {
  ensureGateTicket,
  GATE_RELOAD_EVENT,
  isReloadRequired,
  resetGateTicketClientForTests,
} from '../src/lib/gateTicketClient.ts';

const SECRET = 'test-gate-secret-do-not-use-in-prod';
const IP = '203.0.113.7';
const NOW = 1_700_000_000_000;

test('the browser SHA-256 matches node:crypto, across block boundaries', () => {
  for (const text of ['', 'abc', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'y'.repeat(119), '1700000900000.16.abc.def:12345']) {
    const words = sha256AsciiWords(text);
    const hex = [...words].map((w) => w.toString(16).padStart(8, '0')).join('');
    assert.equal(hex, createHash('sha256').update(text).digest('hex'), JSON.stringify(text));
    assert.equal(leadingZeroBitsOfWords(words), leadingZeroBits(createHash('sha256').update(text).digest()));
  }
});

test('a solved challenge is accepted once, for the address it was issued to', async () => {
  resetGatePowForTests();
  const pow = issuePowChallenge(IP, SECRET, NOW, 8);
  const solution = `${pow.challenge}:${await solvePow(pow.challenge, pow.difficulty)}`;
  assert.deepEqual(verifyPowSolution(solution, '198.51.100.1', SECRET, NOW), { ok: false, reason: 'forged' });
  assert.deepEqual(verifyPowSolution(solution, IP, SECRET, NOW), { ok: true });
  assert.deepEqual(verifyPowSolution(solution, IP, SECRET, NOW), { ok: false, reason: 'reused' });
});

test('expired, unsolved, tampered and malformed solutions are refused', async () => {
  resetGatePowForTests();
  const pow = issuePowChallenge(IP, SECRET, NOW, 8);
  const nonce = await solvePow(pow.challenge, pow.difficulty);
  assert.equal(verifyPowSolution(`${pow.challenge}:${nonce}`, IP, SECRET, NOW + GATE_POW_TTL_MS).ok, false);
  const easier = pow.challenge.replace('.8.', '.1.');
  assert.deepEqual(verifyPowSolution(`${easier}:0`, IP, SECRET, NOW), { ok: false, reason: 'forged' });
  assert.deepEqual(verifyPowSolution('', IP, SECRET, NOW), { ok: false, reason: 'missing' });
  assert.deepEqual(verifyPowSolution('garbage', IP, SECRET, NOW), { ok: false, reason: 'malformed' });
  assert.deepEqual(verifyPowSolution(`${pow.challenge}:12a`, IP, SECRET, NOW), { ok: false, reason: 'malformed' });
  const hard = issuePowChallenge(IP, SECRET, NOW, 30);
  let weak = 0;
  while (leadingZeroBits(createHash('sha256').update(`${hard.challenge}:${weak}`).digest()) >= 30) weak += 1;
  assert.deepEqual(verifyPowSolution(`${hard.challenge}:${weak}`, IP, SECRET, NOW), { ok: false, reason: 'weak' });
});

function mint(extra: { powSolution?: string; banned?: boolean; clientKey?: string } = {}) {
  return runGateMintHttp(
    {
      method: 'POST',
      origin: 'https://taiwanrail.vercel.app',
      requestHost: 'taiwanrail.vercel.app',
      clientKey: extra.clientKey ?? IP,
      cookieHeader: '',
      authorization: '',
      newPage: true,
      powSolution: extra.powSolution,
      banned: extra.banned,
    },
    { secret: SECRET, now: NOW, requirePow: true },
  );
}

type PowBody = { pow: { challenge: string; difficulty: number; expiresAt: number }; code?: string; ticket?: string };

test('the gate hands out a challenge, then a ticket for its solution, with the next challenge', async () => {
  resetGateStoresForTests();
  resetGatePowForTests();
  const first = mint();
  assert.equal(first.status, 403);
  const body = first.body as PowBody;
  assert.equal(body.code, 'reload_required', 'bundles from before the proof of work reload');
  assert.equal(body.pow.difficulty, GATE_POW_DIFFICULTY);

  const nonce = await solvePow(body.pow.challenge, body.pow.difficulty);
  const second = mint({ powSolution: `${body.pow.challenge}:${nonce}` });
  assert.equal(second.status, 200);
  const ok = second.body as PowBody;
  assert.ok(ok.ticket);
  assert.ok(ok.pow.challenge, 'the renewal can solve before it asks');

  assert.equal(mint({ powSolution: `${body.pow.challenge}:${nonce}` }).status, 403, 'a solution is spent');
});

test('a client key minting fast gets the heavier challenge', () => {
  resetGateStoresForTests();
  let last = mint({ clientKey: 'busy' });
  for (let i = 0; i < 5; i += 1) last = mint({ clientKey: 'busy' });
  assert.equal((last.body as PowBody).pow.difficulty, GATE_POW_HEAVY_DIFFICULTY);
});

test('an address that hit a honeypot gets nothing, not even a challenge', () => {
  resetGateStoresForTests();
  const res = mint({ banned: true });
  assert.equal(res.status, 403);
  assert.deepEqual(res.body, { error: 'Forbidden' });
});

test('the browser client solves the challenge and retries without asking for a reload', async () => {
  resetGateTicketClientForTests();
  resetGateStoresForTests();
  resetGatePowForTests();
  const events: string[] = [];
  const target = new EventTarget();
  target.addEventListener(GATE_RELOAD_EVENT, (e) => events.push(e.type));
  (globalThis as { window?: unknown }).window = target;
  const sent: Array<Record<string, string>> = [];
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    sent.push(headers);
    const result = runGateMintHttp(
      {
        method: 'POST',
        origin: 'https://taiwanrail.vercel.app',
        requestHost: 'taiwanrail.vercel.app',
        clientKey: IP,
        cookieHeader: '',
        authorization: headers.Authorization || '',
        newPage: headers['X-Gate-New-Page'] === '1',
        powSolution: headers['X-Gate-Pow'],
      },
      { secret: SECRET, requirePow: true },
    );
    return new Response(JSON.stringify(result.body), { status: result.status });
  }) as typeof fetch;

  const ticket = await ensureGateTicket();
  assert.ok(ticket);
  assert.equal(sent.length, 2);
  assert.equal(sent[0]['X-Gate-Pow'], undefined);
  assert.ok(sent[1]['X-Gate-Pow']);
  assert.equal(isReloadRequired(), false);
  assert.deepEqual(events, []);
});

test('a challenge harder than a phone should solve is treated as a refusal', async () => {
  resetGateTicketClientForTests();
  (globalThis as { window?: unknown }).window = new EventTarget();
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response(
      JSON.stringify({ code: 'reload_required', pow: { challenge: 'a.40.b.c', difficulty: 40, expiresAt: Date.now() + 60_000 } }),
      { status: 403 },
    );
  }) as typeof fetch;
  assert.equal(await ensureGateTicket(), null);
  assert.equal(calls, 1);
  assert.equal(isReloadRequired(), true);
});
