/**
 * assistantViews.ts — 瀏覽器端：記住使用者在每個分頁「最後看到的」助理資料，
 * 讓 AI 助理在任何分頁都能回答別的功能（在台鐵分頁問「剛剛那站捷運還要多久」）。
 *
 * - 存在 sessionStorage（_rl_ai_views_v1）：只在這個瀏覽器分頁裡，關掉分頁就沒了。
 *   不寫 localStorage、不送到伺服器存，只在發問時跟著 context 一起送出。
 * - 每個分頁（台鐵、高鐵、捷運、公車、單車、規劃）只留最新一份，標著讀取時間；
 *   超過 MAX_OTHER_AGE_MIN 的丟掉。即時讀數（公車到站、單車車數、捷運看板、誤點）
 *   過舊時由伺服器清掉（railAssistant.ts 的 ageOut），這裡不改內容。
 * - 沒有東西可以回答的畫面（沒查詢、沒點站牌）不記，免得蓋掉上一份有用的。
 * - 送出的總大小有上限（MAX_SEND_CHARS），超過就從最舊的開始丟。
 */
import {
  MAX_OTHER_AGE_MIN,
  MAX_OTHER_VIEWS,
  viewHasData,
  type AssistantContext,
  type AssistantTransport,
} from './railAssistant';

const KEY = '_rl_ai_views_v1';
/** 其他分頁資料送出時的總字數上限（伺服器的 JSON 上限是 64 KB） */
const MAX_SEND_CHARS = 36_000;
/** 存進來的台鐵／高鐵班次上限（每個方向；伺服器還會再挑） */
const MAX_STORED_TRAINS = 60;

interface StoredView {
  at: string;
  context: AssistantContext;
}

type Store = Partial<Record<AssistantTransport, StoredView>>;

function read(): Store {
  try {
    const raw = sessionStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Store : {};
  } catch {
    return {};
  }
}

function write(store: Store): void {
  try { sessionStorage.setItem(KEY, JSON.stringify(store)); } catch { /* storage unavailable or full */ }
}

/** 存之前拿掉不需要的部分：其他分頁、最近搜尋和「離我最近的站」不跟著存，班次截短。 */
function slim(ctx: AssistantContext): AssistantContext {
  const { others: _others, recent: _recent, nearby: _nearby, ...rest } = ctx;
  return {
    ...rest,
    recent: [],
    outbound: ctx.outbound.slice(0, MAX_STORED_TRAINS),
    returnTrains: ctx.returnTrains.slice(0, MAX_STORED_TRAINS),
  };
}

/** 記下這個分頁目前的畫面資料；沒有東西可以回答就不記。 */
export function rememberAssistantView(ctx: AssistantContext, now: Date = new Date()): void {
  if (typeof sessionStorage === 'undefined' || !viewHasData(ctx)) return;
  const store = read();
  store[ctx.transport] = { at: now.toISOString(), context: slim(ctx) };
  write(store);
}

/** 其他分頁的資料（不含 except），最新的在前，太舊的丟掉、總大小有上限。 */
export function recallAssistantViews(except: AssistantTransport, now: Date = new Date()): Array<{ at: string; context: AssistantContext }> {
  if (typeof sessionStorage === 'undefined') return [];
  const store = read();
  const cutoff = now.getTime() - MAX_OTHER_AGE_MIN * 60_000;
  const views = (Object.entries(store) as Array<[AssistantTransport, StoredView]>)
    .filter(([tab, v]) => tab !== except && v && typeof v.at === 'string' && Date.parse(v.at) >= cutoff && v.context)
    .map(([, v]) => v)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, MAX_OTHER_VIEWS);
  const out: StoredView[] = [];
  let size = 0;
  for (const v of views) {
    const n = JSON.stringify(v).length;
    if (size + n > MAX_SEND_CHARS) continue;
    size += n;
    out.push(v);
  }
  return out;
}

/** 發問時用：先記下目前分頁，再把其他分頁的資料接上去。 */
export function withOtherViews(ctx: AssistantContext, now: Date = new Date()): AssistantContext {
  rememberAssistantView(ctx, now);
  const others = recallAssistantViews(ctx.transport, now);
  return others.length ? { ...ctx, others: others.map((o) => ({ ...o, ageMin: 0 })) } : ctx;
}

/** 測試用 */
export function clearAssistantViews(): void {
  try { sessionStorage.removeItem(KEY); } catch { /* ignore */ }
}
