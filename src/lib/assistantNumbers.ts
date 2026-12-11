/**
 * assistantNumbers.ts — 檢查模型回覆前，把各種寫法的數字與時間統一（純函式，瀏覽器與伺服器共用）。
 *
 * 模型不一定寫「08:45」「NT$350」：可能寫全形「０８：４５」、中文「八點四十五分」「七點半」、
 * 12 小時制「8:45 pm」「晚上 8:45」、「350 塊」「三百五十元」。railAssistant.ts 的檢查
 * （findUngroundedFacts）先用這裡把文字正規化、把時間抓出來，再比對畫面上的資料。
 */

const ZH_DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};
const ZH_NUM = '[零〇一二兩两三四五六七八九十百千]+';

/** 「四十五」→ 45、「一百七十七」→ 177、「一九九」→ 199；讀不懂回傳 null。 */
export function parseChineseNumber(s: string): number | null {
  if (!s) return null;
  if (!/[十百千]/.test(s)) {
    let out = '';
    for (const ch of s) {
      if (!(ch in ZH_DIGITS)) return null;
      out += ZH_DIGITS[ch];
    }
    return Number(out);
  }
  let total = 0;
  let cur = 0;
  for (const ch of s) {
    if (ch in ZH_DIGITS) cur = ZH_DIGITS[ch];
    else if (ch === '十') { total += (cur || 1) * 10; cur = 0; }
    else if (ch === '百') { total += (cur || 1) * 100; cur = 0; }
    else if (ch === '千') { total += (cur || 1) * 1000; cur = 0; }
    else return null;
  }
  return total + cur;
}

function zh(s: string): string {
  const n = parseChineseNumber(s);
  return n === null ? s : String(n);
}

/**
 * 全形轉半形（NFKC），中文數字只在後面接時間、金額、車次單位時換成阿拉伯數字。
 * 「十分方便」的「十分」、「百分之」、「下一班」不動。
 */
export function normalizeNumerals(text: string): string {
  let t = (text || '').normalize('NFKC');
  // 時間：「八點四十五分」「七點半」「十一點整」「8點零五分」
  t = t.replace(new RegExp(`(${ZH_NUM}|\\d{1,2})\\s*([點点時时])\\s*(${ZH_NUM}|\\d{1,2})?(?=\\s*分)`, 'g'),
    (_m, h: string, sep: string, m?: string) => `${zh(h)}${sep}${m ? zh(m) : ''}`);
  t = t.replace(new RegExp(`(${ZH_NUM})\\s*([點点時时])(?=\\s*[半整])`, 'g'), (_m, h: string, sep: string) => `${zh(h)}${sep}`);
  // 其他單位：分鐘、元、塊、次、小時；「分」單獨出現時「十分」是副詞，不換
  t = t.replace(new RegExp(`(${ZH_NUM})(?=\\s*(?:分鐘|分钟|小時|小时|個小時|元|塊|块|次|號列車))`, 'g'), (m) => zh(m));
  t = t.replace(new RegExp(`(${ZH_NUM})(?=\\s*分(?![鐘钟之]))`, 'g'), (m) => (m === '十' ? m : zh(m)));
  return t;
}

const PM_PREFIX = /^(下午|晚上|傍晚|夜間|夜裡|半夜|晚間)$/;
const AM_PREFIX = /^(上午|早上|清晨|凌晨|早晨)$/;

/** 時間的寫法：「08:45」「8:45 pm」「晚上 8:45」「8點45分」「8點半」「11點整」。 */
const CLOCK_RE = new RegExp(
  [
    // 1: 前綴, 2: 時, 3: 分, 4: am/pm
    String.raw`(?:(下午|晚上|傍晚|夜間|夜裡|半夜|晚間|上午|早上|清晨|凌晨|早晨|中午)\s*)?(?<![\d.])([01]?\d|2[0-7])\s*:\s*([0-5]\d)(?!\d)(?:\s*([ap])\.?\s*m\b\.?)?`,
    // 5: 前綴, 6: 時, 7: 分 / 8: 半 / 9: 整
    String.raw`(?:(下午|晚上|傍晚|夜間|夜裡|半夜|晚間|上午|早上|清晨|凌晨|早晨|中午)\s*)?(?<![\d.])([01]?\d|2[0-7])\s*[點点時时]\s*(?:([0-5]?\d)\s*分(?![鐘钟])|(半)|(整))`,
  ].join('|'),
  'gi',
);

export interface ClockMention {
  raw: string;
  /** 這段文字可能代表的 HH:MM（任一個在資料裡就算有依據） */
  candidates: string[];
}

function hhmm(h: number, m: number): string {
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function candidatesFor(h: number, m: number, prefix: string | undefined, ampm: string | undefined, chinese: boolean): string[] {
  let hours: number[];
  const p = prefix ?? '';
  if ((ampm && ampm.toLowerCase() === 'p') || PM_PREFIX.test(p)) {
    hours = [h === 12 && /晚上|半夜|夜/.test(p) ? 0 : h < 12 ? h + 12 : h];
  } else if ((ampm && ampm.toLowerCase() === 'a') || AM_PREFIX.test(p)) {
    hours = [h === 12 ? 0 : h];
  } else if (p === '中午') {
    hours = [h < 5 ? h + 12 : h];
  } else {
    // 本站一律 24 小時制；中文「3點10分」沒有前綴時上午下午都有可能
    hours = chinese && h < 12 ? [h, h + 12] : [h];
  }
  const out = new Set<string>();
  for (const x of hours) {
    out.add(hhmm(x, m));
    // 營運日：凌晨 0~3 點也寫成 24~27 點
    if (x >= 24) out.add(hhmm(x - 24, m));
    if (x < 4) out.add(hhmm(x + 24, m));
  }
  return [...out];
}

/** 找出文字裡的時間（文字要先用 normalizeNumerals 正規化）。 */
export function clocksIn(text: string): ClockMention[] {
  const out: ClockMention[] = [];
  for (const m of text.matchAll(CLOCK_RE)) {
    if (m[2] !== undefined) {
      out.push({ raw: m[0], candidates: candidatesFor(Number(m[2]), Number(m[3]), m[1], m[4], false) });
    } else {
      const minute = m[7] !== undefined ? Number(m[7]) : m[8] ? 30 : 0;
      out.push({ raw: m[0], candidates: candidatesFor(Number(m[6]), minute, m[5], undefined, true) });
    }
  }
  return out;
}

/** 把抓到的時間換成空白，免得「8點45分」的「45分」再被當成分鐘數、「10:12」被當成數字。 */
export function withoutClocks(text: string): string {
  return text.replace(CLOCK_RE, ' ⏱ ');
}
