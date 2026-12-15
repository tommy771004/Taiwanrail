/**
 * openrouterClient.ts — OpenRouter 免費模型呼叫（只在伺服器端用：api/assistant.ts、server.ts）。
 *
 * 從 RoamJellyWeb 的 src/server/services/openrouterHelper.ts 移植，行為相同：
 * 依序試免費模型，慢的模型 12 秒後並行啟動下一個（最多 2 個），先回答的勝出，
 * 失敗的模型冷卻一段時間不再浪費時間。金鑰只從 OPENROUTER_API_KEY 讀，絕不加 VITE_ 前綴。
 * 免費模型清單兩個專案各一份；RoamJellyWeb 更新清單時這裡也要跟著更新。
 * 不加付費備援：這個專案沒有 ALLOW_PAID_FALLBACK。
 */
// Free-tier models sourced from https://openrouter.ai/api/v1/models
// (pricing.prompt === "0", text output). Last synced 2026-11-10.
//
// Order is the starting preference only: at runtime the model that last
// answered moves to the front, and models that fail are skipped for a while
// (see `modelHealth`), so a dead or overloaded model stops costing time.
//
// EXCLUDED MODELS:
// - 'openrouter/free': Meta-router which can fail or return unexpected, unparsable formats.
// - 'google/lyria-3-*': Paid (402 Insufficient credits) audio models.
// - 'cohere/north-mini-code:free': Coding-specialised.
// - 'parallel/decisions-fast:free', 'heygen/heygen-voice-1-turbo:free': Not in the
//   OpenRouter catalog as of 2026-11-10 (heygen is a voice model anyway).
// - 'thinkingmachines/inkling-2-small:free': 403 "only available on agentic
//   harnesses" — never answers a plain API call.
// - Removed 2026-11-10 because OpenRouter no longer lists them (every call was a 404):
//   qwen3-coder, deepseek-v4-flash, qwen3-next-80b, llama-3.3-70b, llama-3.2-3b,
//   hermes-3-405b, minimax-m2.5, gpt-oss-120b/20b, glm-4.5-air, lfm-2.5-1.2b ×2,
//   dolphin-mistral-24b, baidu/cobuddy, nemotron embed/super/nano ×3.
export const FREE_MODELS = [
  'google/gemma-4-26b-a4b-it:free',      // MoE, 4B active — fast, proven in production
  'meta/muse-ember-1.1:free',
  'xingchen-agi/xing4.0-29b-a4b:free',   // MoE, 4B active
  'google/gemma-4-31b-it:free',
  'recursive/flint-v1.0:free',
  'liquid/lfm-3-1.7b:free',              // smallest; last resort for long JSON
  // Backups — used when the models above are failing or cooling down.
  'nvidia/nemotron-3.5-lightning:free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
  'dots-studio/dots-3-note-preview:free',
  'recursive/flint-v1.1:free',
  'scaledown/toolcall:free',
  'perplexity/pplx-decider-v1.3:free',
  'perplexity/pplx-decider-flash-v1.3:free',
  'antdigital/lingdt-decision-fast-1.0:free',
  'baidu/ernie-5.5-flash-preview:free'
];

const FALLBACK_MODELS = FREE_MODELS;

/** A single model gets this long before it counts as failed. */
const ATTEMPT_TIMEOUT_MS = 45_000;
/**
 * If the current model has not answered after this long, the next one starts
 * alongside it and whichever answers first wins. Free models are often queued,
 * so waiting on one slow model was the main source of long AI waits.
 */
const HEDGE_AFTER_MS = 12_000;
/** At most this many models run at once (free-tier rate limits are per account). */
const MAX_PARALLEL = 2;

/** How long a model is skipped after each kind of failure. */
const COOLDOWN_MS = {
  notFound: 6 * 60 * 60_000, // model removed or renamed
  rateLimited: 60_000,
  forbidden: 10 * 60_000, // moderation / account or region block / key limit
  empty: 2 * 60_000, // answered with no content
  failed: 2 * 60_000, // error or timeout
} as const;

type FailureKind = keyof typeof COOLDOWN_MS;

const modelHealth = new Map<string, { until: number; kind: FailureKind }>();
let preferredModel: string | null = null;

class ModelAttemptError extends Error {
  constructor(readonly kind: FailureKind | 'auth', message: string) {
    super(message);
  }
}

/** Models to try, in order: last success first, then healthy models, then cooling-down ones. */
function orderModels(now = Date.now()): string[] {
  const healthy = FALLBACK_MODELS.filter((m) => (modelHealth.get(m)?.until ?? 0) <= now);
  const cooling = FALLBACK_MODELS.filter((m) => !healthy.includes(m))
    // Retry the soonest-recovering first; models that were not found go last.
    .sort((a, b) => {
      const ha = modelHealth.get(a)!;
      const hb = modelHealth.get(b)!;
      if ((ha.kind === 'notFound') !== (hb.kind === 'notFound')) return ha.kind === 'notFound' ? 1 : -1;
      return ha.until - hb.until;
    });
  // Cooling-down models are only used when nothing healthy is left, so a
  // single bad minute does not leave the app with no AI at all.
  const ordered = healthy.length > 0 ? healthy : cooling;
  if (preferredModel && ordered.includes(preferredModel)) {
    return [preferredModel, ...ordered.filter((m) => m !== preferredModel)];
  }
  return ordered;
}

/** Models that rejected `effort: 'none'` (reasoning they cannot turn off); they get `low` instead. */
const reasoningRequired = new Set<string>();

export type OpenRouterMessage = { role: 'system' | 'user' | 'assistant'; content: string };

async function postCompletion(model: string, apiKey: string, messages: OpenRouterMessage[], signal: AbortSignal, effort: 'none' | 'low'): Promise<Response> {
  return fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
      'HTTP-Referer': 'https://taiwanrail.vercel.app',
      'X-Title': 'Taiwanrail',
    },
    body: JSON.stringify({
      model,
      messages,
      // Reasoning tokens count against max_tokens. With `effort: 'low'` the
      // free models still reasoned until all 4000 tokens were gone and
      // returned empty content (finish_reason=length), so reasoning is turned
      // off; the headroom is for models that reason regardless.
      max_tokens: 8000,
      reasoning: { effort, exclude: true },
    }),
  });
}

async function callModel(model: string, apiKey: string, messages: OpenRouterMessage[], signal: AbortSignal): Promise<string> {
  let response: Response;
  try {
    const effort = reasoningRequired.has(model) ? 'low' : 'none';
    response = await postCompletion(model, apiKey, messages, signal, effort);
    if (response.status === 400 && effort === 'none') {
      const errText = await response.text().catch(() => '');
      if (/reason|think/i.test(errText)) {
        // This model cannot run without reasoning; remember and retry once.
        reasoningRequired.add(model);
        response = await postCompletion(model, apiKey, messages, signal, 'low');
      } else {
        throw new ModelAttemptError('failed', `OpenRouter API Error (${model}): 400 ${errText.slice(0, 300)}`);
      }
    }
  } catch (err: any) {
    if (err instanceof ModelAttemptError) throw err;
    if (signal.aborted) throw new ModelAttemptError('failed', `${model} timed out or was cancelled`);
    throw new ModelAttemptError('failed', `${model} network error: ${err?.message ?? err}`);
  }

  // 401 = the key itself is invalid or disabled — no point retrying any model.
  if (response.status === 401) {
    const errText = await response.text().catch(() => '');
    throw new ModelAttemptError('auth', `API key invalid (401): ${errText.slice(0, 300)}. Stopping retries.`);
  }
  // 403 can be model-specific (input flagged by a model's moderation, model
  // blocked for this account/region) or key-wide (key credit limit reached).
  // Log OpenRouter's reason and move on; if the key is the problem every model
  // returns 403 quickly and the run still ends in an error.
  if (response.status === 403) {
    const errText = await response.text().catch(() => '');
    throw new ModelAttemptError('forbidden', `403 forbidden on ${model}: ${errText.slice(0, 300)}`);
  }
  if (response.status === 429) throw new ModelAttemptError('rateLimited', `429 rate limited on ${model}`);
  if (response.status === 404) throw new ModelAttemptError('notFound', `Model ${model} not found (404)`);
  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new ModelAttemptError('failed', `OpenRouter API Error (${model}): ${response.status} ${errText.slice(0, 300)}`);
  }

  const data = await response.json().catch(() => null);
  const choice = data?.choices?.[0];
  const text = choice?.message?.content;
  if (typeof text === 'string' && text.trim()) return text;
  // finish_reason 'length' with no content usually means hidden reasoning used
  // up max_tokens; the usage numbers show how the tokens were spent.
  const usage = data?.usage;
  const detail = [
    `finish_reason=${choice?.finish_reason ?? choice?.native_finish_reason ?? 'unknown'}`,
    usage ? `completion_tokens=${usage.completion_tokens ?? '?'}` : '',
    usage?.completion_tokens_details?.reasoning_tokens != null ? `reasoning_tokens=${usage.completion_tokens_details.reasoning_tokens}` : '',
    data?.error ? `error=${JSON.stringify(data.error).slice(0, 200)}` : '',
  ].filter(Boolean).join(', ');
  throw new ModelAttemptError('empty', `Model ${model} returned empty content (${detail})`);
}

/**
 * Sends `prompt` to the free OpenRouter models and returns the first answer.
 *
 * Tries models in order; a model that is slow to answer gets a second model
 * started alongside it (at most MAX_PARALLEL at once), and the first answer
 * wins while the rest are cancelled. Throws 'ALL_MODELS_RATE_LIMITED' when the
 * models were all rate limited or missing, and stops at once on a bad API key.
 */
export async function fetchOpenRouterWithFallback(
  apiKey: string,
  prompt: string | OpenRouterMessage[],
  timing: {
    hedgeAfterMs?: number;
    attemptTimeoutMs?: number;
    /** Give up on all models after this long (rejects with 'AI_TIME_BUDGET_EXCEEDED'). */
    totalBudgetMs?: number;
  } = {},
): Promise<string> {
  const messages: OpenRouterMessage[] = typeof prompt === 'string' ? [{ role: 'user', content: prompt }] : prompt;
  const hedgeAfterMs = timing.hedgeAfterMs ?? HEDGE_AFTER_MS;
  const attemptTimeoutMs = Math.min(timing.attemptTimeoutMs ?? ATTEMPT_TIMEOUT_MS, timing.totalBudgetMs ?? Infinity);
  const models = orderModels();
  const controllers = new Set<AbortController>();
  let nextIndex = 0;
  let running = 0;
  let settled = false;
  let rateLimitedCount = 0;
  let notFoundCount = 0;
  let forbiddenCount = 0;
  const failuresByKind: Partial<Record<FailureKind, number>> = {};
  let lastError: Error | null = null;

  return new Promise<string>((resolve, reject) => {
    let budgetTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (settle: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(budgetTimer);
      for (const c of controllers) c.abort();
      settle();
    };

    const finalError = () => {
      const summary = Object.entries(failuresByKind).map(([kind, n]) => `${n} ${kind}`).join(', ');
      console.warn(`[openrouter] All ${models.length} models failed: ${summary}`);
      const unavailable = rateLimitedCount + notFoundCount;
      if (forbiddenCount === models.length) {
        return new Error(`OpenRouter returned 403 for every model — check the API key's status and credit limit. Last: ${lastError?.message ?? ''}`);
      }
      if (unavailable === models.length || rateLimitedCount > 0) return new Error('ALL_MODELS_RATE_LIMITED');
      return lastError || new Error('All fallback models failed.');
    };

    const launchNext = () => {
      if (settled || running >= MAX_PARALLEL) return;
      if (nextIndex >= models.length) {
        if (running === 0) finish(() => reject(finalError()));
        return;
      }

      const model = models[nextIndex++];
      const controller = new AbortController();
      controllers.add(controller);
      running++;
      const timeout = setTimeout(() => controller.abort(), attemptTimeoutMs);
      const hedge = setTimeout(() => {
        console.warn(`[openrouter] ${model} still working after ${hedgeAfterMs / 1000}s; starting the next model alongside it.`);
        launchNext();
      }, hedgeAfterMs);
      const startedAt = Date.now();

      callModel(model, apiKey, messages, controller.signal)
        .then((text) => {
          modelHealth.delete(model);
          preferredModel = model;
          console.log(`[openrouter] Answered by ${model} in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
          finish(() => resolve(text));
        })
        .catch((err: unknown) => {
          if (settled) return; // cancelled because another model won
          const error = err instanceof ModelAttemptError ? err : new ModelAttemptError('failed', String(err));
          if (error.kind === 'auth') {
            finish(() => reject(new Error(error.message)));
            return;
          }
          if (error.kind === 'rateLimited') rateLimitedCount++;
          if (error.kind === 'notFound') notFoundCount++;
          if (error.kind === 'forbidden') forbiddenCount++;
          failuresByKind[error.kind] = (failuresByKind[error.kind] ?? 0) + 1;
          modelHealth.set(model, { until: Date.now() + COOLDOWN_MS[error.kind], kind: error.kind });
          if (preferredModel === model) preferredModel = null;
          lastError = error;
          console.warn(`[openrouter] ${error.message}; trying next model...`);
        })
        .finally(() => {
          clearTimeout(timeout);
          clearTimeout(hedge);
          controllers.delete(controller);
          running--;
          launchNext();
        });
    };

    const { totalBudgetMs } = timing;
    if (totalBudgetMs !== undefined) {
      budgetTimer = setTimeout(() => {
        console.warn(`[openrouter] No answer within ${totalBudgetMs / 1000}s; giving up.`);
        finish(() => reject(new Error('AI_TIME_BUDGET_EXCEEDED')));
      }, totalBudgetMs);
    }

    launchNext();
  });
}

/** Test hook: forget runtime model health and preference. */
export function resetOpenRouterModelState(): void {
  modelHealth.clear();
  reasoningRequired.clear();
  preferredModel = null;
}
