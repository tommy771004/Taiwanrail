/**
 * busAssistant.ts — AI 乘車助理在「公車」分頁用的資料與規則，純函式（瀏覽器與伺服器共用）。
 *
 * 公車分頁的資料是畫面上看到的那一頁：站牌頁（這個站位每一側、每條路線的預估到站）、
 * 路線頁（一個方向每一站的預估到站）、常用列表，或附近站位（只有站名和路線，沒有到站時間）。
 * 預估到站來自 TDX EstimatedTimeOfArrival，跟畫面一樣：整分鐘、進站中、表定 HH:MM（只有
 * TDX 給了 NextBusTime 才有）、交管不停靠／末班車已過／今日未營運，其餘無資料；超過 5 分鐘
 * 的讀數畫面已經清成無資料，這裡也一樣。
 *
 * 模型回覆裡出現的 HH:MM、「N 分」都要在資料裡找得到（busGroundedFacts），否則整段不顯示。
 * 資料裡沒有公車票價，所以任何金額都會被擋下來。
 *
 * 這個檔案不 import railAssistant.ts（它會 import 這裡），也不 import busData.ts / busEta.ts
 * （伺服器端不需要），把 BusSearch 畫面轉成這裡的資料在 BusSearch.tsx 裡。
 */

export type BusAssistantEtaKind =
  | 'arriving' | 'minutes' | 'scheduled' | 'notDeparted'
  | 'noStop' | 'lastPassed' | 'noService' | 'none';

const ETA_KINDS: readonly BusAssistantEtaKind[] = ['arriving', 'minutes', 'scheduled', 'notDeparted', 'noStop', 'lastPassed', 'noService', 'none'];

export interface BusAssistantEta {
  kind: BusAssistantEtaKind;
  /** kind = 'minutes'：幾分鐘後到（TDX 的讀數，整分鐘） */
  min?: number;
  /** kind = 'scheduled'：表定發車 HH:MM */
  time?: string;
}

/** 站牌頁或常用列表的一列：一條路線、一個方向 */
export interface BusAssistantRow {
  route: string;
  /** 往哪裡（這個方向的終點） */
  toward?: string;
  /** 常用列表：在哪一站搭 */
  stop?: string;
  eta: BusAssistantEta;
}

export interface BusAssistantSide {
  /** 「往北」這類方向，不知道就沒有 */
  heading?: string;
  rows: BusAssistantRow[];
}

export interface BusAssistantRouteStop {
  name: string;
  eta: BusAssistantEta;
  /** 使用者從哪一站點進來的 */
  focus?: boolean;
}

export interface BusAssistantNearby {
  name: string;
  /** 離中心幾公尺 */
  distanceM?: number;
  routes: string[];
}

export type BusAssistantView = 'stop' | 'route' | 'favs' | 'nearby';

export interface BusAssistantData {
  view: BusAssistantView;
  /** 預估到站讀數的時間（台北 HH:MM） */
  asOf?: string;
  /** 'ok' 有讀數；'loading' 還在讀；'error' 讀不到（沿用上次的讀數，或全部無資料）；'expired' 超過 5 分鐘已清掉 */
  etaState?: 'ok' | 'loading' | 'error' | 'expired';
  stop?: { name: string; sides: BusAssistantSide[] };
  route?: {
    name: string;
    city?: string;
    /** 畫面上選的方向往哪裡 */
    toward?: string;
    /** 另一個方向往哪裡（沒有另一個方向就沒有） */
    otherToward?: string;
    stops: BusAssistantRouteStop[];
  };
  favs?: BusAssistantRow[];
  nearby?: BusAssistantNearby[];
}

/* ───────────────────────────── 清理 ───────────────────────────── */

const MAX_NAME = 40;
const MAX_SIDES = 8;
const MAX_ROWS = 60;
const MAX_STOPS = 160;
const MAX_FAVS = 30;
const MAX_NEARBY = 12;
const MAX_NEARBY_ROUTES = 20;
const MAX_MIN = 600;
const VIEWS: readonly BusAssistantView[] = ['stop', 'route', 'favs', 'nearby'];
const ETA_STATES = ['ok', 'loading', 'error', 'expired'] as const;

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f<>`"]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function clock(value: unknown): string {
  const m = typeof value === 'string' ? /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim()) : null;
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
}

function list(value: unknown, max: number): any[] {
  return Array.isArray(value) ? value.slice(0, max) : [];
}

function cleanEta(raw: any): BusAssistantEta {
  const kind = raw && ETA_KINDS.includes(raw.kind) ? raw.kind as BusAssistantEtaKind : 'none';
  if (kind === 'minutes') {
    return Number.isInteger(raw.min) && raw.min >= 1 && raw.min <= MAX_MIN ? { kind, min: raw.min } : { kind: 'none' };
  }
  if (kind === 'scheduled') {
    const time = clock(raw.time);
    return time ? { kind, time } : { kind: 'notDeparted' };
  }
  return { kind };
}

function cleanRow(raw: any): BusAssistantRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const route = cleanText(raw.route, MAX_NAME);
  if (!route) return null;
  const row: BusAssistantRow = { route, eta: cleanEta(raw.eta) };
  const toward = cleanText(raw.toward, MAX_NAME);
  const stop = cleanText(raw.stop, MAX_NAME);
  if (toward) row.toward = toward;
  if (stop) row.stop = stop;
  return row;
}

const rows = (value: unknown, max: number) => list(value, max).map(cleanRow).filter((x): x is BusAssistantRow => x !== null);

/** 重新驗證瀏覽器送來的公車資料；不合格的欄位丟掉，不猜。 */
export function sanitizeBusData(raw: unknown): BusAssistantData | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, any>;
  if (!VIEWS.includes(r.view)) return undefined;
  const data: BusAssistantData = { view: r.view };
  const asOf = clock(r.asOf);
  if (asOf) data.asOf = asOf;
  if (ETA_STATES.includes(r.etaState)) data.etaState = r.etaState;
  if (data.view === 'stop' && r.stop && typeof r.stop === 'object') {
    const name = cleanText(r.stop.name, MAX_NAME);
    const sides = list(r.stop.sides, MAX_SIDES).flatMap((s: any): BusAssistantSide[] => {
      const side: BusAssistantSide = { rows: rows(s?.rows, MAX_ROWS) };
      const heading = cleanText(s?.heading, 12);
      if (heading) side.heading = heading;
      return side.rows.length ? [side] : [];
    });
    if (name) data.stop = { name, sides };
  }
  if (data.view === 'route' && r.route && typeof r.route === 'object') {
    const name = cleanText(r.route.name, MAX_NAME);
    const stops = list(r.route.stops, MAX_STOPS).flatMap((s: any): BusAssistantRouteStop[] => {
      const stopName = cleanText(s?.name, MAX_NAME);
      if (!stopName) return [];
      const stop: BusAssistantRouteStop = { name: stopName, eta: cleanEta(s?.eta) };
      if (s?.focus === true) stop.focus = true;
      return [stop];
    });
    if (name) {
      data.route = { name, stops };
      const city = cleanText(r.route.city, 12);
      const toward = cleanText(r.route.toward, MAX_NAME);
      const otherToward = cleanText(r.route.otherToward, MAX_NAME);
      if (city) data.route.city = city;
      if (toward) data.route.toward = toward;
      if (otherToward) data.route.otherToward = otherToward;
    }
  }
  if (data.view === 'favs') data.favs = rows(r.favs, MAX_FAVS);
  if (data.view === 'nearby') {
    data.nearby = list(r.nearby, MAX_NEARBY).flatMap((p: any): BusAssistantNearby[] => {
      const name = cleanText(p?.name, MAX_NAME);
      if (!name) return [];
      const place: BusAssistantNearby = {
        name,
        routes: list(p?.routes, MAX_NEARBY_ROUTES).map((x) => cleanText(x, MAX_NAME)).filter(Boolean),
      };
      if (Number.isInteger(p?.distanceM) && p.distanceM >= 0 && p.distanceM <= 50_000) place.distanceM = p.distanceM;
      return [place];
    });
  }
  return data;
}

/** 畫面上有東西可以回答（站牌、路線、常用或附近站位） */
export function busHasData(data: BusAssistantData | undefined): boolean {
  if (!data) return false;
  switch (data.view) {
    case 'stop': return !!data.stop && data.stop.sides.length > 0;
    case 'route': return !!data.route && data.route.stops.length > 0;
    case 'favs': return !!data.favs && data.favs.length > 0;
    case 'nearby': return !!data.nearby && data.nearby.length > 0;
  }
  return false;
}

/* ─────────────────────────── 小工具 ─────────────────────────── */

/** 比對用：全半形、臺→台、大小寫、空白 */
export function foldBus(s: string, keepSpaces = false): string {
  const f = s.normalize('NFKC').replace(/臺/g, '台').toLowerCase();
  return keepSpaces ? f.replace(/\s+/g, ' ') : f.replace(/\s+/g, '');
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 訊息裡提到哪條路線：用畫面上的路線名稱比，取最長的那個。
 * 數字或英文字母前後不能接著別的數字或字母，所以「30」不會配到「307」。
 */
export function findRouteInMessage(message: string, names: readonly string[]): string | null {
  // 訊息保留空白，「the 307」的 307 前面才不會黏著字母
  const text = foldBus(message, true);
  let best: string | null = null;
  for (const name of new Set(names)) {
    const f = foldBus(name);
    if (!f) continue;
    const re = new RegExp(`(?<![0-9a-z])${escapeRe(f)}(?![0-9a-z])`);
    if (re.test(text) && (!best || f.length > foldBus(best).length)) best = name;
  }
  return best;
}

function findStopInMessage(message: string, names: readonly string[]): string | null {
  const text = foldBus(message);
  let best: string | null = null;
  for (const name of new Set(names)) {
    const f = foldBus(name);
    if (f.length >= 2 && text.includes(f) && (!best || f.length > foldBus(best).length)) best = name;
  }
  return best;
}

/** 越前面越快來；用來找最快到站的那班（跟畫面的 etaRank 一樣） */
function etaRank(e: BusAssistantEta): number {
  switch (e.kind) {
    case 'arriving': return 0;
    case 'minutes': return 1 + (e.min ?? 0);
    case 'scheduled': return 2000;
    case 'notDeparted': return 3000;
    case 'noStop': return 4000;
    case 'lastPassed': return 5000;
    case 'noService': return 6000;
    default: return 9000;
  }
}

const isComing = (e: BusAssistantEta) => e.kind === 'arriving' || e.kind === 'minutes';

/** 使用者讀到的到站文字，跟畫面一樣 */
export function busEtaWords(e: BusAssistantEta, lang: 'zh-TW' | 'en'): string {
  const zh = lang === 'zh-TW';
  switch (e.kind) {
    case 'arriving': return zh ? '進站中' : 'arriving now';
    case 'minutes': return zh ? `約 ${e.min} 分鐘後到` : `in about ${e.min} min`;
    case 'scheduled': return zh ? `尚未發車，表定 ${e.time} 發車` : `not departed yet, scheduled to leave at ${e.time}`;
    case 'notDeparted': return zh ? '尚未發車' : 'not departed yet';
    case 'noStop': return zh ? '交管不停靠' : 'not stopping here (traffic control)';
    case 'lastPassed': return zh ? '末班車已過' : 'the last bus has gone';
    case 'noService': return zh ? '今日未營運' : 'no service today';
    default: return zh ? '目前沒有到站資料' : 'no arrival data right now';
  }
}

function rowLabel(row: BusAssistantRow, lang: 'zh-TW' | 'en'): string {
  const zh = lang === 'zh-TW';
  const toward = row.toward ? (zh ? `（往${row.toward}）` : ` (toward ${row.toward})`) : '';
  const at = row.stop ? (zh ? `在${row.stop}` : ` at ${row.stop}`) : '';
  return zh ? `${row.route}${toward}${at}` : `${row.route}${toward}${at}`;
}

function rowLine(row: BusAssistantRow, lang: 'zh-TW' | 'en'): string {
  return lang === 'zh-TW' ? `${rowLabel(row, lang)}${busEtaWords(row.eta, lang)}` : `${rowLabel(row, lang)}: ${busEtaWords(row.eta, lang)}`;
}

/** 這頁的列（站牌頁每一側合起來；常用列表） */
function screenRows(data: BusAssistantData): BusAssistantRow[] {
  if (data.view === 'stop') return data.stop?.sides.flatMap((s) => s.rows) ?? [];
  if (data.view === 'favs') return data.favs ?? [];
  return [];
}

function asOfNote(data: BusAssistantData, lang: 'zh-TW' | 'en'): string {
  const zh = lang === 'zh-TW';
  if (data.etaState === 'expired') {
    return zh ? '到站資料已超過 5 分鐘沒更新，先不顯示分鐘數。' : 'The arrival data is over 5 minutes old, so no minutes are shown.';
  }
  if (!data.asOf) return '';
  if (data.etaState === 'error') {
    return zh ? `這是 ${data.asOf} 的讀數，剛才更新失敗。` : `These are readings from ${data.asOf}; the last refresh failed.`;
  }
  return zh ? `（${data.asOf} 更新）` : `(updated ${data.asOf})`;
}

function joinList(items: string[], lang: 'zh-TW' | 'en'): string {
  return lang === 'zh-TW' ? items.join('；') : items.join('; ');
}

/* ─────────────────────────── 規則直接回答 ─────────────────────────── */

type BusIntent = 'next' | 'soonest' | 'which' | 'fare' | 'last';

const BUS_INTENTS: Array<[BusIntent, RegExp]> = [
  ['soonest', /最快(來|到)|哪(一)?班(最)?快|最先(來|到)|先來|最近一班|soonest|which bus (comes|is) (first|next)/i],
  ['next', /(幾|多少)分(鐘)?(後)?(才)?(會)?(來|到)|多久(才)?(會)?(來|到)|還要(等)?多久|要等多久|什麼時候(會)?(來|到)|下一班|到站|when (does|will) .*(come|arrive)|how long .*(wait|until)|next bus|arriv/i],
  ['which', /(有)?哪(些|幾)(路|條|班)?(公車|路線|車)|什麼(公車|車|路線)可以搭|有什麼(公車|車)|which (buses|routes)|what buses/i],
  ['fare', /票價|多少錢|車資|幾段票|要錢|fare|how much|price|cost/i],
  ['last', /末班|最後一班|還有(公)?車嗎|收班|last bus|still running/i],
];

export function detectBusIntent(message: string): BusIntent | null {
  const text = message.trim();
  if (!text || text.length > 40) return null;
  let hits = BUS_INTENTS.filter(([, re]) => re.test(text)).map(([k]) => k);
  // 「哪班最快來」「最快到站的」：問最快的那個才是重點
  if (hits.includes('soonest')) hits = hits.filter((k) => k !== 'next');
  return hits.length === 1 ? hits[0] : null;
}

const BUS_COPY = {
  'zh-TW': {
    outside: '我是本站的乘車小幫手，這裡只回答搭車相關的問題，以及你在「公車」分頁看到的站牌和路線。這個問題我沒辦法幫忙，要不要問問某路公車還要多久來？',
    unclear: '我可以用你在「公車」分頁看到的站牌或路線回答，例如「307 還要多久？」「哪班最快來？」「這站有哪些公車？」，也可以說明怎麼搭公車、本站怎麼用。',
    needSearch: '請先點一個站牌或一條路線，看到到站時間後再來問我。也可以在上方搜尋路線號碼或站名。',
    noTrains: '這一頁目前沒有到站資料，我沒有時間可以參考。可以按重新整理，或過一下再問。',
    unavailable: 'AI 回答目前暫停，這類問題我先答不了。某路公車還要多久、哪班最快來、這站有哪些公車這類問題仍然可以問。',
  },
  en: {
    outside: "I'm this site's riding helper. Here I only answer questions about getting around, and about the stops and routes on the Bus tab, so I can't help with that one. Want to ask when a bus is coming?",
    unclear: 'I can answer from the stop or route on your Bus tab, for example "How long until the 307?", "Which bus comes first?" or "Which buses stop here?". I can also explain how to ride the bus and use this site.',
    needSearch: 'Open a stop or a route first so its arrival times are on screen, then ask me. You can also search for a route number or stop name above.',
    noTrains: "This page has no arrival data right now, so I have no times to go on. Tap refresh, or ask again in a moment.",
    unavailable: "AI answers are paused right now, so I can't answer that one. You can still ask when a bus is coming, which bus comes first, or which buses stop here.",
  },
} as const;

export function busCopy(lang: 'zh-TW' | 'en') {
  return BUS_COPY[lang] ?? BUS_COPY['zh-TW'];
}

const FARE_TEXT = {
  'zh-TW': '這裡沒有公車票價資料，我不想猜一個金額給你。票價和分段請看站牌、車上公告或客運業者網站；多數公車可以用悠遊卡、一卡通等電子票證。',
  en: "There's no bus fare data here, and I won't guess an amount. Check the stop sign, the notice on board or the operator's website for fares and fare zones; most buses take EasyCard, iPASS and other e-tickets.",
} as const;

/**
 * 能直接用畫面上的站牌或路線回答就回答；不能回傳 null 交給模型。
 */
export function answerBusLocally(message: string, data: BusAssistantData | undefined, lang: 'zh-TW' | 'en'): string | null {
  const intent = detectBusIntent(message);
  if (!intent) return null;
  const zh = lang === 'zh-TW';
  const copy = busCopy(lang);
  if (intent === 'fare') return FARE_TEXT[lang] ?? FARE_TEXT['zh-TW'];
  if (!data || !busHasData(data)) return copy.needSearch;

  if (data.view === 'nearby') {
    const places = data.nearby ?? [];
    if (intent === 'which') {
      const lines = places.slice(0, 4).map((p) => {
        const dist = p.distanceM !== undefined ? (zh ? `（約 ${p.distanceM} 公尺）` : ` (about ${p.distanceM} m)`) : '';
        const names = p.routes.slice(0, 8).join(zh ? '、' : ', ');
        return zh ? `${p.name}${dist}：${names}` : `${p.name}${dist}: ${names}`;
      });
      return zh ? `附近的站牌：${lines.join('；')}。點站牌就能看到到站時間。` : `Stops nearby: ${lines.join('; ')}. Tap a stop to see arrival times.`;
    }
    const route = findRouteInMessage(message, places.flatMap((p) => p.routes));
    if (route) {
      const at = places.filter((p) => p.routes.includes(route)).map((p) => p.name);
      return zh
        ? `附近可以搭 ${route} 的站牌：${at.slice(0, 3).join('、')}。點站牌就能看到它還要多久來。`
        : `Nearby stops served by ${route}: ${at.slice(0, 3).join(', ')}. Tap one to see when it's coming.`;
    }
    return copy.needSearch;
  }

  if (data.view === 'route') {
    const r = data.route!;
    const towardText = r.toward ? (zh ? `往${r.toward}` : `toward ${r.toward}`) : '';
    if (intent === 'which') {
      return zh ? `這一頁是 ${r.name}${towardText ? `（${towardText}）` : ''}的路線，共 ${r.stops.length} 站。要看某一站有哪些公車，請點那一站。` : `This page is route ${r.name}${towardText ? ` (${towardText})` : ''}, ${r.stops.length} stops. Tap a stop to see every bus there.`;
    }
    if (data.etaState === 'expired' || !r.stops.some((s) => s.eta.kind !== 'none')) return copy.noTrains;
    const named = findStopInMessage(message, r.stops.map((s) => s.name));
    const stop = (named ? r.stops.find((s) => s.name === named) : null) ?? r.stops.find((s) => s.focus);
    if (intent === 'last') {
      const status = (stop ?? r.stops.find((s) => s.eta.kind !== 'none'))?.eta;
      if (!status) return copy.noTrains;
      if (status.kind === 'lastPassed' || status.kind === 'noService') {
        return zh ? `${r.name}${towardText ? `（${towardText}）` : ''}${stop ? `在${stop.name}` : ''}：${busEtaWords(status, lang)}。` : `${r.name}${towardText ? ` (${towardText})` : ''}${stop ? ` at ${stop.name}` : ''}: ${busEtaWords(status, lang)}.`;
      }
      return zh
        ? `${r.name}${stop ? `在${stop.name}` : ''}目前${busEtaWords(status, lang)}，還沒顯示末班車已過。末班時間這裡沒有資料，請看站牌或客運業者公告。`
        : `${r.name}${stop ? ` at ${stop.name}` : ''} is ${busEtaWords(status, lang)} and is not marked as past its last bus. The last-bus time isn't in this data; check the stop sign or the operator.`;
    }
    if (!stop) {
      return zh
        ? `你要在哪一站上車？告訴我站名（例如「${r.stops[0].name} 還要多久」），或點那一站的站牌。`
        : `Which stop are you boarding at? Tell me its name (for example "How long at ${r.stops[0].name}?") or tap that stop.`;
    }
    const note = asOfNote(data, lang);
    return zh
      ? `${r.name}${towardText ? `（${towardText}）` : ''}在${stop.name}：${busEtaWords(stop.eta, lang)}。${note}`
      : `${r.name}${towardText ? ` (${towardText})` : ''} at ${stop.name}: ${busEtaWords(stop.eta, lang)}. ${note}`.trim();
  }

  // 站牌頁、常用列表
  const all = screenRows(data);
  const where = data.view === 'stop' ? data.stop!.name : '';
  if (intent === 'which') {
    if (data.view === 'favs') {
      return zh ? `你的常用：${all.map((r) => rowLabel(r, lang)).join('、')}。` : `Your saved stops: ${all.map((r) => rowLabel(r, lang)).join(', ')}.`;
    }
    const names = [...new Set(all.map((r) => r.route))];
    return zh ? `${where}有 ${names.length} 條路線：${names.join('、')}。` : `${names.length} routes stop at ${where}: ${names.join(', ')}.`;
  }
  if (data.etaState === 'expired' || !all.some((r) => r.eta.kind !== 'none')) return copy.noTrains;
  const note = asOfNote(data, lang);
  const route = findRouteInMessage(message, all.map((r) => r.route));

  if (intent === 'soonest' || (intent === 'next' && !route)) {
    const coming = all.filter((r) => isComing(r.eta)).sort((a, b) => etaRank(a.eta) - etaRank(b.eta)).slice(0, 3);
    if (!coming.length) {
      return zh ? `${where || '常用裡'}目前沒有在路上的公車（多半是尚未發車或今天已經收班）。${note}` : `No bus is on its way ${where ? `to ${where}` : 'for your saved stops'} right now (most have not departed yet or have finished for today). ${note}`.trim();
    }
    const head = zh ? `${where ? `${where}` : ''}最快來的是` : `Coming first${where ? ` at ${where}` : ''}:`;
    return zh ? `${head}${joinList(coming.map((r) => rowLine(r, lang)), lang)}。${note}` : `${head} ${joinList(coming.map((r) => rowLine(r, lang)), lang)}. ${note}`.trim();
  }

  if (!route) {
    // 'last' 沒有指定路線：列出已收班的
    const done = all.filter((r) => r.eta.kind === 'lastPassed' || r.eta.kind === 'noService');
    if (!done.length) {
      return zh ? `${where || '常用裡'}沒有路線顯示末班車已過。末班時間這裡沒有資料，請看站牌或客運業者公告。` : `None of the routes ${where ? `at ${where}` : 'in your saved stops'} is marked as past its last bus. Last-bus times aren't in this data; check the stop sign or the operator.`;
    }
    return zh ? `已經收班或今日不營運的：${done.map((r) => rowLine(r, lang)).join('；')}。` : `Finished or not running today: ${done.map((r) => rowLine(r, lang)).join('; ')}.`;
  }
  const mine = all.filter((r) => r.route === route);
  if (intent === 'last') {
    const lines = mine.map((r) => {
      const done = r.eta.kind === 'lastPassed' || r.eta.kind === 'noService';
      return done ? rowLine(r, lang) : (zh ? `${rowLabel(r, lang)}還有車（${busEtaWords(r.eta, lang)}）` : `${rowLabel(r, lang)} is still running (${busEtaWords(r.eta, lang)})`);
    });
    return zh ? `${lines.join('；')}。` : `${lines.join('; ')}.`;
  }
  return zh ? `${joinList(mine.map((r) => rowLine(r, lang)), lang)}。${note}` : `${joinList(mine.map((r) => rowLine(r, lang)), lang)}. ${note}`.trim();
}

/* ───────────────────────────── 模型 ───────────────────────────── */

function etaData(e: BusAssistantEta): string {
  switch (e.kind) {
    case 'arriving': return 'arriving now (under 1 min)';
    case 'minutes': return `${e.min} min`;
    case 'scheduled': return `not departed, scheduled ${e.time}`;
    case 'notDeparted': return 'not departed (no time given)';
    case 'noStop': return 'not stopping (traffic control)';
    case 'lastPassed': return 'last bus has gone';
    case 'noService': return 'no service today';
    default: return 'no data';
  }
}

/** 系統提示裡的資料區塊（英文標籤，站名、路線名照原文）。 */
export function busDataBlock(data: BusAssistantData | undefined): string {
  if (!data || !busHasData(data)) {
    return 'Tab: city bus\nNo stop or route is open, so there are no arrival times.';
  }
  const lines: string[] = ['Tab: city bus (TDX estimated arrivals; whole minutes as TDX reported them, not a countdown)'];
  const state = data.etaState === 'expired'
    ? 'Arrival readings are over 5 minutes old and have been cleared, so every arrival below is "no data".'
    : data.etaState === 'error'
      ? `The last refresh failed${data.asOf ? `; readings are from ${data.asOf}` : ''}.`
      : data.etaState === 'loading' ? 'Arrival readings are still loading.' : data.asOf ? `Arrival readings as of ${data.asOf}.` : '';
  if (data.view !== 'nearby' && state) lines.push(state);
  if (data.view === 'stop' && data.stop) {
    lines.push(`Screen: stop page for ${data.stop.name} (each row is one route in one direction; a side groups poles whose buses leave the same way)`);
    for (const s of data.stop.sides) {
      lines.push(`Side${s.heading ? ` ${s.heading}` : ''}:`);
      for (const r of s.rows) lines.push(`  - ${r.route}${r.toward ? ` toward ${r.toward}` : ''} | ${etaData(r.eta)}`);
    }
  }
  if (data.view === 'route' && data.route) {
    const r = data.route;
    lines.push(`Screen: route page for ${r.name}${r.city ? ` (${r.city})` : ''}${r.toward ? `, direction toward ${r.toward}` : ''}${r.otherToward ? `; the other direction (toward ${r.otherToward}) is not shown` : ''}`);
    r.stops.forEach((s, i) => lines.push(`  ${i + 1}. ${s.name}${s.focus ? ' [the stop the user came from]' : ''} | ${etaData(s.eta)}`));
  }
  if (data.view === 'favs' && data.favs) {
    lines.push('Screen: the user\'s saved routes and stops');
    for (const r of data.favs) lines.push(`  - ${r.route}${r.toward ? ` toward ${r.toward}` : ''}${r.stop ? ` at ${r.stop}` : ''} | ${etaData(r.eta)}`);
  }
  if (data.view === 'nearby' && data.nearby) {
    lines.push('Screen: stops near the user (no arrival times on this screen; tapping a stop shows them)');
    for (const p of data.nearby) lines.push(`  - ${p.name}${p.distanceM !== undefined ? ` | ${p.distanceM} m` : ''} | routes: ${p.routes.join(', ')}`);
  }
  return lines.join('\n');
}

/** 回覆裡可以出現的時間、分鐘數、路線號碼（都來自畫面）。沒有票價，所以 fares 永遠是空的。 */
export function busGroundedFacts(data: BusAssistantData | undefined): {
  times: Set<string>; minutes: Set<number>; fares: Set<number>; trainNos: Set<string>;
} {
  const times = new Set<string>();
  const minutes = new Set<number>();
  const fares = new Set<number>();
  const trainNos = new Set<string>();
  if (!data) return { times, minutes, fares, trainNos };
  const addEta = (e: BusAssistantEta) => {
    if (e.kind === 'minutes' && e.min !== undefined) {
      // 問和答之間時間會走，前後差一分鐘都算
      for (const v of [e.min - 1, e.min, e.min + 1]) if (v >= 0) minutes.add(v);
    }
    if (e.kind === 'arriving') { minutes.add(0); minutes.add(1); }
    if (e.kind === 'scheduled' && e.time) times.add(e.time);
  };
  const addRoute = (name: string) => {
    for (const m of name.matchAll(/(?<!\d)(\d{2,4})(?!\d)/g)) trainNos.add(m[1].replace(/^0+/, ''));
  };
  if (data.asOf) times.add(data.asOf);
  minutes.add(5); // 「超過 5 分鐘沒更新」
  for (const r of [...screenRows(data)]) { addEta(r.eta); addRoute(r.route); }
  if (data.route) {
    addRoute(data.route.name);
    for (const s of data.route.stops) addEta(s.eta);
  }
  for (const p of data.nearby ?? []) for (const r of p.routes) addRoute(r);
  return { times, minutes, fares, trainNos };
}
