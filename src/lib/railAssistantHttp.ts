/**
 * railAssistantHttp.ts — POST /api/assistant 的處理流程（runtime-neutral）。
 * api/assistant.ts（Vercel）與 server.ts（本機 Express）共用，兩邊只負責轉接 req/res。
 *
 * 順序：Gate ticket（與 geocode／YouBike 同一套 liveGatewayGuard）→ 每個來源每分鐘
 * 次數上限 → 驗證輸入 → 規則直接回答 → 模型（OPENROUTER_API_KEY，免費模型）→ 檢查回答。
 * 不記錄對話內容；log 只寫結果類型。
 */
import { denyUnlessLiveGatewayAllowed } from './liveGatewayGuard.js';
import { fetchOpenRouterWithFallback, type OpenRouterMessage } from './openrouterClient.js';
import { buildDeviceCookie, hashAddress, newDeviceId, readDeviceId, type AssistantQuotaStore } from './assistantQuota.js';
import {
  MAX_MESSAGE_CHARS,
  answerLocally,
  assistantCopy,
  buildSystemPrompt,
  interpretModelReply,
  sanitizeAssistantContext,
  sanitizeHistory,
  taipeiNow,
  type AssistantReply,
} from './railAssistant.js';
import { looksLikeJailbreak } from './assistantTopic.js';

/** 每個來源（IP）每分鐘最多幾則；免費模型的帳號額度是整站共用的。 */
export const ASSISTANT_RATE_LIMIT = 8;
export const ASSISTANT_RATE_WINDOW_MS = 60_000;
/** 模型總共最多等這麼久（Vercel Function 也不能一直掛著）。 */
export const ASSISTANT_MODEL_BUDGET_MS = 15_000;

const hits = new Map<string, number[]>();

/** 滑動視窗計數；回傳 false 代表超過上限。 */
export function tryConsumeAssistantSlot(key: string, now = Date.now()): boolean {
  const recent = (hits.get(key) ?? []).filter((at) => now - at < ASSISTANT_RATE_WINDOW_MS);
  if (recent.length >= ASSISTANT_RATE_LIMIT) {
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  hits.set(key, recent);
  // 實例記憶體有限：太多來源時丟掉最舊的
  if (hits.size > 5000) hits.delete(hits.keys().next().value as string);
  return true;
}

export function resetAssistantRateLimitForTests(): void {
  hits.clear();
}

export interface AssistantHttpRequest {
  method: string;
  origin: string;
  requestHost: string;
  authorization: string;
  cookieHeader: string;
  ticketHeader: string;
  clientKey: string;
  body: unknown;
}

export interface AssistantHttpOptions {
  gateSecret: string;
  apiKey?: string;
  now?: Date;
  /** 測試用：取代真正的模型呼叫 */
  callModel?: (messages: OpenRouterMessage[]) => Promise<string>;
  /** 每人每天的提問上限（assistantQuota.ts）；不給就不限每日次數（只有測試這樣用） */
  quota?: AssistantQuotaStore;
}

export interface AssistantHttpResponse {
  status: number;
  body: unknown;
  headers: Record<string, string>;
}

function cors(origin: string): Record<string, string> {
  if (!origin) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Gate-Ticket',
  };
}

export async function runRailAssistantHttp(
  req: AssistantHttpRequest,
  options: AssistantHttpOptions,
): Promise<AssistantHttpResponse> {
  const baseHeaders = { 'Cache-Control': 'no-store', ...cors(req.origin) };
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') return { status: 204, body: null, headers: baseHeaders };
  if (method !== 'POST') return { status: 405, body: { error: 'Method Not Allowed' }, headers: { ...baseHeaders, Allow: 'POST, OPTIONS' } };

  const deny = denyUnlessLiveGatewayAllowed({
    method,
    origin: req.origin,
    requestHost: req.requestHost,
    authorization: req.authorization,
    cookieHeader: req.cookieHeader,
    ticketHeader: req.ticketHeader,
    clientKey: req.clientKey,
    secret: options.gateSecret,
    now: options.now?.getTime(),
  });
  if (deny) return { status: deny.status, body: deny.body, headers: { ...baseHeaders, ...deny.headers } };

  if (!tryConsumeAssistantSlot(req.clientKey || 'unknown', options.now?.getTime())) {
    return {
      status: 429,
      body: { error: 'Too Many Requests' },
      headers: { ...baseHeaders, 'Retry-After': String(ASSISTANT_RATE_WINDOW_MS / 1000) },
    };
  }

  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const now = options.now ?? new Date();
  const ctx = sanitizeAssistantContext(body.context, now);
  const copy = assistantCopy(ctx.lang, ctx.transport);
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message) return { status: 400, body: { error: 'message is required' }, headers: baseHeaders };
  if (message.length > MAX_MESSAGE_CHARS) {
    const reply: AssistantReply = { text: copy.tooLong, scope: 'rail', trains: [], source: 'local' };
    return { status: 200, body: { reply }, headers: baseHeaders };
  }
  const history = sanitizeHistory(body.history);

  // 每人每天的上限：每則有效的提問都算一次（規則直接回答的也算）。
  let quotaBody: { limit: number; remaining: number } | undefined;
  const headers: Record<string, string> = { ...baseHeaders };
  if (options.quota) {
    let deviceId = readDeviceId(req.cookieHeader, options.gateSecret);
    if (!deviceId) {
      deviceId = newDeviceId();
      const secure = req.origin.startsWith('https://') || !/^(localhost|127\.0\.0\.1)(:|$)/.test(req.requestHost);
      headers['Set-Cookie'] = buildDeviceCookie(deviceId, options.gateSecret, secure);
    }
    const decision = await options.quota.consume({
      day: taipeiNow(now).date,
      deviceKey: deviceId,
      addressKey: hashAddress(req.clientKey, options.gateSecret),
    });
    quotaBody = { limit: decision.limit, remaining: decision.remaining };
    if (!decision.allowed) {
      const text = decision.reason === 'address' ? copy.addressLimit : copy.dailyLimit;
      const reply: AssistantReply = { text, scope: 'rail', trains: [], source: 'local' };
      console.info(JSON.stringify({ event: 'assistant.daily_limit', reason: decision.reason }));
      return { status: 429, body: { error: 'daily_limit', reply, quota: quotaBody }, headers };
    }
  }

  // 明顯要模型拋開規則的提問（含使用者送來的對話紀錄）不送模型，直接婉拒。
  if (looksLikeJailbreak(message) || history.some((turn) => looksLikeJailbreak(turn.content))) {
    const reply: AssistantReply = { text: copy.outside, scope: 'outside', trains: [], source: 'local' };
    console.info(JSON.stringify({ event: 'assistant.reply', source: 'local', scope: 'outside', reason: 'jailbreak' }));
    return { status: 200, body: { reply, quota: quotaBody }, headers };
  }

  const local = answerLocally(message, ctx, now);
  if (local) {
    console.info(JSON.stringify({ event: 'assistant.reply', source: 'local' }));
    return { status: 200, body: { reply: local, quota: quotaBody }, headers };
  }

  const call = options.callModel ?? (options.apiKey
    ? (messages: OpenRouterMessage[]) => fetchOpenRouterWithFallback(options.apiKey!, messages, { totalBudgetMs: ASSISTANT_MODEL_BUDGET_MS })
    : undefined);
  if (!call) {
    const reply: AssistantReply = { text: copy.unavailable, scope: 'rail', trains: [], source: 'fallback' };
    return { status: 200, body: { reply, quota: quotaBody }, headers };
  }

  const messages: OpenRouterMessage[] = [
    { role: 'system', content: buildSystemPrompt(ctx, now) },
    ...history.map((turn) => ({ role: turn.role, content: turn.content })),
    { role: 'user', content: message },
  ];
  const userText = [...history.filter((t) => t.role === 'user').map((t) => t.content), message].join('\n');

  try {
    const raw = await call(messages);
    const reply = interpretModelReply(raw, ctx, now, userText);
    console.info(JSON.stringify({ event: 'assistant.reply', source: reply.source, scope: reply.scope }));
    return { status: 200, body: { reply, quota: quotaBody }, headers };
  } catch (error: any) {
    const busy = error?.message === 'ALL_MODELS_RATE_LIMITED' || error?.message === 'AI_TIME_BUDGET_EXCEEDED';
    console.warn(`[assistant] model failed: ${busy ? error.message : 'error'}`);
    const reply: AssistantReply = { text: copy.failed, scope: 'rail', trains: [], source: 'fallback' };
    return { status: 200, body: { reply, busy, quota: quotaBody }, headers };
  }
}
