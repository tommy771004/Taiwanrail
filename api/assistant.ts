/**
 * api/assistant.ts
 * 「AI 助理」：用使用者這次的台鐵／高鐵查詢結果回答乘車問題。流程與回答邊界都在
 * src/lib/railAssistantHttp.ts、src/lib/railAssistant.ts（與 server.ts 共用，`npm run test:rail-assistant`）。
 *
 * 模型走 OpenRouter 免費模型，金鑰是 server-only 的 OPENROUTER_API_KEY（絕不加 VITE_ 前綴）。
 * 沒設金鑰時，規則能答的問題照答，其餘回「AI 回答目前暫停」。
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { resolveGateSecret } from '../src/lib/gateSecret.js';
import { runRailAssistantHttp } from '../src/lib/railAssistantHttp.js';
import { assistantQuotaStoreFromEnv } from '../src/lib/assistantQuota.js';

function header(req: VercelRequest, name: string): string {
  const v = req.headers[name];
  if (Array.isArray(v)) return v[0] || '';
  return (v as string) || '';
}

function clientIp(req: VercelRequest): string {
  const xf = req.headers['x-forwarded-for'];
  if (typeof xf === 'string' && xf.length > 0) return xf.split(',')[0].trim();
  if (Array.isArray(xf) && xf[0]) return String(xf[0]).split(',')[0].trim();
  const real = req.headers['x-real-ip'];
  if (typeof real === 'string' && real) return real;
  return 'unknown';
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const result = await runRailAssistantHttp(
    {
      method: req.method || 'GET',
      origin: header(req, 'origin'),
      requestHost: header(req, 'host'),
      authorization: header(req, 'authorization'),
      cookieHeader: header(req, 'cookie'),
      ticketHeader: header(req, 'x-gate-ticket'),
      clientKey: clientIp(req),
      body: req.body,
    },
    { gateSecret: resolveGateSecret(), apiKey: process.env.OPENROUTER_API_KEY, quota: assistantQuotaStoreFromEnv() },
  );
  for (const [name, value] of Object.entries(result.headers)) res.setHeader(name, value);
  if (result.status === 204) return res.status(204).end();
  return res.status(result.status).json(result.body);
}
