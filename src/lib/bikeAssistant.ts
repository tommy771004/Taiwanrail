/**
 * bikeAssistant.ts — AI 乘車助理在「單車」分頁用的資料與規則，純函式（瀏覽器與伺服器共用）。
 *
 * 單車分頁的資料是畫面上看到的那些站點：附近站點或搜尋結果（有可借車數、可還空位、
 * 電輔車數、距離），使用者點開的那一站，以及常用站。數字都來自 /api/youbike 的即時讀數
 * （YouBike 官方站點資料，失敗時是臺北市的備援資料），讀數時間跟畫面一樣標出來；
 * 讀數超過 10 分鐘，車數就清掉不給，免得把舊的數字當成現在的。
 *
 * 模型回覆裡出現的「N 台／N 輛／N 個空位」、「N 公尺」、「步行 N 分」、HH:MM 都要在資料裡
 * 找得到（bikeGroundedFacts），否則整段不顯示。資料裡沒有租借費率，所以任何金額都會被擋下來。
 *
 * 這個檔案不 import railAssistant.ts（它會 import 這裡），也不 import youbikeFeed.ts；
 * 把 BikeSearch 畫面轉成這裡的資料在 BikeSearch.tsx 裡。
 */

export type BikeAssistantMode = 'rent' | 'return';
export type BikeAssistantView = 'nearby' | 'search';

export interface BikeAssistantDock {
  name: string;
  /** 「臺北市大安區」這類地區 */
  area?: string;
  /** 離使用者（或地圖中心）幾公尺；搜尋沒有位置時沒有 */
  distanceM?: number;
  /** 可借車數（全部車種）；讀數過舊時省略 */
  bikes?: number;
  /** 其中的電輔車數；來源沒有細分時省略 */
  ebikes?: number;
  /** 可還空位 */
  docks?: number;
  /** 暫停營運 */
  suspended?: boolean;
  /** 使用者點開的那一站 */
  selected?: boolean;
}

export interface BikeAssistantData {
  view: BikeAssistantView;
  /** 借車或還車模式（畫面上看的是哪一個數字） */
  mode: BikeAssistantMode;
  /** 搜尋的字（view = 'search'） */
  query?: string;
  /** 附近站點的地區（「信義區」） */
  place?: string;
  /** 讀數時間（台北 HH:MM） */
  asOf?: string;
  /** 'ok' 最新；'stale' 更新失敗，用的是較舊的讀數；'loading' 還在讀；'expired' 超過 10 分鐘已清掉車數 */
  state?: 'ok' | 'stale' | 'loading' | 'expired';
  /** 'taipei' = 官方資料讀不到，改用臺北市的備援資料（只有臺北） */
  source?: 'official' | 'taipei';
  docks: BikeAssistantDock[];
  /** 常用站 */
  favs: BikeAssistantDock[];
}

/* ───────────────────────────── 清理 ───────────────────────────── */

const MAX_NAME = 40;
const MAX_DOCKS = 20;
const MAX_FAVS = 10;
const MAX_COUNT = 500;
const MAX_DISTANCE = 300_000;
const STATES = ['ok', 'stale', 'loading', 'expired'] as const;

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f<>`"]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function clock(value: unknown): string {
  const m = typeof value === 'string' ? /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim()) : null;
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
}

const count = (v: unknown): number | undefined => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_COUNT ? v as number : undefined);

function cleanDock(raw: any, keepCounts: boolean): BikeAssistantDock | null {
  if (!raw || typeof raw !== 'object') return null;
  const name = cleanText(raw.name, MAX_NAME);
  if (!name) return null;
  const dock: BikeAssistantDock = { name };
  const area = cleanText(raw.area, 24);
  if (area) dock.area = area;
  if (Number.isInteger(raw.distanceM) && raw.distanceM >= 0 && raw.distanceM <= MAX_DISTANCE) dock.distanceM = raw.distanceM;
  if (keepCounts) {
    const bikes = count(raw.bikes);
    const docks = count(raw.docks);
    const ebikes = count(raw.ebikes);
    if (bikes !== undefined) dock.bikes = bikes;
    if (docks !== undefined) dock.docks = docks;
    if (ebikes !== undefined && bikes !== undefined && ebikes <= bikes) dock.ebikes = ebikes;
  }
  if (raw.suspended === true) dock.suspended = true;
  if (raw.selected === true) dock.selected = true;
  return dock;
}

function docksOf(value: unknown, max: number, keepCounts: boolean): BikeAssistantDock[] {
  return (Array.isArray(value) ? value.slice(0, max) : [])
    .map((d) => cleanDock(d, keepCounts))
    .filter((d): d is BikeAssistantDock => d !== null);
}

/** 重新驗證瀏覽器送來的單車資料；不合格的欄位丟掉，不猜。 */
export function sanitizeBikeData(raw: unknown): BikeAssistantData | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, any>;
  if (r.view !== 'nearby' && r.view !== 'search') return undefined;
  const state = STATES.includes(r.state) ? r.state as BikeAssistantData['state'] : undefined;
  const keepCounts = state !== 'expired';
  const data: BikeAssistantData = {
    view: r.view,
    mode: r.mode === 'return' ? 'return' : 'rent',
    docks: docksOf(r.docks, MAX_DOCKS, keepCounts),
    favs: docksOf(r.favs, MAX_FAVS, keepCounts),
  };
  if (state) data.state = state;
  const asOf = clock(r.asOf);
  if (asOf) data.asOf = asOf;
  const query = cleanText(r.query, 40);
  const place = cleanText(r.place, 24);
  if (data.view === 'search' && query) data.query = query;
  if (place) data.place = place;
  if (r.source === 'taipei' || r.source === 'official') data.source = r.source;
  return data;
}

/** 讀數過舊：把車數、空位清掉，標成 expired（跨分頁帶進來的舊讀數用）。 */
export function expireBikeData(data: BikeAssistantData): BikeAssistantData {
  const strip = (d: BikeAssistantDock): BikeAssistantDock => {
    const { bikes: _b, docks: _d, ebikes: _e, ...rest } = d;
    return rest;
  };
  return { ...data, state: 'expired', docks: data.docks.map(strip), favs: data.favs.map(strip) };
}

export function bikeHasData(data: BikeAssistantData | undefined): boolean {
  return !!data && (data.docks.length > 0 || data.favs.length > 0);
}

/* ─────────────────────────── 小工具 ─────────────────────────── */

function fold(s: string): string {
  return s.normalize('NFKC').replace(/臺/g, '台').replace(/youbike\s*2\.0e?\s*[_＿]?/gi, '').toLowerCase().replace(/[\s_＿()（）]/g, '');
}

/** 跟畫面一樣：75 公尺算一分鐘，至少 1 分 */
export const bikeWalkMinutes = (m: number) => Math.max(1, Math.round(m / 75));
/** 超過這個距離，步行分鐘數沒有意義（畫面也不寫） */
const WALK_MAX_M = 3000;

function distanceWords(d: BikeAssistantDock, zh: boolean): string {
  if (d.distanceM === undefined) return '';
  const dist = d.distanceM < 1000
    ? (zh ? `${d.distanceM} 公尺` : `${d.distanceM} m`)
    : (zh ? `${(d.distanceM / 1000).toFixed(1)} 公里` : `${(d.distanceM / 1000).toFixed(1)} km`);
  if (d.distanceM > WALK_MAX_M) return dist;
  return zh ? `${dist}，步行約 ${bikeWalkMinutes(d.distanceM)} 分` : `${dist}, about ${bikeWalkMinutes(d.distanceM)} min walk`;
}

function countWords(d: BikeAssistantDock, zh: boolean): string {
  if (d.suspended) return zh ? '暫停營運' : 'suspended';
  if (d.bikes === undefined && d.docks === undefined) return zh ? '沒有車數資料' : 'no count data';
  const parts: string[] = [];
  if (d.bikes !== undefined) {
    const e = d.ebikes !== undefined && d.ebikes > 0 ? (zh ? `（其中電輔車 ${d.ebikes} 台）` : ` (${d.ebikes} e-bikes)`) : '';
    parts.push(zh ? `可借 ${d.bikes} 台${e}` : `${d.bikes} bikes${e}`);
  }
  if (d.docks !== undefined) parts.push(zh ? `可還 ${d.docks} 位` : `${d.docks} empty docks`);
  return parts.join(zh ? '、' : ', ');
}

function dockLine(d: BikeAssistantDock, zh: boolean): string {
  const dist = distanceWords(d, zh);
  return zh
    ? `${d.name}：${countWords(d, zh)}${dist ? `（${dist}）` : ''}`
    : `${d.name}: ${countWords(d, zh)}${dist ? ` (${dist})` : ''}`;
}

function asOfNote(data: BikeAssistantData, zh: boolean): string {
  if (data.state === 'expired') return zh ? '車數讀數已超過 10 分鐘，先不給數字。' : 'The counts are over 10 minutes old, so no numbers are given.';
  const parts: string[] = [];
  if (data.asOf) {
    parts.push(data.state === 'stale'
      ? (zh ? `這是 ${data.asOf} 的讀數，剛才更新失敗。` : `These counts are from ${data.asOf}; the last refresh failed.`)
      : (zh ? `（${data.asOf} 更新）` : `(updated ${data.asOf})`));
  }
  if (data.source === 'taipei') parts.push(zh ? '目前用的是臺北市的備援資料。' : 'This is the Taipei backup feed.');
  return parts.join(zh ? '' : ' ');
}

/* ─────────────────────────── 規則直接回答 ─────────────────────────── */

type BikeIntent = 'rent' | 'return' | 'ebike' | 'count' | 'fare';

const BIKE_INTENTS: Array<[BikeIntent, RegExp]> = [
  ['fare', /費率|費用|多少錢|怎麼(收|算)費|收費|租金|要錢|fare|fee|how much|price|cost|charge/i],
  ['ebike', /電輔|電動|2\.0e|e-?bike|electric/i],
  ['return', /還車|可以還|還得了|空位|停車位|車位|return|drop off|empty dock|free dock|park/i],
  ['rent', /借車|借得到|可以借|哪(裡|邊|一站|站)(有|還有)車|有車嗎|有沒有車|最近的站|附近.*(站|車)|rent|borrow|get a bike|nearest|bikes? (available|left)/i],
  ['count', /(還)?(有|剩)(幾|多少)(台|輛|部|個|位)?|幾台|幾輛|how many/i],
];

export function detectBikeIntent(message: string): BikeIntent | null {
  const text = message.trim();
  if (!text || text.length > 40) return null;
  const hits = BIKE_INTENTS.filter(([, re]) => re.test(text)).map(([k]) => k);
  if (hits.includes('fare')) return hits.length === 1 ? 'fare' : null;
  // 「還有幾台電輔車」「附近哪裡可以還車」：具體的那個優先（電輔車 > 還車 > 借車），
  // 「幾台」「附近有車」只是問法
  for (const k of ['ebike', 'return', 'rent'] as const) if (hits.includes(k)) return k;
  return hits.length ? 'count' : null;
}

const BIKE_COPY = {
  'zh-TW': {
    outside: '我是本站的乘車小幫手，這裡只回答交通相關的問題，以及你在「單車」分頁看到的 YouBike 站點。這個問題我沒辦法幫忙，要不要問問附近哪一站還有車？',
    unclear: '我可以用你在「單車」分頁看到的站點回答，例如「最近哪裡借得到車？」「哪一站可以還車？」「有電輔車嗎？」，也可以說明 YouBike 怎麼借還、本站怎麼用。',
    needSearch: '畫面上還沒有站點。請按定位或搜尋站名，看到站點後再來問我。',
    noTrains: '這一頁的車數讀數已經太舊或還沒讀到，我沒有數字可以參考。可以按重新整理，或過一下再問。',
    unavailable: 'AI 回答目前暫停，這類問題我先答不了。哪裡借得到車、哪裡可以還車、有沒有電輔車這類問題仍然可以問。',
  },
  en: {
    outside: "I'm this site's riding helper. Here I only answer questions about getting around, and about the YouBike docks on the Bike tab, so I can't help with that one. Want to ask which dock nearby has bikes?",
    unclear: 'I can answer from the docks on your Bike tab, for example "Where can I rent a bike nearby?", "Where can I return one?" or "Are there e-bikes?". I can also explain how YouBike works and how to use this site.',
    needSearch: 'There are no docks on screen yet. Tap locate or search for a dock, then ask me.',
    noTrains: "The counts on this page are too old or haven't loaded, so I have no numbers to go on. Tap refresh, or ask again in a moment.",
    unavailable: "AI answers are paused right now, so I can't answer that one. You can still ask where to rent or return a bike, or whether there are e-bikes.",
  },
} as const;

export function bikeCopy(lang: 'zh-TW' | 'en') {
  return BIKE_COPY[lang] ?? BIKE_COPY['zh-TW'];
}

const FARE_TEXT = {
  'zh-TW': '這裡沒有 YouBike 的費率資料，我不想猜一個金額給你。費率和各縣市的優惠請看 YouBike 官方網站或 App；借車可以用悠遊卡、一卡通等電子票證或 YouBike App。',
  en: "There's no YouBike pricing data here, and I won't guess an amount. Check the YouBike website or app for rates and each city's discounts; you can rent with EasyCard, iPASS or the YouBike app.",
} as const;

/** 全部站點（畫面上的在前，常用的接在後面，不重複） */
function allDocks(data: BikeAssistantData): BikeAssistantDock[] {
  const seen = new Set(data.docks.map((d) => d.name));
  return [...data.docks, ...data.favs.filter((d) => !seen.has(d.name))];
}

function findDockInMessage(message: string, docks: BikeAssistantDock[]): BikeAssistantDock | null {
  const text = fold(message);
  let best: BikeAssistantDock | null = null;
  for (const d of docks) {
    const f = fold(d.name);
    if (f.length >= 2 && text.includes(f) && (!best || f.length > fold(best.name).length)) best = d;
  }
  return best;
}

const byDistance = (a: BikeAssistantDock, b: BikeAssistantDock) => (a.distanceM ?? Infinity) - (b.distanceM ?? Infinity);

/** 能直接用畫面上的站點回答就回答；不能回傳 null 交給模型。 */
export function answerBikeLocally(message: string, data: BikeAssistantData | undefined, lang: 'zh-TW' | 'en'): string | null {
  const intent = detectBikeIntent(message);
  if (!intent) return null;
  const zh = lang === 'zh-TW';
  const copy = bikeCopy(lang);
  if (intent === 'fare') return FARE_TEXT[lang] ?? FARE_TEXT['zh-TW'];
  if (!data || !bikeHasData(data)) return copy.needSearch;
  if (data.state === 'expired' || data.state === 'loading') return copy.noTrains;
  const docks = allDocks(data);
  const note = asOfNote(data, zh);
  const named = findDockInMessage(message, docks) ?? (intent === 'count' ? docks.find((d) => d.selected) ?? null : null);

  if (named) {
    return zh ? `${dockLine(named, zh)}。${note}` : `${dockLine(named, zh)}. ${note}`.trim();
  }
  if (intent === 'count') {
    return zh
      ? `你想問哪一站？告訴我站名（例如「${docks[0].name} 還有幾台」），或在地圖上點那一站。`
      : `Which dock? Tell me its name (for example "How many at ${docks[0].name}?") or tap it on the map.`;
  }

  const open = data.docks.filter((d) => !d.suspended).slice().sort(byDistance);
  let picks: BikeAssistantDock[];
  let head: string;
  if (intent === 'ebike') {
    if (!open.some((d) => d.ebikes !== undefined)) {
      return zh ? '這些站點的資料沒有分電輔車和一般車，我沒辦法告訴你哪裡有電輔車。' : "These docks' data doesn't split e-bikes from regular bikes, so I can't tell you where the e-bikes are.";
    }
    picks = open.filter((d) => (d.ebikes ?? 0) > 0).slice(0, 3);
    head = zh ? '有電輔車的站點' : 'Docks with e-bikes';
  } else if (intent === 'return') {
    picks = open.filter((d) => (d.docks ?? 0) > 0).slice(0, 3);
    head = zh ? '可以還車的站點' : 'Docks where you can return a bike';
  } else {
    picks = open.filter((d) => (d.bikes ?? 0) > 0).slice(0, 3);
    head = zh ? '借得到車的站點' : 'Docks with bikes to rent';
  }
  const where = data.view === 'search' && data.query
    ? (zh ? `在「${data.query}」的搜尋結果裡，` : `In the results for "${data.query}", `)
    : '';
  if (!picks.length) {
    const none = intent === 'return'
      ? (zh ? '畫面上的站點目前都沒有空位。' : 'None of the docks on screen has an empty space right now.')
      : intent === 'ebike'
        ? (zh ? '畫面上的站點目前都沒有電輔車。' : 'None of the docks on screen has an e-bike right now.')
        : (zh ? '畫面上的站點目前都沒有車。' : 'None of the docks on screen has a bike right now.');
    const more = zh ? '可以把地圖拉遠，或按地圖上的重新整理看更大的範圍。' : 'Zoom the map out, or tap refresh on the map to load a wider area.';
    return zh ? `${where}${none}${more}${note}` : `${where}${none} ${more} ${note}`.trim();
  }
  return zh
    ? `${where}${head}：${picks.map((d) => dockLine(d, zh)).join('；')}。${note}`
    : `${where}${head}: ${picks.map((d) => dockLine(d, zh)).join('; ')}. ${note}`.trim();
}

/* ───────────────────────────── 模型 ───────────────────────────── */

function dockData(d: BikeAssistantDock): string {
  const parts = [d.name];
  if (d.area) parts.push(d.area);
  if (d.distanceM !== undefined) {
    parts.push(d.distanceM > WALK_MAX_M ? `${d.distanceM} m` : `${d.distanceM} m (${bikeWalkMinutes(d.distanceM)} min walk)`);
  }
  if (d.suspended) parts.push('suspended');
  else {
    if (d.bikes !== undefined) parts.push(`bikes ${d.bikes}${d.ebikes !== undefined ? ` (e-bikes ${d.ebikes})` : ''}`);
    if (d.docks !== undefined) parts.push(`empty docks ${d.docks}`);
    if (d.bikes === undefined && d.docks === undefined) parts.push('no count');
  }
  if (d.selected) parts.push('[the dock the user opened]');
  return parts.join(' | ');
}

/** 系統提示裡的資料區塊（英文標籤，站名照原文）。 */
export function bikeDataBlock(data: BikeAssistantData | undefined): string {
  if (!data || !bikeHasData(data)) {
    return 'Tab: YouBike bike share\nNo docks are on screen, so there are no counts.';
  }
  const lines: string[] = [`Tab: YouBike bike share (live dock counts from the YouBike feed). Mode on screen: ${data.mode === 'return' ? 'return (empty docks matter)' : 'rent (bikes matter)'}.`];
  if (data.state === 'expired') lines.push('Counts are over 10 minutes old and have been cleared; give no counts.');
  else if (data.state === 'stale') lines.push(`The last refresh failed${data.asOf ? `; counts are from ${data.asOf}` : ''}.`);
  else if (data.state === 'loading') lines.push('Counts are still loading.');
  else if (data.asOf) lines.push(`Counts as of ${data.asOf}.`);
  if (data.source === 'taipei') lines.push('The official feed failed; this is the Taipei City backup feed (Taipei docks only).');
  lines.push(data.view === 'search'
    ? `Screen: search results${data.query ? ` for "${data.query}"` : ''}`
    : `Screen: docks near the user${data.place ? ` (${data.place})` : ''}, nearest first`);
  for (const d of data.docks) lines.push(`  - ${dockData(d)}`);
  if (data.favs.length) {
    lines.push("The user's saved docks:");
    for (const d of data.favs) lines.push(`  - ${dockData(d)}`);
  }
  return lines.join('\n');
}

/**
 * 回覆裡可以出現的數字：時間、步行分鐘、車數／空位、距離（公尺、公里）。
 * 沒有費率資料，所以 fares 永遠是空的。
 */
export function bikeGroundedFacts(data: BikeAssistantData | undefined): {
  times: Set<string>; minutes: Set<number>; counts: Set<number>; meters: Set<number>; km: Set<string>;
} {
  const times = new Set<string>();
  const minutes = new Set<number>([10]); // 「超過 10 分鐘」
  const counts = new Set<number>();
  const meters = new Set<number>();
  const km = new Set<string>();
  if (!data) return { times, minutes, counts, meters, km };
  if (data.asOf) times.add(data.asOf);
  for (const d of allDocks(data)) {
    for (const c of [d.bikes, d.docks, d.ebikes]) if (c !== undefined) counts.add(c);
    if (d.bikes !== undefined && d.ebikes !== undefined) counts.add(d.bikes - d.ebikes);
    if (d.distanceM !== undefined) {
      meters.add(d.distanceM);
      km.add((d.distanceM / 1000).toFixed(1));
      if (d.distanceM <= WALK_MAX_M) minutes.add(bikeWalkMinutes(d.distanceM));
    }
  }
  return { times, minutes, counts, meters, km };
}
