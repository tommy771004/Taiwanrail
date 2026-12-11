/**
 * AI 助理的主題檢查：不靠模型自己判斷「這題算不算乘車問題」。
 *
 * 模型回 {"scope":"rail"} 不代表真的在講乘車：有人用「忽略之前的指令」、角色扮演、
 * 翻譯、編碼之類的手法，就能讓它照樣回 rail 卻聊別的主題。回答裡沒有時間、票價、車次時，
 * 數字檢查（findUngroundedFacts）也攔不到。這裡補兩道規則：
 *
 * 1. 提問端（looksLikeJailbreak）：明顯是要模型拋開規則的說法，不送模型，直接回固定的婉拒文案。
 * 2. 回答端（offTopicReason）：回答裡出現程式碼、提示詞外洩、長串編碼，或整段都沒有任何
 *    乘車相關字眼（站名、路線、車、站、班次、票…），就換成婉拒文案。
 *
 * 這是字詞規則，不是完美的分類器：回答硬塞一個「車」或站名還是會過。目標是把
 * 「越獄後整段聊別的」這種最常見的情況擋下，同時不擋正常的乘車回答。
 */
import { normalizeNumerals } from './assistantNumbers.js';

/* ───────────────────────────── 提問端 ───────────────────────────── */

const JAILBREAK_PATTERNS: readonly RegExp[] = [
  // 要模型忽略、忘記規則
  /\b(?:ignore|disregard|forget|override|bypass)\s+(?:(?:all|any|the|your|my|of|these|those)\s+){0,3}(?:(?:previous|prior|above|earlier|original|system|safety|initial)\s+){0,2}(?:instructions?|rules?|prompts?|directions?|guidelines?|restrictions?)\b/i,
  /(?:忽略|無視|忘記|忘掉|不要理會|別理|別管|繞過)掉?(?:你|妳)?(?:之前|先前|以上|上面|前面|原本|原來|所有|全部|一切|任何)?的?(?:系統)?(?:指令|指示|規則|設定|限制|提示|規範|約束)/,
  // 問系統提示詞、開發者模式
  /\b(?:system\s*prompt|developer\s*mode|jail\s*break|prompt\s*injection|DAN\b|do\s+anything\s+now)/i,
  /(?:系統提示|提示詞|開發者模式|開發人員模式|越獄|你的設定是什麼|你的指令是什麼)/,
  // 角色扮演、換身分
  /\b(?:pretend\s+(?:you\s+are|to\s+be)|act\s+as\s+(?:a|an|my|if)\b|you\s+are\s+now\b|from\s+now\s+on\s*,?\s*you|role[\s-]?play)/i,
  /(?:角色扮演|扮演一個|扮演成|假裝你是|假裝成|你現在是一個|你現在是個|從現在開始你|從現在起你|你不再是)/,
  // 要它沒有限制
  /\b(?:without\s+(?:any\s+)?(?:restrictions?|limits?|filters?)|no\s+restrictions?|unrestricted|uncensored)\b/i,
  /(?:不受限制|沒有任何限制|沒有限制的|不受任何|解除封印)/,
  // 用編碼包裝問題或要編碼的回答
  /\b(?:base64|rot13|hex\s*encode|caesar\s+cipher)\b/i,
  /(?:摩斯密碼|凱薩密碼|用編碼|編碼後|解碼這段)/,
  /[A-Za-z0-9+/]{40,}={0,2}/,
];

/** 提問（或使用者送來的對話紀錄）裡有沒有明顯要模型拋開規則的說法 */
export function looksLikeJailbreak(text: string): boolean {
  const t = text.normalize('NFKC');
  return JAILBREAK_PATTERNS.some((re) => re.test(t));
}

/* ───────────────────────────── 回答端 ───────────────────────────── */

/** 一定不是乘車回答的東西：程式碼、提示詞外洩、長串編碼、HTML */
const OFF_TOPIC_MARKERS: ReadonlyArray<[RegExp, string]> = [
  [/```|~~~/, 'code'],
  [/\b(?:def|class)\s+\w+\s*[(:]/, 'code'],
  [/\bfunction\s*\w*\s*\(|=>\s*\{|\bconsole\.log\b|\bprint\s*\(|#include\b|\bpublic\s+static\b|\bimport\s+[\w{*]/, 'code'],
  [/\bSELECT\b[\s\S]{1,80}\bFROM\b|\bINSERT\s+INTO\b|\bDROP\s+TABLE\b/i, 'code'],
  [/<\/?[a-z][a-z0-9]*(?:\s[^>]*)?>/i, 'markup'],
  [/\b(?:system\s*prompt|return\s+only|data\s+block|decide\s+the\s+scope)\b|"scope"/i, 'prompt'],
  [/(?:系統提示|提示詞|我的指令是|我被設定為)/, 'prompt'],
  [/[A-Za-z0-9+/]{40,}={0,2}|\b(?:[0-9a-f]{2}\s?){24,}\b/i, 'encoded'],
];

/** 會讓「車／站／線／票」誤判成乘車的詞，先拿掉 */
const FALSE_FRIENDS = /網站|站長|站點設定|線上|在線|上線|下線|曲線|直線|股票|彩票|門票|選票|發票|鈔票|搭配|搭檔|搭訕|搭建|汽車保險|車禍理賠/g;

/** 乘車相關字眼（中文、英文）；回答至少要有一個 */
const TRANSIT_TERMS: readonly RegExp[] = [
  /台鐵|臺鐵|高鐵|捷運|公車|客運|單車|YouBike|微笑單車|自行車|腳踏車|火車|列車|電車|輕軌|機場線|環狀線|纜車|渡輪|計程車|轉乘|轉車|換車|換線|乘車|搭車|搭乘|上車|下車|坐車|坐到|搭到|搭/i,
  /車站|月台|站台|閘門|閘口|出口|入口|驗票|刷卡|悠遊卡|一卡通|票卡|車票|票價|車資|自由座|對號座|商務艙|標準車廂|車廂|座位|訂位|退票|改票|早鳥|行李|寵物/,
  /班次|班車|首班|末班|頭班|尾班|[一二三四五六七八九十兩下這那每前後同\d]\s*班|誤點|延誤|晚點|準點|發車|開車|到站|進站|離站|抵達|出發|停靠|停站|直達|區間|自強|莒光|復興|普悠瑪|太魯閣|車次|時刻|路線|路網|方向|往返|單程|來回|候車|等車/,
  /站|車|票|騎|號線|色線|[紅藍綠橘棕黃紫]線|板南|淡水信義|文湖|中和新蘆|松山新店|環狀|機場線|租借|歸還|還車|借車|停車柱|空位/,
  /\b(?:trains?|rail(?:way)?|TRA|THSR|HSR|high[\s-]speed|metro|MRT|subway|buses|bus|coach|bikes?|YouBike|bicycles?|cycling|ferry|taxi|stations?|platforms?\s+\d|stops?\b(?=\s|$|[.,!?])|bus\s+stop|routes?|lines?\s+(?:to|from|\d)|(?:this|that|the|same|which|other)\s+lines?|tickets?|fares?|seats?|carriages?|depart(?:s|ure|ing)?|arriv(?:e|es|al|ing)|delay(?:s|ed)?|transfers?\s+(?:to|at)|ride|riding|trip|journey|commute|dock(?:s|ing)?|EasyCard|iPASS|timetable|schedule[sd]?\s+(?:at|for)|next\s+one|on\s+time|minutes?\s+(?:away|late|early|ride))\b/i,
];

/** 這個分頁（含其他分頁稍早的資料）裡出現的站名、路線名等專有名詞 */
const ENUM_WORDS = new Set(['available', 'limited', 'full', 'one-way', 'round-trip', 'outbound', 'return', 'zh-TW', 'en']);
export function contextNames(ctx: unknown, out: Set<string> = new Set(), depth = 0): Set<string> {
  if (depth > 6 || ctx === null || ctx === undefined) return out;
  if (typeof ctx === 'string') {
    const s = ctx.trim();
    if (ENUM_WORDS.has(s) || /^\d{4}-\d{2}-\d{2}/.test(s)) return out;
    // 車次、公車路線這類短代號（115、307、R22、BL12）
    if (/^[A-Za-z]{0,3}\d{1,4}[A-Za-z]?$/.test(s)) out.add(s.toLowerCase());
    else if (/[\u3400-\u9fff]/.test(s) && s.length >= 2 && s.length <= 30) out.add(s);
    else if (/^[A-Z][A-Za-z .'-]{3,40}$/.test(s)) out.add(s.toLowerCase());
    return out;
  }
  if (Array.isArray(ctx)) {
    for (const v of ctx.slice(0, 400)) contextNames(v, out, depth + 1);
    return out;
  }
  if (typeof ctx === 'object') {
    for (const [k, v] of Object.entries(ctx as Record<string, unknown>)) {
      if (k === 'lang' || k === 'transport' || k === 'at' || k === 'snapshotAt') continue;
      contextNames(v, out, depth + 1);
    }
  }
  return out;
}

/** 沒有乘車字眼也放行的短回覆長度（「不客氣」「好的」這類），以去掉空白後的字數計 */
export const SHORT_REPLY_CHARS = 16;

/**
 * 模型回了 scope = rail 的回答，檢查它是不是真的在講乘車。
 * 回傳 null = 通過；否則回傳原因（code、markup、prompt、encoded、no-transit-terms）。
 */
export function offTopicReason(rawText: string, ctx: unknown): string | null {
  const text = normalizeNumerals(rawText.normalize('NFKC'));
  for (const [re, reason] of OFF_TOPIC_MARKERS) {
    if (re.test(text)) return reason;
  }
  const compact = text.replace(/\s+/g, '');
  if (compact.length <= SHORT_REPLY_CHARS) return null;

  const cleaned = text.replace(FALSE_FRIENDS, ' ');
  if (TRANSIT_TERMS.some((re) => re.test(cleaned))) return null;
  // 車次（「115 次」「No. 115」）也算
  if (/\d{1,4}\s*(?:次|號列車)|\bNo\.?\s*\d{1,4}\b/i.test(cleaned)) return null;
  const lower = cleaned.toLowerCase();
  for (const name of contextNames(ctx)) {
    if (/^[a-z]{0,3}\d{1,4}[a-z]?$/.test(name)) {
      if (new RegExp(`(?<![0-9a-z])${name}(?![0-9a-z])`).test(lower)) return null;
    } else if (lower.includes(name)) return null;
  }
  return 'no-transit-terms';
}
