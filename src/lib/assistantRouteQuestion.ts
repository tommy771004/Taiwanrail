/**
 * assistantRouteQuestion.ts — 從問題裡找出台鐵／高鐵的起訖站與日期（純函式，瀏覽器端用）。
 *
 * 「台北到台中下一班」「明天高鐵左營到台北最晚一班」「Taipei to Taichung tomorrow」這類問題，
 * 不用先在畫面上查詢，助理自己讀靜態時刻表回答（assistantRouteLookup.ts）。
 *
 * 規則刻意保守：要剛好認出兩個不同的站才算，三個以上或只有一個都不猜；日期要落在本站能查的
 * 14 天裡（taiwanDateString(0..13)），超出就不查。站名比對前把「臺」折成「台」，所以問「台北」
 * 也對得到台鐵的「臺北」。不呼叫 AI、不碰網路。
 */

export type RailOperator = 'train' | 'hsr';

export interface RouteStationName {
  id: string;
  zh: string;
  en?: string;
}

export interface RouteQuestion {
  transport: RailOperator;
  originId: string;
  destId: string;
  /** YYYY-MM-DD（台北日曆日）；沒講日期就是今天 */
  date: string;
}

/** 高鐵站的俗稱：高鐵「高雄」就是左營站（高鐵台中站本來就叫台中） */
const HSR_ALIASES: Record<string, string[]> = { 左營: ['高雄'] };

const HSR_WORDS = /高鐵|THSR|\bHSR\b|high[\s-]?speed/i;
const TRA_WORDS = /台鐵|臺鐵|火車|自強|區間|莒光|普悠瑪|太魯閣|\bTRA\b|local train/i;

/** 問題講了哪一種鐵路；兩種都講或都沒講就用目前的分頁 */
export function operatorOf(text: string, current: RailOperator): RailOperator {
  const hsr = HSR_WORDS.test(text);
  const tra = TRA_WORDS.test(text);
  if (hsr && !tra) return 'hsr';
  if (tra && !hsr) return 'train';
  return current;
}

function fold(text: string): string {
  return text.normalize('NFKC').replace(/臺/g, '台').toLowerCase();
}

interface Mention { id: string; start: number; end: number }

/** 問題裡出現的站（依出現順序，同一站只算一次）；名字重疊時取較長的那個 */
export function stationMentions(text: string, stations: RouteStationName[], transport: RailOperator): string[] {
  const hay = fold(text);
  const candidates: Mention[] = [];
  for (const st of stations) {
    const names = [st.zh, ...(transport === 'hsr' ? HSR_ALIASES[st.zh] ?? [] : [])]
      .map((n) => fold(n).replace(/站$/, ''))
      .filter((n) => n.length >= 2);
    for (const name of names) {
      let from = 0;
      for (;;) {
        const at = hay.indexOf(name, from);
        if (at < 0) break;
        candidates.push({ id: st.id, start: at, end: at + name.length });
        from = at + 1;
      }
    }
    const en = st.en ? fold(st.en).trim() : '';
    if (en.length >= 3) {
      const re = new RegExp(`(?<![a-z])${en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z])`, 'g');
      for (const m of hay.matchAll(re)) candidates.push({ id: st.id, start: m.index!, end: m.index! + en.length });
    }
  }
  // 長的先佔位，短的若和已佔的位置重疊就丟掉（「北新竹」不會再算出「新竹」）
  candidates.sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start);
  const taken: Mention[] = [];
  for (const c of candidates) {
    if (taken.some((t) => c.start < t.end && t.start < c.end)) continue;
    taken.push(c);
  }
  taken.sort((a, b) => a.start - b.start);
  const ids: string[] = [];
  for (const t of taken) if (!ids.includes(t.id)) ids.push(t.id);
  return ids;
}

const WEEKDAYS_ZH = '日一二三四五六天';
const WEEKDAYS_EN = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/**
 * 問題講的是哪一天。沒講就是今天；講了但認不出或不在 allowed 裡回傳 null（不查，免得答錯天）。
 * today 是台北的今天，allowed 是本站能查的日期（今天起 14 天）。
 */
export function questionDate(text: string, today: string, allowed: string[]): string | null {
  const said = mentionedDate(text, today);
  if (said === null) return null; // 講了日期但不是合法日期：不能當成今天
  const date = said ?? today;
  return allowed.includes(date) ? date : null;
}

/** 問題有講日期就回傳那天（不檢查能不能查）；沒講回傳 undefined；講了但不是合法日期回傳 null */
export function mentionedDate(text: string, today: string): string | null | undefined {
  const t = text.normalize('NFKC').toLowerCase();
  let date: string | null | undefined;
  const md = t.match(/(\d{1,2})\s*(?:月|\/)\s*(\d{1,2})\s*(?:日|號)?/);
  const zhWeek = t.match(/(下(?:個)?)?(?:週|周|星期|禮拜)([一二三四五六日天])/);
  const enWeek = t.match(/\b(next\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  if (md) {
    const month = Number(md[1]);
    const day = Number(md[2]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const year = Number(today.slice(0, 4));
    const pad = (n: number) => String(n).padStart(2, '0');
    const thisYear = `${year}-${pad(month)}-${pad(day)}`;
    date = thisYear >= today ? thisYear : `${year + 1}-${pad(month)}-${pad(day)}`;
  } else if (/大後天/.test(t)) date = addDays(today, 3);
  else if (/後天|day after tomorrow/.test(t)) date = addDays(today, 2);
  else if (/明天|明日|明早|明晚|tomorrow/.test(t)) date = addDays(today, 1);
  else if (/今天|今日|今晚|今早|tonight|today/.test(t)) date = today;
  else if (zhWeek || enWeek) {
    const target = zhWeek ? WEEKDAYS_ZH.indexOf(zhWeek[2]) % 7 : WEEKDAYS_EN.indexOf(enWeek![2]);
    const next = Boolean(zhWeek ? zhWeek[1] : enWeek![1]);
    if (next) {
      // 「下週五」是下一個星期（週一開始）的星期五
      const monIndex = (d: number) => (d + 6) % 7;
      date = addDays(today, 7 - monIndex(weekdayOf(today)) + monIndex(target));
    } else {
      // 「週五」是今天起第一個星期五（今天就是星期五就是今天）
      date = addDays(today, (target - weekdayOf(today) + 7) % 7);
    }
  }
  return date;
}

const TO_BEFORE = /(到|往|去|至|回|→|->|to)\s*$/i;
const FROM_BEFORE = /(從|由|自|from)\s*$/i;

/**
 * 問題裡的起訖站與日期；認不出就回傳 null。stations 是那一種鐵路的站表。
 * 先講的是起站，除非寫成「到 A 從 B」「to A from B」這種倒過來的說法。
 */
export function parseRouteQuestion(
  text: string,
  transport: RailOperator,
  stations: RouteStationName[],
  today: string,
  allowed: string[],
): RouteQuestion | null {
  const ids = stationMentions(text, stations, transport);
  if (ids.length !== 2) return null;
  const date = questionDate(text, today, allowed);
  if (!date) return null;
  const folded = fold(text);
  const firstAt = positionOf(folded, ids[0], stations, transport);
  const secondAt = positionOf(folded, ids[1], stations, transport);
  const before = (at: number) => folded.slice(Math.max(0, at - 6), at);
  const swapped = firstAt >= 0 && secondAt >= 0 && TO_BEFORE.test(before(firstAt)) && FROM_BEFORE.test(before(secondAt));
  const [originId, destId] = swapped ? [ids[1], ids[0]] : ids;
  return { transport, originId, destId, date };
}

function positionOf(folded: string, id: string, stations: RouteStationName[], transport: RailOperator): number {
  const st = stations.find((s) => s.id === id);
  if (!st) return -1;
  const names = [st.zh, ...(transport === 'hsr' ? HSR_ALIASES[st.zh] ?? [] : []), st.en ?? '']
    .map((n) => fold(n).replace(/站$/, ''))
    .filter((n) => n.length >= 2);
  const hits = names.map((n) => folded.indexOf(n)).filter((i) => i >= 0);
  return hits.length ? Math.min(...hits) : -1;
}

/**
 * 只講了一個站的追問（「那到彰化呢」「從板橋呢」）：前面是「從、由、from」就換起站，否則換迄站。
 */
export function singleStationRole(text: string, id: string, stations: RouteStationName[], transport: RailOperator): 'origin' | 'destination' {
  const folded = fold(text);
  const at = positionOf(folded, id, stations, transport);
  return at >= 0 && FROM_BEFORE.test(folded.slice(Math.max(0, at - 6), at)) ? 'origin' : 'destination';
}
